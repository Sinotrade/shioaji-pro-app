// 畫面（ui/app.js）的測試：表單的顯示規則（每一條）、停損關掉時整頁沒有「停損」兩個字、試算、首頁、明細、確認框流程（need_confirm 的
// token、正式環境磚紅邊、取消不送）、試算會被呼叫（延遲送、只用最新的回覆）、存檔、模組設定，以及畫面與外殼的檔不出現別的模組的名字。
// 只用 node 內建的 node:test：
//   node --test tests/ui_app_node.mjs      （在 簡易蛛網 底下；pytest 的 test_ui_app.py 也會跑這支）
// 假資料：環境變數 GL_UI_FIXTURE（test_ui_app.py 產生到暫存資料夾）；沒有的話自己叫 python tests/ui_fixture.py --print
// （環境變數 GL_PYTHON 可以指定 Python）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WEB = path.resolve(MOD, '..', '..');
const read = (p) => readFileSync(p, 'utf8');

function loadFixture() {
    if (process.env.GL_UI_FIXTURE) return JSON.parse(read(process.env.GL_UI_FIXTURE));
    const r = spawnSync(process.env.GL_PYTHON || 'python', [path.join(MOD, 'tests', 'ui_fixture.py'), '--print'], { encoding: 'utf8', cwd: MOD });
    if (r.status !== 0) throw new Error('產生假資料失敗（設環境變數 GL_PYTHON 指到 Python）：' + (r.stderr || r.stdout || r.error));
    return JSON.parse(r.stdout);
}
function loadApp() {
    const mod = { exports: {} };
    new Function('module', read(path.join(MOD, 'ui', 'app.js')))(mod);
    return mod.exports;
}
const FX = loadFixture();
const app = loadApp();
const clone = (x) => JSON.parse(JSON.stringify(x));
const snap = (k = 'trading') => clone(FX.snapshots[k]);
const gridOf = (s, id) => s.grids.find((g) => g.id === id);
const D = (over) => Object.assign({}, app.DEFAULTS, over);
const STOCK = (over) => D(Object.assign({ kind: 'stock', code: '2330' }, over));
const FUT = (over) => D(Object.assign({ kind: 'future', code: 'TXF', px_buy: 'mkp', px_sell: 'mkp' }, over));
const ctx = (d, meta) => app.ctxOf(d, meta);
const keys = (d, meta) => app.fieldsOf(d, ctx(d, meta)).map((f) => f.k);
const secOf = (d, k, meta) => (app.fieldsOf(d, ctx(d, meta)).find((f) => f.k === k) || {}).sec;
const page = (d, ui, meta) => app.formHtml(d, ctx(d, meta), Object.assign({ adv: true }, ui));
const ROLL = ['roll_from', 'roll_days', 'roll_date', 'roll_time', 'roll_cond', 'roll_n', 'roll_check', 'roll_px_buy', 'roll_px_sell', 'roll_px_ticks',
    'roll_chase', 'roll_chase_secs', 'roll_chase_max', 'roll_lots', 'roll_gap_secs', 'roll_order', 'roll_deadline', 'roll_force_time'];
const settle = async () => {
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
};
const typed = (k, value) => ({ type: 'input', target: { dataset: { k }, value, type: 'text', tagName: 'INPUT' } });

// ── 小工具 ──────────────────────────────────────────────────────────────────

test('數字：價格照主機給的寫、金額有千分位、全形數字也收', () => {
    assert.equal(app.fmtPx('23412'), '23412');
    assert.equal(app.fmtPx('1052.50'), '1052.5');
    assert.equal(app.fmtPx('1065.00'), '1065');
    assert.equal(app.fmtPx(185.5), '185.5');
    assert.equal(app.fmtPx(null), '');
    assert.equal(app.fmtInt(1234567), '1,234,567');
    assert.equal(app.fmtInt('3195000'), '3,195,000');
    assert.equal(app.fmtSigned(40000), '+40,000');
    assert.equal(app.fmtSigned(-1500), '-1,500');
    assert.equal(app.fmtSigned(0), '0');
    assert.equal(app.normNum('４８，０００'), '48000');
    assert.equal(app.normNum('１２．５'), '12.5');
    assert.equal(app.toInt('１０'), 10);
    assert.equal(app.toInt(''), null);
    assert.equal(app.toInt('abc'), 'abc');
    assert.equal(app.toDec(' 24,400 '), '24400');
    assert.equal(app.toDec(''), null);
    assert.equal(app.esc('<b a="1">&</b>'), '&lt;b a=&quot;1&quot;&gt;&amp;&lt;/b&gt;');
    assert.equal(app.shortTs('2026-12-02T10:12:41+08:00'), '10:12:41');
    assert.equal(app.shortTs('10:12:41'), '10:12:41');
});

test('預設值照規格；送單價格：TXF、MXF、TMF 用範圍市價，其他期貨與股票用委賣1 買、委買1 賣', () => {
    const d = app.DEFAULTS;
    const want = { grids: 10, lots: 1, keep: 0, stop_on: false, stop_how: 'sure', expiry: 'settle', day_only: false, source: 'own', fill_when: 'now',
        px_ticks: 0, chase: 'chase', chase_secs: 5, chase_max: 5, wait_alert_min: 5, per_side: 5, shift_on_roll: 'none', exr_mode: 'auto',
        roll_from: 'days', roll_days: 2, roll_time: '09:00', roll_cond: 'none', roll_n: '20', roll_check: 'once', roll_px_buy: 'ask1',
        roll_px_sell: 'bid1', roll_px_ticks: 0, roll_chase: 'chase', roll_chase_secs: 5, roll_chase_max: 5, roll_lots: 1, roll_gap_secs: 5,
        roll_order: 'close_first', roll_deadline: 'settle', roll_force_time: '13:20', remind_days: 1, month: 'R1', direction: 'long' };
    for (const [k, v] of Object.entries(want)) assert.equal(d[k], v, k);
    const blank = D({});
    for (const root of ['TXF', 'MXF', 'TMF']) {
        const x = app.applyProduct(blank, { kind: 'future', code: root, root });
        assert.deepEqual([x.kind, x.code, x.px_buy, x.px_sell], ['future', root, 'mkp', 'mkp'], root);
    }
    const cdf = app.applyProduct(blank, { kind: 'future', code: 'CDF', root: 'CDF' });
    assert.deepEqual([cdf.px_buy, cdf.px_sell], ['ask1', 'bid1']);
    const st = app.applyProduct(app.applyProduct(blank, { kind: 'future', code: 'TXF', root: 'TXF' }), { kind: 'stock', code: '2330' });
    assert.deepEqual([st.kind, st.code, st.px_buy, st.px_sell, st.direction], ['stock', '2330', 'ask1', 'bid1', 'long']);
});

test('換方向：停損保留的預設跟著換（做多留著、做空一起出），自己改過的不動', () => {
    const short = app.withField(FUT(), 'direction', 'short');
    assert.equal(short.stop_keep, 'all');
    assert.equal(app.withField(short, 'direction', 'long').stop_keep, 'keep');
    const mine = app.withField(app.withField(FUT(), 'stop_keep', 'all'), 'direction', 'short');
    assert.equal(mine.stop_keep, 'all');
    const kept = app.withField(app.withField(short, 'stop_keep', 'keep'), 'direction', 'long');
    assert.equal(kept.stop_keep, 'keep');
});

// ── 表單的顯示規則（DESIGN §3.1 的「畫面」欄） ─────────────────────────────────

test('還沒選商品：只有商品的搜尋框，沒有任何設定欄位', () => {
    const d = D({});
    assert.deepEqual(keys(d), []);
    const h = page(d);
    assert.match(h, /id="pq"/);
    assert.doesNotMatch(h, /data-k="upper"|進階/);
});

test('股票：方向只有做多、送單價格沒有範圍市價、欄名寫張數；沒有月份、到期、轉倉、只做日盤、換月；有除權息', () => {
    const d = STOCK();
    const k = keys(d);
    for (const no of ['month', 'expiry', 'day_only', 'shift_on_roll', 'remind_days', ...ROLL]) assert.ok(!k.includes(no), no);
    assert.ok(k.includes('exr_mode'));
    const dir = app.FIELDS.find((f) => f.k === 'direction').opts(d, ctx(d));
    assert.deepEqual(dir.map((x) => x[0]), ['long']);
    const h = page(d);
    assert.match(h, /每格張數/);
    assert.match(h, /保留張數/);
    assert.doesNotMatch(h, /口數/);
    assert.doesNotMatch(h, /範圍市價/);
    assert.doesNotMatch(h, /data-v="short"/);
    assert.doesNotMatch(h, /value="mkp"/);
    assert.match(h, /股票只做多/);
});

test('期貨：可以做多做空、送單價格有範圍市價、欄名寫口數；有月份、到期、換月平移；沒有除權息', () => {
    const d = FUT();
    const k = keys(d);
    for (const yes of ['month', 'direction', 'expiry', 'day_only', 'shift_on_roll']) assert.ok(k.includes(yes), yes);
    assert.ok(!k.includes('exr_mode'));
    const h = page(d);
    assert.match(h, /每格口數/);
    assert.match(h, /保留口數/);
    assert.doesNotMatch(h, /張數/);
    assert.match(h, /data-v="short"/);
    assert.match(h, /<option value="mkp" selected>範圍市價<\/option>/);
    assert.match(h, /<option value="R1" selected>近月<\/option><option value="R2">次月<\/option>/);
    const months = page(d, {}, { months: FX.months.TXF });
    assert.match(months, /<option value="202612">2026\/12（12\/16 結算）<\/option>/);
});

test('只做日盤：只有有夜盤的期貨才出現；沒有夜盤的商品送出時固定只做日盤', () => {
    assert.ok(keys(FUT()).includes('day_only'));                                         // TXF 有夜盤
    assert.ok(keys(FUT({ code: 'CDF' })).includes('day_only'));                          // 個股期有夜盤的那幾檔
    assert.ok(!keys(FUT({ code: 'DHF' })).includes('day_only'));                         // 其他個股期沒有夜盤
    assert.ok(!keys(FUT({ code: 'TXF' }), { night: false }).includes('day_only'));       // 主機說沒有夜盤就照主機
    assert.ok(keys(FUT({ code: 'ZZF' }), { night: true }).includes('day_only'));
    assert.ok(!keys(STOCK()).includes('day_only'));
    assert.equal(app.specOut(FUT({ code: 'DHF', day_only: false }), ctx(FUT({ code: 'DHF' }))).day_only, true);
    assert.equal(app.specOut(FUT({ day_only: false }), ctx(FUT())).day_only, false);
    assert.doesNotMatch(page(FUT({ code: 'DHF' })), /只做日盤/);
});

test('停損開關關掉：停損的欄位、說明一個都不出現，整頁（進階打開、試算、明細）找不到「停損」兩個字', () => {
    const cases = [STOCK(), FUT(), FUT({ direction: 'short' }), FUT({ expiry: 'roll', roll_cond: 'cost', roll_deadline: 'force' }),
        STOCK({ source: 'account', fill_when: 'price', chase: 'wait', stop_keep: 'all' }), FUT({ expiry: 'remind', direction: 'short', stop_how: 'price' })];
    for (const d of cases) {
        assert.deepEqual(keys(d).filter((k) => k.startsWith('stop_') && k !== 'stop_on'), [], JSON.stringify(d));
        const c = ctx(d);
        for (const pv of [FX.preview.txf_new, FX.preview.txf_short, FX.preview.stock_long, FX.preview.bad, FX.preview.outside]) {
            const h = page(d, { pv });
            assert.doesNotMatch(h, /停損/, `${d.kind} ${d.direction}`);
            assert.doesNotMatch(app.previewHtml(pv, d, c), /停損/);
        }
        assert.match(page(d), d.direction === 'short' ? /漲破就出場/ : /跌破就出場/);     // 開關本身在（關著）
        assert.match(page(d), /<input type="checkbox" data-k="stop_on">/);
    }
    const s = snap();
    const txf = gridOf(s, '0001');                                                      // 停損關著的網格
    for (const tab of ['levels', 'orders', 'fills', 'alerts']) {
        assert.doesNotMatch(app.detailHtml(txf, s, { tab, more: true }), /停損/, tab);
    }
    assert.doesNotMatch(app.cardHtml(txf), /停損/);
});

test('停損開關打開：主畫面有停損價（做多寫低於下界、做空寫高於上界），進階有保留要不要一起出、怎麼送', () => {
    const d = FUT({ stop_on: true });
    assert.ok(keys(d).includes('stop_price'));
    assert.equal(secOf(d, 'stop_price'), 'main');
    assert.equal(secOf(d, 'stop_keep'), 'adv');
    assert.equal(secOf(d, 'stop_how'), 'adv');
    assert.match(page(d), /停損價/);
    assert.match(page(d), /要等於或低於下界/);
    assert.match(page(FUT({ stop_on: true, direction: 'short' })), /要等於或高於上界/);
    const closed = page(d, { adv: false });
    assert.match(closed, /停損價/);
    assert.doesNotMatch(closed, /停損怎麼送|停損時保留/);                                 // 進階收著
    assert.match(page(d), /停損怎麼送/);
    assert.match(page(d), /停損時保留的口數/);
    assert.match(page(STOCK({ stop_on: true })), /停損時保留的張數/);
    assert.match(page(d), /<input type="checkbox" data-k="stop_on" checked>/);
    // 保留量的說明：停損選一起出才寫
    assert.doesNotMatch(page(d), /停損時一起出/);
    assert.match(page(FUT({ stop_on: true, stop_keep: 'all' })), /停損時一起出/);
    // 送單價格的說明：停損開著才把停損列進去
    assert.match(page(d), /補部位、出清、換月補回、停損用這個價格/);
    assert.match(page(FUT()), /補部位、出清、換月補回用這個價格/);
});

test('到期：選自動轉倉才有轉倉的欄位（開始的時間與條件在主畫面、怎麼送在進階）；只提醒才有幾天前提醒', () => {
    for (const exp of ['settle', 'remind']) {
        const k = keys(FUT({ expiry: exp }));
        assert.deepEqual(k.filter((x) => x.startsWith('roll_')), [], exp);
        assert.doesNotMatch(page(FUT({ expiry: exp })), /data-k="roll_|轉倉買進用|轉倉沒成交|從哪天開始轉|轉倉在下面/, exp);
    }
    assert.ok(keys(FUT({ expiry: 'remind' })).includes('remind_days'));
    assert.ok(!keys(FUT({ expiry: 'settle' })).includes('remind_days'));
    assert.ok(!keys(FUT({ expiry: 'roll' })).includes('remind_days'));
    const roll = FUT({ expiry: 'roll' });
    const k = keys(roll);
    for (const yes of ['roll_from', 'roll_days', 'roll_time', 'roll_cond', 'roll_px_buy', 'roll_px_sell', 'roll_px_ticks', 'roll_chase', 'roll_chase_secs',
        'roll_chase_max', 'roll_lots', 'roll_gap_secs', 'roll_order', 'roll_deadline']) assert.ok(k.includes(yes), yes);
    for (const no of ['roll_date', 'roll_n', 'roll_check', 'roll_force_time']) assert.ok(!k.includes(no), no);
    for (const m of ['roll_from', 'roll_days', 'roll_time', 'roll_cond']) assert.equal(secOf(roll, m), 'main', m);
    for (const a of ['roll_px_buy', 'roll_lots', 'roll_gap_secs', 'roll_order', 'roll_deadline']) assert.equal(secOf(roll, a), 'adv', a);
    const date = keys(FUT({ expiry: 'roll', roll_from: 'date' }));
    assert.ok(date.includes('roll_date') && !date.includes('roll_days'));
    const cond = keys(FUT({ expiry: 'roll', roll_cond: 'cost' }));
    assert.ok(cond.includes('roll_n') && cond.includes('roll_check'));
    assert.ok(keys(FUT({ expiry: 'roll', roll_deadline: 'force' })).includes('roll_force_time'));
    const wait = keys(FUT({ expiry: 'roll', roll_chase: 'wait' }));
    assert.ok(!wait.includes('roll_chase_secs') && !wait.includes('roll_chase_max'));
    const opts = app.FIELDS.find((f) => f.k === 'roll_px_buy').opts(roll, ctx(roll)).map((x) => x[0]);
    for (const v of ['bid1', 'bid5', 'ask1', 'ask5', 'mkt', 'mkp', 'limit']) assert.ok(opts.includes(v), v);
});

test('部位來源選帳上原有的才有「算幾口」；選跌到多少才補才有價格；做空寫「漲到多少才補」', () => {
    assert.ok(!keys(FUT()).includes('source_qty'));
    assert.ok(keys(FUT({ source: 'account' })).includes('source_qty'));
    assert.match(page(FUT({ source: 'account' })), /帳上原有的算幾口/);
    assert.match(page(STOCK({ source: 'account' })), /帳上原有的算幾張/);
    assert.ok(!keys(FUT()).includes('fill_price'));
    assert.ok(keys(FUT({ fill_when: 'price' })).includes('fill_price'));
    const long = page(FUT({ fill_when: 'price' }));
    assert.match(long, /跌到多少才補/);
    assert.doesNotMatch(long, /漲到多少才補/);
    const short = page(FUT({ fill_when: 'price', direction: 'short' }));
    assert.match(short, /漲到多少才補/);
    assert.doesNotMatch(short, /跌到多少才補/);
    assert.match(page(FUT({ direction: 'short' })), /data-v="price"[^>]*>漲到多少才補</);   // 還沒選之前，選項的字也鏡像
});

test('沒成交：追價才有秒數與次數，不追才有幾分鐘提醒；送單價格的欄名白話', () => {
    const c = keys(FUT());
    assert.ok(c.includes('chase_secs') && c.includes('chase_max') && !c.includes('wait_alert_min'));
    const w = keys(FUT({ chase: 'wait' }));
    assert.ok(!w.includes('chase_secs') && !w.includes('chase_max') && w.includes('wait_alert_min'));
    const h = page(FUT());
    for (const s of ['送單價格：買進用', '送單價格：賣出用', '再讓幾檔', '沒成交', '追價', '不追', '委買1', '委買5', '委賣1', '委賣5', '市價', '漲跌停', '每邊預掛幾格'])
        assert.ok(h.includes(s), s);
});

test('「▸ 進階」預設收起：收起時進階的欄位一個都不畫；打開才有', () => {
    const h = app.formHtml(FUT(), ctx(FUT()), {});
    assert.match(h, /▸ 進階/);
    assert.match(h, /aria-expanded="false"/);
    for (const k of ['upper', 'lower', 'grids', 'lots', 'keep', 'stop_on', 'expiry', 'day_only', 'month']) assert.match(h, new RegExp(`data-k="${k}"`), k);
    for (const k of ['source', 'fill_when', 'px_buy', 'px_sell', 'px_ticks', 'chase', 'per_side', 'shift_on_roll']) assert.doesNotMatch(h, new RegExp(`data-k="${k}"`), k);
    const open = page(FUT());
    assert.match(open, /▾ 進階/);
    assert.match(open, /data-k="px_buy"/);
    for (const g of ['部位與補單', '送單與追價', '掛單', '換月']) assert.ok(open.includes(g), g);
    assert.match(open, /別的自動下單程式/);
});

test('網格在跑：商品、方向、上下界、格數、數量、保留量、部位來源鎖住（要先停止）；其他照常能改', () => {
    const s = snap();
    const g = gridOf(s, '0001');
    const locked = app.lockedKeys(g);
    for (const k of app.LOCK_KEYS) assert.ok(locked.includes(k), k);
    const d = D(clone(g.spec));
    const c = ctx(d, { locked });
    const h = app.formHtml(d, c, { adv: true });
    assert.match(h, /data-k="upper" value="24400" inputmode="decimal" disabled/);
    assert.match(h, /data-k="direction" data-v="short" disabled/);
    assert.doesNotMatch(h, /data-k="px_buy" disabled/);
    assert.match(h, /要先按「停止」才能改/);
    assert.doesNotMatch(h, /換商品/);
    // 停止後：帳本還有部位（q≠0）時，商品、月份、方向照樣鎖住（要先出清或重設帳本）；q＝0 才全部能改
    assert.deepEqual(app.lockedKeys(Object.assign(clone(g), { status: 'stopped' })), ['code', 'month', 'direction']);
    assert.deepEqual(app.lockedKeys(Object.assign(clone(g), { status: 'stopped', q: 0 })), []);
    const rolling = app.lockedKeys(Object.assign(clone(g), { status: 'stopped', q: 0, expiry: { state: 'rolling' } }));
    assert.ok(rolling.includes('expiry') && rolling.includes('roll_lots') && !rolling.includes('upper'));
});

test('送出的設定：只送這種商品用得到的；數字轉好；關掉的停損、帳上數量、補單價格不送值', () => {
    const st = app.specOut(STOCK({ upper: '1,100', lower: '１０００', grids: '10', stop_price: '950', fill_price: '990', source_qty: '3' }), ctx(STOCK()));
    for (const k of ['month', 'expiry', 'day_only', 'shift_on_roll', 'remind_days', ...ROLL]) assert.ok(!(k in st), k);
    assert.equal(st.exr_mode, 'auto');
    assert.equal(st.direction, 'long');
    assert.equal(st.upper, '1100');
    assert.equal(st.lower, '1000');
    assert.equal(st.grids, 10);
    assert.equal(st.stop_on, false);
    assert.equal(st.stop_price, null);
    assert.equal(st.source_qty, null);
    assert.equal(st.fill_price, null);
    assert.ok(!('id' in st));
    const fu = app.specOut(FUT({ id: '0001', stop_on: true, stop_price: '25000', source: 'account', source_qty: '2', fill_when: 'price', fill_price: '22000',
        roll_date: '2026-12-14', direction: 'short' }), ctx(FUT()));
    assert.ok(!('exr_mode' in fu));
    assert.deepEqual([fu.id, fu.stop_price, fu.source_qty, fu.fill_price, fu.direction, fu.roll_date], ['0001', '25000', 2, '22000', 'short', '']);
    assert.equal(app.specOut(FUT({ grids: '十' }), ctx(FUT())).grids, '十');            // 打錯的原樣送，主機用白話說哪裡錯
});

// ── 試算 ──────────────────────────────────────────────────────────────────

test('試算：間距、現價在第幾格、現在該有、最多部位、一開始先買或賣幾、每格來回、合約價值；格價小方塊標出現價那一格', () => {
    const d = FUT({ direction: 'short' });
    const h = app.previewHtml(FX.preview.txf_new, d, ctx(d));
    for (const s of ['每格間距', '200 點', '每口約 40,000 元', '現價', '23412', '在第 5 格', '現在該有', '5 口', '最多 10 口', '開始後會先', '賣 5 口',
        '每格來回', '約 40,000 元', '未扣手續費與稅', '最多部位的合約價值', '約 46,824,000 元']) assert.ok(h.includes(s), s);
    assert.equal((h.match(/class="lv( cur)?"/g) || []).length, 11);
    assert.match(h, /<span class="lv cur">23400<\/span>/);
    assert.match(app.previewHtml(FX.preview.txf_short, d, ctx(d)), /不用補/);            // 已經有部位的網格：差多少才補多少
    const sd = STOCK();
    const sh = app.previewHtml(FX.preview.stock_long, sd, ctx(sd));
    for (const s of ['10 元', '每張約', '最多 12 張', '最多部位的價值', '最多要準備']) assert.ok(sh.includes(s), s);
    const bad = app.previewHtml(FX.preview.bad, d, ctx(d));
    assert.match(bad, /class="msgs bad"><li>下界要小於上界<\/li>/);
    assert.doesNotMatch(bad, /每格間距/);
    assert.match(app.previewHtml(FX.preview.outside, sd, ctx(sd)), /class="msgs warn"><li>現價在範圍外/);
    assert.match(app.previewHtml(null, d, ctx(d)), /會先算給你看/);
    assert.match(app.previewHtml({ ok: false, error: '程式核心沒有在跑' }, d, ctx(d)), /程式核心沒有在跑/);
});

// ── 首頁 ──────────────────────────────────────────────────────────────────

test('頂列的狀態：環境、連線、帳務查詢 N／3000、今日委託 N／上限、交易時段', () => {
    const h = app.chipsHtml(snap());
    for (const s of ['<span class="chip sim">模擬</span>', '已連線（模擬環境）', '帳務查詢 <b>341</b>／3000', '今日委託 <b>18</b>／1,000',
        'title="今天帳務查詢：本模組 12、整台 341／3000"', '股票 交易中 09:00～13:30・期貨日盤 交易中 08:45～13:45']) assert.ok(h.includes(s), s);
    const prod = app.chipsHtml(snap('prod'));
    assert.match(prod, /<span class="chip prod">正式<\/span>/);
    const lim = app.chipsHtml(snap('limits'));
    assert.match(lim, /class="chip warn" title="[^"]*">帳務查詢 <b>本模組 300<\/b>／3000/);
    assert.match(lim, /class="chip warn"[^>]*>今日委託 <b>1,000<\/b>／1,000/);
    assert.match(app.chipsHtml(snap('empty')), /<span class="chip">未連線<\/span>/);
    const partial = snap();
    partial.budget.total_partial = true;
    assert.match(app.chipsHtml(partial), /至少 341/);
});

test('橫幅：正式環境要先確認（磚紅、有按鈕）、帳務查詢與委託到上限的提醒；平常沒有', () => {
    assert.equal(app.bannerHtml(snap(), {}), '');
    const prod = app.bannerHtml(snap('prod'), {});
    assert.match(prod, /<div class="bline bad">/);
    assert.match(prod, /data-act="confirm_prod"/);
    const lim = app.bannerHtml(snap('limits'), {});
    assert.match(lim, /帳務查詢到上限了/);
    assert.match(lim, /今天的委託到上限了（1,000 筆）/);
    assert.match(app.bannerHtml(null, { down: '連不上' }), /跟程式斷線：連不上/);
    assert.match(app.bannerHtml(null, { noToken: true }), /找不到權杖/);
});

test('提醒列：每一條的按鈕帶提醒編號與動作', () => {
    const s = snap();
    const h = app.alertsHtml(s.alerts);
    assert.match(h, /data-act="alert" data-alert="a1" data-action="mine">是我自己下的，從網格扣掉 1<\/button>/);
    assert.match(h, /data-act="alert" data-alert="a1" data-action="ignore">跟網格無關，繼續<\/button>/);
    assert.match(h, /data-alert="a2" data-action="ok">知道了/);
    assert.match(h, /<div class="alert warn" role="status">/);
    assert.match(h, /<span class="tag">LG0002<\/span>/);
    assert.equal(app.alertsHtml([]), '');
});

test('網格卡片：商品、方向、範圍、部位、下一筆買賣、今日已實現、狀態、開始或停止（期貨做空執行中、股票做多暫停）', () => {
    const s = snap();
    const a = app.cardHtml(gridOf(s, '0001'));
    for (const x of ['臺股期貨 近月（TXFL6）', '<span class="dir short">做空</span>', '<span class="pill live">執行中</span>', '22400～24400・10 格・每格 1 口',
        '5／10 口', '<span class="buy">買 23200</span>', '<span class="sell">賣 23600</span>', '<span class="up">+40,000</span>',
        'data-act="stop_grid" data-id="0001">停止</button>', 'data-act="open" data-id="0001"', 'st-running']) assert.ok(a.includes(x), x);
    const b = app.cardHtml(gridOf(s, '0002'));
    for (const x of ['台積電長抱', '<span class="dir long">做多</span>', '<span class="pill warn">暫停</span>', '保留 2 張', '<span class="down">-1,500</span>',
        'data-act="resume_grid" data-id="0002">繼續</button>', '暫停：帳戶裡出現不是本模組送的成交']) assert.ok(b.includes(x), x);
    const home = app.homeHtml(s, ['短的聲明', '短的警語']);
    assert.equal((home.match(/class="card grid-card/g) || []).length, 2);
    assert.match(home, /class="alerts"/);
    assert.match(home, /<footer class="foot"><p>套利程式不要跟網格用同一個帳戶；別的自動下單程式也不要做同一檔[^<]*<\/p><p>短的聲明<\/p><p>短的警語<\/p><\/footer>/);
    assert.match(app.homeHtml(s), /<footer class="foot"><p>[^<]*<\/p><\/footer>/);
    assert.match(app.homeHtml(snap('empty')), /還沒有網格/);
});

// ── 明細 ──────────────────────────────────────────────────────────────────

test('明細：格價表（價格、該有、掛買、掛賣、今日成交，標出現價那一格）、委託、成交、提醒', () => {
    const s = snap();
    const g = gridOf(s, '0001');
    const h = app.detailHtml(g, s, { tab: 'levels' });
    assert.match(h, /<th class="l">價格<\/th><th>該有<\/th><th>掛買<\/th><th>掛賣<\/th><th>今日成交<\/th>/);
    assert.match(h, /<tr class="cur"><td class="l">23400<span class="here">現價<\/span><\/td><td>5<\/td>/);
    assert.match(h, /<td class="l">23200<\/td><td>4<\/td><td class="buy">1<\/td><td class="sell"><\/td>/);
    assert.match(h, /<td class="l">23600<\/td><td>6<\/td><td class="buy"><\/td><td class="sell">1<\/td><td>1<\/td>/);
    const rows = h.match(/<tr( class="cur")?><td class="l">/g) || [];
    assert.equal(rows.length, 11);
    const tb = h.slice(h.indexOf('<tbody>'));
    assert.ok(tb.indexOf('24400') < tb.indexOf('22400'));                                 // 高的在上面
    for (const x of ['委託 10', '成交 2', '提醒 0', '委買 23411・委賣 23413', '該有 5', '均價 23440', '到期：12/16（三）結算']) assert.ok(h.includes(x), x);
    const orders = app.detailHtml(g, s, { tab: 'orders' });
    assert.equal((orders.match(/<td class="l">格子單<\/td><td class="l">掛著<\/td>/g) || []).length, 10);
    const fills = app.detailHtml(g, s, { tab: 'fills' });
    assert.match(fills, /<td class="l">10:02:10<\/td><td class="l buy">買<\/td><td>23400<\/td>/);
    const paused = gridOf(s, '0002');
    const al = app.detailHtml(paused, s, { tab: 'alerts' });
    assert.match(al, /data-alert="a1"/);
    assert.doesNotMatch(al, /data-alert="a2"/);                                           // 沒有網格的提醒在首頁
    assert.match(app.detailHtml(paused, s, { tab: 'levels' }), /停損：跌到 950 就出場（保留的 2 張留著）/);
});

test('明細的按鈕：主要動作在頂列（執行中＝停止、暫停＝繼續、停著＝開始），危險的收在「更多」', () => {
    const s = snap();
    const run = gridOf(s, '0001');
    assert.deepEqual(app.mainAction(run), { label: '停止', act: 'stop_grid', id: '0001' });
    const pause = gridOf(s, '0002');
    assert.deepEqual(app.mainAction(pause), { label: '繼續', act: 'resume_grid', id: '0002' });
    assert.equal(app.mainAction(Object.assign(clone(run), { status: 'stopped', actions: ['start_grid'] })).label, '開始');
    assert.equal(app.mainAction(Object.assign(clone(run), { actions: [] })), null);
    const closed = app.detailActs(run, { more: false });
    assert.match(closed, /data-act="edit" data-id="0001">編輯/);
    assert.match(closed, /data-act="more" aria-expanded="false">更多 ▾/);
    for (const a of ['exit_grid', 'reset_grid', 'calibrate', 'delete_grid', 'stop_grid']) assert.doesNotMatch(closed, new RegExp(`data-act="${a}"`), a);
    const open = app.detailActs(run, { more: true });
    assert.match(open, /class="mi danger" data-act="exit_grid" data-id="0001"><span>出清網格部位/);
    assert.match(open, /class="mi danger" data-act="calibrate"/);
    assert.match(open, /data-act="read_positions" data-id="0001" data-kind="future"/);
    assert.doesNotMatch(open, /delete_grid|reset_grid/);                                 // 主機沒給的不畫
    const p = app.detailActs(pause, { more: true });
    assert.match(p, /data-act="stop_grid" data-id="0002">停止/);                         // 暫停時另外可以停止
    assert.match(p, /data-kind="stock"/);
    const stopped = Object.assign(clone(run), { status: 'stopped', actions: ['start_grid', 'reset_grid', 'delete_grid', 'save_grid'] });
    const st = app.detailActs(stopped, { more: true });
    assert.match(st, /data-act="reset_grid"/);
    assert.match(st, /class="mi danger" data-act="delete_grid"/);
    assert.equal(app.pickCodeOf(run), 'TXFL6');
    assert.equal(app.pickCodeOf(pause), '2330');
    assert.equal(app.pickCodeOf({ spec: { kind: 'future', code: 'MXF', month: 'R2' } }), 'MXFR2');
    assert.deepEqual(app.pickMessage(' txfl6 '), { type: 'gridlite:pick', code: 'TXFL6' });
});

test('模組設定：四個上限、今天的帳務查詢與委託、手動查詢（每按一次算一次）、匯出紀錄、聲明', () => {
    const s = snap();
    const h = app.settingsHtml(s.settings, s, ['聲明一', '警語二']);
    for (const k of ['order_cap', 'acct_cap', 'acct_total_stop', 'subs_total_cap']) assert.match(h, new RegExp(`data-sk="${k}"[^>]*value="\\d+"`), k);
    for (const x of ['本模組一天最多送幾筆委託', '本模組一天最多幾次帳務查詢', '整台到幾次就停自動查詢', '整台行情訂閱到幾檔就不再加', '一天不能超過 3000 次',
        '今天帳務查詢：本模組 12、整台 341／3000', '18／1,000 筆', '證券 98***02・期貨 91***98', '本模組 2、整台 37／185',
        'data-act="query_margin"', 'data-act="read_positions" data-kind="stock"', 'data-act="read_positions" data-kind="future"',
        'data-act="export_log"', '每按一次算一次帳務查詢', '聲明一', '警語二', '別的自動下單程式']) assert.ok(h.includes(x), x);
    assert.match(app.settingsInfoHtml(snap('limits')), /整台讀不到/);
});

test('確認框的內容：標題、逐行、正式環境用磚紅邊與不同的按鈕字', () => {
    const need = FX.need_start.need_confirm;
    const v = app.confirmView(need, 'sim');
    assert.equal(v.title, need.title);
    assert.deepEqual(v.lines, need.lines);
    assert.equal(v.prod, false);
    assert.equal(v.yes, '確定');
    const p = app.confirmView(need, 'prod');
    assert.equal(p.prod, true);
    assert.equal(p.yes, '確定（正式環境）');
    assert.equal(app.confirmView(null, 'sim').title, '要繼續嗎？');
});

// ── 瀏覽器裡才跑的部分（給一個很小的假 document、假的 fetch 與計時器；跑完放回原本的） ───────────────

class El {
    constructor(tag, id) {
        this.tagName = String(tag || 'div').toUpperCase();
        this.id = id || '';
        this.dataset = {};
        this._cls = new Set();
        this.attrs = {};
        this.children = [];
        this.parentNode = null;
        this.innerHTML = '';
        this.textContent = '';
        this.value = '';
        this.hidden = false;
        this.open = false;
        this.disabled = false;
        this.checked = false;
        this.type = '';
        this.onclick = null;
        this.onclose = null;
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
    appendChild(c) { this.children.push(c); c.parentNode = this; return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; }
    showModal() { if (this.open) throw new Error('對話框已經開著'); this.open = true; }
    close() { this.open = false; }
    addEventListener() {}
    focus() {}
}
function deferred() {
    let resolve;
    const promise = new Promise((r) => { resolve = r; });
    return { promise, resolve };
}
/** 假的 document、fetch（replies：方法 → 回覆；陣列＝依序回（回覆本身是清單的用函式包起來）、函式＝每次叫（可以回 Promise））、
 *  計時器（runTimers 才跑）。陣列先複製一份：不會動到共用的假資料 */
async function withDom(given, fn) {
    const replies = {};
    for (const [k, v] of Object.entries(given)) replies[k] = Array.isArray(v) ? v.slice() : v;
    const keys = ['document', 'fetch', 'setTimeout', 'clearTimeout'];
    const saved = keys.map((k) => [k, Object.prototype.hasOwnProperty.call(globalThis, k), globalThis[k]]);
    const els = new Map();
    const doc = {
        getElementById: (id) => {
            if (!els.has(id)) els.set(id, new El('div', id));
            return els.get(id);
        },
        createElement: (t) => new El(t), body: new El('body'), addEventListener() {}, readyState: 'complete',
    };
    const calls = [];
    const toasts = [];
    const box = doc.getElementById('toasts');
    const append = box.appendChild.bind(box);
    box.appendChild = (c) => { toasts.push(c); return append(c); };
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
        const reply = Array.isArray(q) ? (q.length ? q.shift() : { ok: true }) : typeof q === 'function' ? q(params) : q === undefined ? { ok: true } : q;
        return { status: 200, json: async () => { const v = await reply; return v === undefined ? { ok: true } : clone(v); } };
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
    const named = (n) => calls.filter((c) => c[0] === n).map((c) => c[1]);
    try {
        app._t.reset();
        await fn({ doc, calls, toasts, runTimers, named, $: doc.getElementById });
    } finally {
        app._t.reset();
        for (const [k, had, v] of saved) {
            if (had) globalThis[k] = v;
            else delete globalThis[k];
        }
    }
}

test('確認框流程：主機回 need_confirm → 跳確認框（標題、逐行）→ 按確定才帶 token 再送一次', async () => {
    await withDom({ start_grid: [FX.need_start, { ok: true }], state: snap() }, async ({ $, named, toasts }) => {
        app._t.setSnap(snap());
        const p = app._t.doAct('start_grid', { id: '0001' });
        await settle();
        const dlg = $('cfDlg');
        assert.equal(dlg.open, true);
        assert.equal($('cfTitle').textContent, FX.need_start.need_confirm.title);
        assert.match($('cfLines').innerHTML, /<li>開始後會先賣出 3 口（價格參照：委賣1）<\/li><li>約 3,195,000 元<\/li>/);
        assert.equal(dlg.classList.contains('prod'), false);
        assert.equal($('cfEnv').hidden, true);
        assert.deepEqual(named('start_grid'), [{ id: '0001' }]);                          // 還沒按確定：只問了一次
        $('cfYes').onclick();
        const r = await p;
        assert.equal(r.ok, true);
        assert.deepEqual(named('start_grid'), [{ id: '0001' }, { id: '0001', confirm: 'tok-start-0001' }]);
        assert.equal(dlg.open, false);
        assert.ok(toasts.some((t) => t.textContent === '開始了'));
    });
});

test('確認框流程：按取消就不再送；正式環境的確認框用磚紅邊', async () => {
    await withDom({ exit_grid: [FX.need_exit, { ok: true }] }, async ({ $, named }) => {
        app._t.setSnap(snap('prod'));
        const p = app._t.doAct('exit_grid', { id: '0002' });
        await settle();
        const dlg = $('cfDlg');
        assert.equal(dlg.open, true);
        assert.equal(dlg.classList.contains('prod'), true);
        assert.equal($('cfEnv').hidden, false);
        assert.equal($('cfYes').textContent, '確定（正式環境）');
        $('cfNo').onclick();
        const r = await p;
        assert.equal(r.cancelled, true);
        assert.deepEqual(named('exit_grid'), [{ id: '0002' }]);
        assert.equal(dlg.open, false);
    });
});

test('確認框流程：對話框按 Esc 關掉＝取消；刪除先問、確認連正式環境用磚紅邊', async () => {
    await withDom({ reset_grid: [FX.need_exit], delete_grid: { ok: true }, confirm_prod: { ok: true } }, async ({ $, named }) => {
        app._t.setSnap(snap());
        const p = app._t.doAct('reset_grid', { id: '0002' });
        await settle();
        $('cfDlg').onclose();
        assert.equal((await p).cancelled, true);
        assert.equal(named('reset_grid').length, 1);
        const del = app._t.doAct('delete_grid', { id: '0002' });
        await settle();
        assert.equal($('cfTitle').textContent, '刪除 LG0002？');
        assert.deepEqual(named('delete_grid'), []);                                        // 先問，按確定才送
        $('cfYes').onclick();
        await del;
        assert.deepEqual(named('delete_grid'), [{ id: '0002' }]);
        const cp = app._t.doAct('confirm_prod', {});
        await settle();
        assert.equal($('cfDlg').classList.contains('prod'), true);
        $('cfYes').onclick();
        await cp;
        assert.deepEqual(named('confirm_prod'), [{}]);
    });
});

test('按了在等程式回覆：同一顆再按不會送第二次；回覆後恢復、可以再按（確認連正式環境被按兩次）', async () => {
    const d = deferred();
    await withDom({ start_grid: () => d.promise, state: snap() }, async ({ named, doc }) => {
        app._t.setSnap(snap());
        const p1 = app._t.doAct('start_grid', { id: '0001' });
        await settle();
        assert.deepEqual(app._t.busy(), ['start_grid:0001']);
        assert.equal(doc.body.classList.contains('busy'), true);
        assert.equal(await app._t.doAct('start_grid', { id: '0001' }), null);           // 還在等：不送第二次
        assert.equal(named('start_grid').length, 1);
        d.resolve({ ok: true });
        await p1;
        assert.deepEqual(app._t.busy(), []);
        assert.equal(doc.body.classList.contains('busy'), false);
        await app._t.doAct('start_grid', { id: '0001' });                                // 回覆了：可以再按
        assert.equal(named('start_grid').length, 2);
    });
});

test('確認連正式環境：按確定後橫幅馬上拿掉（不等下一次 state）', async () => {
    const s = snap('prod');
    assert.equal(s.need_prod_confirm, true);
    await withDom({ confirm_prod: { ok: true, msg: '確認了：正在連正式環境' }, state: () => new Promise(() => {}) }, async ({ $, toasts }) => {
        app._t.setSnap(s);
        app._t.paint(true);
        assert.match($('banner').innerHTML, /data-act="confirm_prod"/);
        const p = app._t.doAct('confirm_prod', {});
        await settle();
        $('cfYes').onclick();
        await p;
        assert.equal(app._t.snap().need_prod_confirm, false);
        assert.doesNotMatch($('banner').innerHTML, /data-act="confirm_prod"/);
        assert.ok(toasts.some((t) => t.textContent === '確認了：正在連正式環境'));
        app._t.setSnap(snap('prod'));                       // 程式的狀態還沒跟上（舊的快照）：不再放確認按鈕
        app._t.paint(true);
        assert.doesNotMatch($('banner').innerHTML, /data-act="confirm_prod"/);
        assert.match($('banner').innerHTML, /正在連正式環境/);
    });
});

test('校正部位：問數字（打錯的不送）、送 calibrate；提醒的按鈕送 alert_action', async () => {
    await withDom({ calibrate: { ok: true, msg: '網格部位改成 4' } }, async ({ $, named, toasts }) => {
        app._t.setSnap(snap());
        const p = app._t.doAct('calibrate', { id: '0002' });
        await settle();
        assert.equal($('askDlg').open, true);
        assert.match($('askText').textContent, /網格現在記 5 張/);
        $('askInput').value = '四';
        $('askYes').onclick();
        assert.equal($('askErr').textContent, '請填 0 以上的整數');
        assert.equal($('askDlg').open, true);
        $('askInput').value = '４';
        $('askYes').onclick();
        await p;
        assert.deepEqual(named('calibrate'), [{ id: '0002', q: 4 }]);
        assert.ok(toasts.some((t) => t.textContent === '網格部位改成 4'));
        await app._t.doAct('alert', { alert: 'a1', action: 'mine' });
        assert.deepEqual(named('alert_action'), [{ alert_id: 'a1', action: 'mine' }]);
    });
});

test('新增網格：搜尋商品 → 選期貨 → 讀月份 → 打字時延遲呼叫試算（連打只送一次、用最新的值）', async () => {
    let n = 0;
    await withDom({ search: () => FX.search.TX, months: () => FX.months.TXF, preview: () => { n += 1; return FX.preview.txf_new; } }, async ({ $, named, runTimers }) => {
        app._t.openForm(null);
        assert.equal(app._t.view().name, 'form');
        assert.match($('view').innerHTML, /id="pq"/);
        assert.equal($('btnMain').textContent, '存檔');
        assert.equal($('btnMain').disabled, true);                                         // 還沒選商品不能存
        assert.equal($('title').textContent, '新增網格');
        app._t.onInput({ type: 'input', target: { dataset: { k: '__q' }, value: 'TX', type: 'text', tagName: 'INPUT' } });
        await runTimers();
        assert.deepEqual(named('search'), [{ q: 'TX' }]);
        assert.match($('presults').innerHTML, /data-act="pickprod" data-i="0"><b>TXF<\/b>/);
        app._t.pickProduct(0);
        await runTimers();
        assert.deepEqual(named('months'), [{ root: 'TXF' }]);
        assert.match($('f-month').innerHTML, /2026\/12（12\/16 結算）/);
        assert.equal(n, 1);                                                               // 選了商品就先試算一次
        const first = named('preview')[0].spec;
        assert.deepEqual([first.kind, first.code, first.px_buy, first.px_sell, first.month], ['future', 'TXF', 'mkp', 'mkp', 'R1']);
        assert.equal($('btnMain').disabled, false);
        for (const [k, v] of [['upper', '24400'], ['lower', '22,400'], ['grids', '１０']]) app._t.onInput(typed(k, v));
        assert.equal(n, 1);                                                               // 還在打：先不送
        await runTimers();
        assert.equal(n, 2);
        const spec = named('preview')[1].spec;
        assert.deepEqual([spec.upper, spec.lower, spec.grids], ['24400', '22400', 10]);
        assert.match($('pv').innerHTML, /每格間距/);
    });
});

test('試算只用最新的回覆：先送的比較晚回來也不會蓋掉', async () => {
    const d1 = deferred();
    const d2 = deferred();
    const queue = [d1.promise, d2.promise];
    await withDom({ preview: () => queue.shift() }, async ({ $ }) => {
        app._t.openForm(clone(gridOf(snap(), '0001')));
        const a = app._t.runPreview();
        const b = app._t.runPreview();
        d2.resolve(Object.assign(clone(FX.preview.txf_short), { step: '111' }));
        await b;
        assert.match($('pv').innerHTML, /111 點/);
        d1.resolve(Object.assign(clone(FX.preview.txf_short), { step: '999' }));
        await a;
        assert.match($('pv').innerHTML, /111 點/);
        assert.doesNotMatch($('pv').innerHTML, /999/);
    });
});

test('表單的事件：點分段按鈕換方向（文字鏡像、重畫）、勾停損才出現停損價、取消勾選又整段不見', async () => {
    await withDom({ preview: FX.preview.txf_new }, async ({ $, named, runTimers }) => {
        app._t.openForm(null);
        app._t.form().results = clone(FX.search.TX);
        app._t.pickProduct(0);
        await runTimers();
        const seg = { dataset: { k: 'direction', v: 'short' }, disabled: false, closest: (sel) => (sel === '.segb' ? seg : null) };
        app._t.onClick({ target: seg });
        assert.equal(app._t.form().d.direction, 'short');
        assert.equal(app._t.form().d.stop_keep, 'all');
        assert.match($('view').innerHTML, /漲破就出場/);
        assert.doesNotMatch($('view').innerHTML, /停損/);
        const box = { dataset: { k: 'stop_on' }, type: 'checkbox', checked: true, tagName: 'INPUT' };
        app._t.onInput({ type: 'input', target: box });                                   // 勾選框的 input 不處理（等 change）
        assert.equal(app._t.form().d.stop_on, false);
        app._t.onInput({ type: 'change', target: box });
        assert.equal(app._t.form().d.stop_on, true);
        assert.match($('view').innerHTML, /停損價/);
        assert.match($('view').innerHTML, /要等於或高於上界/);
        box.checked = false;
        app._t.onInput({ type: 'change', target: box });
        assert.doesNotMatch($('view').innerHTML, /停損/);
        await runTimers();
        assert.equal(named('preview').at(-1).spec.direction, 'short');
        app._t.onInput(typed('upper', '24400'));
        app._t.onInput({ type: 'change', target: { dataset: { k: 'upper' }, value: '1', type: 'text', tagName: 'INPUT' } });
        assert.equal(app._t.form().d.upper, '24400');                                     // 打字的欄位：change 不再處理一次
        const sel = { dataset: { k: 'px_buy' }, value: 'bid2', type: 'select-one', tagName: 'SELECT' };
        app._t.onInput({ type: 'change', target: sel });
        assert.equal(app._t.form().d.px_buy, 'bid2');
        app._t.doAct('adv', {});
        assert.equal(app._t.form().adv, true);
        assert.match($('view').innerHTML, /<option value="bid2" selected>委買2<\/option>/);
    });
});

test('存檔：主機說哪裡錯就列出來（表單留著）；存好了換到那個網格的明細', async () => {
    const saved = snap();
    saved.grids.push(Object.assign(clone(gridOf(saved, '0001')), { id: '0003', status: 'stopped', actions: ['start_grid', 'save_grid'] }));
    await withDom({
        save_grid: [{ ok: false, id: null, errors: ['間距小於最小跳動單位（在 22401 附近），請減少格數或拉大上下限'] }, { ok: true, id: '0003', errors: [] }],
        state: saved, preview: FX.preview.txf_new,
    }, async ({ $, named, toasts, runTimers }) => {
        app._t.openForm(null);
        app._t.form().results = clone(FX.search.TX);
        app._t.pickProduct(0);
        for (const [k, v] of [['upper', '24400'], ['lower', '22400']]) app._t.onInput(typed(k, v));
        await runTimers();
        await app._t.saveForm();
        assert.equal(app._t.view().name, 'form');
        assert.equal($('ferr').hidden, false);
        assert.match($('ferr').innerHTML, /間距小於最小跳動單位/);
        assert.ok(toasts.some((t) => /沒有存起來/.test(t.textContent) && t.className.includes('bad')));
        const sent = named('save_grid')[0].spec;
        assert.deepEqual([sent.kind, sent.code, sent.upper, sent.lower, sent.grids], ['future', 'TXF', '24400', '22400', 10]);
        await app._t.saveForm();
        assert.deepEqual(app._t.view(), { name: 'detail', id: '0003', tab: 'levels', more: false });
        assert.equal(app._t.form(), null);
        assert.equal($('btnMain').textContent, '開始');
    });
});

test('編輯在跑的網格：結構欄位鎖住、試算帶網格編號；不存就離開要先問', async () => {
    await withDom({ preview: FX.preview.txf_short, months: () => FX.months.TXF }, async ({ $, named, runTimers }) => {
        app._t.setSnap(snap());
        app._t.doAct('edit', { id: '0001' });
        await runTimers();
        assert.equal($('title').textContent, '編輯 LG0001');
        assert.match($('view').innerHTML, /data-k="upper" value="24400" inputmode="decimal" disabled/);
        assert.match($('view').innerHTML, /要先按「停止」才能改/);
        assert.equal(named('preview')[0].spec.id, '0001');
        app._t.onInput(typed('upper', '25000'));
        assert.equal(app._t.form().d.upper, '24400');                                     // 鎖住的改不動
        app._t.onInput(typed('px_ticks', '2'));
        const back = app._t.doAct('back', {});
        await settle();
        assert.equal($('cfDlg').open, true);                                              // 改過了：先問
        $('cfNo').onclick();
        await back;
        assert.equal(app._t.view().name, 'form');
        const back2 = app._t.doAct('back', {});
        await settle();
        $('cfYes').onclick();
        await back2;
        assert.deepEqual(app._t.view(), { name: 'detail', id: '0001', tab: 'levels', more: false });
    });
});

test('首頁、明細的畫面跟著狀態：首頁卡片、明細頂列的主要動作、網格不見了回首頁', async () => {
    await withDom({ state: snap() }, async ({ $ }) => {
        await app._t.refresh();
        assert.match($('view').innerHTML, /class="card grid-card st-running"/);
        assert.equal($('btnMain').textContent, '＋ 新增網格');
        assert.equal($('btnBack').hidden, true);
        assert.match($('chips').innerHTML, /帳務查詢/);
        assert.equal($('banner').hidden, true);
        app._t.doAct('open', { id: '0002' });
        assert.equal($('title').textContent, '台積電長抱');
        assert.equal($('btnMain').textContent, '繼續');
        assert.equal($('btnMain').dataset.act, 'resume_grid');
        assert.equal($('btnBack').hidden, false);
        app._t.doAct('more', {});
        assert.match($('view').innerHTML, /出清網格部位/);
        app._t.doAct('tab', { tab: 'orders' });
        assert.match($('view').innerHTML, /現在沒有掛著的委託/);
        const gone = snap();
        gone.grids = gone.grids.filter((g) => g.id !== '0002');
        app._t.setSnap(gone);
        app._t.paint(true);
        assert.equal(app._t.view().name, 'home');
    });
});

test('程式核心沒在跑、正式環境要確認：橫幅寫原因；跟程式斷線三次才寫斷線', async () => {
    await withDom({ state: [{ ok: false, error: '程式核心還沒裝好或載入失敗（ModuleNotFoundError：x）' }, snap('prod'),
        { ok: false, offline: true, error: '連不上' }, { ok: false, offline: true, error: '連不上' }, { ok: false, offline: true, error: '連不上' }] },
    async ({ $ }) => {
        await app._t.refresh();
        assert.equal($('banner').hidden, false);
        assert.match($('banner').innerHTML, /程式核心還沒裝好/);
        await app._t.refresh();
        assert.match($('banner').innerHTML, /data-act="confirm_prod"/);
        assert.doesNotMatch($('banner').innerHTML, /程式核心/);
        await app._t.refresh();
        await app._t.refresh();
        assert.doesNotMatch($('banner').innerHTML, /斷線/);
        await app._t.refresh();
        assert.match($('banner').innerHTML, /跟程式斷線：連不上/);
    });
});

test('模組設定：讀主機的設定、改了存檔送整數；查保證金、匯出紀錄的結果寫在下面', async () => {
    await withDom({ get_settings: FX.settings, set_settings: (p) => ({ ok: true, settings: p.settings }),
        query_margin: { ok: true, lines: ['權益數 約 1,520,000 元', '可用保證金 約 1,234,000 元'] },
        export_log: { ok: true, path: 'C:\\x\\紀錄.zip' } }, async ({ $, named }) => {
        app._t.setSnap(snap());
        await app._t.doAct('settings', {});
        assert.equal(app._t.view().name, 'settings');
        assert.equal($('title').textContent, '模組設定');
        assert.equal($('btnMain').textContent, '存檔');
        assert.match($('view').innerHTML, /data-sk="order_cap"[^>]*value="1000"/);
        app._t.onInput({ type: 'input', target: { dataset: { sk: 'order_cap' }, value: '８００' } });
        await app._t.doAct('savesettings', {});
        assert.deepEqual(named('set_settings'), [{ settings: { order_cap: 800, acct_cap: 300, acct_total_stop: 2000, subs_total_cap: 185 } }]);
        await app._t.doAct('query_margin', {});
        assert.equal($('setOut').textContent, '權益數 約 1,520,000 元\n可用保證金 約 1,234,000 元');
        await app._t.doAct('export_log', {});
        assert.match($('logOut').textContent, /紀錄\.zip/);
        await app._t.doAct('read_positions', { kind: 'future' });
        assert.deepEqual(named('read_positions'), [{ kind: 'future' }]);
    });
});

// ── 靜態檢查：顏色、元素 id、別的模組的名字 ──────────────────────

test('app.css 只用 web-theme 的變數（寫死的顏色只在最前面的 :root 備用值）', () => {
    const css = read(path.join(MOD, 'ui', 'app.css')).replace(/\/\*[\s\S]*?\*\//g, '');
    const i = css.indexOf(':root {');
    const j = css.indexOf('}', i);
    assert.ok(i >= 0 && j > i);
    const rest = css.slice(0, i) + css.slice(j + 1);
    assert.deepEqual(rest.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*\d|hsla?\(/g) || [], []);
    const theme = read(path.join(MOD, 'ui', 'web-theme.js'));
    for (const v of [...css.slice(i, j).matchAll(/(--[\w-]+):/g)].map((m) => m[1])) {
        if (['--r', '--r-s', '--pad', '--w', '--font'].includes(v)) continue;
        assert.ok(theme.includes(`'${v}'`), `web-theme.js 要設 ${v}`);
    }
});

test('app.js 用到的元素 id 在 index.html 或畫面的樣板裡都有', () => {
    const js = read(path.join(MOD, 'ui', 'app.js'));
    const html = read(path.join(MOD, 'ui', 'index.html'));
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g), ...js.matchAll(/\bid="([^"$]+)"/g)].map((m) => m[1]));
    for (const f of app.FIELDS) ids.add('f-' + f.k);
    const used = new Set([...js.matchAll(/\$\('([A-Za-z][\w-]*)'\)/g)].map((m) => m[1]));
    assert.deepEqual([...used].filter((x) => !ids.has(x)), []);
    assert.match(html, /<link rel="stylesheet" href="app\.css">/);
    assert.match(html, /<script src="app\.js"><\/script>/);
});

test('狀態的文字涵蓋規格的每一種狀態、委託用途與狀態', () => {
    for (const k of ['draft', 'running', 'paused', 'stopped', 'stopped_loss', 'expired', 'stuck']) assert.ok(app.STATUS[k], k);
    for (const k of ['grid', 'initial', 'stop', 'exit', 'roll_out', 'roll_in']) assert.ok(app.ROLE[k], k);
    for (const k of ['sending', 'working', 'cancelling', 'done', 'failed', 'unknown']) assert.ok(app.ORDER_STATE[k], k);
});

// 別的模組的名字（打包工具 NAMES 的全部，加上程式代號）、開發過程的說法；「簡易蛛網」可以、「處置股」是一般用語（同打包工具）
const OTHER_NAMES = ['蛛網', '條件當沖', '均價當沖', '拋單', '期現', '大小台', 'index-arb', '月營收', '處置', '策略集', '看A下B', 'watch-trade', 'API 用量',
    'api-limits', 'api-usage', '我的筆記', 'my-notes', '自創商品', 'synth-k', 'cond-tpl', 'vwap', 'condtpl', 'spidergrid', 'throworder', 'indexarb'];
const DEV_WORDS = ['custom 分支', '審查', '拍板', '指正', '使用者 20', '使用者 1', '使用者：', '同日', '自訂說明'];
const DATE_IN_COMMENT = /(?:(?:^|\s)\/\/|^\s*\*|^\s*#|\{\/\*).*20\d\d-\d\d-\d\d/;
const webFile = (f) => path.join(WEB, f);

function wordProblems(file) {
    const out = [];
    const isTest = /\.test\.(ts|mjs|tsx)$/.test(file);
    read(file).replace(/\r\n/g, '\n').split('\n').forEach((line, n) => {
        const seen = line.replaceAll('簡易蛛網', '').replace(/處置股(?!預測)/g, '');
        for (const w of OTHER_NAMES.concat(DEV_WORDS)) if (seen.includes(w)) out.push(`${path.relative(WEB, file)}:${n + 1}「${w}」`);
        if (/客戶(?!端)/.test(line)) out.push(`${path.relative(WEB, file)}:${n + 1}「客戶」`);
        if (!isTest && DATE_IN_COMMENT.test(line)) out.push(`${path.relative(WEB, file)}:${n + 1} 註解裡有日期`);
    });
    return out;
}

test('畫面、主機與外殼的檔不出現別的模組的名字、開發過程的說法、註解裡的日期（打包工具會擋）', () => {
    const files = ['ui/index.html', 'ui/app.js', 'ui/app.css', 'ui/web-theme.js', 'webhost.py', 'webtheme.py'].map((f) => path.join(MOD, f)).concat(
        ['src/components/grid-lite.tsx', 'src/components/grid-lite.css.ts', 'src/components/grid-lite.test.ts', 'contrib/grid-lite/USER_GUIDE.md'].map(webFile));
    const probs = [];
    for (const f of files) {
        assert.ok(existsSync(f), f);
        probs.push(...wordProblems(f));
    }
    assert.deepEqual(probs, []);
    assert.deepEqual(wordProblems(path.join(MOD, 'tests', 'fake_engine.py')), []);         // 假資料的文字也會出現在畫面上
});
