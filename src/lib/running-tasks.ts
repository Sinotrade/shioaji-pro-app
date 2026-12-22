// src/lib/running-tasks.ts — what a panel keeps doing by itself while it is
// open (組合單到價, 鋪單跟隨), in every window, so the main window can say
// what stops when the App quits. Display only: nothing is started from here.

import { useEffect } from 'react';
import { getApiBase } from './runtime';

export type RunningTask = '組合單到價' | '鋪單跟隨';
type Message = { from: string; tasks: RunningTask[] } | { ask: true };

const me = Math.random().toString(36).slice(2);
const mine = new Map<object, RunningTask>();
const others = new Map<string, RunningTask[]>();
const listeners = new Set<() => void>();
let all: RunningTask[] = [];

const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`sj-running-tasks:${getApiBase()}`) : null;
const post = (message: Message) => channel?.postMessage(message);
const tell = () => post({ from: me, tasks: [...mine.values()] });
const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
const lockOf = (id: string) => `sj-running-tasks:${id}`;

function changed() {
    all = [...mine.values(), ...[...others.values()].flat()];
    for (const l of listeners) l();
}

channel?.addEventListener('message', (event: MessageEvent<Message>) => {
    const m = event.data;
    if ('ask' in m) { if (mine.size) tell(); return; }
    // the sender holds its lock while its window is open: a window that was
    // closed says nothing, but its lock comes free
    if (!others.has(m.from)) {
        locks?.request(lockOf(m.from), () => { others.delete(m.from); changed(); }).catch(() => undefined);
    }
    others.set(m.from, m.tasks);
    changed();
});
post({ ask: true }); // this window may have been reloaded

export function getRunningTasks(): readonly RunningTask[] {
    return all;
}
export function subscribeRunningTasks(l: () => void): () => void {
    listeners.add(l);
    return () => { listeners.delete(l); };
}

let held = false;
/** Tell the other windows, once this window holds its lock. */
function announce() {
    if (held || !locks) { tell(); return; }
    held = true;
    locks.request(lockOf(me), () => { tell(); return new Promise<void>(() => undefined); }).catch(() => tell());
}

export function startRunningTask(task: RunningTask): () => void {
    const key = {};
    mine.set(key, task);
    changed();
    announce();
    return () => {
        if (!mine.delete(key)) return;
        changed();
        tell();
    };
}

export function useRunningTask(task: RunningTask, on: boolean): void {
    useEffect(() => (on ? startRunningTask(task) : undefined), [task, on]);
}
