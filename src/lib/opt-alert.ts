// src/lib/opt-alert.ts — 選擇權提醒（面板 optalert）：設定、時間窗、跌破／漲破判斷（純函式）
//
// 規則：在設定的星期與時間內，加權指數（或台指期近月）的漲跌幅跌破／漲破設定的幾 % 時，
// 在右上角跳通知（停留幾秒可以設，預設不會自己消失、按 X 才關）。每一級每天只提醒一次；
// 一次跨好幾級（例如開盤就跌 5.5%）只提醒最深的那一級。

import type { SseIndexQuote, SseTick } from './types/market';
import { fmtNum } from './utils/format';

export type OptAlertSource = 'index' | 'txf';
export type OptAlertDir = 'down' | 'up';

export interface OptAlertSettings {
    enabled: boolean;
    source: OptAlertSource;
    /** 星期幾（0＝週日…6＝週六） */
    days: number[];
    /** HH:MM（台北時間），含頭含尾 */
    start: string;
    end: string;
    /** 跌幅門檻（%，正數，小到大） */
    downLevelsPct: number[];
    upLevelsPct: number[];
    /** 通知上接在數字後面的文字 */
    downText: string;
    upText: string;
    sound: boolean;
    /** 通知幾秒後自己消失；0＝不會，要按 X 才關 */
    noticeTtlSeconds: number;
}

// 預設關著：App 使用者在面板裡打開才盯盤
export const DEFAULT_SETTINGS: OptAlertSettings = {
    enabled: false,
    source: 'index',
    days: [3, 5],
    start: '08:45',
    end: '11:00',
    downLevelsPct: [3, 5, 8],
    upLevelsPct: [3, 5, 8],
    downText: '請注意 buy call',
    upText: '請注意 buy put',
    sound: true,
    noticeTtlSeconds: 0,
};

/** 通知停留時間的選項（秒）；0＝不會自己消失 */
export const NOTICE_TTL_SECONDS_CHOICES = [0, 5, 10, 15, 30, 60, 120, 300, 600];

/** 選單上的字：0 寫「不會自己消失」，其他寫幾秒或幾分鐘 */
export function noticeTtlLabel(sec: number): string {
    if (sec <= 0) return '不會自己消失（按 X 才關）';
    return sec < 60 ? `${sec} 秒後自己消失` : `${sec / 60} 分鐘後自己消失`;
}

export const SOURCE_LABEL: Record<OptAlertSource, string> = { index: '加權指數', txf: '台指期近月' };
export const SOURCE_CODE: Record<OptAlertSource, string> = { index: 'IX0001', txf: 'TXFR1' };
export const WEEKDAYS: { day: number; label: string }[] = [
    { day: 1, label: '一' },
    { day: 2, label: '二' },
    { day: 3, label: '三' },
    { day: 4, label: '四' },
    { day: 5, label: '五' },
];

/** 舊版的上漲預設字（打錯了，該是 buy put）：存著的設定還是這句就換成新的預設 */
const OLD_UP_TEXT = '請注意 sell call';

export const LEVEL_MIN_PCT = 0.1;
export const LEVEL_MAX_PCT = 30;
export const TEXT_MAX = 60;

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** 「3, 5、8％」→ [3, 5, 8]：去重、排序，超出 0.1～30 的丟掉，最多 8 級 */
export function parseLevels(text: string): number[] {
    const nums = text
        .split(/[\s,，、;；/]+/)
        .map((x) => Number(x.replace(/[%％]/g, '')))
        .filter((n) => Number.isFinite(n) && n >= LEVEL_MIN_PCT && n <= LEVEL_MAX_PCT)
        .map((n) => Math.round(n * 100) / 100);
    return [...new Set(nums)].sort((a, b) => a - b).slice(0, 8);
}

export function levelsText(levels: number[]): string {
    return levels.join(', ');
}

/** 存著的設定（可能是舊版或被改壞的）→ 合法設定；不合法的欄位用預設 */
export function normSettings(raw: unknown): OptAlertSettings {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof OptAlertSettings, unknown>>;
    const d = DEFAULT_SETTINGS;
    const levels = (v: unknown, fb: number[]) => (Array.isArray(v) ? parseLevels(v.join(',')) : fb);
    const text = (v: unknown, fb: string) => (typeof v === 'string' ? v.trim().slice(0, TEXT_MAX) : fb);
    const time = (v: unknown, fb: string) => (typeof v === 'string' && HHMM.test(v) ? v : fb);
    const days = Array.isArray(r.days)
        ? [...new Set(r.days.filter((x): x is number => Number.isInteger(x) && x >= 0 && x <= 6))].sort()
        : d.days;
    return {
        enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
        source: r.source === 'txf' || r.source === 'index' ? r.source : d.source,
        days,
        start: time(r.start, d.start),
        end: time(r.end, d.end),
        downLevelsPct: levels(r.downLevelsPct, d.downLevelsPct),
        upLevelsPct: levels(r.upLevelsPct, d.upLevelsPct),
        downText: text(r.downText, d.downText),
        upText: r.upText === OLD_UP_TEXT ? d.upText : text(r.upText, d.upText),
        sound: typeof r.sound === 'boolean' ? r.sound : d.sound,
        noticeTtlSeconds: typeof r.noticeTtlSeconds === 'number' && NOTICE_TTL_SECONDS_CHOICES.includes(r.noticeTtlSeconds) ? r.noticeTtlSeconds : d.noticeTtlSeconds,
    };
}

// ── 台北時間（UTC+8，沒有夏令時間） ──

const TW_OFFSET_MS = 8 * 3600_000;

export interface TwParts {
    /** YYYY-MM-DD */
    date: string;
    weekday: number;
    /** 當天第幾分鐘 */
    minutes: number;
    /** HH:MM */
    hhmm: string;
    /** HH:MM:SS */
    hhmmss: string;
}

export function twParts(ms: number): TwParts {
    const d = new Date(ms + TW_OFFSET_MS);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const hh = d.getUTCHours();
    const mm = d.getUTCMinutes();
    return {
        date: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`,
        weekday: d.getUTCDay(),
        minutes: hh * 60 + mm,
        hhmm: `${p2(hh)}:${p2(mm)}`,
        hhmmss: `${p2(hh)}:${p2(mm)}:${p2(d.getUTCSeconds())}`,
    };
}

function toMinutes(hhmm: string): number {
    const m = HHMM.exec(hhmm);
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

export type WindowState = 'off' | 'day' | 'before' | 'after' | 'on';

/** 現在要不要盯：off＝關著、day＝今天不是設定的星期、before／after＝時間還沒到／過了、on＝監看中 */
export function windowState(s: OptAlertSettings, nowMs: number): WindowState {
    if (!s.enabled) return 'off';
    const t = twParts(nowMs);
    if (!s.days.includes(t.weekday)) return 'day';
    const a = toMinutes(s.start);
    const b = toMinutes(s.end);
    if (t.minutes < a) return 'before';
    if (t.minutes > b) return 'after';
    return 'on';
}

/** 「2026/12/17」「2026-12-17」「20261217」→ 2026-12-17；認不得回 '' */
export function normDate(raw: string | undefined): string {
    const digits = (raw ?? '').replace(/\D/g, '');
    return digits.length >= 8 ? `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` : '';
}

export interface Reading {
    /** 漲跌幅（%），跌是負的 */
    pct: number;
    value: number;
    /** YYYY-MM-DD */
    date: string;
    /** 行情上的時間（HH:MM:SS） */
    time: string;
}

/** 加權指數：(close − 昨收) ÷ 昨收 */
export function readingFromIndex(q: SseIndexQuote | undefined): Reading | null {
    if (!q) return null;
    const close = Number(q.close);
    const ref = Number(q.reference);
    const date = normDate(q.date);
    if (!(close > 0) || !(ref > 0) || !date) return null;
    return { pct: ((close - ref) / ref) * 100, value: close, date, time: (q.time ?? '').slice(0, 8) };
}

/** 台指期近月：用行情帶的漲跌幅（基準是參考價）；沒帶就用 close − 漲跌 回推 */
export function readingFromTick(t: SseTick | undefined): Reading | null {
    if (!t || t.simtrade) return null;
    const close = Number(t.close);
    const date = normDate(t.date);
    if (!(close > 0) || !date) return null;
    let pct = Number(t.pct_chg);
    if (!Number.isFinite(pct) || t.pct_chg === undefined || t.pct_chg === '') {
        const chg = Number(t.price_chg);
        const ref = close - chg;
        if (t.price_chg === undefined || t.price_chg === '' || !Number.isFinite(chg) || !(ref > 0)) return null;
        pct = (chg / ref) * 100;
    }
    return { pct, value: close, date, time: (t.time ?? '').slice(0, 8) };
}

/** 今天已經提醒過哪幾級 */
export interface DayState {
    date: string;
    downLevelsPct: number[];
    upLevelsPct: number[];
}

export interface Fired {
    dir: OptAlertDir;
    levelPct: number;
}

/** 這次要提醒哪幾個（每個方向最多一個：新跨過的最深那一級），以及更新後的當天紀錄 */
export function evaluate(day: DayState, pct: number, s: OptAlertSettings): { day: DayState; fired: Fired[] } {
    const fired: Fired[] = [];
    const next: DayState = { date: day.date, downLevelsPct: [...day.downLevelsPct], upLevelsPct: [...day.upLevelsPct] };
    // 設定與當天紀錄用同一個欄位名稱
    const sides: [OptAlertDir, 'downLevelsPct' | 'upLevelsPct'][] = [
        ['down', 'downLevelsPct'],
        ['up', 'upLevelsPct'],
    ];
    for (const [dir, key] of sides) {
        const crossed = s[key].filter((l) => (dir === 'down' ? pct <= -l : pct >= l));
        const fresh = crossed.filter((l) => !next[key].includes(l));
        if (fresh.length === 0) continue;
        fired.push({ dir, levelPct: Math.max(...fresh) });
        next[key] = [...new Set([...next[key], ...crossed])].sort((a, b) => a - b);
    }
    return { day: next, fired };
}

export interface AlertItem {
    /** date:dir:levelPct（試播加 :test） */
    id: string;
    date: string;
    /** 跳出來的時間（epoch ms） */
    at: number;
    dir: OptAlertDir;
    levelPct: number;
    pct: number;
    value: number;
    source: OptAlertSource;
    text: string;
    test?: boolean;
}

export function fmtSignedPct(pct: number): string {
    const v = Math.abs(pct).toFixed(2);
    return pct < 0 ? `−${v}%` : `+${v}%`;
}

export function fmtValue(v: number): string {
    return fmtNum(v, { min: 2, max: 2 });
}

/** 通知的內容：「09:12 加權指數 27,512.30（−3.12%，跌破 3%）請注意 buy call」 */
export function alertLine(a: AlertItem): string {
    const t = twParts(a.at).hhmm;
    const cross = `${a.dir === 'down' ? '跌破' : '漲破'} ${a.levelPct}%`;
    const head = `${a.test ? '（試播）' : ''}${t} ${SOURCE_LABEL[a.source]} ${fmtValue(a.value)}（${fmtSignedPct(a.pct)}，${cross}）`;
    return a.text ? `${head}　${a.text}` : head;
}

export function makeAlert(f: Fired, r: Reading, s: OptAlertSettings, at: number): AlertItem {
    return {
        id: `${r.date}:${f.dir}:${f.levelPct}`,
        date: r.date,
        at,
        dir: f.dir,
        levelPct: f.levelPct,
        pct: r.pct,
        value: r.value,
        source: s.source,
        text: f.dir === 'down' ? s.downText : s.upText,
    };
}
