// 畫面（ui/app.js）接真的引擎的快照：tests/test_integration_ui.py 用真的引擎（紙上撮合、假伺服器）產生幾種狀態的快照，用環境變數
// GL_UI_ENGINE_FIXTURE 交給這支。每一種快照的首頁、卡片、明細（四個分頁、更多）、頂列、橫幅、提醒、設定頁、編輯表單都畫得出來、
// 不出現 undefined／NaN／[object Object]，該有的欄位都有；停損關著的網格整頁找不到「停損」兩個字。
// 只用 node 內建的 node:test：  node --test tests/ui_engine_node.mjs（要先有 GL_UI_ENGINE_FIXTURE；pytest 會產生）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(p, 'utf8');
if (!process.env.GL_UI_ENGINE_FIXTURE) throw new Error('要先設環境變數 GL_UI_ENGINE_FIXTURE（pytest tests/test_integration_ui.py 會產生）');
const FX = JSON.parse(read(process.env.GL_UI_ENGINE_FIXTURE));
function loadApp() {
    const mod = { exports: {} };
    new Function('module', read(path.join(MOD, 'ui', 'app.js')))(mod);
    return mod.exports;
}
const app = loadApp();
const clone = (x) => JSON.parse(JSON.stringify(x));
const SNAPS = FX.snapshots;
const snap = (k) => clone(SNAPS[k]);
const BAD = /undefined|NaN|\[object Object\]|>null<|="null"/;
const TABS = ['levels', 'orders', 'fills', 'alerts'];
const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};

function clean(html, what) {
    assert.equal(typeof html, 'string', what);
    assert.doesNotMatch(html, BAD, what);
    return html;
}

// ── 每一種快照：純函式都畫得出來 ─────────────────────────────────────────────

test('每一種真引擎快照：頂列、橫幅、提醒、首頁、設定頁都畫得出來，沒有 undefined／NaN', () => {
    assert.ok(Object.keys(SNAPS).length >= 10);
    for (const [name, s] of Object.entries(SNAPS)) {
        clean(app.chipsHtml(s), `${name} 頂列`);
        clean(app.bannerHtml(s, {}), `${name} 橫幅`);
        clean(app.alertsHtml(s.alerts), `${name} 提醒`);
        const home = clean(app.homeHtml(s, ['聲明', '警語']), `${name} 首頁`);
        assert.equal((home.match(/class="card grid-card/g) || []).length, s.grids.length, name);
        clean(app.settingsHtml(s.settings, s, ['聲明']), `${name} 設定頁`);
        clean(app.settingsInfoHtml(s), `${name} 設定頁的今天`);
        for (const a of s.alerts) {
            assert.ok(a.id && a.level && typeof a.text === 'string' && Array.isArray(a.actions), name);
            for (const b of a.actions) assert.ok(clean(app.alertHtml(a), name).includes(`data-alert="${a.id}" data-action="${b.id}"`), name);
        }
    }
});

test('每一種真引擎快照的每一個網格：卡片、明細四個分頁、更多、主要動作都對', () => {
    for (const [name, s] of Object.entries(SNAPS)) {
        for (const g of s.grids) {
            const what = `${name} LG${g.id}`;
            assert.ok(app.STATUS[g.status], `${what} 狀態 ${g.status}`);
            const card = clean(app.cardHtml(g), what);
            assert.ok(card.includes(`>${app.STATUS[g.status]}</span>`), what);
            assert.ok(card.includes(app.esc(g.spec.name || g.label)), `${what} 名稱`);
            assert.ok(card.includes(`${g.q}／${g.q_max} ${g.spec.kind === 'future' ? '口' : '張'}`), `${what} 部位`);
            const main = app.mainAction(g);
            if (main) {
                assert.ok(g.actions.includes(main.act), what);
                assert.ok(card.includes(`data-act="${main.act}" data-id="${g.id}"`), what);
            }
            for (const tab of TABS) {
                const h = clean(app.detailHtml(g, s, { tab, more: true }), `${what} ${tab}`);
                if (tab === 'levels' && g.levels.length) {
                    assert.equal((h.match(/<tr( class="cur")?><td class="l">/g) || []).length, g.levels.length, what);
                }
                if (tab === 'orders') {
                    const rows = (h.match(/<tr><td class="l (buy|sell)">/g) || []).length;
                    assert.equal(rows, g.working.length, `${what} 委託`);
                }
                if (tab === 'fills') assert.equal((h.match(/<tr><td class="l">\d\d:\d\d/g) || []).length, g.fills.length, `${what} 成交`);
            }
            const acts = clean(app.detailActs(g, { more: true }), what);
            for (const a of ['exit_grid', 'reset_grid', 'calibrate', 'delete_grid']) {
                assert.equal(acts.includes(`data-act="${a}"`), g.actions.includes(a), `${what} ${a}`);
            }
            assert.equal(app.pickCodeOf(g), g.held_code || (g.spec.kind === 'stock' ? g.spec.code : app.pickCodeOf({ spec: g.spec })));
            if (!g.spec.stop_on) {
                assert.doesNotMatch(card, /停損/, what);
                for (const tab of TABS) assert.doesNotMatch(app.detailHtml(g, s, { tab, more: true }), /停損/, `${what} ${tab}`);
            }
        }
    }
});

test('各種狀態畫出來的重點：沒登入、正式環境、補部位中、結果不明、暫停、已停損、卡住、到期、到上限、轉倉中', () => {
    assert.match(app.chipsHtml(snap('empty')), /<span class="chip">未連線<\/span>/);
    assert.match(app.homeHtml(snap('empty')), /還沒有網格/);
    assert.match(app.bannerHtml(snap('prod'), {}), /data-act="confirm_prod"/);
    assert.match(app.chipsHtml(snap('prod')), /<span class="chip prod">正式<\/span>/);
    const draft = snap('draft');
    for (const g of draft.grids) {
        assert.deepEqual(app.mainAction(g), { label: '開始', act: 'start_grid', id: g.id });
        assert.match(app.cardHtml(g), /<span class="pill ">草稿<\/span>/);
    }
    const ini = snap('initial');
    const gi = ini.grids[0];
    const dl = app.detailHtml(gi, ini, { tab: 'levels' });
    assert.match(dl, /還在補部位：差 5 口/);
    assert.match(app.detailHtml(gi, ini, { tab: 'orders' }), /<td class="l">補部位<\/td><td class="l">掛著<\/td>/);
    const unk = snap('unknown');
    const gu = unk.grids.find((g) => g.working.some((w) => w.state === 'unknown'));
    assert.match(app.detailHtml(gu, unk, { tab: 'orders' }), /<td class="l warn">結果不明<\/td>/);
    const pz = snap('paused');
    const gp = pz.grids.find((g) => g.status === 'paused');
    assert.deepEqual(app.mainAction(gp), { label: '繼續', act: 'resume_grid', id: gp.id });
    const al = app.detailHtml(gp, pz, { tab: 'alerts' });
    assert.match(al, /data-action="mine">是我自己下的，從網格扣掉 1/);
    assert.match(al, /data-action="ignore">跟網格無關，繼續/);
    const sp = snap('stopped');
    const [gs, gl] = sp.grids;
    assert.deepEqual(app.mainAction(gs), { label: '開始', act: 'start_grid', id: gs.id });
    assert.match(app.cardHtml(gl), /<span class="pill bad">已停損<\/span>/);
    assert.match(app.detailHtml(gl, sp, { tab: 'levels' }), /停損：已停損/);
    const se = snap('stuck_expired');
    assert.match(app.cardHtml(se.grids[0]), /<span class="pill warn">卡住了<\/span>/);
    assert.match(app.cardHtml(se.grids[1]), /<span class="pill ">到期停止<\/span>/);
    const lim = snap('limits');
    assert.match(app.bannerHtml(lim, {}), /帳務查詢到上限了/);
    assert.match(app.bannerHtml(lim, {}), /今天的委託到上限了/);
    assert.match(app.chipsHtml(lim), /class="chip warn"/);
    const ro = snap('rolling');
    const gr = ro.grids[0];
    assert.ok(app.lockedKeys(gr).includes('roll_lots') && app.lockedKeys(gr).includes('code'));
    assert.match(app.detailHtml(gr, ro, { tab: 'levels' }), /<p class="line">到期：12\/16 結算：結算前自動轉到下個月/);
    const http = snap('http');
    assert.match(app.cardHtml(http.grids[0]), /大台 12月 做空/);
    assert.match(app.cardHtml(http.grids[1]), /2330 台積電 做多/);
});

test('試算的回覆（真的引擎）：試算區畫得出來；停損關著的設定沒有「停損」', () => {
    const s = snap('running');
    for (const g of s.grids) {
        const pv = FX.preview[g.id];
        assert.equal(pv.ok, true, JSON.stringify(pv.errors));
        const d = Object.assign({}, app.DEFAULTS, clone(g.spec));
        const c = app.ctxOf(d, { months: FX.months, label: g.label, locked: app.lockedKeys(g) });
        const h = clean(app.previewHtml(pv, d, c), `LG${g.id} 試算`);
        if (!g.spec.stop_on) assert.doesNotMatch(h, /停損/);
        const f = clean(app.formHtml(d, c, { adv: true, pv }), `LG${g.id} 表單`);
        if (!g.spec.stop_on) assert.doesNotMatch(f, /停損/);
        assert.match(f, /data-k="upper"[^>]*disabled/);                       // 在跑：結構欄位鎖住
    }
    assert.ok(Array.isArray(FX.months) && FX.months.length && FX.months.every((m) => m.code && m.month && m.label));
    assert.ok(FX.search.length && FX.search.every((x) => x.code && x.kind && x.label));
});

// ── 瀏覽器裡跑的部分：假的 document、fetch（state 回真引擎的快照） ──────────────

class El {
    constructor(tag, id) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.id = id || '';
        this.dataset = {};
        this._cls = new Set();
        this.attrs = {};
        this.children = [];
        this.innerHTML = '';
        this.textContent = '';
        this.value = '';
        this.hidden = false;
        this.open = false;
        this.disabled = false;
    }
    get className() { return [...this._cls].join(' '); }
    set className(v) { this._cls = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get classList() {
        const s = this._cls;
        return { add: (...c) => c.forEach((x) => s.add(x)), remove: (...c) => c.forEach((x) => s.delete(x)), contains: (c) => s.has(c),
            toggle: (c, on) => { const v = on === undefined ? !s.has(c) : !!on; if (v) s.add(c); else s.delete(c); return v; } };
    }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    appendChild(c) { this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); }
    showModal() { this.open = true; }
    close() { this.open = false; }
    addEventListener() {}
    focus() {}
}

async function withDom(replies, fn) {
    const keys = ['document', 'fetch', 'setTimeout', 'clearTimeout'];
    const saved = keys.map((k) => [k, Object.prototype.hasOwnProperty.call(globalThis, k), globalThis[k]]);
    const els = new Map();
    const doc = {
        getElementById: (id) => { if (!els.has(id)) els.set(id, new El('div', id)); return els.get(id); },
        createElement: (t) => new El(t), body: new El('body'), addEventListener() {}, readyState: 'complete',
    };
    const calls = [];
    const timers = new Map();
    let tid = 0;
    globalThis.document = doc;
    globalThis.setTimeout = (f) => { tid += 1; timers.set(tid, f); return tid; };
    globalThis.clearTimeout = (id) => { timers.delete(id); };
    globalThis.fetch = async (url, init) => {
        const name = decodeURIComponent(String(url).split('/').pop());
        const params = JSON.parse(init.body);
        calls.push([name, params]);
        const q = replies[name];
        const v = typeof q === 'function' ? q(params) : q === undefined ? { ok: true } : q;
        return { status: 200, json: async () => clone(v) };
    };
    const runTimers = async () => {
        for (let round = 0; round < 20 && timers.size; round++) {
            const fs = [...timers.values()];
            timers.clear();
            for (const f of fs) f();
            await settle();
        }
        await settle();
    };
    try {
        app._t.reset();
        await fn({ $: doc.getElementById, calls, runTimers });
    } finally {
        app._t.reset();
        for (const [k, had, v] of saved) {
            if (had) globalThis[k] = v;
            else delete globalThis[k];
        }
    }
}

test('整頁跟著真引擎的快照畫：首頁卡片、打開每個網格（頂列的名稱與主要動作、四個分頁、更多）、設定頁', async () => {
    for (const [name, s] of Object.entries(SNAPS)) {
        await withDom({ state: s, get_settings: { ok: true, settings: s.settings } }, async ({ $ }) => {
            await app._t.refresh();
            const home = $('view').innerHTML;
            clean(home, `${name} 首頁`);
            assert.equal((home.match(/class="card grid-card/g) || []).length, s.grids.length, name);
            clean($('chips').innerHTML, `${name} 頂列`);
            for (const g of s.grids) {
                app._t.doAct('open', { id: g.id });
                assert.equal($('title').textContent, g.spec.name || g.label, `${name} LG${g.id} 標題`);
                const main = app.mainAction(g);
                assert.equal($('btnMain').hidden, !main, name);
                if (main) assert.equal($('btnMain').dataset.act, main.act, name);
                for (const tab of TABS) {
                    app._t.doAct('tab', { tab });
                    clean($('view').innerHTML, `${name} LG${g.id} ${tab}`);
                }
                app._t.doAct('more', {});
                clean($('view').innerHTML, `${name} LG${g.id} 更多`);
                app._t.doAct('back', {});
                await settle();
            }
            await app._t.doAct('settings', {});
            assert.equal(app._t.view().name, 'settings');
            clean($('view').innerHTML, `${name} 設定頁`);
        });
    }
});

test('編輯真引擎的網格：表單照快照的設定填好、在跑的鎖住結構欄位、試算帶網格編號', async () => {
    const s = snap('running');
    for (const g of s.grids) {
        await withDom({ state: s, preview: FX.preview[g.id], months: () => FX.months }, async ({ $, calls, runTimers }) => {
            app._t.setSnap(clone(s));
            app._t.doAct('edit', { id: g.id });
            await runTimers();
            assert.equal($('title').textContent, `編輯 LG${g.id}`);
            const h = clean($('view').innerHTML, `LG${g.id} 表單`);
            assert.match(h, new RegExp(`data-k="upper" value="${g.spec.upper}"[^>]*disabled`));
            assert.match(h, /要先按「停止」才能改/);
            const pv = calls.filter((c) => c[0] === 'preview').map((c) => c[1]);
            assert.ok(pv.length && pv[0].spec.id === g.id, `LG${g.id} 試算`);
            const out = app.specOut(app._t.form().d, app.ctxOf(app._t.form().d, {}));
            for (const k of Object.keys(out)) assert.ok(app.SPEC_KEYS.includes(k), k);
            if (g.spec.kind === 'stock') assert.ok(!('month' in out) && !('roll_lots' in out));   // 只送這種商品用得到的
        });
    }
});
