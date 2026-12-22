// src/lib/isolated-worker.ts — 執行使用者程式碼（自訂指標、回測策略）的背景執行緒。
//
// 一般 Worker 仍和 App 同源：能連網、能用 BroadcastChannel 對其他視窗說話、能 import() 網址，
// 其中 import() 是語法，刪全域變數擋不掉。所以分三層：
//   1. sandbox iframe（不給 allow-same-origin）：不同源，碰不到 App 的儲存空間與頻道。
//   2. iframe 的 CSP（default-src 'none'）：Worker 繼承，所有網路連線與 import() 都載不到。
//   3. Worker 裡只留計算需要的全域變數（ALLOWED_GLOBALS），其餘在使用者程式碼執行前刪掉。
// 使用者程式碼只在 Worker 裡跑，不在 iframe 本身（桌面版的 iframe 可能被注入 App 的腳本）。
// 隔離環境起不來就回報錯誤，不退回主執行緒。

const START_TIMEOUT_MS = 10_000;
export const ISOLATED_START_ERROR = '背景計算沒有啟動，程式碼沒有執行；請重新開啟 App 再試';

const LATE_MS = 250;
const GRACE_MS = 250;
const MAX_REARM = 3;

/**
 * 計時的是對方，不是主視窗：主視窗自己忙、縮到背景或電腦睡眠時，計時器會晚觸發，
 * 這時對方的回覆可能早就在排隊。晚觸發就重新計時，時間到也先讓排隊的訊息進來再判定。
 */
export function whenOverdue(ms: number, overdue: () => void): () => void {
    let timer: ReturnType<typeof setTimeout>;
    let rearmed = 0;
    const arm = () => {
        const due = Date.now() + ms;
        timer = setTimeout(() => {
            if (Date.now() - due > LATE_MS && rearmed < MAX_REARM) {
                rearmed++;
                arm();
            } else timer = setTimeout(overdue, GRACE_MS);
        }, ms);
    };
    arm();
    return () => clearTimeout(timer);
}

const ALLOWED_GLOBALS = [
    // ECMAScript 內建
    'globalThis', 'Infinity', 'NaN', 'undefined', 'eval', 'isFinite', 'isNaN', 'parseFloat', 'parseInt',
    'decodeURI', 'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'escape', 'unescape',
    'Object', 'Function', 'Array', 'String', 'Boolean', 'Number', 'BigInt', 'Symbol', 'Date', 'RegExp', 'Promise', 'Proxy', 'Reflect',
    'Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'FinalizationRegistry', 'Iterator', 'JSON', 'Math', 'Intl',
    'Error', 'AggregateError', 'EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError', 'SuppressedError',
    'ArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array',
    'Float16Array', 'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
    // 計算用得到、碰不到外面的平台功能
    'self', 'console', 'performance', 'crypto', 'structuredClone', 'TextEncoder', 'TextDecoder',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
    'constructor',
];

/**
 * 把打包好的 worker 程式碼包成隔離版本。worker 進入點照常寫 `self.onmessage` / `self.postMessage`，
 * 但拿到的 self 是只有這兩樣的替身；使用者程式碼看到的全域物件沒有它們。
 * 有刪不掉的功能就不啟動；刪不掉的常數（Chromium 的 TEMPORARY 等數字）沒有作用，留著。
 */
export function isolatedWorkerSource(code: string): string {
    return `(function(){"use strict";
var post=self.postMessage.bind(self),listen=self.addEventListener.bind(self),handler=null,early=[];
listen("message",function(e){post({began:true});var m={data:e.data};if(handler)handler(m);else early.push(m)});
var allow=new Set(${JSON.stringify(ALLOWED_GLOBALS)}),left=[];
for(var o=globalThis;o&&o!==Object.prototype;o=Object.getPrototypeOf(o)){
Reflect.ownKeys(o).forEach(function(k){
if(typeof k==="symbol"||allow.has(k))return;
try{delete o[k]}catch(x){}
var d=Object.getOwnPropertyDescriptor(o,k);
if(d&&!("value" in d&&Object(d.value)!==d.value))left.push(k)})}
if(left.length)throw new Error("isolated worker: "+left.join(","));
(function(self){${code}
})({postMessage:function(m){post({message:m})},
set onmessage(f){handler=f;early.splice(0).forEach(function(m){f(m)})}});
post({ready:true})})();`;
}

const FRAME_HTML = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:; child-src blob:"><script>
onmessage=function(e){if(e.source!==parent||!e.ports[0])return;var p=e.ports[0],w,u;
try{u=URL.createObjectURL(new Blob([e.data],{type:"text/javascript"}));w=new Worker(u)}catch(x){p.postMessage({error:String(x&&x.message||x)});return}
w.onmessage=function(m){p.postMessage(m.data)};
w.onerror=function(m){m.preventDefault();p.postMessage({error:m.message||""})};
p.onmessage=function(m){if(m.data.stop){w.terminate();URL.revokeObjectURL(u);p.close()}else w.postMessage(m.data.message)}}
</script>`;

let framePromise: Promise<Window> | null = null;
function frame(): Promise<Window> {
    framePromise ??= new Promise<Window>((resolve, reject) => {
        const el = document.createElement('iframe');
        el.setAttribute('sandbox', 'allow-scripts');
        el.setAttribute('aria-hidden', 'true');
        el.tabIndex = -1;
        el.style.display = 'none';
        el.srcdoc = FRAME_HTML;
        const cancel = whenOverdue(START_TIMEOUT_MS, () => {
            framePromise = null; // 下一次重新建立
            el.remove();
            reject(new Error(ISOLATED_START_ERROR));
        });
        el.onload = () => {
            if (!el.contentWindow) return;
            cancel();
            resolve(el.contentWindow);
        };
        document.body.append(el);
    });
    return framePromise;
}

export interface IsolatedWorker {
    onmessage: ((e: { data: unknown }) => void) | null;
    onerror: ((e: { message: string }) => void) | null;
    /** 一次計算超過 limitMs；worker 已經中止。 */
    ontimeout: (() => void) | null;
    postMessage(message: unknown): void;
    terminate(): void;
}

type FrameMessage = { ready?: true; began?: true; error?: string; message?: unknown };

/**
 * 啟動一個隔離的 worker；`code` 來自 `?isolated-worker` 匯入。
 * 有 limitMs 時，從 worker 真的開始處理一則訊息起算，到它回覆為止。
 */
export function createIsolatedWorker(code: string, limitMs?: number): IsolatedWorker {
    const { port1: port, port2: remote } = new MessageChannel();
    let stopped = false;
    let started = false;
    const fail = (message: string) => {
        if (stopped) return;
        worker.terminate();
        worker.onerror?.({ message });
    };
    let cancel = whenOverdue(START_TIMEOUT_MS, () => {
        framePromise = null; // 框架可能已經壞了，下一次用新的
        fail(ISOLATED_START_ERROR);
    });
    const worker: IsolatedWorker = {
        onmessage: null,
        onerror: null,
        ontimeout: null,
        postMessage: (message) => { if (!stopped) port.postMessage({ message }); },
        terminate: () => {
            if (stopped) return;
            stopped = true;
            cancel();
            port.postMessage({ stop: true });
            port.onmessage = null;
        },
    };
    port.onmessage = (e: MessageEvent<FrameMessage>) => {
        if (stopped) return;
        if (e.data.ready) {
            started = true; // 啟動計時到開始處理第一則訊息（began）才結束
        } else if (e.data.began) {
            cancel();
            if (limitMs !== undefined) cancel = whenOverdue(limitMs, () => {
                worker.terminate();
                worker.ontimeout?.();
            });
        } else if (e.data.error !== undefined) {
            // 啟動失敗的技術原因只寫進記錄；這時使用者的程式碼還沒執行
            if (!started) console.error('isolated worker did not start:', e.data.error);
            fail(started ? e.data.error : ISOLATED_START_ERROR);
        } else {
            cancel();
            worker.onmessage?.({ data: e.data.message });
        }
    };
    frame().then(
        (target) => {
            // sandbox iframe 沒有可指定的來源，只能用 '*'；送出的是固定的程式碼，不含使用者資料
            if (!stopped) target.postMessage(isolatedWorkerSource(code), '*', [remote]);
        },
        () => fail(ISOLATED_START_ERROR),
    );
    return worker;
}
