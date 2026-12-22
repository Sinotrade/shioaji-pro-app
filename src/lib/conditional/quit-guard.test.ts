import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = 'srv|simulation';
const m = vi.hoisted(() => ({
    triggers: [] as unknown[], brackets: [] as unknown[], views: [] as unknown[], env: 'srv|simulation' as string | null,
    invoke: vi.fn(async (..._: unknown[]) => undefined), update: vi.fn(async () => undefined),
    onQuit: null as null | ((e: { payload: number }) => void),
}));
vi.mock('../trigger-engine', () => ({ getDisplayTriggers: () => m.triggers }));
vi.mock('../bracket', () => ({ getBrackets: () => m.brackets }));
vi.mock('../execution/background', () => ({ getBackgroundPrograms: () => [] }));
vi.mock('../execution/bracket-contract', () => ({ bracketViews: () => m.views }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => m.env }));
vi.mock('../tauri', () => ({ isTauri: true, restartAndInstallUpdate: m.update }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: m.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, cb: (e: { payload: number }) => void) => {
    expect(name).toBe('quit-requested');
    m.onQuit = cb;
    return () => { m.onQuit = null; };
} }));

const { answerLeave, armedNow, getLeaveAsk, listenQuitRequests, protectiveText, updateAfterConfirm } = await import('./quit-guard');

const stop = (id: string, more = {}) => ({ id, env: ENV, kind: 'stop', code: 'TXFJ6', condition: 'below', price: 1, action: 'Sell', quantity: 1, ...more });
const plan = (id: string, more = {}) => ({ id, env: ENV, quantity: 1, filled: 0, fills: {}, entryClosed: false, exit: null, issues: [], ...more });
const view = (levelId: string, more = {}) => ({ programId: 'p', levelId, env: ENV, state: 'protected', paused: false, held: null, ...more });
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => { m.triggers = []; m.brackets = []; m.views = []; m.env = ENV; m.invoke.mockClear(); m.update.mockClear(); });
afterEach(() => { if (getLeaveAsk()) answerLeave(false); });

describe('what counts', () => {
    it('counts only conditions that would fire', () => {
        m.triggers = [
            stop('a'), stop('entry', { role: 'entry' }), stop('time', { time: { kind: 'flatten', at: 1 } }),
            stop('paused', { paused: true }), stop('waiting', { pending: { price: 1, at: 1 } }), stop('off', { suspended: '帳戶不在' }),
            stop('alert', { kind: 'alert' }), stop('other', { env: 'srv|production' }),
        ];
        expect(armedNow()).toEqual({ total: 3, protective: 1 });
    });

    it('counts an OCO pair and a bracket once, also before its first fill', () => {
        m.triggers = [stop('s', { group: 'g' }), stop('t', { group: 'g', kind: 'take' }),
            stop('b1s', { group: 'b1', bracketId: 'b1' }), stop('b1t', { group: 'b1', bracketId: 'b1', kind: 'take' })];
        m.brackets = [plan('b1', { filled: 1, fills: { x: 1 } }), plan('b2'), plan('closed', { entryClosed: true }), plan('other', { env: 'srv|production' })];
        expect(armedNow()).toEqual({ total: 3, protective: 3 });
    });

    it('background brackets: a pause holds the entry, not the protection', () => {
        m.views = [view('l0'), view('l1', { paused: true }), view('l2', { state: 'waitingEntry' }), view('l3', { state: 'waitingEntry', paused: true }),
            view('l4', { state: 'needsConfirm' }), view('l5', { state: 'done' }), view('l6', { held: 'envMismatch' })];
        expect(armedNow()).toEqual({ total: 3, protective: 3 });
    });

    it('nothing is watched while the server mode is unknown', () => {
        m.triggers = [stop('a')];
        m.env = null;
        expect(armedNow().total).toBe(0);
    });

    it('says in one line what they protect', () => {
        expect(protectiveText({ total: 3, protective: 2 })).toBe('其中 2 張是停損停利。');
        expect(protectiveText({ total: 2, protective: 2 })).toBe('都是停損停利。');
        expect(protectiveText({ total: 2, protective: 0 })).toBeNull();
    });
});

describe('quit', () => {
    it('quits at once when nothing is watched', async () => {
        await listenQuitRequests();
        m.onQuit!({ payload: 1 });
        await flush();
        expect(getLeaveAsk()).toBeNull();
        expect(m.invoke.mock.calls).toEqual([['app_quit_answer', { id: 1, answer: 'quit' }]]);
    });

    it('asks first, and does what the user chose', async () => {
        m.triggers = [stop('a')];
        await listenQuitRequests();
        m.onQuit!({ payload: 2 });
        await flush();
        expect(getLeaveAsk()).toMatchObject({ why: 'quit', armed: { total: 1, protective: 1 } });
        expect(m.invoke.mock.calls).toEqual([['app_quit_answer', { id: 2, answer: 'asking' }]]);
        answerLeave(false);
        await flush();
        expect(m.invoke).toHaveBeenLastCalledWith('app_quit_answer', { id: 2, answer: 'stay' });
        m.onQuit!({ payload: 3 });
        await flush();
        answerLeave(true);
        await flush();
        expect(m.invoke).toHaveBeenLastCalledWith('app_quit_answer', { id: 3, answer: 'quit' });
        expect(getLeaveAsk()).toBeNull();
    });

    it('a second quit press keeps one question open', async () => {
        m.triggers = [stop('a')];
        await listenQuitRequests();
        m.onQuit!({ payload: 4 });
        await flush();
        m.onQuit!({ payload: 5 });
        await flush();
        expect(m.invoke).toHaveBeenCalledWith('app_quit_answer', { id: 4, answer: 'stay' });
        answerLeave(true);
        await flush();
        expect(m.invoke).toHaveBeenLastCalledWith('app_quit_answer', { id: 5, answer: 'quit' });
    });
});

describe('restart for an update', () => {
    it('installs only after the answer', async () => {
        m.triggers = [stop('a')];
        void updateAfterConfirm();
        await flush();
        expect(getLeaveAsk()).toMatchObject({ why: 'update' });
        answerLeave(false);
        await flush();
        expect(m.update).not.toHaveBeenCalled();
        void updateAfterConfirm();
        await flush();
        answerLeave(true);
        await flush();
        expect(m.update).toHaveBeenCalledOnce();
    });

    it('installs at once when nothing is watched', async () => {
        await updateAfterConfirm();
        expect(m.update).toHaveBeenCalledOnce();
    });
});
