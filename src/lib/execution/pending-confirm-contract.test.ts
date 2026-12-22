// src/lib/execution/pending-confirm-contract.test.ts — wire validation of the
// App ↔ background engine 待確認 contract (#201 ③).

import { describe, expect, it } from 'vitest';
import {
    PENDING_CONFIRM_CHANGED_EVENT,
    PENDING_CONFIRM_COMMAND,
    PENDING_CONFIRM_CONTRACT_VERSION,
    parsePendingConfirmSnapshot,
    parseResolvePendingResult,
    resolutionAllowed,
} from './pending-confirm-contract';

const wireItem = (over: Record<string, unknown> = {}) => ({
    id: 'k-1',
    revision: 3,
    state: 'needsConfirm',
    owner: { kind: 'trigger', id: 't-1', leg: 'stop' },
    order: {
        code: 'TXFK6', name: '台指期 11', action: 'Sell', quantity: 1, quantityUnit: 'contract',
        priceType: 'MKT', price: null, orderType: 'IOC', triggerPrice: 17860,
    },
    account: { accountType: 'F', accountId: '0000001' },
    env: 'http://127.0.0.1:1|simulation',
    tag: 'AB12CD',
    submittedAt: 1_760_000_000_000,
    session: { tradingDay: '2026-10-08', period: 'day' },
    listingChecks: 3,
    lastCheckedAt: 1_760_000_010_000,
    expiredAt: null,
    ...over,
});

describe('pending confirm contract', () => {
    it('names the Tauri commands and event the backend implements', () => {
        expect(PENDING_CONFIRM_COMMAND).toEqual({
            list: 'execution_list_pending_confirm',
            resolve: 'execution_resolve_pending',
        });
        expect(PENDING_CONFIRM_CHANGED_EVENT).toBe('execution://pending-confirm-changed');
        expect(PENDING_CONFIRM_CONTRACT_VERSION).toBe(3);
    });

    it('accepts a well-formed snapshot', () => {
        const snap = parsePendingConfirmSnapshot({ version: 1, runId: 'r', sequence: 1, uncleanShutdown: true, items: [wireItem()] });
        expect(snap.uncleanShutdown).toBe(true);
        expect(snap.items[0]!.order.priceType).toBe('MKT');
        expect(snap.items[0]!.owner).toEqual({ kind: 'trigger', id: 't-1', leg: 'stop' });
    });

    it.each([
        ['wrong version', { version: 4, runId: 'r', sequence: 1, uncleanShutdown: false, items: [] }],
        ['missing items', { version: 1, runId: 'r', sequence: 1, uncleanShutdown: false }],
        ['missing runId', { version: 1, sequence: 1, uncleanShutdown: false, items: [] }],
        ['negative sequence', { version: 1, runId: 'r', sequence: -1, uncleanShutdown: false, items: [] }],
        ['not an object', null],
    ])('rejects %s', (_name, raw) => {
        expect(() => parsePendingConfirmSnapshot(raw)).toThrow();
    });

    const order = (over: Record<string, unknown>) => wireItem({ order: { ...wireItem().order, ...over } });
    it.each<[string, unknown, string | null]>([
        ['unknown state', wireItem({ state: 'retry' }), 'TXFK6'],
        ['bad quantity', order({ quantity: 0 }), 'TXFK6'],
        ['LMT without price', order({ priceType: 'LMT', price: null }), 'TXFK6'],
        ['LMT with zero price', order({ priceType: 'LMT', price: 0 }), 'TXFK6'],
        ['MKT carrying a price', order({ price: 17850 }), 'TXFK6'],
        ['MKP carrying a price', order({ priceType: 'MKP', price: 17850 }), 'TXFK6'],
        ['unknown price type', order({ priceType: 'XYZ' }), 'TXFK6'],
        ['unknown quantity unit', order({ quantityUnit: 'board' }), 'TXFK6'],
        ['bad action', order({ action: 'buy' }), 'TXFK6'],
        ['impossible trading day', wireItem({ session: { tradingDay: '2026-99-99', period: 'day' } }), 'TXFK6'],
        ['bad session', wireItem({ session: { tradingDay: '10/08', period: 'day' } }), 'TXFK6'],
        ['unrenderable time', wireItem({ submittedAt: 1e100 }), 'TXFK6'],
        ['expired without time', wireItem({ state: 'expired', expiredAt: null }), 'TXFK6'],
        ['no order', wireItem({ order: null }), null],
        ['not an object', 'x', null],
    ])('a row with %s never hides the others: it is listed as unreadable', (_name, bad, code) => {
        const snap = parsePendingConfirmSnapshot({ version: 3, runId: 'r', sequence: 1, uncleanShutdown: false, items: [bad, wireItem({ id: 'ok' })] });
        expect(snap.items.map(i => i.id)).toEqual(['ok']);
        expect(snap.unreadable).toMatchObject([{ code }]);
    });

    it('rows sharing an id cannot be decided: both are unreadable, the others stay', () => {
        const snap = parsePendingConfirmSnapshot({ version: 3, runId: 'r', sequence: 1, uncleanShutdown: false,
            items: [wireItem(), wireItem(), wireItem({ id: 'ok' })] });
        expect(snap.items.map(i => i.id)).toEqual(['ok']);
        expect(snap.unreadable).toHaveLength(2);
    });

    it('reads a range market order (MKP), which carries no price', () => {
        const snap = parsePendingConfirmSnapshot({ version: 3, runId: 'r', sequence: 1, uncleanShutdown: false, items: [order({ priceType: 'MKP' })] });
        expect(snap.items[0]!.order).toMatchObject({ priceType: 'MKP', price: null });
        expect(snap.unreadable).toEqual([]);
    });

    it('only lets each state take its own resolutions', () => {
        expect(resolutionAllowed('needsConfirm', 'confirmedSent')).toBe(true);
        expect(resolutionAllowed('needsConfirm', 'confirmedNotSent')).toBe(true);
        expect(resolutionAllowed('needsConfirm', 'acknowledgeExpired')).toBe(false);
        expect(resolutionAllowed('expired', 'acknowledgeExpired')).toBe(true);
        expect(resolutionAllowed('expired', 'confirmedSent')).toBe(false);
        expect(resolutionAllowed('expired', 'confirmedNotSent')).toBe(false);
    });

    it('parses resolve results, including a refusal with the fresh snapshot', () => {
        const snapshot = { version: 1, runId: 'r', sequence: 1, uncleanShutdown: false, items: [] };
        expect(parseResolvePendingResult({ ok: true, snapshot }).ok).toBe(true);
        const refused = parseResolvePendingResult({ ok: false, reason: 'stale', snapshot });
        expect(refused).toMatchObject({ ok: false, reason: 'stale' });
        expect(() => parseResolvePendingResult({ ok: false, reason: 'resend', snapshot })).toThrow();
    });
});

describe('contract v2: rearm in the new session', () => {
    it('reads v2 snapshots with the trigger condition, and still reads v1', () => {
        expect(PENDING_CONFIRM_CONTRACT_VERSION).toBe(3);
        const v2 = parsePendingConfirmSnapshot({ version: 2, runId: 'r', sequence: 1, uncleanShutdown: false,
            items: [wireItem({ order: { ...wireItem().order, triggerCondition: 'below' } })] });
        expect(v2.items[0]!.order.triggerCondition).toBe('below');
        const withBroker = parsePendingConfirmSnapshot({ version: 2, runId: 'r', sequence: 1, uncleanShutdown: false,
            items: [wireItem({ account: { accountType: 'F', accountId: '0000001', brokerId: 'F002000' } })] });
        expect(withBroker.items[0]!.account.brokerId).toBe('F002000');
        expect(v2.items[0]!.account.brokerId).toBeNull();
        expect(v2.items[0]!.rearmed).toBeNull();
        const unfinished = parsePendingConfirmSnapshot({ version: 2, runId: 'r', sequence: 1, uncleanShutdown: false,
            items: [wireItem({ rearmed: { programId: 'rearm:x:1', quantity: 2, working: true } })] });
        expect(unfinished.items[0]!.rearmed).toEqual({ programId: 'rearm:x:1', quantity: 2, working: true });
        const v1 = parsePendingConfirmSnapshot({ version: 1, runId: 'r', sequence: 1, uncleanShutdown: false, items: [wireItem()] });
        expect(v1.version).toBe(1);
        expect(v1.items[0]!.order.triggerCondition).toBeNull();
        expect(() => parsePendingConfirmSnapshot({ version: 4, runId: 'r', sequence: 1, uncleanShutdown: false, items: [] })).toThrow();
        expect(parsePendingConfirmSnapshot({ version: 2, runId: 'r', sequence: 1, uncleanShutdown: false,
            items: [wireItem({ order: { ...wireItem().order, triggerCondition: 'sideways' } })] })).toMatchObject({ items: [], unreadable: [{ code: 'TXFK6' }] });
    });

    it('only an expired item can be rearmed, and new refusals are understood', () => {
        expect(resolutionAllowed('expired', 'rearmInNewSession')).toBe(true);
        expect(resolutionAllowed('needsConfirm', 'rearmInNewSession')).toBe(false);
        const snapshot = { version: 2, runId: 'r', sequence: 1, uncleanShutdown: false, items: [] };
        for (const reason of ['notEnabled', 'invalidRequest', 'rearmFailed', 'rearmInProgress']) {
            expect(parseResolvePendingResult({ ok: false, reason, snapshot })).toMatchObject({ ok: false, reason });
        }
    });
});

describe('v3: 我已自行處理', () => {
    it('is allowed in every state of a v3 snapshot only', async () => {
        const { canMarkHandled, resolutionAllowed } = await import('./pending-confirm-contract');
        expect(resolutionAllowed('needsConfirm', 'handledByUser')).toBe(true);
        expect(resolutionAllowed('expired', 'handledByUser')).toBe(true);
        expect(canMarkHandled({ version: 3 })).toBe(true);
        expect(canMarkHandled({ version: 2 })).toBe(false);
    });
});
