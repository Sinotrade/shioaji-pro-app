/* 簡易蛛網的畫面（主機 webhost.py 送的 ui/index.html 用這支）。
   - 呼叫主機：POST api/<方法>，本文是 JSON 物件（參數），標頭 X-GL-Token；權杖由主機寫在頁面裡（window.GL_WEB.token）。
   - 每秒問一次 state（引擎的快照）；只重畫有變的區塊，按著的地方不重畫。
   - 四頁：首頁（網格卡片）、網格表單（新增／編輯＋試算）、網格明細、模組設定。一頁一件事，主要動作是頂列右邊那一顆。
   - 表單的欄位什麼時候出現都在 FIELDS 的 show（fieldsOf）：主畫面一屏看完，其他收在「進階」（預設收起）。
     停損開關關掉時，停損的欄位與說明一個字都不出現。
   - 會送單、會改帳本的動作：主機回 need_confirm 就跳確認框，按「確定」才帶 token 再送一次。
   - 顏色只用 web-theme 的變數（app.css）。
   這支在瀏覽器是一般的 <script>；給 module 的時候（測試）把函式交出來、不自己開始。 */
(function (factory) {
    var app = factory();
    if (typeof module === 'object' && module && module.exports) module.exports = app;
    else if (typeof window !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { app.boot(window); });
        else app.boot(window);
    }
})(function () {
    'use strict';

    // ── 文字 ───────────────────────────────────────────────────────────────
    const ENV_NAME = { sim: '模擬環境', prod: '正式環境' };
    const STATUS = { draft: '草稿', running: '執行中', paused: '暫停', stopped: '已停止', stopped_loss: '已停損', expired: '到期停止', stuck: '卡住了' };
    const STATUS_CLS = { running: 'live', paused: 'warn', stuck: 'warn', stopped_loss: 'bad' };
    const ROLE = { grid: '格子單', initial: '補部位', stop: '停損', exit: '出清', roll_out: '轉倉平倉', roll_in: '轉倉建倉' };
    const ORDER_STATE = { sending: '送出中', working: '掛著', cancelling: '刪單中', done: '完成', failed: '失敗', unknown: '結果不明' };
    const LEVEL_CLS = { info: 'info', warn: 'warn', error: 'bad' };
    const GROUPS = { pos: '部位與補單', px: '送單與追價', grid: '掛單', stop: '停損', exp: '換月', roll: '轉倉怎麼送', exr: '除權息' };
    const OK_TEXT = {
        start_grid: '開始了', stop_grid: '停止了：掛著的單會刪掉，部位留著', resume_grid: '繼續了', exit_grid: '出清的單送出了',
        reset_grid: '帳本歸 0 了', delete_grid: '刪掉了', calibrate: '改好了', confirm_prod: '確認了：會連正式環境', read_positions: '讀好了',
    };
    const NO_OTHER_PROGRAM = '套利程式不要跟網格用同一個帳戶；別的自動下單程式也不要做同一檔（部位會對不起來）。程式之間不會互相協調。';
    /** 表單上面的鎖住說明：在跑（要先停止）、還有部位（要先出清或重設）、轉倉中（到期設定要等轉完） */
    function lockNote(c) {
        return `網格在跑：商品、月份、方向、上下界、格數、每格數量、保留量、部位來源、帳上原有的算幾、什麼時候補、${fillLabel(c)}要先按「停止」才能改；其他存檔馬上生效。`;
    }
    const POS_NOTE = '還有部位：先出清或重設帳本，才能換商品、月份或方向';
    const ROLLING_NOTE = '轉倉中：到期與轉倉的設定要等轉完才能改';
    const PAUSE_GO = { g3: '接受差距並繼續' };
    const DEFAULT_LEGAL = ['本程式只是下單工具，不提供投資建議。請先用模擬環境測試；正式環境的每一筆委託都會真的成交，盈虧自負。',
        '網路或電腦異常、券商或交易所系統異常、斷線、停電，都可能讓委託延遲、沒送出或刪不掉，請隨時留意委託與部位。'];

    // ── 設定的鍵（DESIGN §3.1） ─────────────────────────────────────────────
    const NIGHT_ROOTS = ['TXF', 'MXF', 'TMF', 'EXF', 'FXF', 'CDF', 'QFF', 'CCF', 'NYF', 'SRF', 'RZF'];
    const MKP_ROOTS = ['TXF', 'MXF', 'TMF'];
    const ROLL_KEYS = ['roll_from', 'roll_days', 'roll_date', 'roll_time', 'roll_cond', 'roll_n', 'roll_check', 'roll_px_buy', 'roll_px_sell',
        'roll_px_ticks', 'roll_chase', 'roll_chase_secs', 'roll_chase_max', 'roll_lots', 'roll_gap_secs', 'roll_order', 'roll_deadline', 'roll_force_time'];
    const FUT_ONLY = ['month', 'expiry', 'day_only', 'shift_on_roll', 'remind_days'].concat(ROLL_KEYS);
    const STOCK_ONLY = ['exr_mode'];
    const LOCK_KEYS = ['code', 'month', 'direction', 'upper', 'lower', 'grids', 'lots', 'keep', 'source', 'source_qty', 'fill_when', 'fill_price'];
    const ROLLING_LOCK = ['expiry', 'remind_days'].concat(ROLL_KEYS);
    const INT_KEYS = ['grids', 'lots', 'keep', 'source_qty', 'px_ticks', 'chase_secs', 'chase_max', 'wait_alert_min', 'per_side', 'roll_days',
        'roll_px_ticks', 'roll_chase_secs', 'roll_chase_max', 'roll_lots', 'roll_gap_secs', 'remind_days'];
    const DEC_KEYS = ['upper', 'lower', 'stop_price', 'fill_price', 'roll_n'];
    const SPEC_KEYS = ['id', 'name', 'kind', 'code', 'month', 'direction', 'upper', 'lower', 'grids', 'lots', 'keep', 'stop_on', 'stop_price',
        'stop_keep', 'stop_how', 'expiry', 'day_only', 'source', 'source_qty', 'fill_when', 'fill_price', 'px_buy', 'px_sell', 'px_ticks', 'chase',
        'chase_secs', 'chase_max', 'wait_alert_min', 'per_side', 'shift_on_roll', 'exr_mode'].concat(ROLL_KEYS, ['remind_days']);
    const DEFAULTS = {
        name: '', kind: '', code: '', direction: 'long', month: 'R1', upper: '', lower: '', grids: 10, lots: 1, keep: 0,
        stop_on: false, stop_price: '', stop_keep: 'keep', stop_how: 'sure', expiry: 'settle', day_only: false,
        source: 'own', source_qty: '', fill_when: 'now', fill_price: '', px_buy: 'ask1', px_sell: 'bid1', px_ticks: 0,
        chase: 'chase', chase_secs: 5, chase_max: 5, wait_alert_min: 5, per_side: 5, shift_on_roll: 'none', exr_mode: 'auto',
        roll_from: 'days', roll_days: 2, roll_date: '', roll_time: '09:00', roll_cond: 'none', roll_n: '20', roll_check: 'once',
        roll_px_buy: 'ask1', roll_px_sell: 'bid1', roll_px_ticks: 0, roll_chase: 'chase', roll_chase_secs: 5, roll_chase_max: 5,
        roll_lots: 1, roll_gap_secs: 5, roll_order: 'close_first', roll_deadline: 'settle', roll_force_time: '13:20', remind_days: 1,
    };
    // 改了會讓別的欄位出現或消失（要重畫表單）的鍵
    const STRUCTURAL = ['direction', 'stop_on', 'stop_keep', 'expiry', 'source', 'fill_when', 'chase', 'roll_from', 'roll_cond', 'roll_chase', 'roll_deadline'];
    const SETTING_FIELDS = [
        { k: 'order_cap', label: '本模組一天最多送幾筆委託',
            hint: '刪單不算。到了就停止掛新的網格單、也不補部位，並提醒，隔天自動恢復；出場、轉倉的單照送（最多再多 50 筆或上限的 10%，取大的）' },
        { k: 'acct_cap', label: '本模組一天最多幾次帳務查詢', hint: '部位、保證金、委託狀態這類查詢' },
        { k: 'acct_total_stop', label: '整台到幾次就停自動查詢', hint: '網頁版加上所有模組，一天不能超過 3000 次' },
        { k: 'subs_total_cap', label: '整台行情訂閱到幾檔就不再加', hint: '已經有部位的照訂' },
    ];

    // ── 小工具（測試也用） ─────────────────────────────────────────────────
    function esc(s) {
        return String(s === null || s === undefined ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    }
    function isNum(v) {
        return typeof v === 'number' && Number.isFinite(v);
    }
    function num(v) {
        if (isNum(v)) return v;
        if (typeof v === 'string' && v.trim() !== '') {
            const n = Number(v.replace(/,/g, ''));
            return Number.isFinite(n) ? n : null;
        }
        return null;
    }
    /** 使用者打的數字：全形數字、全形小數點、千分位、空白都收（４８，０００ → 48000） */
    function normNum(s) {
        return String(s === null || s === undefined ? '' : s)
            .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
            .replace(/[．。]/g, '.').replace(/－/g, '-').replace(/[,，\s]/g, '');
    }
    /** 價格：照主機給的寫（字串保留原本的精度，去掉小數尾巴的 0），不加千分位 */
    function fmtPx(v) {
        if (v === null || v === undefined || v === '') return '';
        if (typeof v === 'string') {
            const s = v.trim();
            return /^-?\d+\.\d*$/.test(s) ? s.replace(/\.?0+$/, '') : s;
        }
        return isNum(v) ? String(Math.round(v * 10000) / 10000) : '';
    }
    function fmtInt(v) {
        const n = num(v);
        if (n === null) return '';
        const r = Math.round(Math.abs(n));
        return (n < 0 && r !== 0 ? '-' : '') + String(r).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    }
    function fmtSigned(v) {
        const n = num(v);
        if (n === null) return '';
        return (Math.round(n) > 0 ? '+' : '') + fmtInt(n);
    }
    function signCls(v) {
        const n = num(v);
        return n === null || Math.round(n) === 0 ? '' : n > 0 ? 'up' : 'down';
    }
    function clone(x) {
        return x === undefined ? undefined : JSON.parse(JSON.stringify(x));
    }
    function errText(r) {
        return r && (r.error || r.msg) ? String(r.error || r.msg) : '沒有成功（程式沒有說原因）';
    }
    function msgOf(e) {
        if (typeof e === 'string') return e;
        return e && typeof e === 'object' ? String(e.msg || e.text || e.message || e.error || '') : '';
    }
    /** 主機回的清單：陣列本身，或 {items:[…]}／{key:[…]}；都不是 → null */
    function listOf(r, key) {
        if (Array.isArray(r)) return r;
        if (r && key && Array.isArray(r[key])) return r[key];
        if (r && Array.isArray(r.items)) return r.items;
        return null;
    }
    /** 時間：ISO 字串取時分秒、數字（秒或毫秒）換成時分秒，其他照寫 */
    function shortTs(ts) {
        if (isNum(ts)) {
            const d = new Date(ts > 1e12 ? ts : ts * 1000);
            return [d.getHours(), d.getMinutes(), d.getSeconds()].map((x) => String(x).padStart(2, '0')).join(':');
        }
        const s = String(ts || '');
        const m = /T(\d\d:\d\d:\d\d)/.exec(s) || /^\d{4}-\d\d-\d\d (\d\d:\d\d:\d\d)/.exec(s);
        return m ? m[1] : s;
    }
    function sideText(side) {
        const s = String(side || '').toLowerCase();
        return s === 'buy' ? '買' : s === 'sell' ? '賣' : String(side || '');
    }
    function sideCls(side) {
        const s = String(side || '').toLowerCase();
        return s === 'buy' ? 'buy' : s === 'sell' ? 'sell' : '';
    }
    /** 點商品要送給外殼（網頁版的面板）的訊息：外殼確認是自己的 iframe、同一個網址來的，再換主畫面的商品 */
    function pickMessage(code) {
        return { type: 'gridlite:pick', code: String(code || '').trim().toUpperCase() };
    }
    /** 網格在主畫面要看的代號：股票＝代號；期貨＝實際持有的合約（沒有就用近月、次月的連續代號） */
    function pickCodeOf(g) {
        const sp = (g && g.spec) || {};
        const code = String(sp.code || '').toUpperCase();
        if (sp.kind !== 'future') return code;
        if (g.held_code) return String(g.held_code).toUpperCase();
        return code + (sp.month === 'R2' ? 'R2' : 'R1');
    }

    // ── 表單：欄位與顯示規則 ────────────────────────────────────────────────
    function stopKeepDefault(dir) {
        return dir === 'short' ? 'all' : 'keep';
    }
    function isRoll(d, c) {
        return c.fut && d.expiry === 'roll';
    }
    function rollWait(d, c) {
        return isRoll(d, c) && d.roll_chase === 'wait';
    }
    function fillLabel(c) {
        return c.short ? '漲到多少才補' : '跌到多少才補';
    }
    function pxOpts(fut) {
        const o = [];
        for (let i = 1; i <= 5; i++) o.push(['bid' + i, '委買' + i]);
        for (let i = 1; i <= 5; i++) o.push(['ask' + i, '委賣' + i]);
        o.push(['mkt', '市價']);
        if (fut) o.push(['mkp', '範圍市價']);
        o.push(['limit', '漲跌停']);
        return o;
    }
    function pxHint(d, c) {
        const uses = ['補部位', '出清'];
        if (c.fut) uses.push('換月補回');
        if (d.stop_on) uses.push('停損');
        return uses.join('、') + '用這個價格；格子單一律掛在格價' + (isRoll(d, c) ? '；轉倉在下面另外設' : '');
    }
    /** 表單用到的情況：商品種類、單位、有沒有夜盤、做空、鎖住的欄位、月份清單 */
    function ctxOf(d, meta) {
        const m = meta || {};
        const kind = d && (d.kind === 'stock' || d.kind === 'future') ? d.kind : '';
        const fut = kind === 'future';
        const root = fut ? String(d.code || '').toUpperCase() : '';
        const night = fut ? (typeof m.night === 'boolean' ? m.night : NIGHT_ROOTS.includes(root)) : false;
        return {
            kind, fut, stock: kind === 'stock', root, night, unit: fut ? '口' : '張', short: fut && d.direction === 'short',
            locked: new Set(m.locked || []), months: Array.isArray(m.months) ? m.months : [], label: m.label || '', pos: !!m.pos,
        };
    }
    // 欄位：k＝設定的鍵、sec＝main（主畫面）／adv（進階）、grp＝進階的分組、t＝種類、show(d, c)＝什麼時候出現（沒寫＝一直有）
    const FIELDS = [
        { k: 'month', sec: 'main', t: 'month', show: (d, c) => c.fut, label: () => '月份' },
        { k: 'direction', sec: 'main', t: 'seg', label: () => '方向',
            opts: (d, c) => (c.fut ? [['long', '做多'], ['short', '做空']] : [['long', '做多']]),
            hint: (d, c) => (c.stock ? '股票只做多（現股整張）' : d.direction === 'short' ? '漲上去分批賣出、跌回來分批買回' : '跌下去分批買進、漲回來分批賣出') },
        { k: 'upper', sec: 'main', t: 'dec', label: () => '上界' },
        { k: 'lower', sec: 'main', t: 'dec', label: () => '下界' },
        { k: 'grids', sec: 'main', t: 'int', label: () => '格數' },
        { k: 'lots', sec: 'main', t: 'int', label: (d, c) => '每格' + c.unit + '數' },
        { k: 'keep', sec: 'main', t: 'int', label: (d, c) => '保留' + c.unit + '數',
            hint: (d, c) => (c.short ? '一直留著，網格不買回' : '一直抱著，網格不賣') + (d.stop_on && d.stop_keep === 'all' ? '（停損時一起出）' : '') },
        { k: 'stop_on', sec: 'main', t: 'switch', label: (d, c) => (c.short ? '漲破就出場' : '跌破就出場') },
        { k: 'stop_price', sec: 'main', t: 'dec', show: (d) => !!d.stop_on, label: () => '停損價',
            hint: (d, c) => (c.short ? '漲到這個價（含）就出場；要等於或高於上界' : '跌到這個價（含）就出場；要等於或低於下界') },
        { k: 'expiry', sec: 'main', t: 'seg', show: (d, c) => c.fut, label: () => '到期',
            opts: () => [['settle', '結算換月'], ['roll', '自動轉倉'], ['remind', '只提醒']],
            hint: (d) => ({ settle: '照結算價結算，下一個時段在新月份補回', roll: '結算前自己換到下個月', remind: '結算前提醒；到期網格停止' })[d.expiry] || '' },
        { k: 'remind_days', sec: 'main', t: 'int', show: (d, c) => c.fut && d.expiry === 'remind', label: () => '結算前幾天提醒', hint: () => '交易日' },
        { k: 'roll_from', sec: 'main', t: 'seg', show: isRoll, label: () => '從哪天開始轉', opts: () => [['days', '結算日前幾天'], ['date', '指定日期']] },
        { k: 'roll_days', sec: 'main', t: 'int', show: (d, c) => isRoll(d, c) && d.roll_from !== 'date', label: () => '結算日前幾個交易日', hint: () => '0＝結算日當天' },
        { k: 'roll_date', sec: 'main', t: 'date', show: (d, c) => isRoll(d, c) && d.roll_from === 'date', label: () => '從哪一天', hint: () => '要早於結算日；只用一次' },
        { k: 'roll_time', sec: 'main', t: 'time', show: isRoll, label: () => '幾點起' },
        { k: 'roll_cond', sec: 'main', t: 'select', show: isRoll, label: () => '什麼時候轉',
            opts: () => [['none', '時間到就轉'], ['cost', '轉倉多付不超過 N 點'], ['diff', '遠月減近月不超過 N 點'], ['abs', '兩個月相差不超過 N 點']] },
        { k: 'roll_n', sec: 'main', t: 'dec', show: (d, c) => isRoll(d, c) && d.roll_cond !== 'none', label: () => 'N（點）' },
        { k: 'day_only', sec: 'main', t: 'switch', show: (d, c) => c.fut && c.night, label: () => '只做日盤', hint: () => '夜盤不掛單、不補單' },
        // 進階
        { k: 'source', sec: 'adv', grp: 'pos', t: 'seg', label: () => '部位從哪來', opts: () => [['own', '網格自己買'], ['account', '帳上原有的算進來']],
            hint: (d) => (d.source === 'account' ? '開始時帳上同方向的部位算進網格，多的不碰' : '帳上原有的不算、不碰') },
        { k: 'source_qty', sec: 'adv', grp: 'pos', t: 'int', show: (d) => d.source === 'account', label: (d, c) => '帳上原有的算幾' + c.unit, ph: '空白＝開始時帶入建議值' },
        { k: 'fill_when', sec: 'adv', grp: 'pos', t: 'seg', label: () => '什麼時候補', opts: (d, c) => [['now', '啟動就補'], ['price', fillLabel(c)]],
            hint: (d) => (d.fill_when === 'price' ? '開始就先在這個價掛限價單，價格到了才成交；部位來源選帳上原有的，要等價格到了才算帳上、才掛單'
                : '開始就用送單價格補到該有的量') },
        { k: 'fill_price', sec: 'adv', grp: 'pos', t: 'dec', show: (d) => d.fill_when === 'price', label: (d, c) => fillLabel(c) },
        { k: 'px_buy', sec: 'adv', grp: 'px', t: 'select', label: () => '送單價格：買進用', opts: (d, c) => pxOpts(c.fut), hint: pxHint },
        { k: 'px_sell', sec: 'adv', grp: 'px', t: 'select', label: () => '送單價格：賣出用', opts: (d, c) => pxOpts(c.fut) },
        { k: 'px_ticks', sec: 'adv', grp: 'px', t: 'int', label: () => '再讓幾檔', hint: () => '買往上、賣往下多讓幾檔' },
        { k: 'chase', sec: 'adv', grp: 'px', t: 'seg', label: () => '沒成交', opts: () => [['chase', '追價'], ['wait', '不追']],
            hint: (d) => (d.chase === 'wait' ? '掛著等，不刪單' : '過幾秒沒成交就刪掉，照新的五檔重掛') },
        { k: 'chase_secs', sec: 'adv', grp: 'px', t: 'int', show: (d) => d.chase !== 'wait', label: () => '每幾秒重掛' },
        { k: 'chase_max', sec: 'adv', grp: 'px', t: 'int', show: (d) => d.chase !== 'wait', label: () => '最多追幾次' },
        // 一般的「沒成交」選不追，或轉倉的「沒成交」選不追（轉倉共用這個分鐘數），都要能改（同 spec.visible_fields）
        { k: 'wait_alert_min', sec: 'adv', grp: 'px', t: 'int', show: (d, c) => d.chase === 'wait' || rollWait(d, c), label: () => '掛幾分鐘沒成交就提醒',
            hint: (d, c) => (!rollWait(d, c) ? '' : d.chase === 'wait' ? '不追的單（含轉倉）都用這個' : '轉倉選不追時用這個') },
        { k: 'per_side', sec: 'adv', grp: 'grid', t: 'int', label: () => '每邊預掛幾格', hint: () => '先掛離現價最近的幾格，成交後再往外補' },
        { k: 'stop_keep', sec: 'adv', grp: 'stop', t: 'seg', show: (d) => !!d.stop_on, label: (d, c) => '停損時保留的' + c.unit + '數',
            opts: () => [['keep', '留著'], ['all', '一起出']] },
        { k: 'stop_how', sec: 'adv', grp: 'stop', t: 'seg', show: (d) => !!d.stop_on, label: () => '停損怎麼送', opts: () => [['sure', '一定成交'], ['price', '照送單價格']],
            hint: (d, c) => (d.stop_how === 'price' ? '照上面的送單價格與追價' : c.stock ? '用跌停價掛單' : '用範圍市價；被退就改漲跌停價') },
        // 只提醒的到期就停、不會換月：沒有這一欄（同 spec.visible_fields）
        { k: 'shift_on_roll', sec: 'adv', grp: 'exp', t: 'seg', show: (d, c) => c.fut && (d.expiry === 'settle' || d.expiry === 'roll'), label: () => '換月後格價', opts: () => [['none', '不變'], ['spread', '照價差平移']],
            hint: (d) => (d.shift_on_roll === 'spread' ? '換月時上下界照兩個月的價差一起移' : '') },
        { k: 'roll_check', sec: 'adv', grp: 'roll', t: 'seg', show: (d, c) => isRoll(d, c) && d.roll_cond !== 'none', label: () => '條件到了',
            opts: () => [['once', '一口氣轉完'], ['each', '每一筆都重看']] },
        { k: 'roll_px_buy', sec: 'adv', grp: 'roll', t: 'select', show: isRoll, label: () => '轉倉買進用', opts: () => pxOpts(true) },
        { k: 'roll_px_sell', sec: 'adv', grp: 'roll', t: 'select', show: isRoll, label: () => '轉倉賣出用', opts: () => pxOpts(true) },
        { k: 'roll_px_ticks', sec: 'adv', grp: 'roll', t: 'int', show: isRoll, label: () => '轉倉再讓幾檔' },
        { k: 'roll_chase', sec: 'adv', grp: 'roll', t: 'seg', show: isRoll, label: () => '轉倉沒成交', opts: () => [['chase', '追價'], ['wait', '不追']] },
        { k: 'roll_chase_secs', sec: 'adv', grp: 'roll', t: 'int', show: (d, c) => isRoll(d, c) && d.roll_chase !== 'wait', label: () => '轉倉每幾秒重掛' },
        { k: 'roll_chase_max', sec: 'adv', grp: 'roll', t: 'int', show: (d, c) => isRoll(d, c) && d.roll_chase !== 'wait', label: () => '轉倉最多追幾次' },
        { k: 'roll_lots', sec: 'adv', grp: 'roll', t: 'int', show: isRoll, label: () => '每筆幾口' },
        { k: 'roll_gap_secs', sec: 'adv', grp: 'roll', t: 'int', show: isRoll, label: () => '一筆成交後隔幾秒送下一筆' },
        { k: 'roll_order', sec: 'adv', grp: 'roll', t: 'seg', show: isRoll, label: () => '順序', opts: () => [['close_first', '先平近月'], ['open_first', '先建遠月']] },
        { k: 'roll_deadline', sec: 'adv', grp: 'roll', t: 'select', show: isRoll, label: () => '結算日還沒轉完',
            opts: () => [['settle', '剩下的結算、換月補回'], ['force', '一定成交轉完'], ['stop', '停下來提醒']] },
        { k: 'roll_force_time', sec: 'adv', grp: 'roll', t: 'time', show: (d, c) => isRoll(d, c) && d.roll_deadline === 'force', label: () => '幾點起一定成交',
            hint: () => '要早於 13:30' },
        { k: 'exr_mode', sec: 'adv', grp: 'exr', t: 'seg', show: (d, c) => c.stock, label: () => '除權息', opts: () => [['auto', '自動往下移'], ['keep', '照原格價']],
            hint: (d) => (d.exr_mode === 'keep' ? '格價不動，只暫停並提醒' : '上下界自動往下移，確認一次才交易') },
    ];
    /** 現在看得到的欄位（照 FIELDS 的順序）；還沒選商品時一個都沒有 */
    function fieldsOf(d, c) {
        if (!c.kind) return [];
        return FIELDS.filter((f) => !f.show || f.show(d, c));
    }
    function monthOpts(d, c) {
        const o = [['R1', '近月'], ['R2', '次月']];
        for (const m of c.months) {
            const v = String((m && m.month) || '');
            if (!v) continue;
            const at = o.findIndex((x) => x[0] === v);
            if (at < 0) o.push([v, String(m.label || v)]);
            else if (m.label) o[at] = [v, String(m.label)];        // 近月、次月用主機給的標籤（例「微台 12月（近月）」）
        }
        const cur = String(d.month || '');
        if (cur && !o.some((x) => x[0] === cur)) o.push([cur, cur]);
        return o;
    }
    function fieldHtml(f, d, c) {
        const k = f.k;
        const v = d[k];
        const dis = c.locked.has(k) ? ' disabled' : '';
        const label = f.label(d, c);
        const hint = f.hint ? f.hint(d, c) : '';
        const wide = f.t === 'seg' || f.t === 'switch';
        const cls = 'fld' + (wide ? ' wide' : '');
        const hintHtml = hint ? `<p class="fhint">${esc(hint)}</p>` : '';
        const id = 'f-' + k;
        if (f.t === 'seg') {
            const opts = f.opts(d, c);
            const btns = opts.map(([val, txt]) => {
                const on = String(v) === val;
                return `<button type="button" class="segb${on ? ' on' : ''}" role="radio" aria-checked="${on}" data-k="${k}" data-v="${esc(val)}"${dis}>${esc(txt)}</button>`;
            }).join('');
            return `<div class="${cls}" data-f="${k}"><span class="lb">${esc(label)}</span><div class="seg" role="radiogroup" aria-label="${esc(label)}">${btns}</div>${hintHtml}</div>`;
        }
        if (f.t === 'switch') {
            return `<div class="${cls}" data-f="${k}"><label class="switch"><input type="checkbox" data-k="${k}"${v ? ' checked' : ''}${dis}>`
                + `<span class="track" aria-hidden="true"></span><span class="lb">${esc(label)}</span></label>${hintHtml}</div>`;
        }
        if (f.t === 'select' || f.t === 'month') {
            const opts = f.t === 'month' ? monthOpts(d, c) : f.opts(d, c);
            const o = opts.map(([val, txt]) => `<option value="${esc(val)}"${String(v) === val ? ' selected' : ''}>${esc(txt)}</option>`).join('');
            return `<div class="${cls}" data-f="${k}"><label class="lb" for="${id}">${esc(label)}</label><select class="in" id="${id}" data-k="${k}"${dis}>${o}</select>${hintHtml}</div>`;
        }
        const type = f.t === 'date' ? 'date' : f.t === 'time' ? 'time' : 'text';
        const mode = f.t === 'int' ? ' inputmode="numeric"' : f.t === 'dec' ? ' inputmode="decimal"' : '';
        const ph = f.ph ? ` placeholder="${esc(f.ph)}"` : '';
        const val = v === null || v === undefined ? '' : v;
        return `<div class="${cls}" data-f="${k}"><label class="lb" for="${id}">${esc(label)}</label>`
            + `<input class="in" id="${id}" type="${type}" data-k="${k}" value="${esc(val)}"${mode}${ph}${dis} autocomplete="off" spellcheck="false">${hintHtml}</div>`;
    }
    function resultsHtml(items) {
        return (items || []).map((it, i) => `<button type="button" class="ritem" data-act="pickprod" data-i="${i}"><b>${esc(it.code)}</b>`
            + `<span>${esc(it.name || '')}</span><span class="rk">${it.kind === 'future' ? '期貨' : '股票'}</span></button>`).join('');
    }
    function productHtml(d, c, u) {
        if (!c.kind) {
            return `<div class="fld"><label class="lb" for="pq">商品</label><input class="in" id="pq" data-k="__q" value="${esc(u.q || '')}"`
                + ` placeholder="股票打代號或名稱；期貨打 TXF、台指…" autocomplete="off" spellcheck="false"></div>`
                + `<div class="results" id="presults">${resultsHtml(u.results)}</div>`;
        }
        const label = c.label || d.code;
        const change = c.locked.has('code') ? '' : '<button type="button" class="btn sm ghost" data-act="reprod">換商品</button>';
        return `<div class="prod"><span class="pname">${esc(label)}</span><span class="pkind">${c.fut ? '期貨' : '股票'}</span>${change}</div>`
            + `<div class="fld"><label class="lb" for="f-name">名稱（可不填）</label><input class="in small" id="f-name" data-k="name" maxlength="20"`
            + ` value="${esc(d.name || '')}" placeholder="空白就用商品名" autocomplete="off"></div>`;
    }
    /** 網格表單（u：{errs, pv, adv, q, results}）。進階收起時，進階的欄位一個都不畫 */
    function formHtml(d, c, ui) {
        const u = ui || {};
        const errs = (u.errs || []).map(msgOf).filter(Boolean);
        let h = `<ul class="msgs bad" id="ferr"${errs.length ? '' : ' hidden'}>${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
        if (c.locked.has('upper')) h += `<p class="note">${esc(lockNote(c))}</p>`;
        if (c.pos && c.kind) h += `<p class="note">${esc(POS_NOTE)}</p>`;
        if (c.locked.has('expiry') && c.fut) h += `<p class="note">${esc(ROLLING_NOTE)}</p>`;
        h += productHtml(d, c, u);
        if (!c.kind) return h + '<p class="hint">先選商品：股票只做多；期貨可以做多、做空。</p>';
        const fs = fieldsOf(d, c);
        h += '<section class="fgrid">' + fs.filter((f) => f.sec === 'main').map((f) => fieldHtml(f, d, c)).join('') + '</section>';
        h += `<section class="card pv" id="pv">${previewHtml(u.pv, d, c)}</section>`;
        h += `<button type="button" class="disclose" data-act="adv" aria-expanded="${u.adv ? 'true' : 'false'}">${u.adv ? '▾' : '▸'} 進階</button>`;
        if (u.adv) {
            let grp = '';
            let body = '';
            for (const f of fs.filter((x) => x.sec === 'adv')) {
                if (f.grp !== grp) {
                    if (grp) body += '</section>';
                    grp = f.grp;
                    body += `<h3 class="gh">${esc(GROUPS[grp] || '')}</h3><section class="fgrid">`;
                }
                body += fieldHtml(f, d, c);
            }
            if (grp) body += '</section>';
            h += `<div class="adv">${body}</div>`;
        }
        return h + `<p class="foot">${esc(NO_OTHER_PROGRAM)}</p>`;
    }
    /** 試算（主機的 preview）：間距、現價在哪一格、現在該有、最多部位、一開始先買／賣幾、每格來回賺多少、最多部位的價值 */
    function previewHtml(r, d, c) {
        if (!r) return '<h3>試算</h3><p class="hint">填好上下界與格數，這裡會先算給你看。</p>';
        const errs = (Array.isArray(r.errors) ? r.errors : []).map(msgOf).filter(Boolean);
        const warns = (Array.isArray(r.warnings) ? r.warnings : []).map(msgOf).filter(Boolean);
        if (r.ok === false && !errs.length) errs.push(errText(r));
        let h = '<h3>試算</h3>';
        if (errs.length) h += `<ul class="msgs bad">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
        if (warns.length) h += `<ul class="msgs warn">${warns.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>`;
        if (r.ok === false) return h;
        const u = c.unit;
        const kv = [];
        const step = fmtPx(r.step);
        if (step) kv.push(kvHtml('每格間距', `${esc(step)} ${c.fut ? '點' : '元'}`, isNum(num(r.step_money)) ? `每${u}約 ${fmtInt(r.step_money)} 元` : ''));
        if (r.price !== undefined && r.price !== null) kv.push(kvHtml('現價', esc(fmtPx(r.price)), isNum(num(r.cell)) ? `在第 ${fmtInt(r.cell)} 格` : ''));
        if (r.target !== undefined) kv.push(kvHtml('現在該有', `${fmtInt(r.target)} ${u}`, isNum(num(r.q_max)) ? `最多 ${fmtInt(r.q_max)} ${u}` : ''));
        const need = num(r.need);
        const first = typeof r.first_text === 'string' ? r.first_text.trim() : '';
        if (first) kv.push(kvHtml('一開始', esc(first), ''));        // 主機寫好的（做多做空、到價沒到價：例「跌到 22500 才買進 7 口」）
        else if (need !== null) {
            const open = d.direction === 'short' ? '賣' : '買';
            const close = d.direction === 'short' ? '買' : '賣';
            kv.push(kvHtml('開始後會先', need === 0 ? '不用補' : `${need > 0 ? open : close} ${fmtInt(Math.abs(need))} ${u}`, ''));
        }
        if (isNum(num(r.per_grid_money))) kv.push(kvHtml('每格來回', `約 ${fmtInt(r.per_grid_money)} 元`, '未扣手續費與稅'));
        if (isNum(num(r.notional_max))) kv.push(kvHtml(c.stock ? '最多部位的價值' : '最多部位的合約價值', `約 ${fmtInt(r.notional_max)} 元`, ''));
        if (c.stock && isNum(num(r.money_max))) kv.push(kvHtml('最多要準備', `約 ${fmtInt(r.money_max)} 元`, ''));
        h += `<div class="kv">${kv.join('')}</div>`;
        const lv = (Array.isArray(r.levels) ? r.levels : []).slice().sort((a, b) => (num(b.price) || 0) - (num(a.price) || 0));
        if (lv.length) {
            const cur = num(r.cell);
            h += `<div class="lvls" aria-label="格價">${lv.map((x) => `<span class="lv${num(x.k) === cur ? ' cur' : ''}">${esc(fmtPx(x.price))}</span>`).join('')}</div>`;
        }
        return h;
    }
    /** 表單送給主機的設定：只送這種商品用得到的鍵；數字欄位轉好（打錯的原樣送，讓主機用白話說哪裡錯） */
    function toInt(v) {
        if (isNum(v)) return Number.isInteger(v) ? v : String(v);
        const s = normNum(v);
        if (s === '') return null;
        return /^-?\d+$/.test(s) ? parseInt(s, 10) : s;
    }
    function toDec(v) {
        if (isNum(v)) return String(v);
        const s = normNum(v);
        return s === '' ? null : s;
    }
    function specOut(d, c) {
        const out = {};
        for (const k of SPEC_KEYS) {
            if (!(k in d)) continue;
            if (!c.fut && FUT_ONLY.includes(k)) continue;
            if (!c.stock && STOCK_ONLY.includes(k)) continue;
            let v = d[k];
            if (INT_KEYS.includes(k)) v = toInt(v);
            else if (DEC_KEYS.includes(k)) v = toDec(v);
            out[k] = v;
        }
        if (out.id === null || out.id === undefined || out.id === '') delete out.id;
        if (c.stock) out.direction = 'long';
        if (c.fut && !c.night) out.day_only = true;
        out.stop_on = !!out.stop_on;
        if (!out.stop_on) out.stop_price = null;
        if (out.source !== 'account') out.source_qty = null;
        if (out.fill_when !== 'price') out.fill_price = null;
        if (c.fut && out.roll_from !== 'date') out.roll_date = '';
        return out;
    }
    /** 選了商品：種類、代號（期貨＝商品根）、送單價格的預設（TXF、MXF、TMF＝範圍市價，其他＝委賣1 買、委買1 賣） */
    function applyProduct(d, it) {
        const kind = it && it.kind === 'future' ? 'future' : 'stock';
        const code = String((kind === 'future' ? it.root || it.code : it && it.code) || '').trim().toUpperCase();
        const out = Object.assign({}, d, { kind, code });
        const mkp = kind === 'future' && MKP_ROOTS.includes(code);
        out.px_buy = mkp ? 'mkp' : 'ask1';
        out.px_sell = mkp ? 'mkp' : 'bid1';
        if (kind === 'stock') {
            if (out.direction !== 'long' && out.stop_keep === stopKeepDefault(out.direction)) out.stop_keep = stopKeepDefault('long');
            out.direction = 'long';
        }
        if (kind === 'future' && !out.month) out.month = 'R1';
        return out;
    }
    /** 改一個欄位：換方向時，停損保留的預設跟著換（做多留著、做空一起出；自己改過的不動） */
    function withField(d, k, v) {
        const out = Object.assign({}, d);
        if (k === 'direction' && v !== d.direction && d.stop_keep === stopKeepDefault(d.direction)) out.stop_keep = stopKeepDefault(v);
        out[k] = v;
        return out;
    }
    /** 網格帳本還有部位（快照的 q 不是 0）：換商品、月份、方向會讓帳本的部位對不到帳上，要先出清或重設帳本 */
    function hasPos(g) {
        const q = num(g && g.q);
        return q !== null && Math.round(q) !== 0;
    }
    function lockedKeys(g) {
        if (!g) return [];
        const out = [];
        if (g.status === 'running' || g.status === 'paused') out.push(...LOCK_KEYS);
        if (g.expiry && g.expiry.state === 'rolling') out.push(...ROLLING_LOCK);
        if (hasPos(g)) out.push(...['code', 'month', 'direction'].filter((k) => !out.includes(k)));
        return out;
    }

    // ── 首頁、明細、設定 ────────────────────────────────────────────────────
    function kvHtml(k, vHtml, sub) {
        return `<div class="kvi"><span class="k">${esc(k)}</span><span class="v">${vHtml}</span>${sub ? `<span class="s">${esc(sub)}</span>` : ''}</div>`;
    }
    function gridTitle(g) {
        const sp = (g && g.spec) || {};
        return String(sp.name || (g && g.label) || sp.code || '');
    }
    function unitOf(sp) {
        return sp && sp.kind === 'future' ? '口' : '張';
    }
    function dirBadge(sp) {
        const short = sp && sp.direction === 'short';
        return `<span class="dir ${short ? 'short' : 'long'}">${short ? '做空' : '做多'}</span>`;
    }
    function statusPill(g) {
        return `<span class="pill ${STATUS_CLS[g.status] || ''}">${esc(STATUS[g.status] || g.status || '')}</span>`;
    }
    function rangeText(g) {
        const sp = g.spec || {};
        const u = unitOf(sp);
        return `${fmtPx(sp.lower)}～${fmtPx(sp.upper)}・${fmtInt(sp.grids)} 格・每格 ${fmtInt(sp.lots)} ${u}` + (num(sp.keep) ? `・保留 ${fmtInt(sp.keep)} ${u}` : '');
    }
    function nextHtml(g) {
        const out = [];
        if (g.next_buy !== null && g.next_buy !== undefined && g.next_buy !== '') out.push(`<span class="buy">買 ${esc(fmtPx(g.next_buy))}</span>`);
        if (g.next_sell !== null && g.next_sell !== undefined && g.next_sell !== '') out.push(`<span class="sell">賣 ${esc(fmtPx(g.next_sell))}</span>`);
        return out.length ? out.join(' ') : '—';
    }
    function moneyHtml(v) {
        const n = num(v);
        return n === null ? '—' : `<span class="${signCls(n)}">${esc(fmtSigned(n))}</span>`;
    }
    /** 停損出場中、出清中：主機只給「停止」（按了＝不出了，剩下的部位留在帳上）。回 'stop'（停損出場中）、'exit'（出清中）或 '' */
    function exitingOf(g) {
        const a = new Set((g && g.actions) || []);
        if (!a.has('stop_grid')) return '';
        const s = (g && g.stop) || {};
        if (s.state === 'cancel' || s.state === 'exit') return 'stop';
        if (/^出清中/.test(String((g && g.status_text) || ''))) return 'exit';
        if (['save_grid', 'start_grid', 'resume_grid', 'exit_grid'].some((x) => a.has(x))) return '';
        return g.status === 'stopped_loss' ? 'stop' : 'exit';
    }
    /** 暫停時「繼續」的字：主機有給暫停的種類才寫清楚按下去等於什麼（帳上部位落差＝接受差距、除權息＝確認格價） */
    function resumeLabel(g) {
        const k = String((g && g.pause_kind) || '');
        if (k === 'exr') return ((g.spec || {}).exr_mode === 'keep') ? '照原格價繼續' : '照更正後格價繼續';
        return PAUSE_GO[k] || '繼續';
    }
    /** 網格的主要動作（頂列、卡片上的那一顆）：執行中＝停止、暫停＝繼續、停著＝開始；出場中不給（「停止」收在「更多」）；主機沒給就沒有 */
    function mainAction(g) {
        const a = new Set((g && g.actions) || []);
        if (exitingOf(g)) return null;
        if (a.has('stop_grid') && g.status === 'running') return { label: '停止', act: 'stop_grid', id: g.id };
        if (a.has('resume_grid')) return { label: resumeLabel(g), act: 'resume_grid', id: g.id };
        if (a.has('start_grid')) return { label: '開始', act: 'start_grid', id: g.id };
        if (a.has('stop_grid')) return { label: '停止', act: 'stop_grid', id: g.id };
        return null;
    }
    function chipsHtml(s) {
        if (!s) return '';
        const env = s.env === 'prod' ? '<span class="chip prod">正式</span>' : s.env === 'sim' ? '<span class="chip sim">模擬</span>' : '<span class="chip">未連線</span>';
        const conn = `<span class="chip${s.connected ? ' on' : ''}"><i class="dot"></i>${esc(s.conn_text || (s.connected ? '已連線' : '沒有連線'))}</span>`;
        const b = s.budget || {};
        const total = num(b.total);
        // 讀不到整台的次數時是上次讀到的數字：看得到的地方也要寫（不然以為是現在的）
        const n = total !== null ? (b.total_partial ? '至少 ' : '') + fmtInt(total) + (b.total_stale ? '（上次讀到）' : '') : `本模組 ${fmtInt(b.mine) || 0}`;
        const budget = `<span class="chip${b.auto_off ? ' warn' : ''}" title="${esc(b.text || '')}">帳務查詢 <b>${esc(n)}</b>／3000</span>`;
        const cap = num(s.order_cap);
        const full = cap !== null && num(s.orders_today) !== null && num(s.orders_today) >= cap;
        const orders = `<span class="chip${full ? ' warn' : ''}" title="今天本模組送出的委託／每天上限（刪單不算）">今日委託 <b>${esc(fmtInt(s.orders_today) || '0')}</b>／${esc(fmtInt(cap) || '—')}</span>`;
        const ss = s.sessions && typeof s.sessions === 'object' ? s.sessions : {};
        const order = ['stock', 'future'].concat(Object.keys(ss).filter((k) => k !== 'stock' && k !== 'future'));
        const sess = order.map((k) => ss[k]).filter(Boolean).map(String);
        return env + conn + budget + orders + (sess.length ? `<div class="sess">${esc(sess.join('・'))}</div>` : '');
    }
    /** 頂列下面的橫幅：沒有權杖、跟程式斷線、程式核心沒在跑、要確認正式環境、帳務查詢或委託到上限 */
    function bannerHtml(s, o) {
        const opt = o || {};
        const out = [];
        if (opt.noToken) out.push('<div class="bline bad">找不到權杖：這一頁要從網頁版的「簡易蛛網」面板開（或啟動器開的網址）。</div>');
        if (opt.down) out.push(`<div class="bline bad">跟程式斷線：${esc(opt.down)}</div>`);
        if (opt.error) out.push(`<div class="bline bad">${esc(opt.error)}</div>`);
        if (s && s.need_prod_confirm) {
            if (opt.prodSent) out.push('<div class="bline warn">確認了，正在連正式環境…</div>');     // 剛按過確認：程式的狀態還沒跟上
            else {
                out.push('<div class="bline bad"><span>網頁版登入的是<b>正式環境</b>。要按「確認連正式環境」才會連，之後的委託都會真的成交。</span>'
                    + '<button type="button" class="btn sm danger" data-act="confirm_prod">確認連正式環境</button></div>');
            }
        }
        const b = (s && s.budget) || {};
        if (b.auto_off) out.push(`<div class="bline warn">帳務查詢到上限了，自動查詢先停；手動按的照查。${b.text ? esc(b.text) : ''}</div>`);
        const cap = num(s && s.order_cap);
        if (cap !== null && num(s.orders_today) !== null && num(s.orders_today) >= cap) {
            out.push(`<div class="bline warn">今天的委託到上限了（${esc(fmtInt(cap))} 筆）：網格停止掛新單、也不補部位，明天自動恢復；出場、轉倉的單照送。要多送請到「設定」調高。</div>`);
        }
        return out.join('');
    }
    function alertHtml(a) {
        const cls = LEVEL_CLS[a.level] || 'info';
        const btns = (a.actions || []).map((b) => `<button type="button" class="btn sm" data-act="alert" data-alert="${esc(a.id)}" data-action="${esc(b.id)}">${esc(b.label)}</button>`).join('');
        const grid = a.grid ? `<span class="tag">LG${esc(a.grid)}</span>` : '';
        const ts = a.ts ? `<time>${esc(shortTs(a.ts))}</time>` : '';
        return `<div class="alert ${cls}" role="${cls === 'bad' ? 'alert' : 'status'}"><div class="alert-t">${grid}<span>${esc(a.text)}</span>${ts}</div>`
            + (btns ? `<div class="alert-b">${btns}</div>` : '') + '</div>';
    }
    function alertsHtml(alerts) {
        const list = Array.isArray(alerts) ? alerts : [];
        return list.length ? `<section class="alerts">${list.map(alertHtml).join('')}</section>` : '';
    }
    function cardHtml(g) {
        const sp = g.spec || {};
        const u = unitOf(sp);
        const main = mainAction(g);
        const btn = main ? `<button type="button" class="btn sm" data-act="${main.act}" data-id="${esc(g.id)}">${esc(main.label)}</button>` : '';
        const st = g.status_text && g.status_text !== STATUS[g.status] ? `LG${esc(g.id)}・${esc(g.status_text)}` : `LG${esc(g.id)}`;
        return `<article class="card grid-card st-${esc(g.status)}" data-act="open" data-id="${esc(g.id)}" tabindex="0" aria-label="${esc(gridTitle(g))}">`
            + `<div class="gc-h"><span class="nm">${esc(gridTitle(g))}</span>${dirBadge(sp)}<span class="grow"></span>${statusPill(g)}</div>`
            + `<div class="gc-sub">${esc(rangeText(g))}</div>`
            + `<div class="kv">${kvHtml('部位', `${esc(fmtInt(g.q) || '0')}／${esc(fmtInt(g.q_max))} ${u}`, '')}${kvHtml('下一筆', nextHtml(g), '')}`
            + `${kvHtml('今日已實現', moneyHtml(g.realized_today), '')}</div>`
            + `<div class="gc-f"><span>${st}</span>${btn}</div></article>`;
    }
    /** 首頁：提醒、網格卡片；最下面是同一個帳戶的提醒與短版的聲明、警語（foot：主機給的文字） */
    function homeHtml(s, foot) {
        const grids = Array.isArray(s.grids) ? s.grids : [];
        let h = alertsHtml(s.alerts);
        if (grids.length) h += `<section class="cards">${grids.map(cardHtml).join('')}</section>`;
        else h += '<section class="empty"><h2>還沒有網格</h2><p>按右上角「＋ 新增網格」：選商品、填上下界與格數，會先算給你看再存。</p></section>';
        const lines = [NO_OTHER_PROGRAM].concat((Array.isArray(foot) ? foot : []).filter(Boolean).map(String));
        return h + `<footer class="foot">${lines.map((t) => `<p>${esc(t)}</p>`).join('')}</footer>`;
    }
    /** 現價在格價表的哪一格（同 DESIGN §4 的 cell：做多取「格價 ≥ 現價」最小的、做空取「格價 ≤ 現價」最大的） */
    function cellOf(levels, p, dir) {
        const lv = (levels || []).filter((x) => num(x.price) !== null);
        if (!lv.length || p === null) return null;
        if (dir === 'short') {
            const ks = lv.filter((x) => num(x.price) <= p).map((x) => num(x.k));
            return ks.length ? Math.max(...ks) : Math.min(...lv.map((x) => num(x.k)));
        }
        const ks = lv.filter((x) => num(x.price) >= p).map((x) => num(x.k));
        return ks.length ? Math.min(...ks) : Math.max(...lv.map((x) => num(x.k)));
    }
    function levelsTable(g) {
        const levels = Array.isArray(g.levels) ? g.levels : [];
        if (!levels.length) return '<p class="hint pad">還沒有格價：存檔、按開始後就會算好。</p>';
        const k = cellOf(levels, num((g.price || {}).last), (g.spec || {}).direction);
        const rows = levels.slice().sort((a, b) => (num(b.price) || 0) - (num(a.price) || 0)).map((r) => {
            const cur = num(r.k) === k;
            return `<tr${cur ? ' class="cur"' : ''}><td class="l">${esc(fmtPx(r.price))}${cur ? '<span class="here">現價</span>' : ''}</td>`
                + `<td>${esc(fmtInt(r.target))}</td><td class="buy">${num(r.buy) ? esc(fmtInt(r.buy)) : ''}</td>`
                + `<td class="sell">${num(r.sell) ? esc(fmtInt(r.sell)) : ''}</td><td>${num(r.filled) ? esc(fmtInt(r.filled)) : ''}</td></tr>`;
        }).join('');
        return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="l">價格</th><th>該有</th><th>掛買</th><th>掛賣</th><th>今日成交</th></tr></thead>'
            + `<tbody>${rows}</tbody></table></div>`;
    }
    /** 委託沒有價格（市價類）時寫哪一種：主機有給 price_type 就照它；沒給就照這個用途、這一邊選的送單價格（範圍市價只有期貨） */
    function mktText(o, sp) {
        const pt = String((o && o.price_type) || '').toUpperCase();
        if (pt === 'MKP') return '範圍市價';
        if (pt === 'MKT') return '市價';
        const s = sp || {};
        if (s.kind !== 'future') return '市價';
        const buy = String((o && o.side) || '').toLowerCase() === 'buy';
        let px = buy ? s.px_buy : s.px_sell;
        if (o.role === 'roll_out' || o.role === 'roll_in') px = buy ? s.roll_px_buy : s.roll_px_sell;
        else if (o.role === 'stop' && s.stop_how !== 'price') px = 'mkp';
        return px === 'mkp' ? '範圍市價' : '市價';
    }
    function workingTable(list, sp) {
        const rows = (Array.isArray(list) ? list : []).map((o) => `<tr><td class="l ${sideCls(o.side)}">${esc(sideText(o.side))}</td>`
            + `<td>${esc(fmtPx(o.price) || mktText(o, sp))}</td><td>${esc(fmtInt(o.qty))}</td><td>${esc(fmtInt(o.filled) || '0')}</td>`
            + `<td class="l">${esc(ROLE[o.role] || o.role || '')}</td><td class="l${o.state === 'unknown' ? ' warn' : ''}">${esc(ORDER_STATE[o.state] || o.state || '')}</td></tr>`).join('');
        if (!rows) return '<p class="hint pad">現在沒有掛著的委託。</p>';
        return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="l">買賣</th><th>價格</th><th>數量</th><th>成交</th><th class="l">用途</th>'
            + `<th class="l">狀態</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    function fillsTable(list) {
        const rows = (Array.isArray(list) ? list : []).slice().reverse().map((f) => `<tr><td class="l">${esc(shortTs(f.ts))}</td>`
            + `<td class="l ${sideCls(f.side)}">${esc(sideText(f.side))}</td><td>${esc(fmtPx(f.price))}</td><td>${esc(fmtInt(f.qty))}</td>`
            + `<td class="l">${esc(ROLE[f.role] || f.role || '')}</td></tr>`).join('');
        if (!rows) return '<p class="hint pad">今天還沒有成交。</p>';
        return '<div class="tbl-wrap"><table class="tbl"><thead><tr><th class="l">時間</th><th class="l">買賣</th><th>價格</th><th>數量</th>'
            + `<th class="l">用途</th></tr></thead><tbody>${rows}</tbody></table></div>`;
    }
    const DANGER = new Set(['exit_grid', 'reset_grid', 'calibrate', 'delete_grid', 'stop_grid']);
    /** 明細的按鈕：編輯、停止（暫停時）、「更多」（出清、重設、校正部位、重新讀帳上部位、刪除：危險的都收在這裡）。
        停損出場中、出清中的「停止」＝不出了，收在「更多」用危險的樣式（主機另外會問確認） */
    function detailActs(g, ui) {
        const a = new Set(g.actions || []);
        const id = esc(g.id);
        const row = [];
        const exiting = exitingOf(g);
        if (a.has('save_grid')) row.push(`<button type="button" class="btn" data-act="edit" data-id="${id}">編輯</button>`);
        if (a.has('stop_grid') && g.status !== 'running' && !exiting) row.push(`<button type="button" class="btn" data-act="stop_grid" data-id="${id}">停止</button>`);
        row.push(`<button type="button" class="btn" data-act="more" aria-expanded="${ui.more ? 'true' : 'false'}">更多 ${ui.more ? '▴' : '▾'}</button>`);
        let h = `<div class="acts-row">${row.join('')}</div>`;
        if (ui.more) {
            const kind = (g.spec || {}).kind === 'future' ? 'future' : 'stock';
            const items = [];
            if (exiting === 'stop') items.push(['stop_grid', '停止停損出場', '沒出完的部位留在帳上，要自己處理']);
            if (exiting === 'exit') items.push(['stop_grid', '停止出清', '沒出完的部位留在帳上，網格不再送單']);
            if (a.has('exit_grid')) items.push(['exit_grid', '出清網格部位', '保留的留著；照送單價格出場']);
            if (a.has('reset_grid')) items.push(['reset_grid', '重設帳本', '網格記的部位歸 0；帳上的部位不動']);
            if (a.has('calibrate')) items.push(['calibrate', '校正部位', '網格記的部位改成你填的數字']);
            items.push(['read_positions', '重新讀帳上部位', '用掉一次帳務查詢']);
            if (a.has('delete_grid')) items.push(['delete_grid', '刪除網格', '設定刪掉；帳上的部位不動']);
            h += '<div class="more-list">' + items.map(([act, label, sub]) => `<button type="button" class="mi${DANGER.has(act) ? ' danger' : ''}" data-act="${act}"`
                + ` data-id="${id}"${act === 'read_positions' ? ` data-kind="${kind}"` : ''}><span>${esc(label)}</span><small>${esc(sub)}</small></button>`).join('') + '</div>';
        }
        return h;
    }
    function detailHtml(g, s, ui) {
        const u = ui || {};
        const sp = g.spec || {};
        const unit = unitOf(sp);
        const p = g.price || {};
        const alerts = ((s && s.alerts) || []).filter((a) => String(a.grid || '') === String(g.id));
        const working = Array.isArray(g.working) ? g.working : [];
        const fills = Array.isArray(g.fills) ? g.fills : [];
        const ba = [p.bid1 !== undefined && p.bid1 !== null ? `委買 ${fmtPx(p.bid1)}` : '', p.ask1 !== undefined && p.ask1 !== null ? `委賣 ${fmtPx(p.ask1)}` : '']
            .filter(Boolean).join('・');
        const lines = [];
        if (g.status_text && g.status_text !== STATUS[g.status]) lines.push(`<p class="st-text ${STATUS_CLS[g.status] || ''}">${esc(g.status_text)}</p>`);
        if (g.status === 'running' && g.established === false && num(g.need)) lines.push(`<p class="line warn">還在補部位：差 ${esc(fmtInt(g.need))} ${unit}</p>`);
        if (exitingOf(g)) lines.push('<p class="line warn">正在出場，不用按任何按鈕；要放棄（剩下的部位留在帳上）在「更多」裡</p>');
        if (g.expiry && g.expiry.text) lines.push(`<p class="line">到期：${esc(g.expiry.text)}</p>`);
        if (sp.stop_on && g.stop) lines.push(`<p class="line">停損：${esc(g.stop.text || `停損價 ${fmtPx(g.stop.price)}`)}</p>`);
        for (const n of g.notes || []) lines.push(`<p class="line dim">${esc(n)}</p>`);
        const sum = '<section class="card sum"><div class="sum-h">'
            + `<button type="button" class="linkbtn" data-act="pick" data-code="${esc(pickCodeOf(g))}" title="在網頁版主畫面看這個商品">${esc(gridTitle(g))}</button>`
            + `${dirBadge(sp)}<span class="grow"></span>${statusPill(g)}</div>`
            + '<div class="kv">'
            + kvHtml('現價', esc(fmtPx(p.last) || '—'), ba)
            + kvHtml('部位', `${esc(fmtInt(g.q) || '0')}／${esc(fmtInt(g.q_max))} ${unit}`, `該有 ${fmtInt(g.target) || '0'}` + (num(g.keep) ? `・保留 ${fmtInt(g.keep)}` : ''))
            + kvHtml('下一筆', nextHtml(g), '')
            + kvHtml('今日已實現', moneyHtml(g.realized_today), g.avg_cost ? `均價 ${fmtPx(g.avg_cost)}` : '未扣手續費與稅')
            + kvHtml('範圍', `${esc(fmtPx(sp.lower))}～${esc(fmtPx(sp.upper))}`, `${fmtInt(sp.grids)} 格・每格 ${fmtPx(g.step)} ${sp.kind === 'future' ? '點' : '元'}・${fmtInt(sp.lots)} ${unit}`)
            + `</div>${lines.join('')}</section>`;
        const tab = u.tab || 'levels';
        const tabs = [['levels', '格價'], ['orders', `委託 ${working.length}`], ['fills', `成交 ${fills.length}`], ['alerts', `提醒 ${alerts.length}`]];
        const nav = '<nav class="tabs" role="tablist">' + tabs.map(([k, label]) => `<button type="button" class="tab" role="tab" data-act="tab" data-tab="${k}"`
            + ` aria-selected="${tab === k ? 'true' : 'false'}">${esc(label)}</button>`).join('') + '</nav>';
        let body = '';
        if (tab === 'orders') body = workingTable(working, sp);
        else if (tab === 'fills') body = fillsTable(fills);
        else if (tab === 'alerts') body = alerts.length ? alertsHtml(alerts) : '<p class="hint pad">這個網格沒有提醒。</p>';
        else body = levelsTable(g);
        return sum + detailActs(g, u) + nav + `<section class="tabbody">${body}</section>`;
    }
    function settingsInfoHtml(s) {
        if (!s || !Array.isArray(s.grids)) return '<h2 class="ch">今天</h2><p class="hint">讀取中…</p>';
        const b = s.budget || {};
        const acc = s.accounts || {};
        const sub = s.subs || {};
        const total = num(b.total);
        const budget = b.text || `本模組 ${fmtInt(b.mine) || 0}／${fmtInt(b.mine_cap)}、整台 ${total === null ? '讀不到' : fmtInt(total)}／3000`;
        const rows = [
            ['環境', ENV_NAME[s.env] || '還沒連線'],
            ['帳戶', `證券 ${acc.stock || '—'}・期貨 ${acc.future || '—'}`],
            ['帳務查詢', budget],
            ['今日委託', `${fmtInt(s.orders_today) || 0}／${fmtInt(s.order_cap) || '—'} 筆`],
            ['行情訂閱', `本模組 ${fmtInt(sub.mine) || 0}、整台 ${num(sub.total) === null ? '讀不到' : fmtInt(sub.total)}／${fmtInt(sub.cap) || '—'}`],
        ];
        return '<h2 class="ch">今天</h2><dl class="dl">' + rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('') + '</dl>';
    }
    function settingsHtml(st, s, legal) {
        const v = st || {};
        const fields = SETTING_FIELDS.map((f) => `<div class="fld"><label class="lb" for="s-${f.k}">${esc(f.label)}</label>`
            + `<input class="in" id="s-${f.k}" data-sk="${f.k}" inputmode="numeric" autocomplete="off" value="${esc(v[f.k] === null || v[f.k] === undefined ? '' : v[f.k])}">`
            + `<p class="fhint">${esc(f.hint)}</p></div>`).join('');
        const lg = Array.isArray(legal) && legal.length ? legal : DEFAULT_LEGAL;
        return `<section class="card"><h2 class="ch">每天的上限</h2><div class="fgrid one">${fields}</div></section>`
            + `<section class="card" id="setInfo">${settingsInfoHtml(s)}</section>`
            + '<section class="card"><h2 class="ch">手動查詢</h2><p class="hint">每按一次算一次帳務查詢。</p><div class="acts-row mt">'
            + '<button type="button" class="btn" data-act="query_margin">查保證金</button>'
            + '<button type="button" class="btn" data-act="read_positions" data-kind="stock">重新讀證券部位</button>'
            + '<button type="button" class="btn" data-act="read_positions" data-kind="future">重新讀期貨部位</button></div>'
            + '<div class="out" id="setOut"></div></section>'
            + '<section class="card"><h2 class="ch">紀錄</h2><p class="hint">把這幾天的紀錄打包成一個檔（不含金鑰），有問題時給別人看。</p>'
            + '<div class="acts-row mt"><button type="button" class="btn" data-act="export_log">匯出紀錄</button></div>'
            + '<div class="out" id="logOut"></div></section>'
            + `<section class="legal">${lg.map((t) => `<p>${esc(t)}</p>`).join('')}<p>${esc(NO_OTHER_PROGRAM)}</p></section>`;
    }
    /** 確認框的內容：標題一句話、逐行列口數與價格參照（主機寫好的）；正式環境的確認框用磚紅邊 */
    function confirmView(need, env) {
        const n = need && typeof need === 'object' ? need : {};
        const prod = env === 'prod';
        return {
            title: String(n.title || '要繼續嗎？'),
            lines: Array.isArray(n.lines) ? n.lines.map((x) => String(x)) : [],
            prod,
            yes: prod ? '確定（正式環境）' : '確定',
        };
    }

    // ── 瀏覽器裡才跑的部分 ──────────────────────────────────────────────────
    let W = null;
    let TOKEN = '';
    let SNAP = null;
    let ERR = '';
    let DOWN = '';
    let FAILS = 0;
    let VIEW = { name: 'home' };
    let FORM = null;
    let SETF = null;
    let PV_TIMER = 0;
    let Q_TIMER = 0;
    let POLL_TIMER = 0;
    const PRESS = { at: 0 };
    const LAST = {};
    // 會呼叫程式的動作：按下去到程式回覆之前，那顆按鈕寫「處理中…」、不能再按（不會連送兩次）
    const HOST_ACTS = new Set(['start_grid', 'stop_grid', 'resume_grid', 'exit_grid', 'reset_grid', 'delete_grid', 'calibrate',
        'read_positions', 'query_margin', 'export_log', 'alert', 'confirm_prod', 'save', 'savesettings']);
    const BUSY = new Set();
    const SAVED = new WeakMap();        // 標成「處理中…」的按鈕 → 原本的內容與停用狀態
    const PROD_SENT_MS = 15000;         // 按了確認連正式環境之後這麼久，橫幅不再放確認按鈕（寫正在連）
    let PROD_SENT_AT = 0;
    function busyKey(a, d) {
        return a + ':' + String((d && (d.id || d.alert || d.kind)) || '');
    }
    /** 照 BUSY 標按鈕：在等的寫「處理中…」並停用；等完的換回原本的內容與狀態（畫面重畫過的本來就是新的） */
    function markBusy() {
        if (typeof document === 'undefined' || !document) return;
        if (document.body && document.body.classList) document.body.classList.toggle('busy', BUSY.size > 0);
        if (typeof document.querySelectorAll !== 'function') return;
        const els = document.querySelectorAll('[data-act]');
        for (let i = 0; i < els.length; i++) {
            const el = els[i];
            const d = el.dataset || {};
            if (!HOST_ACTS.has(d.act)) continue;
            const on = BUSY.has(busyKey(d.act, d));
            const was = SAVED.get(el);
            if (on && !was) {
                SAVED.set(el, { html: el.innerHTML, dis: !!el.disabled });
                el.disabled = true;
                el.setAttribute('aria-busy', 'true');
                el.textContent = '處理中…';
            } else if (!on && was) {
                SAVED.delete(el);
                el.innerHTML = was.html;
                el.disabled = was.dis;
                el.removeAttribute('aria-busy');
            }
        }
    }

    function $(id) {
        return document.getElementById(id);
    }
    function setHtml(el, key, html) {
        if (!el || LAST[key] === html) return;
        LAST[key] = html;
        el.innerHTML = html;
    }
    function legal() {
        const g = (W && W.GL_WEB) || {};
        return [g.disclaimer || DEFAULT_LEGAL[0], g.risk || DEFAULT_LEGAL[1]];
    }
    /** 短版的聲明與警語（畫面底部、確認連正式環境）：主機沒給就不寫 */
    function legalShort() {
        const g = (W && W.GL_WEB) || {};
        return [g.disclaimer_short, g.risk_short].filter((x) => typeof x === 'string' && x);
    }
    async function api(name, params) {
        try {
            const res = await fetch('api/' + encodeURIComponent(name), {
                method: 'POST', cache: 'no-store', credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-GL-Token': TOKEN }, body: JSON.stringify(params || {}),
            });
            try {
                return await res.json();
            } catch (e) {
                return { ok: false, error: '程式的回覆看不懂（HTTP ' + res.status + '）' };
            }
        } catch (e) {
            return { ok: false, offline: true, error: '連不上簡易蛛網的程式：網頁版的啟動器（黑色視窗）是不是關掉了？' };
        }
    }
    function toast(text, kind) {
        const box = $('toasts');
        if (!box || !text) return;
        const el = document.createElement('div');
        el.className = 'toast' + (kind ? ' ' + kind : '');
        el.textContent = text;
        box.appendChild(el);
        setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, kind === 'bad' ? 7000 : 3000);
    }
    /** 確認框：回 Promise（確定＝true、取消或 Esc＝false） */
    function confirmAsk(need, opt) {
        const v = confirmView(need, (opt && opt.env) || (SNAP && SNAP.env));
        const dlg = $('cfDlg');
        $('cfTitle').textContent = v.title;
        $('cfLines').innerHTML = v.lines.map((l) => `<li>${esc(l)}</li>`).join('');
        $('cfEnv').hidden = !v.prod;
        $('cfYes').textContent = v.yes;
        dlg.classList.toggle('prod', v.prod);
        return new Promise((resolve) => {
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                $('cfYes').onclick = null;
                $('cfNo').onclick = null;
                dlg.onclose = null;
                if (dlg.open) dlg.close();
                resolve(val);
            };
            $('cfYes').onclick = () => finish(true);
            $('cfNo').onclick = () => finish(false);
            dlg.onclose = () => finish(false);
            if (dlg.open) dlg.close();
            dlg.showModal();
        });
    }
    /** 問一個 0 以上的整數（校正部位）：回數字，取消回 null */
    function askNumber(o) {
        const dlg = $('askDlg');
        $('askTitle').textContent = o.title || '';
        $('askText').textContent = o.text || '';
        $('askErr').textContent = '';
        $('askInput').value = o.value === null || o.value === undefined ? '' : String(o.value);
        return new Promise((resolve) => {
            let done = false;
            const finish = (val) => {
                if (done) return;
                done = true;
                $('askYes').onclick = null;
                $('askNo').onclick = null;
                dlg.onclose = null;
                if (dlg.open) dlg.close();
                resolve(val);
            };
            $('askYes').onclick = () => {
                const s = normNum($('askInput').value);
                if (!/^\d+$/.test(s)) {
                    $('askErr').textContent = '請填 0 以上的整數';
                    return;
                }
                finish(parseInt(s, 10));
            };
            $('askNo').onclick = () => finish(null);
            dlg.onclose = () => finish(null);
            if (dlg.open) dlg.close();
            dlg.showModal();
        });
    }
    /** 呼叫主機；回 need_confirm 就跳確認框，按確定再帶 confirm（token）送一次。取消回 {ok:false, cancelled:true} */
    async function callWithConfirm(method, params) {
        const base = Object.assign({}, params || {});
        let p = base;
        for (let i = 0; i < 3; i++) {
            const r = await api(method, p);
            const need = r && r.need_confirm;
            if (!need || typeof need !== 'object') return r;
            const yes = await confirmAsk(need);
            if (!yes) return { ok: false, cancelled: true };
            p = Object.assign({}, base, { confirm: need.token });
        }
        return { ok: false, error: '確認了好幾次都沒有完成：請看網格的狀態' };
    }
    async function act(method, params, okText) {
        const r = await callWithConfirm(method, params);
        if (r && r.cancelled) return r;
        if (!r || r.ok === false) toast(errText(r), 'bad');
        else if (r.msg || okText) toast(String(r.msg || okText), 'good');
        if (method === 'confirm_prod' && r && r.ok !== false) {
            // 確認好了：橫幅先拿掉（不等下一次 state），免得以為沒按到又按一次；之後幾秒程式的狀態還沒跟上也不再出現確認按鈕
            PROD_SENT_AT = Date.now();
            if (SNAP && SNAP.need_prod_confirm) SNAP = Object.assign({}, SNAP, { need_prod_confirm: false });
            paintChrome();
        }
        void refresh();
        return r;
    }
    function gridById(id) {
        const list = (SNAP && Array.isArray(SNAP.grids)) ? SNAP.grids : [];
        return list.find((g) => String(g.id) === String(id)) || null;
    }
    function formCtx() {
        return ctxOf(FORM.d, { night: FORM.meta.night, months: FORM.months, label: FORM.meta.label, locked: FORM.locked, pos: FORM.meta.pos });
    }

    // 頂列與畫面
    function appBar() {
        if (VIEW.name === 'form' && FORM) {
            return { title: FORM.id ? `編輯 LG${FORM.id}` : '新增網格', main: { label: '存檔', act: 'save', disabled: !FORM.d.kind || FORM.saving } };
        }
        if (VIEW.name === 'detail') {
            const g = gridById(VIEW.id);
            return { title: g ? gridTitle(g) : `LG${VIEW.id}`, main: g ? mainAction(g) : null };
        }
        if (VIEW.name === 'settings') return { title: '模組設定', main: { label: '存檔', act: 'savesettings' } };
        return { title: '簡易蛛網', main: { label: '＋ 新增網格', act: 'new' } };
    }
    function paintChrome() {
        document.body.classList.toggle('prod', !!(SNAP && SNAP.env === 'prod'));
        setHtml($('chips'), 'chips', chipsHtml(SNAP));
        const b = bannerHtml(SNAP, { noToken: !TOKEN && !!W, down: DOWN, error: ERR, prodSent: !!PROD_SENT_AT && Date.now() - PROD_SENT_AT < PROD_SENT_MS });
        $('banner').hidden = !b;
        setHtml($('banner'), 'banner', b);
        const ab = appBar();
        $('btnBack').hidden = VIEW.name === 'home';
        $('btnSettings').hidden = VIEW.name !== 'home';
        $('title').textContent = ab.title;
        const m = $('btnMain');
        m.hidden = !ab.main;
        if (SAVED.has(m)) {                                // 下面重寫字與狀態：還在等的話 markBusy 會再標一次
            SAVED.delete(m);
            if (typeof m.removeAttribute === 'function') m.removeAttribute('aria-busy');
        }
        if (ab.main) {
            m.textContent = ab.main.label;
            m.dataset.act = ab.main.act;
            m.dataset.id = ab.main.id ? String(ab.main.id) : '';
            m.disabled = !!ab.main.disabled;
        }
        markBusy();
    }
    function paintView(force) {
        if (VIEW.name === 'form') return;                 // 表單自己畫（不讓每秒的狀態蓋掉正在打的字）
        if (!force && PRESS.at && Date.now() - PRESS.at < 600) return;
        if (VIEW.name === 'settings') {
            setHtml($('setInfo'), 'setInfo', settingsInfoHtml(SNAP));
            return;
        }
        let html;
        const ready = !!(SNAP && Array.isArray(SNAP.grids));
        if (VIEW.name === 'detail') {
            const g = gridById(VIEW.id);
            if (!g && ready) {
                VIEW = { name: 'home' };
                return paint(true);
            }
            html = g ? detailHtml(g, SNAP, VIEW) : '<p class="hint pad">讀取中…</p>';
        } else {
            html = ready ? homeHtml(SNAP, legalShort()) : `<p class="hint pad">${esc(ERR || '讀取中…')}</p>`;
        }
        setHtml($('view'), 'view', html);
    }
    function paint(force) {
        paintChrome();
        paintView(force);
        markBusy();
    }
    function show(view) {
        VIEW = view;
        LAST.view = null;
        LAST.setInfo = null;
        paint(true);
    }
    function goHome() {
        FORM = null;
        show({ name: 'home' });
    }
    async function goBack() {
        if (VIEW.name === 'form' && FORM && FORM.dirty) {
            const ok = await confirmAsk({ title: '不存就離開？', lines: ['剛剛改的設定不會存起來'] }, { env: 'sim' });
            if (!ok) return;
        }
        if (VIEW.name === 'form' && FORM && FORM.id && gridById(FORM.id)) return openDetail(FORM.id);
        goHome();
    }
    function openDetail(id) {
        FORM = null;
        show({ name: 'detail', id: String(id), tab: 'levels', more: false });
    }

    // 網格表單
    function openForm(g) {
        const editing = !!(g && g.spec);
        const d = Object.assign({}, DEFAULTS, editing ? clone(g.spec) : {});
        if (editing) d.id = String(g.id);
        FORM = {
            id: editing ? String(g.id) : null, d, meta: editing ? { label: g.label || '', pos: hasPos(g) } : {}, months: [], adv: false, q: '', results: [],
            qSeq: 0, pv: null, pvSeq: 0, errs: [], locked: editing ? lockedKeys(g) : [], dirty: false, saving: false,
        };
        VIEW = { name: 'form', id: FORM.id };
        renderForm();
        if (d.kind === 'future' && d.code) void loadMonths(d.code);
        if (d.kind) schedulePreview();
    }
    function renderForm() {
        if (!FORM) return;
        $('view').innerHTML = formHtml(FORM.d, formCtx(), FORM);
        LAST.view = null;
        paintChrome();
    }
    function setField(k, v) {
        if (!FORM || formCtx().locked.has(k)) return;
        FORM.d = withField(FORM.d, k, v);
        FORM.dirty = true;
        if (STRUCTURAL.includes(k)) renderForm();
        schedulePreview();
    }
    function schedulePreview() {
        clearTimeout(PV_TIMER);
        PV_TIMER = setTimeout(() => { void runPreview(); }, 300);
    }
    async function runPreview() {
        const f = FORM;
        if (!f || !f.d.kind) return null;
        const seq = ++f.pvSeq;
        const r = await api('preview', { spec: specOut(f.d, formCtx()) });
        if (FORM !== f || seq !== f.pvSeq) return null;   // 換頁了、或已經有更新的試算
        f.pv = r;
        const el = $('pv');
        if (el) el.innerHTML = previewHtml(r, f.d, formCtx());
        return r;
    }
    function schedSearch(q) {
        if (!FORM) return;
        FORM.q = String(q || '');
        clearTimeout(Q_TIMER);
        Q_TIMER = setTimeout(() => { void runSearch(FORM && FORM.q); }, 250);
    }
    async function runSearch(q) {
        const f = FORM;
        if (!f) return;
        const seq = ++f.qSeq;
        const text = String(q || '').trim();
        const box = () => (FORM === f && !f.d.kind ? $('presults') : null);
        if (!text) {
            f.results = [];
            if (box()) box().innerHTML = '';
            return;
        }
        const r = await api('search', { q: text });
        if (FORM !== f || seq !== f.qSeq) return;
        f.results = (listOf(r, 'items') || []).filter((it) => it && it.code).slice(0, 30);
        const el = box();
        if (el) el.innerHTML = f.results.length ? resultsHtml(f.results) : `<p class="hint pad">${esc(r && r.ok === false ? errText(r) : '找不到這個商品')}</p>`;
    }
    function pickProduct(i) {
        const f = FORM;
        const it = f && f.results[i];
        if (!it) return;
        f.d = applyProduct(f.d, it);
        f.meta = { label: String(it.label || `${it.code} ${it.name || ''}`).trim(), night: typeof it.night === 'boolean' ? it.night : undefined };
        f.results = [];
        f.q = '';
        f.months = [];
        f.pv = null;
        f.dirty = true;
        renderForm();
        if (f.d.kind === 'future') void loadMonths(f.d.code);
        schedulePreview();
    }
    async function loadMonths(root) {
        const f = FORM;
        const r = await api('months', { root });
        if (FORM !== f) return;
        f.months = listOf(r, 'months') || [];
        const sel = $('f-month');
        if (sel) sel.innerHTML = monthOpts(f.d, formCtx()).map(([v, t]) => `<option value="${esc(v)}"${String(f.d.month) === v ? ' selected' : ''}>${esc(t)}</option>`).join('');
    }
    async function saveForm() {
        const f = FORM;
        if (!f || f.saving) return null;
        if (!f.d.kind) {
            toast('先選商品', 'bad');
            return null;
        }
        f.saving = true;
        paintChrome();
        const r = await callWithConfirm('save_grid', { spec: specOut(f.d, formCtx()) });
        f.saving = false;
        if (FORM !== f) return r;
        paintChrome();
        if (r && r.cancelled) return r;
        if (!r || r.ok === false) {
            const errs = (r && Array.isArray(r.errors) && r.errors.length ? r.errors.map(msgOf) : [errText(r)]).filter(Boolean);
            f.errs = errs;
            const el = $('ferr');
            if (el) {
                el.innerHTML = errs.map((e) => `<li>${esc(e)}</li>`).join('');
                el.hidden = false;
            }
            toast('沒有存起來：' + errs[0], 'bad');
            return r;
        }
        toast(String(r.msg || '存好了'), 'good');
        const id = r.id || f.id;
        await refresh();
        if (id) openDetail(String(id));
        else goHome();
        return r;
    }

    // 網格的動作
    async function deleteGrid(id) {
        const ok = await confirmAsk({ title: `刪除 LG${id}？`, lines: ['網格的設定會刪掉', '帳上的部位不會動，也不會送單'] });
        if (!ok) return null;
        const r = await act('delete_grid', { id }, OK_TEXT.delete_grid);
        if (r && r.ok !== false && VIEW.name === 'detail') goHome();
        return r;
    }
    async function calibrate(id) {
        const g = gridById(id);
        const unit = unitOf(g && g.spec);
        const v = await askNumber({ title: '校正部位', text: `網格現在記 ${fmtInt(g && g.q) || 0} ${unit}。改成多少（照帳上這個網格該算的量）？`, value: g ? g.q : '' });
        if (v === null) return null;
        return act('calibrate', { id, q: v }, OK_TEXT.calibrate);
    }
    async function confirmProd() {
        const risk = ((W && W.GL_WEB) || {}).risk_short;
        const lines = ['連上之後，網格送出的每一筆委託都會真的成交', '請先在模擬環境測過'].concat(typeof risk === 'string' && risk ? [risk] : []);
        const ok = await confirmAsk({ title: '連正式環境？', lines }, { env: 'prod' });
        if (!ok) return null;
        return act('confirm_prod', {}, OK_TEXT.confirm_prod);
    }
    async function queryMargin() {
        const r = await callWithConfirm('query_margin', {});
        if (r && r.cancelled) return r;
        const out = $('setOut');
        if (!r || r.ok === false) {
            toast(errText(r), 'bad');
            if (out) out.textContent = errText(r);
            return r;
        }
        const lines = Array.isArray(r.lines) ? r.lines.map(String) : [String(r.text || r.msg || '查好了')];
        if (out) out.textContent = lines.join('\n');
        return r;
    }
    async function exportLog() {
        const r = await callWithConfirm('export_log', {});
        const out = $('logOut');
        if (!r || r.ok === false) {
            if (!(r && r.cancelled)) toast(errText(r), 'bad');
            return r;
        }
        if (out) out.textContent = r.path ? `存好了：${r.path}` : String(r.msg || '存好了');
        return r;
    }
    function pickToShell(code) {
        const msg = pickMessage(code);
        if (!msg.code || !W) return;
        try {
            if (W.parent && W.parent !== W) W.parent.postMessage(msg, W.location.origin);
        } catch (e) {
            /* 不是在網頁版的面板裡：不用送 */
        }
    }

    // 模組設定
    async function openSettings() {
        FORM = null;
        SETF = Object.assign({}, (SNAP && SNAP.settings) || {});
        show({ name: 'settings' });
        $('view').innerHTML = settingsHtml(SETF, SNAP, legal());
        LAST.setInfo = null;
        const r = await api('get_settings', {});
        const st = r && r.settings && typeof r.settings === 'object' ? r.settings : r && typeof r === 'object' && 'order_cap' in r ? r : null;
        if (st && VIEW.name === 'settings' && !SETF._touched) {
            SETF = Object.assign({}, st);
            $('view').innerHTML = settingsHtml(SETF, SNAP, legal());
            LAST.setInfo = null;
        }
        return r;
    }
    async function saveSettings() {
        const out = {};
        for (const f of SETTING_FIELDS) out[f.k] = toInt((SETF || {})[f.k]);
        const r = await callWithConfirm('set_settings', { settings: out });
        if (r && r.cancelled) return r;
        if (!r || r.ok === false) {
            toast(errText(r), 'bad');
            return r;
        }
        toast(String(r.msg || '設定存好了'), 'good');
        if (r.settings && typeof r.settings === 'object') SETF = Object.assign({}, r.settings);
        return r;
    }

    // 事件（整頁一個：畫面重畫不用重新綁）
    /** 按鈕的動作。會呼叫程式的：同一顆還在等回覆就不理（不連送），等的時候按鈕寫「處理中…」 */
    async function doAct(a, data) {
        const d = data || {};
        if (!HOST_ACTS.has(a)) return runAct(a, d);
        const k = busyKey(a, d);
        if (BUSY.has(k)) return null;
        BUSY.add(k);
        markBusy();
        try {
            return await runAct(a, d);
        } finally {
            BUSY.delete(k);
            markBusy();
        }
    }
    async function runAct(a, d) {
        const id = d.id || '';
        switch (a) {
            case 'new': return openForm(null);
            case 'back': return goBack();
            case 'settings': return openSettings();
            case 'save': return saveForm();
            case 'savesettings': return saveSettings();
            case 'open': return openDetail(id);
            case 'edit': return openForm(gridById(id));
            case 'start_grid': case 'stop_grid': case 'resume_grid': case 'exit_grid': case 'reset_grid':
                return act(a, { id }, OK_TEXT[a]);
            case 'delete_grid': return deleteGrid(id);
            case 'calibrate': return calibrate(id);
            case 'read_positions': return act('read_positions', { kind: d.kind === 'future' ? 'future' : 'stock' }, OK_TEXT.read_positions);
            case 'query_margin': return queryMargin();
            case 'export_log': return exportLog();
            case 'alert': return act('alert_action', { alert_id: d.alert, action: d.action }, '');
            case 'confirm_prod': return confirmProd();
            case 'adv':
                if (FORM) {
                    FORM.adv = !FORM.adv;
                    renderForm();
                }
                return null;
            case 'reprod':
                if (FORM && !formCtx().locked.has('code')) {
                    FORM.d = Object.assign({}, FORM.d, { kind: '', code: '' });
                    FORM.meta = {};
                    FORM.months = [];
                    FORM.pv = null;
                    renderForm();
                }
                return null;
            case 'pickprod': return pickProduct(Number(d.i));
            case 'tab':
                VIEW.tab = d.tab || 'levels';
                return paintView(true);
            case 'more':
                VIEW.more = !VIEW.more;
                return paintView(true);
            case 'pick': return pickToShell(d.code);
            default: return null;
        }
    }
    function onClick(ev) {
        const t = ev && ev.target && ev.target.closest ? ev.target : null;
        if (!t) return;
        const seg = t.closest('.segb');
        if (seg && seg.dataset && seg.dataset.k) {
            if (!seg.disabled) setField(seg.dataset.k, seg.dataset.v);
            return;
        }
        const a = t.closest('[data-act]');
        if (!a || a.disabled) return;
        void doAct(a.dataset.act, Object.assign({}, a.dataset));
    }
    function onInput(ev) {
        const t = ev && ev.target;
        if (!t || !t.dataset) return;
        if (t.dataset.sk) {
            if (VIEW.name === 'settings') SETF = Object.assign({}, SETF, { [t.dataset.sk]: t.value, _touched: true });
            return;
        }
        const k = t.dataset.k;
        if (!k || !FORM) return;
        if (k === '__q') {
            schedSearch(t.value);
            return;
        }
        const box = t.type === 'checkbox';
        const sel = String(t.tagName || '').toUpperCase() === 'SELECT';
        if (ev.type === 'input' && (box || sel)) return;              // 勾選、下拉選單等 change 再處理（才不會處理兩次）
        if (ev.type === 'change' && !box && !sel) return;             // 打字的欄位 input 時就處理過了
        setField(k, box ? !!t.checked : t.value);
    }
    function onKey(ev) {
        const t = ev && ev.target;
        if (!t) return;
        if (ev.key === 'Enter' && t.id === 'pq' && FORM && FORM.results.length) {
            ev.preventDefault();
            pickProduct(0);
            return;
        }
        if (ev.key === 'Enter' && t.id === 'askInput' && typeof $('askYes').onclick === 'function') {
            ev.preventDefault();
            $('askYes').onclick();
            return;
        }
        if ((ev.key === 'Enter' || ev.key === ' ') && t.dataset && t.dataset.act && !/^(BUTTON|INPUT|SELECT|TEXTAREA)$/.test(String(t.tagName || '').toUpperCase())) {
            ev.preventDefault();
            void doAct(t.dataset.act, Object.assign({}, t.dataset));
        }
    }

    // 每秒問一次狀態
    async function refresh() {
        let s;
        try {
            s = await api('state', {});
        } catch (e) {
            s = { ok: false, error: String(e) };
        }
        try {
            if (s && Array.isArray(s.grids)) {
                FAILS = 0;
                DOWN = '';
                ERR = '';
                SNAP = s;
                paint(false);
            } else if (s && s.ok === false && !s.offline && s.error && !/權杖不對/.test(String(s.error))) {
                FAILS = 0;
                DOWN = '';
                ERR = String(s.error);                       // 程式核心沒在跑：主機回了原因
                paint(false);
            } else pollFail(s);
        } catch (e) {
            if (W && W.console) W.console.error(e);
        }
        return s;
    }
    function pollFail(r) {
        FAILS += 1;
        const err = errText(r);
        if (/權杖不對/.test(err) && W) {
            let last = 0;
            try {
                last = Number(W.sessionStorage.getItem('gl-reload-at') || 0);
            } catch (e) {
                last = 0;
            }
            if (Date.now() - last > 30000) {
                try {
                    W.sessionStorage.setItem('gl-reload-at', String(Date.now()));
                } catch (e) {
                    /* 存不了也一樣重新整理 */
                }
                W.location.reload();
                return;
            }
        }
        if (FAILS < 3) return;
        DOWN = err;
        paintChrome();
    }
    async function poll() {
        await refresh();
        POLL_TIMER = setTimeout(poll, 1000);
    }
    function boot(win) {
        W = win;
        TOKEN = (win.GL_WEB && win.GL_WEB.token) || '';
        document.addEventListener('click', onClick);
        document.addEventListener('input', onInput);
        document.addEventListener('change', onInput);
        document.addEventListener('keydown', onKey);
        $('view').addEventListener('pointerdown', () => { PRESS.at = Date.now(); }, true);
        document.addEventListener('pointerup', () => { PRESS.at = 0; }, true);
        document.addEventListener('pointercancel', () => { PRESS.at = 0; }, true);
        paint(true);
        void poll();
    }

    return {
        ENV_NAME, STATUS, ROLE, ORDER_STATE, DEFAULTS, FIELDS, SPEC_KEYS, NIGHT_ROOTS, MKP_ROOTS, LOCK_KEYS, NO_OTHER_PROGRAM,
        esc, num, normNum, fmtPx, fmtInt, fmtSigned, signCls, listOf, shortTs, pickMessage, pickCodeOf, pxOpts,
        ctxOf, fieldsOf, fieldHtml, formHtml, previewHtml, specOut, applyProduct, withField, lockedKeys, toInt, toDec, stopKeepDefault,
        chipsHtml, bannerHtml, alertHtml, alertsHtml, cardHtml, homeHtml, cellOf, levelsTable, workingTable, fillsTable, detailActs, detailHtml,
        mainAction, exitingOf, resumeLabel, mktText, hasPos, lockNote, POS_NOTE, ROLLING_NOTE, monthOpts, settingsHtml, settingsInfoHtml, confirmView, boot,
        // 測試用（瀏覽器裡才跑的部分：給一個假的 document、fetch）
        _t: {
            api, act, callWithConfirm, confirmAsk, askNumber, doAct, onClick, onInput, onKey, setField, openForm, renderForm, runPreview,
            schedulePreview, runSearch, pickProduct, saveForm, openDetail, openSettings, saveSettings, refresh, paint,
            form: () => FORM, view: () => VIEW, snap: () => SNAP, setf: () => SETF,
            setSnap: (s) => { SNAP = s; },
            busy: () => [...BUSY],
            reset: () => { SNAP = null; ERR = ''; DOWN = ''; FAILS = 0; VIEW = { name: 'home' }; FORM = null; SETF = null; BUSY.clear(); PROD_SENT_AT = 0; for (const k of Object.keys(LAST)) delete LAST[k]; },
        },
    };
});
