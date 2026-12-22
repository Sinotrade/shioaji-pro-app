// src/lib/conditional/quit-guard.ts — asks before the App quits while
// conditions are watched: nothing watches them once it is closed, so a stop
// would not fire. The App asks this (main) window; no answer in time quits,
// so a hung page never blocks quitting. Closing the window only hides it and
// asks nothing.

import { getBrackets } from '../bracket';
import { isLive, type BracketPlan } from '../bracket-core';
import { getBackgroundPrograms } from '../execution/background';
import { bracketViews, type BracketView } from '../execution/bracket-contract';
import { currentProtectionEnv } from '../protection-env';
import { isTauri, restartAndInstallUpdate } from '../tauri';
import { getDisplayTriggers, type TriggerOrder } from '../trigger-engine';

export interface Armed {
    /** conditions that would fire now (one OCO pair or bracket is one) */
    total: number;
    /** of them, those that protect a position: 停損停利 */
    protective: number;
}

/** Counted as the 條件單管理 panel lists them, without what would not fire
 * now: paused, stopped, waiting for the user (待確認), of another server or
 * mode; price alerts send nothing. */
export function countArmed(s: {
    triggers: readonly TriggerOrder[];
    brackets: readonly BracketPlan[];
    bgBrackets: readonly BracketView[];
    envNow: string | null;
}): Armed {
    if (!s.envNow) return { total: 0, protective: 0 };
    const protects = new Map<string, boolean>(); // condition → protective
    for (const t of s.triggers) {
        if (t.kind === 'alert' || t.env !== s.envNow || t.pending || t.suspended || t.paused) continue;
        const key = t.bracketId ? `bracket:${t.bracketId}` : t.group ? `oco:${t.group}` : t.id;
        const protective = !!t.bracketId || (t.role !== 'entry' && !t.time);
        protects.set(key, protective || protects.get(key) === true);
    }
    for (const b of s.brackets) {
        // no fill yet: its protection starts with the first one
        if (b.env === s.envNow && isLive(b) && !b.exit && !b.entryClosed) protects.set(`bracket:${b.id}`, true);
    }
    for (const v of s.bgBrackets) {
        // a paused program holds entries only: its protection keeps watching
        if (v.env === s.envNow && v.held !== 'envMismatch' && (v.state === 'protected' || (v.state === 'waitingEntry' && !v.paused))) {
            protects.set(`bg:${v.programId}:${v.levelId}`, true);
        }
    }
    return { total: protects.size, protective: [...protects.values()].filter(Boolean).length };
}

export function armedNow(): Armed {
    return countArmed({
        triggers: getDisplayTriggers(), brackets: getBrackets(), bgBrackets: bracketViews(getBackgroundPrograms()),
        envNow: currentProtectionEnv(),
    });
}

export function protectiveText(a: Armed): string | null {
    if (a.protective === 0) return null;
    return a.protective === a.total ? '都是停損停利。' : `其中 ${a.protective} 張是停損停利。`;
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
    if (armed.total === 0) return Promise.resolve(true);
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
    return listen<number>('quit-requested', event => {
        const reply = (answer: 'asking' | 'quit' | 'stay') =>
            invoke('app_quit_answer', { id: event.payload, answer });
        void (async () => {
            const armed = armedNow();
            // the App waits for the user only once it knows the question is open
            if (armed.total > 0) await reply('asking');
            await reply(await confirmLeaving('quit', armed) ? 'quit' : 'stay');
        })().catch(() => undefined); // no answer: the App quits by itself
    });
}
