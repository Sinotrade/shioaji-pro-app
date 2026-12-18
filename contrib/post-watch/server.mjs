// contrib/post-watch/server.mjs — 名人發文偵測的本機偵測程式（開發用）
//
// 網頁不能跨網域讀社群網站，所以偵測放在這支本機程式裡：勾選的人照排程讀各平台的公開頁，新貼文存起來，
// 面板（src/components/post-watch.tsx）定時來拿。開發模式由 vite 把 /postwatch 轉到這裡（vite.config.ts）。
// 規則與排程在 watcher.mjs（有測試）、各平台的讀法在 sites.mjs、內建名單在 people.mjs。
//
// 執行：node contrib/post-watch/server.mjs
//   POSTWATCH_PORT      埠號，預設 21348（只聽 127.0.0.1）
//   POSTWATCH_DATA_DIR  存檔資料夾，預設 ~/.shioaji-pro/post-watch
//
// 路徑：GET  /postwatch                  名單、勾選、各平台狀態
//       GET  /postwatch/feed?after=N      新貼文（含後來併進「也發在」的）與提醒
//       GET  /postwatch/img?u=…           貼文附圖（只轉送列表裡有的圖）
//       POST /postwatch/select            {ids:[…]} 勾選哪些人
//       POST /postwatch/settings          {paused?:true|false, interval?:'auto'|5|10|15|30|60} 暫停、偵測間隔
//       POST /postwatch/check             {person?:代號} 立即檢查
//       POST /postwatch/person            {id?, name, intro, links:{fb,threads,ig,x}} 新增、修改（內建的人也可以改）
//       POST /postwatch/person/delete     {id} 刪掉自己新增的人
//       POST /postwatch/person/reset      {id} 內建的人還原成內建的設定
//       POST /postwatch/ai/settings       {provider, key?, model, baseUrl?, auto, tr?, dailyMax, prompt} AI 解讀的設定
//       POST /postwatch/ai/models         {provider?, baseUrl?, key?} 讀這家 AI 可以用的模型（順便確認金鑰）
//       POST /postwatch/ai/explain        {key: 貼文編號} 解讀一篇（結果掛在貼文上）
//       POST /postwatch/ai/translate      {key: 貼文編號} 外文貼文翻成繁體中文
//       POST /postwatch/ai/key/delete     {} 刪掉存著的金鑰
//       回傳名單（view）的地方都附 ai（AI 的設定狀態；金鑰只給後 4 碼）。
// AI 金鑰是使用者自己的，存在系統保管處（keystore.mjs：Windows DPAPI、macOS 鑰匙圈、Linux Secret Service），不寫進任何檔案的明文。

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAi } from './ai.mjs';
import { createKeystore } from './keystore.mjs';
import { PEOPLE } from './people.mjs';
import { createImageCache, createWatcher } from './watcher.mjs';

const HOST = '127.0.0.1';
const PORT = Number(process.env.POSTWATCH_PORT) || 21348;
const DATA_DIR = process.env.POSTWATCH_DATA_DIR || path.join(os.homedir(), '.shioaji-pro', 'post-watch');
const FILE = path.join(DATA_DIR, 'postwatch.json');
const BODY_MAX = 64 * 1024;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const log = (m) => console.log(`[${new Date().toISOString()}] ${m}`);

function readFileJson(f) {
    try {
        return JSON.parse(fs.readFileSync(f, 'utf8'));
    } catch {
        return null;
    }
}

function writeFileJson(f, data) {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, f);
}

function json(res, code, body) {
    const s = JSON.stringify(body);
    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(s), 'cache-control': 'no-store' });
    res.end(s);
    return true;
}

function readJson(req, limit) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        req.on('data', (c) => {
            size += c.length;
            if (size > limit) {
                reject(new Error('內容太大'));
                req.destroy();
            } else chunks.push(c);
        });
        req.on('end', () => {
            try {
                resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {});
            } catch {
                reject(new Error('JSON 格式不對'));
            }
        });
        req.on('error', reject);
    });
}

/** 只收本機來的：Host 是本機（擋 DNS rebinding）；有 Origin 的也要是本機（擋別的網站從瀏覽器送 POST） */
function isLocal(req) {
    const hostOf = (v) => {
        try {
            return new URL(`http://${v}`).hostname;
        } catch {
            return '';
        }
    };
    if (!LOCAL_HOSTS.has(hostOf(req.headers.host ?? ''))) return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
        return LOCAL_HOSTS.has(new URL(origin).hostname);
    } catch {
        return false;
    }
}

let ai = null;
const watcher = createWatcher({ file: FILE, people: PEOPLE, log, readFileJson, writeFileJson, onNewPosts: (posts) => ai?.onNewPosts(posts) });
const keys = createKeystore();
ai = createAi({
    file: path.join(DATA_DIR, 'postwatch-ai.json'),
    watcher,
    log,
    readFileJson,
    writeFileJson,
    protect: keys.protect,
    unprotect: keys.unprotect,
    forget: keys.forget,
});
const images = createImageCache();
// 回傳名單的地方都附上 AI 的設定狀態（網頁拿名單時順便拿到）
const withAi = (v) => (v && typeof v === 'object' ? { ...v, ai: ai.view() } : v);
const wrapView = (r) => (r && typeof r === 'object' && r.view ? { ...r, view: withAi(r.view) } : r);

async function handle(req, res, route, url) {
    if (route !== 'postwatch' && !route.startsWith('postwatch/')) return false;
    if (req.method === 'GET') {
        if (route === 'postwatch') return json(res, 200, withAi(watcher.view()));
        if (route === 'postwatch/feed') return json(res, 200, watcher.feed(Number(url.searchParams.get('after')) || 0));
        if (route === 'postwatch/img') {
            const u = url.searchParams.get('u') || '';
            if (!watcher.imageAllowed(u)) return json(res, 404, { error: 'not found' });
            const img = await images.get(u);
            if (!img) return json(res, 502, { error: '圖片拿不到（可能已過期）' });
            res.writeHead(200, { 'content-type': img.type, 'content-length': img.buf.length, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
            res.end(img.buf);
            return true;
        }
        return false;
    }
    if (req.method !== 'POST') return false;
    // 一定要 JSON：別的網站從瀏覽器送的跨網域請求會先被擋在預檢
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return json(res, 415, { error: '要用 application/json' });
    let body;
    try {
        body = await readJson(req, BODY_MAX);
    } catch (e) {
        return json(res, 400, { error: e.message });
    }
    if (route === 'postwatch/select') {
        if (!Array.isArray(body?.ids)) return json(res, 400, { error: '名單格式不對' });
        return json(res, 200, withAi(watcher.select(body.ids)));
    }
    if (route === 'postwatch/settings') {
        const hasPaused = typeof body?.paused === 'boolean';
        const hasInterval = body?.interval !== undefined;
        if (!hasPaused && !hasInterval) return json(res, 400, { error: '設定格式不對' });
        if (hasInterval) {
            const r = watcher.setPace(body.interval);
            if (!r.ok) return json(res, 400, { error: r.error });
        }
        return json(res, 200, withAi(hasPaused ? watcher.setPaused(body.paused) : watcher.view()));
    }
    if (route === 'postwatch/check') {
        const r = watcher.checkNow(typeof body?.person === 'string' ? body.person : '');
        return json(res, 200, { ...r, view: withAi(watcher.view()) });
    }
    if (route === 'postwatch/person') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: '格式不對' });
        return json(res, 200, wrapView(watcher.savePerson(body)));
    }
    if (route === 'postwatch/person/reset') {
        if (typeof body?.id !== 'string') return json(res, 400, { error: '格式不對' });
        return json(res, 200, wrapView(watcher.resetPerson(body.id)));
    }
    if (route === 'postwatch/person/delete') {
        if (typeof body?.id !== 'string') return json(res, 400, { error: '格式不對' });
        return json(res, 200, wrapView(watcher.deletePerson(body.id)));
    }
    if (route === 'postwatch/ai/settings') {
        if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: '格式不對' });
        return json(res, 200, ai.saveSettings(body));
    }
    if (route === 'postwatch/ai/models') return json(res, 200, await ai.listModels(body && typeof body === 'object' ? body : {}));
    if (route === 'postwatch/ai/explain') {
        if (!Number.isInteger(body?.key)) return json(res, 400, { error: '格式不對' });
        return json(res, 200, ai.explain(body.key));
    }
    if (route === 'postwatch/ai/translate') {
        if (!Number.isInteger(body?.key)) return json(res, 400, { error: '格式不對' });
        return json(res, 200, ai.translate(body.key));
    }
    if (route === 'postwatch/ai/key/delete') return json(res, 200, { ok: true, ai: ai.deleteKey() });
    return false;
}

const server = http.createServer((req, res) => {
    if (!isLocal(req)) return void json(res, 403, { error: 'forbidden' });
    const url = new URL(req.url ?? '/', `http://${HOST}:${PORT}`);
    const route = url.pathname.replace(/^\/+|\/+$/g, '');
    handle(req, res, route, url)
        .then((done) => {
            if (!done) json(res, 404, { error: 'not found' });
        })
        .catch((e) => {
            log(`名人發文偵測：${route} 出錯：${e?.message ?? e}`);
            if (!res.headersSent) json(res, 500, { error: '偵測程式出錯' });
        });
});

server.listen(PORT, HOST, () => {
    log(`名人發文偵測：http://${HOST}:${PORT}/postwatch（資料在 ${DATA_DIR}；AI 金鑰存在 ${keys.kind}）`);
    watcher.start();
});

function shutdown() {
    watcher.stop();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
