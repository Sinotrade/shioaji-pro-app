// src/components/grid-lite.tsx — 簡易蛛網面板
//
// 畫面是簡易蛛網自己的那一頁（contrib/grid-lite/ui/index.html），由本機的 Python 主機（contrib/grid-lite/webhost.py，預設 127.0.0.1:21346）
// 提供，網頁在 /gridlite/ 把它轉過去（開發模式由 vite.config.ts 的 proxy 轉送），這裡用 iframe 嵌進來；網址跟網頁同一個，不跨網站。
// 委託走同一個 shioaji server、用網頁目前的登入（不用再輸入金鑰）。引擎在主機（Python）裡跑：面板或分頁關掉照樣在跑，關掉主機才停。
// 桌面版還沒有這個主機（要怎麼帶起主機見 contrib/grid-lite/README.md）。
// 開 iframe 之前先問 /gridlite/health（主機回 {app:'gridlite-web'}）：沒有轉送、或轉送接不到主機時回來的不是主機，不能開（不然面板裡會是網頁自己）；
// 主機還沒好就每 3 秒再問一次。
// 在畫面裡點商品：iframe 用 postMessage 送 {type:'gridlite:pick', code} 上來，這裡確認是自己的 iframe、同一個網址來的，再換主畫面的商品
// （股票代號；期貨是持有的合約代號，或近月、次月的連續代號）。

import { ExternalLink, RotateCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as s from './grid-lite.css';

export const GRIDLITE_URL = '/gridlite/';
const HEALTH_URL = '/gridlite/health';
const RETRY_MS = 3000;
const PICK_TYPE = 'gridlite:pick';
const HOST_CMD = 'python contrib/grid-lite/webhost.py';
// 股票：2330、00631L、009817；期貨：商品根三個英文字＋R1／R2（近月、次月），或月份代碼 A～L＋年的尾數（TXFL6）
const CODE_RE = /^(?:[0-9][0-9A-Z]{3,5}|[A-Z]{3}(?:R[12]|[A-L][0-9]))$/;

export type Probe = { state: 'checking' | 'ok' | 'old' | 'down'; message?: string };

/** 主機在不在：ok＝主機回應了；old＝回來的不是主機（沒有 /gridlite 的轉送，或轉送接不到主機）；down＝轉送的那一層說主機沒在跑，或連不上 */
export async function probeGridLite(fetchImpl: typeof fetch = fetch): Promise<Probe> {
    try {
        const r = await fetchImpl(HEALTH_URL, { cache: 'no-store', headers: { Accept: 'application/json' } });
        const type = r.headers.get('content-type') || '';
        if (!type.includes('application/json')) return { state: 'old' };
        const body = (await r.json().catch(() => null)) as { app?: string; error?: string } | null;
        if (body?.app === 'gridlite-web') return { state: 'ok' };
        return { state: 'down', message: body?.error };
    } catch {
        return { state: 'down' };
    }
}

/** iframe 送上來的「點了商品」：{type:'gridlite:pick', code:'TXFL6'} → 'TXFL6'；別的訊息、代號格式不對 → null */
export function pickedCode(data: unknown): string | null {
    if (!data || typeof data !== 'object') return null;
    const d = data as { type?: unknown; code?: unknown };
    if (d.type !== PICK_TYPE || typeof d.code !== 'string') return null;
    const code = d.code.trim().toUpperCase();
    return CODE_RE.test(code) ? code : null;
}

export function GridLitePanel({ onPick }: { onPick?: (code: string) => void }) {
    const [reload, setReload] = useState(0);
    const [probe, setProbe] = useState<Probe>({ state: 'checking' });
    const frame = useRef<HTMLIFrameElement | null>(null);
    const pickRef = useRef(onPick);
    const web = typeof location !== 'undefined' && /^https?:$/.test(location.protocol);

    useEffect(() => {
        pickRef.current = onPick;
    }, [onPick]);

    useEffect(() => {
        if (!web) return;
        let alive = true;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const check = async () => {
            const p = await probeGridLite();
            if (!alive) return;
            setProbe(p);
            if (p.state !== 'ok') timer = setTimeout(() => void check(), RETRY_MS);
        };
        setProbe({ state: 'checking' });
        void check();
        return () => {
            alive = false;
            if (timer) clearTimeout(timer);
        };
    }, [web, reload]);

    useEffect(() => {
        if (!web) return;
        const onMessage = (e: MessageEvent) => {
            if (e.origin !== location.origin) return;
            if (!frame.current || e.source !== frame.current.contentWindow) return;
            const code = pickedCode(e.data);
            if (code) pickRef.current?.(code);
        };
        window.addEventListener('message', onMessage);
        return () => window.removeEventListener('message', onMessage);
    }, [web]);

    if (!web) {
        return (
            <div className={s.root}>
                <p className={s.note}>
                    桌面版還沒有簡易蛛網的主機。目前要用網頁（pnpm dev）加上本機的 Python 主機，做法見 contrib/grid-lite/README.md。
                </p>
            </div>
        );
    }
    return (
        <div className={s.root}>
            <div className={s.bar}>
                <span className={s.title}>簡易蛛網</span>
                <span className={s.meta}>用網頁目前的登入；面板或分頁關掉照樣在跑，關掉主機才停，掛著的委託不刪</span>
                <button type='button' className={s.btn} onClick={() => setReload((n) => n + 1)} title='重新載入簡易蛛網的畫面'>
                    <RotateCw size={12} />
                    重新載入
                </button>
                {probe.state === 'ok' && (
                    <a className={s.btn} href={GRIDLITE_URL} target='_blank' rel='noopener' title='在新分頁開啟（畫面比較大）'>
                        <ExternalLink size={12} />
                        新分頁
                    </a>
                )}
            </div>
            {probe.state === 'ok' ? (
                <iframe key={reload} ref={frame} className={s.frame} src={GRIDLITE_URL} title='簡易蛛網' referrerPolicy='no-referrer' />
            ) : probe.state === 'old' ? (
                import.meta.env.DEV ? (
                    <div className={s.note}>
                        <p>
                            <b>/gridlite 還沒接到簡易蛛網的主機。</b>請在 repo 根目錄另開一個終端機執行 <code>{HOST_CMD}</code>
                            （只用 Python 標準函式庫）；主機好了之後這裡會自己接上，每 3 秒再試一次。
                        </p>
                        <p>開發模式把 /gridlite 轉到 127.0.0.1:21346（環境變數 VITE_GRIDLITE_TARGET 可以改）；網頁不是開在 5173 時，主機要加 --allow-host 與 --sidecar，見 contrib/grid-lite/README.md。</p>
                    </div>
                ) : (
                    <div className={s.note}>
                        <p>
                            <b>這個網頁沒有 /gridlite 的轉送。</b>簡易蛛網要有一層把 /gridlite/ 轉到本機主機（127.0.0.1:21346）；開發模式（pnpm dev）已經設好了，做法見 contrib/grid-lite/README.md。
                        </p>
                    </div>
                )
            ) : (
                <div className={s.note}>
                    <p>{probe.state === 'checking' ? '確認簡易蛛網的主機…' : '簡易蛛網的主機還沒好，請稍候…'}</p>
                    {probe.message && <p>{probe.message}</p>}
                    {probe.state === 'down' && <p>每 3 秒會自己再試一次；一直停在這裡的話，請看主機那個終端機視窗的訊息。</p>}
                </div>
            )}
        </div>
    );
}
