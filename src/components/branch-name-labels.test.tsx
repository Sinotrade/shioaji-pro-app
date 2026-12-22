// 帳號前面的分公司：每個畫面都走 brokerLabel()，切換設定時已開著的畫面立即跟著換
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, type ReactElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account, AccountedPosition } from '../lib/types/portfolio';
import type { Trade } from '../lib/types/order';

vi.mock('../ui', () => import('../ui/test-double'));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/risk', () => ({ checkUsOrderAllowed: () => null }));
vi.mock('../hooks/use-stream', () => ({ useTradingLive: () => true }));
vi.mock('../lib/contracts-cache', () => ({ ensureContract: async (code: string) => ({ code, name: code, security_type: 'FUT' }) }));
vi.mock('./bottom-dock-shared', async original => ({ ...await original<object>(), useMeasuredWidth: () => ({ ref: { current: null }, width: 1400 }) }));

import { setBranchNames } from '../lib/broker-branch';
import type { WatchlistHoldings } from '../lib/watchlist-holdings';
import { OrdersPane } from './bottom-dock-orders';
import { PositionsPane } from './bottom-dock-positions';
import { HoldingsAccounts } from './watchlist-holdings';

const futures: Account = { account_type: 'F', broker_id: 'F002000', account_id: '7654321', signed: true, person_id: '', username: '' };
const dock = { initialStatus: 'ready' as const, mode: 'grouped' as const, market: 'all' as const, scopeKey: '',
    fallback: { stock: null, futures }, onChanged: vi.fn(), onSelectCode: vi.fn() };

let view: ReactTestRenderer | undefined;
beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
});
afterEach(async () => {
    await act(async () => { view?.unmount(); setBranchNames(true); });
    vi.unstubAllGlobals();
});

async function expectLabelFollowsSetting(el: ReactElement, name: string, code: string) {
    await act(async () => { view = create(el); });
    const shown = () => JSON.stringify(view!.toJSON());
    expect(shown()).toContain(name);
    expect(shown()).not.toContain(code);
    await act(async () => { setBranchNames(false); });
    expect(shown()).toContain(code);
    expect(shown()).not.toContain(name);
}

it('持倉分帳戶的標題', async () => {
    const position: AccountedPosition = { account: futures, code: 'TMF', id: 1, direction: 'Buy', quantity: 3, price: 100, last_price: 100, pnl: 0 };
    await expectLabelFollowsSetting(createElement(PositionsPane, { ...dock, positions: [position] }),
        '[期] 永豐期貨-7654321', '[期] F002000-7654321');
});

it('委託分帳戶的標題，與「委託可能不完整」的帳戶說明', async () => {
    // seqno 000000 是共用委託 id 的委託（#563），會多一行帳戶說明
    const trade = {
        account: futures, contract: { code: 'TMF', security_type: 'FUT' },
        order: { id: 'o1', seqno: '000000', ordno: 'v0001', account: futures, action: 'Buy', price: 100, quantity: 1, price_type: 'LMT', order_type: 'ROD' },
        status: { id: 'o1', status: 'Submitted', order_ts: 1, deal_quantity: 0, cancel_quantity: 0, deals: [] },
    } as unknown as Trade;
    const el = createElement(OrdersPane, { ...dock, trades: [trade] });
    await expectLabelFollowsSetting(el, '永豐期貨-7654321', 'F002000-7654321');
    expect(JSON.stringify(view!.toJSON()).split('F002000-7654321')).toHaveLength(3);
});

it('自選清單的庫存帳號選單', async () => {
    const holdings = { options: [{ account: futures, value: 'F' }], selected: 'F', select: vi.fn() } as unknown as WatchlistHoldings;
    await expectLabelFollowsSetting(createElement(HoldingsAccounts, { holdings }), '期貨 永豐期貨-7654321', '期貨 F002000-7654321');
});

// 載入測試檔時就讀好，機器忙時不會撞到單一測試的 5 秒上限
const SRC = resolve(__dirname, '..');
const sources = readdirSync(SRC, { recursive: true, encoding: 'utf8' }).map(p => p.replaceAll('\\', '/'))
    .filter(p => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))
    .map(p => [p, readFileSync(resolve(SRC, p), 'utf8')] as const);

it('畫面上的帳號前面不直接寫分公司代號（要用 brokerLabel）', () => {
    // 後面接完整的 account_id 是識別用的 key，不是畫面文字
    const RAW = /broker(?:_id|Id)\}-\s*\$?\{\s*(?![\w.?!]*account_?[iI]d\s*\})/;
    // 伺服器檢查的結果會貼給客服對帳，維持代號
    expect(sources.filter(([, s]) => RAW.test(s)).map(([p]) => p)).toEqual(['components/server-manager.tsx']);
});
