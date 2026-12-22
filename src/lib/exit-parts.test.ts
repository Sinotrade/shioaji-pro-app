// 自動拆單的出場紀錄：一張出場單、幾筆委託
import { expect, it } from 'vitest';
import { applyExitFill, endExitParts, exitLeaving, exitLotsToSend, exitOrderIds, settleExitPart, startExitPart, updateExitOrder, type BracketExit } from './bracket-core';

const T = 1_000;
const exit = (quantity: number): BracketExit => ({ status: 'sending', kind: 'stop', quantity, filled: 0, fills: {}, at: 0 });
const sent = (e: BracketExit, quantity: number, orderId: string) => settleExitPart(startExitPart(e, quantity, T), { orderId }, T);
const fill = (e: BracketExit, orderId: string, quantity: number, key = `${orderId}-1`) =>
    updateExitOrder(e, orderId, T, x => applyExitFill(x, { orderId, key, quantity } as never, T));

it('stays open, with every lot reserved, while parts are still to be sent', () => {
    let e = fill(sent(exit(12), 5, 'a'), 'a', 5);
    expect([e.status, e.quantity, e.filled, exitLotsToSend(e), exitLeaving(e)]).toEqual(['working', 12, 5, 7, true]);
    e = startExitPart(e, 5, T);
    expect([exitLotsToSend(e), exitLeaving(e)]).toEqual([2, true]);
});

it('is filled only when every part is', () => {
    let e = [['a', 5], ['b', 5], ['c', 2]].reduce((x, [id, q]) => sent(x, q as number, id as string), exit(12));
    expect([exitOrderIds(e), e.orderId, exitLeaving(e)]).toEqual([['a', 'b', 'c'], 'a', false]);
    e = fill(fill(e, 'a', 5), 'c', 2);
    expect([e.status, e.filled]).toEqual(['working', 7]);
    e = fill(e, 'b', 5);
    expect([e.status, e.filled, Object.values(e.fills).reduce((s, n) => s + n, 0)]).toEqual(['filled', 12, 12]);
});

it('a refused part ends the exit at what went out', () => {
    const e = endExitParts(settleExitPart(startExitPart(sent(exit(12), 5, 'a'), 5, T), 'not-sent', T), T, '已送 5 口');
    expect([e.quantity, e.status, e.detail, e.parts?.length]).toEqual([5, 'working', '已送 5 口', 1]);
    expect(fill(e, 'a', 5).status).toBe('filled');
});

it('an unknown part leaves the exit unknown and keeps its lots, whatever the others did', () => {
    const e = endExitParts(settleExitPart(startExitPart(sent(exit(12), 5, 'a'), 5, T), { unknown: undefined }, T), T, '不明');
    expect([e.quantity, e.status]).toEqual([10, 'unknown']);
    expect(fill(e, 'a', 5)).toMatchObject({ status: 'unknown', filled: 5 });
});
