// A stand-in for the local shioaji server that only plays quotes: no login, no
// broker, no outside connection, and every order request is refused.
//   node scripts/quote-load/serve.mjs --rate 1000 --codes 40 --ladders 9
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createFeed, dueAt, HOT, loadCodes, sseFrame } from './feed.mjs';

const { values: v } = parseArgs({ options: {
    rate: { type: 'string', default: '200' }, codes: { type: 'string', default: '40' }, ladders: { type: 'string', default: '1' },
    burst: { type: 'string', default: '0' }, 'burst-every': { type: 'string', default: '5000' }, seed: { type: 'string', default: '1' },
    replay: { type: 'string' }, port: { type: 'string', default: '21499' }, web: { type: 'string', default: '5173' },
} });
const [rate, count, ladders, burst, burstEvery, seed, port] = [v.rate, v.codes, v.ladders, v.burst, v['burst-every'], v.seed, v.port].map(Number);
if ([rate, count, ladders, burst, burstEvery, seed, port].some(n => !Number.isInteger(n) || n < 0) || count < 1 || burstEvery < 1) throw new Error('options must be whole numbers');
if (ladders > HOT.length || ladders > count) throw new Error(`at most ${Math.min(HOT.length, count)} ladders`);
// ports of real servers: never stand in for one of them
if ([8080, 21322, 21323, 21391].includes(port)) throw new Error(`port ${port} belongs to a real server`);

const codes = loadCodes(count);
/** One JSON object a line: {"event":"tick_stk","data":{…}}; played in a loop at --rate. */
const recorded = v.replay ? readFileSync(v.replay, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : null;
const source = () => {
    if (!recorded) return createFeed({ codes, hot: Math.max(1, ladders), seed });
    let i = 0;
    return () => recorded[i++ % recorded.length];
};
const version = readFileSync(new URL('../../SHIOAJI_VERSION', import.meta.url), 'utf8').trim().replace(/^v/, '');
const epoch = () => performance.timeOrigin + performance.now();

const base = code => ({ security_type: 'STK', region: 'TW', exchange: 'TSE', code, target_code: null });
const info = code => ({ ...base(code), name: `測試${code}`, currency: 'TWD', reference: 200, limit_up: 220, limit_down: 180, day_trade: 'Yes',
    update_date: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10), category: '24', margin_trading_balance: 0, short_selling_balance: 0 });
const account = { account_type: 'S', person_id: 'LOADTEST', broker_id: '0000', account_id: '0000000', signed: true, username: 'load test' };
const columns = (...names) => Object.fromEntries(names.map(name => [name, []]));

function answer(method, path, body) {
    if (path === '/api/v1/health') return { status: 'healthy', session_recovering: false };
    if (path === '/api/v1/info') return { name: 'quote-load', version, description: '', protocols: ['http'], simulation: true, instance_id: `load-${process.pid}` };
    if (path === '/api/v1/auth/accounts') return [account];
    if (path === '/api/v1/auth/usage') return { connections: 1, bytes: 0, limit_bytes: 2147483648, remaining_bytes: 2147483648 };
    if (path === '/api/v1/auth/subscribe_trade' || path.startsWith('/api/v1/stream/')) return { success: true, message: '' };
    if (path === '/api/v1/watchlist' && method === 'GET') return [{ id: 'load', name: '負載測試', contracts: codes.map(base) }];
    if (path === '/api/v1/portfolio/position_unit') return body?.account_type === 'F' ? [] : codes.slice(0, Math.max(1, ladders)).map((code, i) => (
        { id: i, code, direction: 'Buy', quantity: 1000, price: 200, last_price: 200, pnl: 0, yd_quantity: 1000, cond: 'Cash', margin_purchase_amount: 0, collateral: 0, short_sale_margin: 0, interest: 0 }));
    if (path === '/api/v1/portfolio/account_balance') return { acc_balance: 1000000, date: '', errmsg: '' };
    if (path === '/api/v1/order/trades') return [];
    if (path === '/api/v1/order/trade_cache_health') return { state: 'Healthy', reasons: [] };
    if (path === '/api/v1/data/snapshots') return (body?.contracts ?? []).filter(c => codes.includes(c.code)).map(({ code }) => ({ code, exchange: 'TSE', datetime: new Date().toISOString(),
        open: 200, high: 217, low: 183, close: 200, change_price: 0, change_rate: 0, change_type: 'Unchanged', average_price: 200, volume: 1, total_volume: 1, amount: 0,
        total_amount: 0, yesterday_volume: 1, buy_price: 199.5, buy_volume: 1, sell_price: 200, sell_volume: 1, volume_ratio: 1, tick_type: 'Buy' }));
    if (path === '/api/v1/data/ticks') return columns('datetime', 'close', 'volume', 'bid_price', 'bid_volume', 'ask_price', 'ask_volume', 'tick_type');
    if (path === '/api/v1/data/kbars') return columns('datetime', 'Open', 'High', 'Low', 'Close', 'Volume', 'Amount');
    const contract = /^\/api\/v1\/data\/contracts\/(\w+)(\/info)?$/.exec(path);
    if (contract && codes.includes(contract[1])) return contract[2] ? info(contract[1]) : base(contract[1]);
    return undefined;
}

function play(res) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    const next = source();
    const start = performance.now();
    let sent = 0, beat = 0, dropped = 0;
    const timer = setInterval(() => {
        const ms = performance.now() - start;
        let out = '';
        if (ms >= beat) { beat = ms + 1000; out += 'event: heartbeat\ndata: {}\n\n'; }
        const due = dueAt({ rate, burst, burstEvery }, ms);
        // a reader that cannot keep up loses quotes, as with the real server
        if (res.writableLength > 8_000_000) { dropped += due - sent; sent = due; } else for (; sent < due; sent++) out += sseFrame(next(), epoch());
        if (out) res.write(out);
    }, 5);
    const said = setInterval(() => console.log(`sent ${sent - dropped} dropped ${dropped} (${Math.round(sent / (performance.now() - start) * 1000)}/s)`), 10_000);
    res.on('close', () => { clearInterval(timer); clearInterval(said); });
}

createServer((req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/api/v1/stream/data' && req.method === 'GET') return play(res);
    const chunks = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
        let body;
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined; } catch { body = undefined; }
        const result = answer(req.method, pathname, body);
        if (result === undefined && pathname.startsWith('/api/v1/order/')) console.log(`refused ${req.method} ${pathname}`);
        const status = result === undefined ? (pathname.startsWith('/api/v1/order/') ? 403 : 404) : 200;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(result ?? { detail: status === 403 ? 'quote-load takes no orders' : 'not in quote-load' }));
    });
}).listen(port, '127.0.0.1', () => {
    console.log(`quote-load pid ${process.pid} on 127.0.0.1:${port}: ${rate}/s over ${recorded ? `${v.replay} (${recorded.length} lines)` : `${count} codes`}${burst ? `, +${burst} every ${burstEvery} ms` : ''}`);
    console.log(`main window  http://localhost:${v.web}/?quoteTiming`);
    for (const code of codes.slice(0, ladders)) console.log(`ladder       http://localhost:${v.web}/?popout=flash&code=${code}&win=load-${code}&quoteTiming`);
});
