import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = 'srv|simulation';
const m = vi.hoisted(() => ({
    triggers: [] as unknown[], brackets: [] as unknown[], views: [] as unknown[], env: 'srv|simulation' as string | null, tasks: [] as string[], spreads: 0,
    invoke: vi.fn(async (..._: unknown[]) => undefined), update: vi.fn(async () => undefined),
    onCancelled: null as null | (() => void),
    onQuit: null as null | ((e: { payload: number }) => void),
}));
vi.mock('../trigger-engine', () => ({ getDisplayTriggers: () => m.triggers }));
vi.mock('../bracket', () => ({ getBrackets: () => m.brackets }));
vi.mock('../execution/background', () => ({ getBackgroundPrograms: () => [] }));
vi.mock('../execution/bracket-contract', () => ({ bracketViews: () => m.views }));
vi.mock('../protection-env', () => ({ currentProtectionEnv: () => m.env, envBase: (env: string) => env.split('|')[0] }));
vi.mock('../runtime', () => ({ getApiBase: () => 'srv' }));
vi.mock('../running-tasks', () => ({ getRunningTasks: () => m.tasks }));
vi.mock('../odd-spread-service', () => ({ runningSpreadExecutions: () => m.spreads }));
vi.mock('../tauri', () => ({ isTauri: true, restartAndInstallUpdate: m.update }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: m.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: async (name: string, cb: (e: { payload: number }) => void) => {
    if (name === 'quit-cancelled') { m.onCancelled = cb as unknown as () => void; return () => undefined; }
    expect(name).toBe('quit-requested');
    m.onQuit = cb;
    return () => { m.onQuit = null; };
} }));

const { answerLeave, armedNow, getLeaveAsk, leaveTitle, listenQuitRequests, protectiveText, reportArmed, runningText, updateAfterConfirm } = await import('./quit-guard');

const stop = (id: string, more = {}) => ({ id, env: ENV, kind: 'stop', code: 'TXFJ6', condition: 'below', price: 1, action: 'Sell', quantity: 1, ...more });
const plan = (id: string, more = {}) => ({ id, env: ENV, quantity: 1, filled: 0, fills: {}, entryClosed: false, exit: null, issues: [], ...more });
const view = (levelId: string, more = {}) => ({ programId: 'p', levelId, env: ENV, state: 'protected', paused: false, held: null, ...more });
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

beforeEach(() => { m.triggers = []; m.brackets = []; m.views = []; m.env = ENV; m.tasks = []; m.spreads = 0; m.invoke.mockClear(); m.update.mockClear(); });
afterEach(() => { if (getLeaveAsk()) answerLeave(false); });

describe('what counts', () => {
    it('counts only conditions that would fire', () => {
        m.triggers = [
            stop('a'), stop('entry', { role: 'entry' }), stop('time', { time: { kind: 'flatten', at: 1 } }),
            stop('paused', { paused: true }), stop('waiting', { pending: { price: 1, at: 1 } }), stop('off', { suspended: '帳戶不在' }),
            stop('alert', { kind: 'alert' }), stop('other', { env: 'srv|production' }),
        ];
        expect(armedNow()).toMatchObject({ total: 3, protective: 1 });
    });

    it('counts an OCO pair and a bracket once, also before its first fill', () => {
        m.triggers = [stop('s', { group: 'g' }), stop('t', { group: 'g', kind: 'take' }),
            stop('b1s', { group: 'b1', bracketId: 'b1' }), stop('b1t', { group: 'b1', bracketId: 'b1', kind: 'take' })];
        m.brackets = [plan('b1', { filled: 1, fills: { x: 1 } }), plan('b2'), plan('closed', { entryClosed: true }), plan('other', { env: 'srv|production' })];
        expect(armedNow()).toMatchObject({ total: 3, protective: 3 });
    });

    it('background brackets: a pause holds the entry, not the protection', () => {
        m.views = [view('l0'), view('l1', { paused: true }), view('l2', { state: 'waitingEntry' }), view('l3', { state: 'waitingEntry', paused: true }),
            view('l4', { state: 'needsConfirm' }), view('l5', { state: 'done' }), view('l6', { held: 'envMismatch' })];
        expect(armedNow()).toMatchObject({ total: 3, protective: 3 });
    });

    it('while the server mode is unknown, what this server watches still counts', () => {
        m.triggers = [stop('a'), stop('paused', { paused: true }), stop('else', { env: 'other|simulation' })];
        m.brackets = [plan('b')];
        m.env = null;
        expect(armedNow()).toMatchObject({ total: 2, protective: 2 });
    });

    it('names the panels that keep sending', () => {
        m.tasks = ['鋪單跟隨', '組合單到價', '鋪單跟隨'];
        m.spreads = 1;
        const only = armedNow();
        expect(leaveTitle(only)).toBe('還有 4 個自動下單在執行');
        expect(runningText(only)).toBe('1 個組合單到價、2 個鋪單跟隨、1 個兩腳價差單在執行，會停止。已送出的委託仍有效。');
        m.triggers = [stop('a')];
        expect(leaveTitle(armedNow())).toBe('還有 1 張條件單在盯價');
        expect(runningText(armedNow())).toMatch(/^另有 1 個組合單到價/);
    });

    it('says in one line what they protect', () => {
        expect(protectiveText({ total: 3, protective: 2, running: [] })).toBe('其中至少 2 張是停損停利。');
        expect(protectiveText({ total: 2, protective: 2, running: [] })).toBe('都是停損停利。');
        expect(protectiveText({ total: 2, protective: 0, running: [] })).toBeNull();
    });
});

describe('quit', () => {
    it('tells the App the count, only when it changed', async () => {
        m.triggers = [stop('a')];
        await reportArmed(armedNow());
        await reportArmed(armedNow());
        m.tasks = ['鋪單跟隨'];
        const first = reportArmed(armedNow());
        m.triggers = [];
        void reportArmed(armedNow()); // changed while the last one is on its way
        await first;
        expect(m.invoke.mock.calls).toEqual([
            ['app_quit_watched', { watched: { conditions: 1, tasks: 0 } }],
            ['app_quit_watched', { watched: { conditions: 1, tasks: 1 } }],
            ['app_quit_watched', { watched: { conditions: 0, tasks: 1 } }],
        ]);
        m.invoke.mockRejectedValueOnce(new Error('unknown command'));
        m.tasks = [];
        await reportArmed(armedNow());
        await reportArmed(armedNow());
        expect(m.invoke).toHaveBeenCalledTimes(5);
    });

    it('asks for a running panel too, and closes when the App already got the answer', async () => {
        m.tasks = ['組合單到價'];
        await listenQuitRequests();
        m.onQuit!({ payload: 9 });
        await flush();
        expect(getLeaveAsk()).toMatchObject({ why: 'quit', armed: { total: 0 } });
        m.onCancelled!();
        expect(getLeaveAsk()).toBeNull();
    });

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

    it('does not ask a second time while the App asks by itself', async () => {
        m.triggers = [stop('a')];
        await listenQuitRequests();
        m.onQuit!({ payload: 6 }); // asked, then the page hung
        await flush();
        expect(getLeaveAsk()).not.toBeNull();
        m.invoke.mockRejectedValue(new Error('native question open'));
        m.onQuit!({ payload: 7 });
        await flush();
        expect(getLeaveAsk()).toBeNull();
        expect(m.invoke.mock.calls.map(c => c[1])).not.toContainEqual({ id: 7, answer: 'stay' });
        m.invoke.mockReset().mockResolvedValue(undefined);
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
