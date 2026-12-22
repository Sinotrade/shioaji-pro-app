// 減量送出後伺服器出錯：可能已經成立，不能當失敗再送一次。
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from './types/portfolio';
import type { AccountedTrade } from './types/order';

const m = vi.hoisted(() => ({ rows: [] as unknown[], accounts: [] as unknown[], report: undefined as ((r: unknown) => void) | undefined }));
vi.mock('./stream', () => ({ onOrderEvent: (l: (r: unknown) => void) => { m.report = l; return () => undefined; } }));
vi.mock('./account-store', () => ({ getAccountState: () => ({ accounts: m.accounts }), accountFor: () => m.accounts[0] }));
vi.mock('./trading-state', () => ({ getTradingState: () => ({ trades: m.rows }), hasOrdersBaseline: () => true, ordersBaselineLostMark: () => 0, cancelCacheTrusted: () => true, locallyCancelled: () => false }));
import { updateOrderQty, type ServerInfo } from './shioaji';
import { classifyOrderError } from './order-outcome';
import { beginServerInfoRequest, forgetServerInfo, observeServerInfo } from './server-info-store';

const S: Account = { account_type: 'S', broker_id: 'fixture', account_id: 'fixture', signed: true, username: '', person_id: '' };
let n = 0;
let id = '';
const row = () => ({
    account: S, contract: { code: '2890', security_type: 'STK', exchange: 'TSE', target_code: null },
    order: { id, seqno: 's1', ordno: 'X0001', action: 'Sell', price: 30, quantity: 3, order_lot: 'Common', account: S },
    status: { id, status: 'Submitted', status_code: '00', msg: '', order_ts: 1, order_quantity: 3, deal_quantity: 0, cancel_quantity: 0, modified_price: 0, deals: [] },
}) as unknown as AccountedTrade;
const fetchMock = vi.fn();
const answers = (body: unknown, status = 200) => fetchMock.mockImplementation(async () => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }));
const failure = (p: Promise<unknown>) => p.then(() => { throw new Error('expected a rejection'); }, (e: unknown) => e as Error & Record<string, unknown>);

beforeEach(() => {
    id = `o${++n}`;
    m.accounts = [S];
    m.rows = [row()];
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('BroadcastChannel', undefined);
    vi.stubGlobal('navigator', { locks: { request: (_n: string, _o: unknown, run: (lock: object) => unknown) => run({}) } });
    forgetServerInfo('');
    observeServerInfo(beginServerInfoRequest(), { simulation: true } as ServerInfo);
});
afterEach(() => vi.unstubAllGlobals());

it('減量回一般的 HTTP 500：結果不明，同一筆不能再改量', async () => {
    answers({ detail: 'Internal Server Error' }, 500);
    expect(classifyOrderError(await failure(updateOrderQty(id, 1)))).toBe('unknown');
    expect(await failure(updateOrderQty(id, 1))).toMatchObject({ mutationNotStarted: true });
    expect(fetchMock).toHaveBeenCalledOnce();
});
