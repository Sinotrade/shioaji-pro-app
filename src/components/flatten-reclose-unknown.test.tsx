// src/components/flatten-reclose-unknown.test.tsx — #661: a close whose answer
// was lost may stand, so 再平倉 never sends it again before the user checked
// it. The real runtime, leftovers and dialog; the broker run is mocked.

import { createElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FlattenResult } from '../lib/conditional/flatten';

const S = { account_type: 'S' as const, broker_id: 'b', account_id: '9804567' };
const m = vi.hoisted(() => ({ env: 'srv|production', execute: vi.fn(), preview: vi.fn() }));
vi.mock('../lib/account-store', () => ({ useAccounts: () => ({ accounts: [], selectedFutures: null, selectedStock: S }), getAccountState: () => ({ accounts: [] }) }));
vi.mock('../lib/trading-state', () => ({ useTradingState: () => ({ positions: [], trades: [] }), refreshTradingState: async () => undefined }));
vi.mock('../lib/conditional/flatten', async orig => ({ ...(await orig<typeof import('../lib/conditional/flatten')>()),
    executeFlatten: m.execute, loadFlattenPreview: m.preview }));
vi.mock('../lib/trigger-engine', () => ({ getDisplayTriggers: () => [], getExits: () => [], onTimedFlatten: () => undefined }));
vi.mock('../lib/bracket', () => ({ getBrackets: () => [] }));
vi.mock('../lib/execution/background', () => ({ backgroundSupported: () => false, getBackgroundPrograms: () => [], beginWindowFlatten: async () => true,
    endWindowFlatten: async () => undefined, keepWindowFlatten: () => undefined, stillHoldingFlatten: async () => true }));
vi.mock('../lib/conditional/bracket-policy', () => ({ useBracketPolicy: () => ({}) }));
vi.mock('../lib/conditional/settings', () => ({ getConditionalSettings: () => ({}), useConditionalSettings: () => ({}), setConditionalSettings: vi.fn() }));
vi.mock('../lib/protection-env', () => ({ currentProtectionEnv: () => m.env }));
vi.mock('../lib/server-mode-ready', () => ({ ensureServerMode: async () => undefined }));
vi.mock('../lib/shioaji', () => ({}));
vi.mock('../lib/trade', () => ({ notify: vi.fn() }));
vi.mock('../lib/risk', () => ({ useRiskSettings: () => ({}), setRiskSettings: vi.fn() }));
vi.mock('../lib/privacy', async orig => ({ ...(await orig<typeof import('../lib/privacy')>()), usePrivacyMode: () => false }));
vi.mock('../hooks/use-esc-close', () => ({ useEscClose: () => undefined }));
vi.mock('./alert-system-notify-setting', () => ({ AlertSystemNotifySetting: () => null }));
vi.mock('./background-execution-setting', () => ({ BackgroundExecutionSetting: () => null }));
vi.mock('./conditional-form', () => ({ Seg: () => null }));

const { FlattenDialog } = await import('./conditional-dialogs');
const { __resetFlattenLeftoversForTest, dismissFlattenLeftover, getFlattenLeftovers, settleFlattenLeftover } = await import('../lib/conditional/flatten-leftovers');
const { projectRows } = await import('../lib/conditional/rows');

const held = (code: string) => ({ account: S, code, action: 'Sell' as const, quantity: 1000, market: 'stock' as const });
const result = (over: Partial<FlattenResult>): FlattenResult => ({ stopped: 0, cancelled: 0, cancelFailed: [], sent: [], notSent: [], skipped: [], remaining: [], ...over });
/** The close of `code` got no answer; the positions still show it. */
const unknown = (code: string) => ({ notSent: [`${code}：結果不明，請核對委託，勿直接重送（timeout）`], unsettled: [{ account: S, code }], remaining: [held(code)] });
const WARNING = '2890 前一張平倉結果不明';

const text = (n: ReactTestInstance): string => n.children.map(c => typeof c === 'string' ? c : text(c)).join('');
const button = (r: ReactTestRenderer, label: string) => r.root.findAllByType('button').find(b => text(b) === label);
/** Half a second after the last change: a double-click never passes. */
const click = (r: ReactTestRenderer, label: string) => act(async () => { vi.advanceTimersByTime(500); button(r, label)!.props.onClick(); });
const sentCodes = () => m.execute.mock.calls.map(c => c[0].codes);

async function open(): Promise<ReactTestRenderer> {
    let r!: ReactTestRenderer;
    await act(async () => { r = create(createElement(FlattenDialog, { contract: null, rows: [], onClose: () => undefined })); });
    return r;
}
/** 全平並取消 of the account, both clicks. */
async function flatten(r: ReactTestRenderer) {
    await click(r, '確認全平');
    vi.advanceTimersByTime(500);
    await click(r, '再按一次：確認全平');
}

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.useFakeTimers();
    __resetFlattenLeftoversForTest();
    m.env = 'srv|production';
    m.execute.mockReset().mockResolvedValue(result({}));
    m.preview.mockReset().mockResolvedValue({ positions: [{ id: 1, code: '2890', direction: 'Buy', quantity: 1000, cond: 'Cash', price: 1, last_price: 1, pnl: 0, account: S }], trades: [], failed: [] });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it('再平倉剩餘部位 leaves out the product whose close is unknown and names it', async () => {
    m.execute.mockResolvedValueOnce(result({ ...unknown('2890'), sent: [held('2317')], remaining: [held('2890'), held('2317')] }));
    const r = await open();
    await flatten(r);
    expect(text(r.root)).toContain(`${WARNING}，請先核對委託`);
    m.execute.mockClear().mockResolvedValueOnce(result({ sent: [held('2317')] }));
    await click(r, '再平倉剩餘部位');
    expect(sentCodes()).toEqual([['2317']]);
    // still held, still named, and nothing left to send again
    expect(text(r.root)).toContain('2890 仍有');
    expect(text(r.root)).toContain(WARNING);
    expect(button(r, '再平倉剩餘部位')).toBeUndefined();
});

it('only an unknown close is left: 再平倉 is not offered until the user has checked it', async () => {
    m.execute.mockResolvedValueOnce(result(unknown('2890')));
    const r = await open();
    await flatten(r);
    expect(button(r, '再平倉剩餘部位')).toBeUndefined();
    await act(async () => { dismissFlattenLeftover(getFlattenLeftovers()[0]!.id); }); // 我已核對
    m.execute.mockClear();
    await click(r, '再平倉剩餘部位');
    expect(sentCodes()).toEqual([['2890']]);
});

it('a close sent again whose answer is lost too is not offered a third time', async () => {
    m.execute.mockResolvedValueOnce(result({ sent: [held('2890')], remaining: [held('2890')] }));
    const r = await open();
    await flatten(r);
    m.execute.mockResolvedValueOnce(result(unknown('2890')));
    await click(r, '再平倉剩餘部位');
    expect(text(r.root)).toContain(WARNING);
    expect(button(r, '再平倉剩餘部位')).toBeUndefined();
});

it('the panel row offers 我已核對, not 再平倉; a close with a known result keeps 再平倉', async () => {
    m.execute.mockResolvedValueOnce(result({ ...unknown('2890'), sent: [held('2317')], remaining: [held('2890'), held('2317')] }));
    await flatten(await open());
    const { rows } = projectRows({ triggers: [], brackets: [], exits: [], ended: [], pendingConfirm: [], feedMissing: [], executing: true,
        envNow: m.env, streamLive: true, now: Date.now(), leftovers: getFlattenLeftovers() });
    const of = (code: string) => rows.find(x => x.code === code)!;
    expect(of('2890').actions).toMatchObject({ retry: false, acknowledge: true });
    expect(of('2890').status.text).toContain('請先核對委託');
    expect(of('2317').actions).toMatchObject({ retry: true, acknowledge: true });
});

it('a new 全平並取消 warns first and still works; not in another mode, and not after a known result', async () => {
    expect(text((await open()).root)).not.toContain(WARNING);
    m.execute.mockResolvedValueOnce(result(unknown('2890')));
    await flatten(await open());
    m.env = 'srv|simulation';
    expect(text((await open()).root)).not.toContain(WARNING);
    m.env = 'srv|production';
    const again = await open();
    expect(text(again.root)).toContain(`${WARNING}，可能已成立，請先核對委託`);
    m.execute.mockClear().mockResolvedValueOnce(result({ sent: [held('2890')] }));
    await flatten(again);
    expect(m.execute).toHaveBeenCalledTimes(1);
    expect(text((await open()).root)).not.toContain(WARNING);
});

it('a close that waits for the 13:30 match is not sent again; the open result follows its end', async () => {
    const close = { ...held('2317'), orders: [{ id: 'o1', unit: 1000 }], rests: true, auction: true };
    m.execute.mockResolvedValueOnce(result({ sent: [held('2317')], remaining: [held('2317')], closes: [close] }));
    const r = await open();
    await flatten(r);
    expect(text(r.root)).toContain('2317 的平倉委託還在等撮合');
    expect(button(r, '再平倉剩餘部位')).toBeUndefined();
    await act(async () => { settleFlattenLeftover(getFlattenLeftovers()[0]!.id, 1000); });
    expect(text(r.root)).not.toContain('2317 仍有');
    expect(button(r, '再平倉剩餘部位')).toBeUndefined();
});

it('ended unfilled: 再平倉 is offered again', async () => {
    const close = { ...held('2317'), orders: [{ id: 'o1', unit: 1000 }], rests: true, auction: true };
    m.execute.mockResolvedValueOnce(result({ sent: [held('2317')], remaining: [held('2317')], closes: [close] }));
    const r = await open();
    await flatten(r);
    await act(async () => { settleFlattenLeftover(getFlattenLeftovers()[0]!.id, 0); });
    m.execute.mockClear();
    await click(r, '再平倉剩餘部位');
    expect(sentCodes()).toEqual([['2317']]);
});
