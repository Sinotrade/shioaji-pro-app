// src/lib/conditional/quit-guard.ts — asks before the App quits while
// conditions are watched: nothing watches them once it is closed, so a stop
// would not fire. The App asks this (main) window; no answer in time quits,
// so a hung page never blocks quitting (the App then asks by itself if the
// last report says something is watched). Closing the window only hides it and
// asks nothing.

import { getBrackets } from '../bracket';
import { isLive, type BracketPlan } from '../bracket-core';
import { getBackgroundPrograms } from '../execution/background';
import { bracketViews, type BracketView } from '../execution/bracket-contract';
import { runningSpreadExecutions } from '../odd-spread-service';
import { currentProtectionEnv, envBase } from '../protection-env';
import { getApiBase } from '../runtime';
import { getRunningTasks } from '../running-tasks';
import { isTauri, restartAndInstallUpdate } from '../tauri';
import { getDisplayTriggers, type TriggerOrder } from '../trigger-engine';

export interface Armed {
    /** conditions that would fire now (one OCO pair or bracket is one) */
    total: number;
    /** of them, those that protect a position: 停損停利 */
    protective: number;
    /** other orders that run by themselves, e.g. 「1 個鋪單跟隨」 */
    running: { name: string; count: number }[];
}

/** Counted as the 條件單管理 panel lists them, without what would not fire
 * now: paused, stopped, waiting for the user (待確認), of another server or
 * mode; price alerts send nothing. While the mode is unknown, everything of
 * this server counts: it is watched again once the mode is known. */
export function countArmed(s: {
    triggers: readonly TriggerOrder[];
    brackets: readonly BracketPlan[];
    bgBrackets: readonly BracketView[];
    envNow: string | null;
    base: string;
    /** panels that keep sending: one name each */
    tasks: readonly string[];
    spreads: number;
}): Armed {
    const here = (env: string | undefined) => env !== undefined && (s.envNow ? env === s.envNow : envBase(env) === s.base);
    const protects = new Map<string, boolean>(); // condition → protective
    for (const t of s.triggers) {
        if (t.kind === 'alert' || !here(t.env) || t.pending || t.suspended || t.paused) continue;
        const key = t.bracketId ? `bracket:${t.bracketId}` : t.group ? `oco:${t.group}` : t.id;
        const protective = !!t.bracketId || (t.role !== 'entry' && !t.time);
        protects.set(key, protective || protects.get(key) === true);
    }
    for (const b of s.brackets) {
        // no fill yet: its protection starts with the first one
        if (here(b.env) && isLive(b) && !b.exit && !b.entryClosed) protects.set(`bracket:${b.id}`, true);
    }
    for (const v of s.bgBrackets) {
        // a paused program holds entries only: its protection keeps watching
        if (here(v.env) && v.held !== 'envMismatch' && (v.state === 'protected' || (v.state === 'waitingEntry' && !v.paused))) {
            protects.set(`bg:${v.programId}:${v.levelId}`, true);
        }
    }
    const running = ['組合單到價', '鋪單跟隨'].map(name => ({ name, count: s.tasks.filter(t => t === name).length }));
    running.push({ name: '兩腳價差單', count: s.spreads });
    return {
        total: protects.size, protective: [...protects.values()].filter(Boolean).length,
        running: running.filter(r => r.count > 0),
    };
}

export function armedNow(): Armed {
    return countArmed({
        triggers: getDisplayTriggers(), brackets: getBrackets(), bgBrackets: bracketViews(getBackgroundPrograms()),
        envNow: currentProtectionEnv(), base: getApiBase(), tasks: getRunningTasks(), spreads: runningSpreadExecutions(),
    });
}

/** 「至少」: a futures condition does not tell whether it opens or closes. */
export function protectiveText(a: Armed): string | null {
    if (a.protective === 0) return null;
    return a.protective === a.total ? '都是停損停利。' : `其中至少 ${a.protective} 張是停損停利。`;
}

const runningCount = (a: Armed) => a.running.reduce((sum, r) => sum + r.count, 0);

export function leaveTitle(a: Armed): string {
    return a.total > 0 ? `還有 ${a.total} 張條件單在盯價` : `還有 ${runningCount(a)} 個自動下單在執行`;
}

export function runningText(a: Armed): string | null {
    if (!a.running.length) return null;
    const list = a.running.map(r => `${r.count} 個${r.name}`).join('、');
    return a.total > 0 ? `另有 ${list}在執行，也會停止。已送出的委託仍有效。` : `${list}在執行，會停止。已送出的委託仍有效。`;
}

let latest = '';
let sent = '';
let sending = false;
/** Tells the App what stops with it, so it can ask by itself when this page
 * is too slow to answer. One at a time, the newest last; a failed one goes
 * again with the next change (an older App does not know the command). */
export async function reportArmed(a: Armed): Promise<void> {
    if (!isTauri) return;
    latest = JSON.stringify({ conditions: a.total, tasks: runningCount(a) });
    if (sending) return;
    sending = true;
    try {
        while (sent !== latest) {
            const next = latest;
            const { invoke } = await import('@tauri-apps/api/core');
            await invoke('app_quit_watched', { watched: JSON.parse(next) });
            sent = next;
        }
    } catch {
        // see above
    } finally {
        sending = false;
    }
}

export interface LeaveAsk { why: 'quit' | 'update'; armed: Armed }

let ask: (LeaveAsk & { answer: (leave: boolean) => void }) | null = null;
const listeners = new Set<() => void>();
const changed = () => { for (const l of listeners) l(); };

export function getLeaveAsk(): LeaveAsk | null {
    return ask;
}
export function subscribeLeaveAsk(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}
export function answerLeave(leave: boolean): void {
    const now = ask;
    ask = null;
    changed();
    now?.answer(leave);
}

/** true: leave now. Asks only while something is watched; a newer question
 * takes the place of an open one (which then answers no). */
export function confirmLeaving(why: LeaveAsk['why'], armed: Armed = armedNow()): Promise<boolean> {
    if (armed.total + runningCount(armed) === 0) return Promise.resolve(true);
    ask?.answer(false);
    return new Promise(resolve => {
        ask = { why, armed, answer: resolve };
        changed();
    });
}

/** 「重新啟動並更新」: the same question first. */
export async function updateAfterConfirm(): Promise<void> {
    if (await confirmLeaving('update')) await restartAndInstallUpdate();
}

/** Main window: answers the App's quit requests (選單列「結束」, ⌘Q). */
export async function listenQuitRequests(): Promise<() => void> {
    if (!isTauri) return () => undefined;
    const { listen } = await import('@tauri-apps/api/event');
    const { invoke } = await import('@tauri-apps/api/core');
    // the user already chose to stay in the App's own question
    const cancelled = await listen('quit-cancelled', () => { if (ask?.why === 'quit') answerLeave(false); });
    const requested = await listen<number>('quit-requested', event => {
        const reply = (answer: 'asking' | 'quit' | 'stay') =>
            invoke('app_quit_answer', { id: event.payload, answer });
        void (async () => {
            const armed = armedNow();
            // the App waits for the user only once it knows the question is open
            if (armed.total + runningCount(armed) > 0) {
                try {
                    await reply('asking');
                } catch {
                    // the App asks by itself, or was already answered: one question only
                    if (ask?.why === 'quit') answerLeave(false);
                    return;
                }
            }
            await reply(await confirmLeaving('quit', armed) ? 'quit' : 'stay');
        })().catch(() => undefined); // no answer: the App asks or quits by itself
    });
    return () => { requested(); cancelled(); };
}
