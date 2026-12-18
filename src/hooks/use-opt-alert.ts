// src/hooks/use-opt-alert.ts — 選擇權提醒（面板 optalert）：設定與提醒狀態（存在這台電腦的瀏覽器）、盯盤
//
// 設定、今天提醒過哪幾級、還沒按 X 的提醒都存在 localStorage：重新整理不會重跳、也不會不見；
// 開好幾個分頁時靠 storage 事件同步（一個分頁按 X，其他分頁的跑馬燈也收掉）。

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useQuote } from './use-stream';
import {
    DEFAULT_SETTINGS,
    SOURCE_CODE,
    SOURCE_LABEL,
    alertLine,
    evaluate,
    makeAlert,
    normSettings,
    readingFromIndex,
    readingFromTick,
    twParts,
    windowState,
    type AlertItem,
    type DayState,
    type OptAlertSettings,
    type Reading,
    type WindowState,
} from '../lib/opt-alert';
import { notify } from '../lib/trade';

const KEY_SETTINGS = 'sj-optalert-settings';
const KEY_DAY = 'sj-optalert-day';
const KEY_ACTIVE = 'sj-optalert-active';
const ACTIVE_MAX = 30;

export interface OptAlertSnapshot {
    settings: OptAlertSettings;
    day: DayState | null;
    active: AlertItem[];
}

function readJson(key: string): unknown {
    try {
        const s = localStorage.getItem(key);
        return s ? (JSON.parse(s) as unknown) : null;
    } catch {
        return null;
    }
}

function writeJson(key: string, v: unknown) {
    try {
        localStorage.setItem(key, JSON.stringify(v));
    } catch {
        /* 私密視窗、空間滿：這次照樣提醒，只是重新整理後不記得 */
    }
}

function normDay(raw: unknown): DayState | null {
    const r = raw as Partial<DayState> | null;
    if (!r || typeof r.date !== 'string') return null;
    const nums = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is number => typeof x === 'number' && Number.isFinite(x)) : []);
    return { date: r.date, down: nums(r.down), up: nums(r.up) };
}

function normActive(raw: unknown): AlertItem[] {
    if (!Array.isArray(raw)) return [];
    return raw
        .filter((a): a is AlertItem => !!a && typeof a === 'object' && typeof (a as AlertItem).id === 'string' && typeof (a as AlertItem).at === 'number')
        .slice(-ACTIVE_MAX);
}

function load(): OptAlertSnapshot {
    return { settings: normSettings(readJson(KEY_SETTINGS) ?? DEFAULT_SETTINGS), day: normDay(readJson(KEY_DAY)), active: normActive(readJson(KEY_ACTIVE)) };
}

let snap: OptAlertSnapshot | null = null;
const listeners = new Set<() => void>();
let storageHooked = false;

function current(): OptAlertSnapshot {
    snap ??= load();
    return snap;
}

function emit(next: OptAlertSnapshot) {
    snap = next;
    listeners.forEach((l) => l());
}

function subscribe(l: () => void) {
    listeners.add(l);
    if (!storageHooked && typeof window !== 'undefined') {
        storageHooked = true;
        window.addEventListener('storage', (e) => {
            if (e.key === null || e.key === KEY_SETTINGS || e.key === KEY_DAY || e.key === KEY_ACTIVE) emit(load());
        });
    }
    return () => {
        listeners.delete(l);
    };
}

export function useOptAlertStore(): OptAlertSnapshot {
    return useSyncExternalStore(subscribe, current, current);
}

/** 兩聲短嗶（瀏覽器不給放聲音就算了） */
function beep() {
    try {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        void ctx.resume?.();
        for (const [i, f] of [880, 660].entries()) {
            const t0 = ctx.currentTime + i * 0.35;
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.type = 'sine';
            o.frequency.value = f;
            g.gain.setValueAtTime(0.0001, t0);
            g.gain.exponentialRampToValueAtTime(0.25, t0 + 0.02);
            g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.3);
            o.connect(g).connect(ctx.destination);
            o.start(t0);
            o.stop(t0 + 0.32);
        }
        setTimeout(() => void ctx.close?.(), 1200);
    } catch {
        /* 沒有聲音裝置 */
    }
}

function pushActive(items: AlertItem[]) {
    const s = current();
    const ids = new Set(items.map((a) => a.id));
    const active = [...s.active.filter((a) => !ids.has(a.id)), ...items].slice(-ACTIVE_MAX);
    writeJson(KEY_ACTIVE, active);
    emit({ ...s, active });
}

export const optAlert = {
    setSettings(patch: Partial<OptAlertSettings>) {
        const s = current();
        const settings = normSettings({ ...s.settings, ...patch });
        writeJson(KEY_SETTINGS, settings);
        emit({ ...s, settings });
    },

    /** 有新的行情就看一次：跨過新的一級就跳跑馬燈、寫進通知中心、嗶兩聲 */
    check(r: Reading, nowMs: number): AlertItem[] {
        const s = current();
        // 不是今天的行情（開盤前伺服器先給的是昨天收盤）不算
        if (r.date !== twParts(nowMs).date) return [];
        const stored = normDay(readJson(KEY_DAY)) ?? s.day;
        const day: DayState = stored && stored.date === r.date ? stored : { date: r.date, down: [], up: [] };
        const res = evaluate(day, r.pct, s.settings);
        if (res.fired.length === 0) return [];
        writeJson(KEY_DAY, res.day);
        emit({ ...current(), day: res.day });
        const items = res.fired.map((f) => makeAlert(f, r, s.settings, nowMs));
        pushActive(items);
        for (const a of items) notify({ kind: 'info', title: '選擇權提醒', body: alertLine(a) });
        if (s.settings.sound) beep();
        return items;
    },

    /** 按 X：收掉所有還在跑的提醒（今天已經跳過的那幾級不會再跳） */
    dismissAll() {
        writeJson(KEY_ACTIVE, []);
        emit({ ...current(), active: [] });
    },

    /** 試播：用現在的設定跳一次跌破最小那一級的樣子（不算進今天的紀錄） */
    test(nowMs: number) {
        const s = current().settings;
        const level = s.downLevels[0] ?? 3;
        const a: AlertItem = {
            ...makeAlert({ dir: 'down', level }, { pct: -level - 0.12, value: 27512.3, date: twParts(nowMs).date, time: twParts(nowMs).hhmmss }, s, nowMs),
            test: true,
        };
        a.id += ':test';
        pushActive([a]);
        if (s.sound) beep();
    },

    /** 清掉今天提醒過的紀錄：同一級可以再提醒一次 */
    resetToday() {
        writeJson(KEY_DAY, null);
        emit({ ...current(), day: null });
    },
};

/** 測試用：清掉記憶體裡的狀態，下次重新從 localStorage 讀 */
export function __resetOptAlertStore() {
    snap = null;
    listeners.clear();
}

function useNow(ms: number): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const t = setInterval(() => setNow(Date.now()), ms);
        return () => clearInterval(t);
    }, [ms]);
    return now;
}

export interface OptAlertMonitor {
    snap: OptAlertSnapshot;
    state: WindowState;
    reading: Reading | null;
    now: number;
}

/**
 * 盯盤：只有在設定的星期與時間內才訂行情（其他時間不占訂閱），每來一筆就看要不要提醒。
 * watchAlways＝面板開著時也訂（給面板顯示現在幾 %），但只有時間內才會提醒。
 */
export function useOptAlertMonitor(watchAlways = false): OptAlertMonitor {
    const store = useOptAlertStore();
    const now = useNow(15_000);
    const state = windowState(store.settings, now);
    const source = store.settings.source;
    const code = state === 'on' || watchAlways ? SOURCE_CODE[source] : null;
    const q = useQuote(code);
    const reading = !code || !q ? null : source === 'index' ? readingFromIndex(q.index) : readingFromTick(q.tick);
    const key = reading ? `${reading.date} ${reading.time} ${reading.pct}` : '';
    useEffect(() => {
        if (state !== 'on' || !reading) return;
        optAlert.check(reading, Date.now());
        // 新的一筆行情、或設定改了（例如門檻調低）才再看一次
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [state, key, store.settings]);
    return { snap: store, state, reading, now };
}

export { SOURCE_LABEL };
