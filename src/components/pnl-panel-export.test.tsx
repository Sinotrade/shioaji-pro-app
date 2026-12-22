// #405：損益分析的「匯出損益」按鈕（測試資料皆為虛構）
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../lib/types/portfolio';

const F: Account = { account_type: 'F', broker_id: 'BR', account_id: '0000002', signed: true, person_id: '', username: '' };
const m = vi.hoisted(() => ({
    state: { loading: false, error: null as string | null }, priv: false,
    save: vi.fn(async (_csv: string, name: string, _title: string): Promise<string | null> => name),
    notify: vi.fn(),
}));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ loaded: true, accounts: [F] }) }));
vi.mock('../hooks/use-query', () => ({
    useQuery: () => ({ data: [{ account: F, market: 'F', date: '2026-12-18', pnl: 2000,
        row: { id: 2, code: 'TXFL6', quantity: 1, pnl: 2000, date: '20261218', direction: 'Buy', entry_price: 23000, cover_price: 23010, fee: 40, tax: 46 } }],
    ...m.state, refresh: vi.fn() }),
}));
vi.mock('../lib/privacy', async (orig) => ({ ...(await orig<typeof import('../lib/privacy')>()), usePrivacyMoney: () => m.priv }));
vi.mock('../lib/deals-export', async (orig) => ({ ...(await orig<typeof import('../lib/deals-export')>()), saveCsv: m.save }));
vi.mock('../lib/realized-name', () => ({ resolveRealizedName: async () => '臺股期貨12' }));
vi.mock('../lib/trade', () => ({ notify: m.notify }));

import { PnlPanel } from './pnl-panel';

let view!: ReactTestRenderer;
const button = () => view.root.findAllByType('button').find(b => b.children.some(c => typeof c === 'string' && c.includes('匯出損益')))!;
const render = async () => act(async () => { view = create(createElement(PnlPanel)); });

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    m.state = { loading: false, error: null };
    m.priv = false;
    m.save.mockClear();
    m.notify.mockClear();
});
afterEach(async () => {
    await act(async () => view.unmount());
    vi.unstubAllGlobals();
});

it('匯出畫面上的明細，含手續費、期交稅與淨損益', async () => {
    await render();
    await act(async () => { button().props.onClick(); });
    expect(m.save).toHaveBeenCalledOnce();
    const [csv, name, title] = m.save.mock.calls[0]!;
    expect(csv).toContain('2026-12-18,期貨,BR-0000002,TXFL6,臺股期貨12,多,,1,口,23000,23010,2000,40,46,1914,,');
    expect(name).toMatch(/^已實現損益-\d{8}-\d{4}\.csv$/);
    expect(title).toBe('匯出已實現損益');
    expect(m.notify).toHaveBeenCalledWith({ kind: 'ok', title: '已匯出已實現損益 1 筆', body: name });
});

it('取消存檔不通知；失敗時通知原因', async () => {
    await render();
    m.save.mockResolvedValueOnce(null);
    await act(async () => { button().props.onClick(); });
    expect(m.notify).not.toHaveBeenCalled();
    m.save.mockRejectedValueOnce(new Error('磁碟已滿'));
    await act(async () => { button().props.onClick(); });
    expect(m.notify).toHaveBeenCalledWith({ kind: 'err', title: '已實現損益匯出失敗', body: '磁碟已滿' });
});

it.each([
    ['查詢中', { loading: true, error: null }],
    ['上次更新失敗、畫面是保留的舊資料', { loading: false, error: 'boom' }],
])('資料不完整時停用：%s', async (_name, state) => {
    m.state = state;
    await render();
    expect(button().props.disabled).toBe(true);
    await act(async () => { button().props.onClick(); });
    expect(m.save).not.toHaveBeenCalled();
    expect(JSON.stringify(view.toJSON()).includes('更新成功後才能匯出')).toBe(!!state.error);
});

it('遮金額：和匯出成交相同，檔案是完整數字，畫面與通知不露出金額', async () => {
    m.priv = true;
    await render();
    await act(async () => { button().props.onClick(); });
    expect(m.save.mock.calls[0]![0]).toContain(',2000,40,46,1914,');
    // 圖示的 SVG 命名空間網址也有 2000，先拿掉
    expect(JSON.stringify(view.toJSON()).replaceAll('http://www.w3.org/2000/svg', '')).not.toMatch(/2,?000|1,?914/);
    expect(JSON.stringify(m.notify.mock.calls)).not.toMatch(/2,?000|1,?914|0000002/);
});
