// #405：30 日損益摘要的淨損益（測試資料皆為虛構）
// 期貨／選擇權 pnl 是毛損益，淨額＝pnl − fee − tax；證券 pnl 券商已扣費稅，直接當淨額
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';

const S: Account = { account_type: 'S', broker_id: 'BR', account_id: 'S1', signed: true, person_id: '', username: '' };
const F: Account = { account_type: 'F', broker_id: 'BR', account_id: 'F1', signed: true, person_id: '', username: '' };
const m = vi.hoisted(() => ({ withStock: true }));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ loaded: true, accounts: [S, F] }) }));
vi.mock('../hooks/use-query', () => ({
    useQuery: () => ({ data: [
        ...(m.withStock ? [{ account: S, market: 'S', date: '2026-12-17', pnl: 1000,
            row: { id: 1, code: '2330', quantity: 1000, pnl: 1000, date: '2026-12-17', dseq: 'D1', price: 1000, pr_ratio: 0.1, pnl_pct: 1, cond: 'Cash', seqno: 'S1' } }] : []),
        { account: F, market: 'F', date: '2026-12-18', pnl: 2000,
            row: { id: 2, code: 'TXFL6', quantity: 1, pnl: 2000, date: '20261218', direction: 'Buy', entry_price: 23000, cover_price: 23010, fee: 40, tax: 46 } },
    ], loading: false, error: null, refresh: vi.fn() }),
}));
vi.mock('../lib/privacy', async (orig) => ({ ...(await orig<typeof import('../lib/privacy')>()), usePrivacyMoney: () => false }));

import { PnlPanel } from './pnl-panel';

const text = (view: ReactTestRenderer) => JSON.stringify(view.toJSON());

it('mixed stock + futures: net = stock pnl + futures (pnl - fee - tax), labelled 淨損益 with a note', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let view!: ReactTestRenderer;
    try {
        m.withStock = true;
        await act(async () => { view = create(createElement(PnlPanel)); });
        const t = text(view);
        expect(t).toContain('"淨損益"');
        expect(t).toMatch(/"\+2,?914"/);
        expect(t).toContain('證券損益已含費稅');
        expect(t).not.toContain('扣期權');
        m.withStock = false;
        await act(async () => { view.update(createElement(PnlPanel)); });
        expect(text(view)).toMatch(/"\+1,?914"/);
        expect(text(view)).not.toContain('證券損益已含費稅');
    } finally { await act(async () => view?.unmount()); vi.unstubAllGlobals(); }
});
