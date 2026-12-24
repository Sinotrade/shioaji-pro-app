// The same options always give the same quotes in the same order, so two runs
// differ only in the code under test.

/** @param {number} seed */
function random(seed) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** The first `hot` codes are the ones to open ladders on. */
export const HOT = ['2330', '2317', '2454', '2308', '2382', '2412', '2881', '2882', '3711'];
// 100 to 500 moves in steps of 0.5, so the five levels are neighbours on a ladder
const REFERENCE = 200;
const TICK = 0.5;

/** @param {number} count */
export function loadCodes(count) {
    const codes = HOT.slice(0, count);
    for (let n = 1101; codes.length < count; n++) if (!HOT.includes(String(n))) codes.push(String(n));
    return codes;
}

/** Endless quotes: 4 order book updates to 1 trade; half of them on the hot codes.
 * @param {{ codes: string[], hot?: number, seed?: number }} options */
export function createFeed({ codes, hot = 1, seed = 1 }) {
    const next = random(seed);
    const books = new Map(codes.map(code => [code, { price: REFERENCE, total: 0 }]));
    const pick = () => codes[Math.floor(next() * (next() < 0.5 ? Math.min(hot, codes.length) : codes.length))];
    const size = () => 1 + Math.floor(next() * 200);
    return () => {
        const code = pick();
        const book = books.get(code);
        if (next() < 0.3) book.price = Math.min(217, Math.max(183, book.price + (next() < 0.5 ? -TICK : TICK)));
        const { price } = book;
        if (next() < 0.8) {
            const levels = [1, 2, 3, 4, 5];
            return { event: 'bidask_stk', data: { code,
                bid_price: levels.map(i => (price - i * TICK).toFixed(2)), bid_volume: levels.map(size),
                ask_price: levels.map(i => (price + (i - 1) * TICK).toFixed(2)), ask_volume: levels.map(size),
                diff_bid_vol: levels.map(() => 0), diff_ask_vol: levels.map(() => 0), intraday_odd: false, simtrade: false } };
        }
        const volume = 1 + Math.floor(next() * 20);
        book.total += volume;
        return { event: 'tick_stk', data: { code, open: '200.00', high: '217.00', low: '183.00', close: price.toFixed(2), avg_price: '200.00',
            volume, total_volume: book.total, tick_type: next() < 0.5 ? 1 : 2, chg_type: 3, price_chg: (price - REFERENCE).toFixed(2),
            pct_chg: ((price - REFERENCE) / REFERENCE * 100).toFixed(2), bid_side_total_vol: 0, ask_side_total_vol: 0, intraday_odd: false, simtrade: false } };
    };
}

/** How many quotes are due at `ms` after the start: an even flow, plus
 * `burst` more every `burstEvery` ms (they leave in one write).
 * @param {{ rate: number, burst?: number, burstEvery?: number }} options */
export function dueAt({ rate, burst = 0, burstEvery = 5000 }, ms) {
    return Math.floor(rate * ms / 1000) + burst * Math.floor(ms / burstEvery);
}

/** @param {{ event: string, data: object }} quote @param {number} sentAt epoch ms */
export function sseFrame(quote, sentAt) {
    const local = new Date(sentAt + 8 * 3_600_000).toISOString(); // Taipei time
    const data = { ...quote.data, date: local.slice(0, 10), time: `${local.slice(11, 23)}000`, load_sent_at: sentAt };
    return `event: ${quote.event}\ndata: ${JSON.stringify(data)}\n\n`;
}
