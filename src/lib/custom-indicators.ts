// src/lib/custom-indicators.ts — user-defined indicator store + registry.
// Custom indicators are written in the in-app editor (JS + ta.* helpers),
// persisted to localStorage, and registered into DEF_BY_TYPE as dynamic
// IndicatorDefs（type = "custom:<id>"）so the picker / settings modal /
// legend / pane rendering all work unchanged.
//
// Importing this module registers all saved customs synchronously — the
// chart imports it before loadInstances() runs, so persisted instances of
// custom types survive the DEF_BY_TYPE.has() filter.

import { runCustomIsolated } from './custom-compute';
import type { BarsInput, CustomRunResult } from './custom-runtime';
import {
    DEF_BY_TYPE,
    type IndicatorDef,
    type OutputDef,
    type ParamDef,
} from './indicator-defs';

export interface CustomIndicator {
    id: string;
    name: string; // 顯示名稱，e.g. "我的動能"
    short: string; // legend 縮寫
    desc: string;
    category: 'overlay' | 'pane';
    params: ParamDef[];
    outputs: OutputDef[]; // 驗證時偵測 + 使用者微調
    levels?: number[];
    source: string;
    updatedAt: number;
}

const STORE_KEY = 'sj-pro-custom-inds-v1';
export const CUSTOM_PREFIX = 'custom:';
export const customType = (id: string) => `${CUSTOM_PREFIX}${id}`;

// 驗證/偵測輸出時分配的預設色序
export const CUSTOM_PALETTE = [
    '#e0a43c',
    '#3d8bff',
    '#1fd286',
    '#b06fff',
    '#ff8a3d',
    '#19b6c9',
    '#ff4d6a',
    '#8b94a7',
];

function load(): CustomIndicator[] {
    try {
        const raw = localStorage.getItem(STORE_KEY);
        if (raw) return JSON.parse(raw) as CustomIndicator[];
    } catch {
        // fresh
    }
    return [];
}

function persist() {
    try {
        localStorage.setItem(STORE_KEY, JSON.stringify(customs));
    } catch {
        // storage full/unavailable — keep in-memory
    }
}

let customs: CustomIndicator[] = load();

const listeners = new Set<() => void>();
export function subscribeCustoms(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
}
function notify() {
    for (const l of listeners) l();
}

export function listCustoms(): CustomIndicator[] {
    return customs;
}

export function getCustom(id: string): CustomIndicator | undefined {
    return customs.find((c) => c.id === id);
}

export function newCustomId(): string {
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

function toDef(c: CustomIndicator): IndicatorDef {
    const outputs: OutputDef[] =
        c.outputs.length > 0
            ? c.outputs
            : [{ key: 'plot', label: '輸出', kind: 'line', color: CUSTOM_PALETTE[0]! }];
    return {
        type: customType(c.id),
        label: c.name,
        short: c.short || c.name,
        desc: c.desc || '自訂指標',
        aliases: ['custom', '自訂', c.name, c.short].filter(Boolean),
        category: c.category,
        params: c.params,
        outputs,
        ...(c.levels && c.levels.length > 0 ? { levels: c.levels } : {}),
        customSource: c.source,
        // 使用者的程式碼不在主執行緒跑：圖表經由 CustomFeed（custom-compute.ts）取值
        compute: () => {
            throw new Error('自訂指標要經由 CustomFeed 計算');
        },
    };
}

export function saveCustom(c: CustomIndicator) {
    const idx = customs.findIndex((x) => x.id === c.id);
    if (idx >= 0) customs = customs.map((x) => (x.id === c.id ? c : x));
    else customs = [...customs, c];
    persist();
    DEF_BY_TYPE.set(customType(c.id), toDef(c));
    notify();
}

export function deleteCustom(id: string) {
    customs = customs.filter((c) => c.id !== id);
    persist();
    DEF_BY_TYPE.delete(customType(id));
    notify();
}

// ---- validation（隔離的背景執行緒 + 2 秒時限）----

// deterministic sample bars（seeded LCG random walk）for validation runs
export function sampleBars(count = 300): BarsInput {
    let seed = 42;
    const rnd = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };
    const time: number[] = [];
    const open: number[] = [];
    const high: number[] = [];
    const low: number[] = [];
    const close: number[] = [];
    const volume: number[] = [];
    let price = 1000;
    const t0 = 1735689600; // 固定起點，驗證結果可重現
    for (let i = 0; i < count; i++) {
        const o = price;
        const c = o * (1 + (rnd() - 0.5) * 0.02);
        const h = Math.max(o, c) * (1 + rnd() * 0.005);
        const l = Math.min(o, c) * (1 - rnd() * 0.005);
        time.push(t0 + i * 60);
        open.push(o);
        high.push(h);
        low.push(l);
        close.push(c);
        volume.push(Math.round(rnd() * 500) + 10);
        price = c;
    }
    return { time, open, high, low, close, volume };
}

export function validateCustom(
    source: string,
    params: Record<string, number>,
    bars?: BarsInput,
): Promise<CustomRunResult> {
    return runCustomIsolated(source, bars ?? sampleBars(), params);
}

// register everything saved from previous sessions（module import 時同步跑）
for (const c of customs) {
    DEF_BY_TYPE.set(customType(c.id), toDef(c));
}
