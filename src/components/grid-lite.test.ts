import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pickedCode, probeGridLite } from './grid-lite';

const reply = (body: string, type: string, status = 200) =>
    (async () => new Response(body, { status, headers: { 'content-type': type } })) as unknown as typeof fetch;

describe('probeGridLite（開 iframe 之前先確認簡易蛛網的程式在跑）', () => {
    it('主機回應了才算可以開', async () => {
        expect(await probeGridLite(reply('{"ok":true,"app":"gridlite-web","pid":1}', 'application/json'))).toEqual({ state: 'ok' });
    });
    it('別的程式回的 JSON 不算', async () => {
        expect(await probeGridLite(reply('{"ok":true,"app":"other","pid":1}', 'application/json'))).toEqual({ state: 'down', message: undefined });
    });
    it('/gridlite 沒有轉送到主機、回了網頁版首頁：不能開（不然面板裡會是網頁版自己）', async () => {
        expect(await probeGridLite(reply('<!doctype html><html>網頁版</html>', 'text/html; charset=utf-8'))).toEqual({ state: 'old' });
    });
    it('轉送的那一層說主機沒在跑：等它、把原因寫出來', async () => {
        expect(await probeGridLite(reply('{"ok":false,"error":"簡易蛛網的主機結束了（代碼 1），稍後自動重開"}', 'application/json', 503))).toEqual({
            state: 'down',
            message: '簡易蛛網的主機結束了（代碼 1），稍後自動重開',
        });
    });
    it('連不上：當成還在啟動', async () => {
        const boom = (async () => {
            throw new TypeError('Failed to fetch');
        }) as unknown as typeof fetch;
        expect(await probeGridLite(boom)).toEqual({ state: 'down' });
    });
});

describe('pickedCode（畫面裡點商品 → 換主畫面的商品）', () => {
    it('收股票與期貨的代號、正規化', () => {
        expect(pickedCode({ type: 'gridlite:pick', code: '2330' })).toBe('2330');
        expect(pickedCode({ type: 'gridlite:pick', code: ' 00631l ' })).toBe('00631L');
        expect(pickedCode({ type: 'gridlite:pick', code: '009817' })).toBe('009817');
        expect(pickedCode({ type: 'gridlite:pick', code: 'TXFR1' })).toBe('TXFR1');
        expect(pickedCode({ type: 'gridlite:pick', code: 'mxfr2' })).toBe('MXFR2');
        expect(pickedCode({ type: 'gridlite:pick', code: 'TXFL6' })).toBe('TXFL6');
        expect(pickedCode({ type: 'gridlite:pick', code: 'CDFA7' })).toBe('CDFA7');
    });
    it('別的訊息、奇怪的代號一律不理', () => {
        for (const bad of [null, 'gridlite:pick', { type: 'other:pick', code: '2330' }, { type: 'gridlite:pick', code: 2330 },
            { type: 'gridlite:pick', code: '' }, { type: 'gridlite:pick', code: '../x' }, { type: 'gridlite:pick', code: '2330.TW' },
            { type: 'gridlite:pick', code: 'TXF' }, { type: 'gridlite:pick', code: 'TXFR3' }, { type: 'gridlite:pick', code: 'TXFM6' },
            { type: 'gridlite:pick', code: 'AAPL' }, { type: 'gridlite:pick', code: 'TX1L6' }, { type: 'gridlite:pick', code: 'TXFL66' }]) {
            expect(pickedCode(bad)).toBeNull();
        }
    });
    it('畫面（ui/app.js）送上來的訊息就是這個格式', () => {
        // app.js 在瀏覽器是一段 <script>；給它一個 module 讓它把函式交出來（不會自己開始）
        const mod = {
            exports: {} as { pickMessage(code: string): unknown; pickCodeOf(g: unknown): string },
        };
        new Function('module', readFileSync(new URL('../../contrib/grid-lite/ui/app.js', import.meta.url), 'utf8'))(mod);
        const { pickMessage, pickCodeOf } = mod.exports;
        expect(pickedCode(pickMessage('2330'))).toBe('2330');
        expect(pickedCode(pickMessage('txfl6'))).toBe('TXFL6');
        expect(pickedCode(pickMessage(pickCodeOf({ spec: { kind: 'future', code: 'MXF', month: 'R2' } })))).toBe('MXFR2');
        expect(pickedCode(pickMessage(pickCodeOf({ spec: { kind: 'future', code: 'TXF', month: '202701' }, held_code: 'TXFA7' })))).toBe('TXFA7');
        expect(pickedCode(pickMessage(pickCodeOf({ spec: { kind: 'stock', code: '0050' } })))).toBe('0050');
    });
});
