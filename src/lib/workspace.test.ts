// src/lib/workspace.test.ts — 288 欄底座的升階與密度往返語意

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    BLOCK_META,
    CHAIN_KINDS,
    CHAIN_VIEWS,
    CHART_INTERVALS,
    DEFAULT_WORKSPACE,
    HOLDING_FORMS,
    HOLDING_GROUPINGS,
    PANORAMA_INDEX_LABELS,
    GRID_COLS,
    GRID_LEGACY_COLS,
    GRID_LEGACY_SCALE,
    LAYOUT_PRESETS,
    loadProfiles,
    loadSavedWorkspace,
    loadWorkspace,
    resetSavedWorkspace,
    sanitizeWorkspace,
    saveProfiles,
    saveWorkspace,
    STANDARD_PRESET_NAME,
    standardWorkspace,
    toStoredWorkspace,
    unsupportedPanelCount,
    unsupportedPanelsNotice,
    panelPref,
    toRenderGeom,
    popoutSessionFromQuery,
    popoutSessionParam,
    upscaleLegacyWorkspace,
    withBlockSessionConfig,
    type Workspace,
} from './workspace';
import { desktopGridLayout, gridDensity, gridViewportRows } from './workspace-grid';

describe('grid base upscale', () => {
    it('legacy 24-col workspace scales ×12 losslessly (x/w/minW only)', () => {
        const legacy: Workspace = {
            blocks: [{ id: 'a', type: 'watchlist', pin: null }],
            layout: [{ i: 'a', x: 4, y: 3, w: 5, h: 14, minW: 3, minH: 6 }],
        };
        const up = upscaleLegacyWorkspace(legacy);
        const l = up.layout[0]!;
        expect(l.x).toBe(48);
        expect(l.w).toBe(60);
        expect(l.minW).toBe(36);
        // 垂直軸是絕對 rowHeight，不縮放
        expect(l.y).toBe(3);
        expect(l.h).toBe(14);
        expect(l.minH).toBe(6);
    });

    it('exported defaults/presets are already in the 288 base', () => {
        for (const ws of [
            DEFAULT_WORKSPACE,
            ...LAYOUT_PRESETS.map((p) => p.workspace),
        ]) {
            for (const l of ws.layout) {
                expect(l.x + l.w).toBeLessThanOrEqual(GRID_COLS);
            }
            // 至少一個面板寬度超過 24 → 確認不是漏升階的舊基準
            expect(ws.layout.some((l) => l.w > GRID_LEGACY_COLS)).toBe(true);
        }
    });

    it('render/store round-trip is lossless for every density k|12', () => {
        for (const k of [1, 2, 3, 4]) {
            const fromRender = GRID_LEGACY_SCALE / k;
            expect(Number.isInteger(fromRender)).toBe(true);
            for (const stored of [
                { x: 0, w: 60 },
                { x: 12, w: 48 },
                { x: 132, w: 156 },
                { x: 228, w: 60 },
            ]) {
                const g = toRenderGeom(stored, k);
                expect(Math.round(g.x * fromRender)).toBe(stored.x);
                expect(Math.round(g.w * fromRender)).toBe(stored.w);
            }
        }
    });

    it('edge-anchored render keeps neighbors adjacent — never overlaps', () => {
        // k=2 存的 6 倍數版面在 k=1 開啟：x/w 獨立舍入會讓 A 的右緣
        // (round(66/12)=6) 蓋過 B 的左緣 (round(72/12)=6) → RGL compaction
        // 把 B 往下推一列。邊緣錨定：共用邊緣走同一映射，精確相鄰。
        const a = { x: 6, w: 66 };
        const b = { x: 72, w: 60 };
        const ga = toRenderGeom(a, 1);
        const gb = toRenderGeom(b, 1);
        expect(ga.x + ga.w).toBe(gb.x);
    });
});

describe('loadWorkspace fallback', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('corrupt v3 JSON does not block the v2 legacy fallback', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
        });
        const legacy: Workspace = {
            blocks: [{ id: 'a', type: 'watchlist', pin: null }],
            layout: [{ i: 'a', x: 4, y: 0, w: 5, h: 14 }],
        };
        store.set('sj-pro-workspace-v3', '{corrupt');
        store.set('sj-pro-workspace-v2', JSON.stringify(legacy));
        const w = loadWorkspace();
        // 讀到 v2 並 ×12 升階，而不是掉回預設版面
        expect(w.layout[0]!.i).toBe('a');
        expect(w.layout[0]!.x).toBe(48);
        expect(w.layout[0]!.w).toBe(60);
    });
});

describe('panel session config (issue #73)', () => {
    const ws: Workspace = {
        blocks: [
            { id: 'c1', type: 'chart', pin: null },
            { id: 'i1', type: 'intraday', pin: null },
        ],
        layout: [],
    };

    it('writes the choice onto the matching block only', () => {
        const a = withBlockSessionConfig(ws, 'c1', { chartSession: 'day' });
        expect(a.blocks[0]).toEqual({ id: 'c1', type: 'chart', pin: null, chartSession: 'day' });
        expect(a.blocks[1]).toBe(ws.blocks[1]);
        const b = withBlockSessionConfig(a, 'i1', { intradaySession: 'night' });
        expect(b.blocks[1]!.intradaySession).toBe('night');
        expect(b.blocks[0]!.chartSession).toBe('day');
        expect(ws.blocks[0]!.chartSession).toBeUndefined(); // immutable
    });

    it('survives the saved-workspace JSON round trip', () => {
        const saved = JSON.parse(
            JSON.stringify(withBlockSessionConfig(ws, 'c1', { chartSession: 'day' })),
        ) as Workspace;
        expect(saved.blocks[0]!.chartSession).toBe('day');
    });
});

describe('產業全景可同時開多個（加權／櫃買並排）', () => {
    it('不再是 singleton，各面板可以各存各的市場', () => {
        expect(BLOCK_META.heatmap.singleton).toBe(false);
        const ws: Workspace = {
            blocks: [
                { id: 'h1', type: 'heatmap', pin: null, panoramaIndex: 'IX0001' },
                { id: 'h2', type: 'heatmap', pin: null, panoramaIndex: 'IX0043' },
            ],
            layout: [],
        };
        expect(ws.blocks.map((b) => b.panoramaIndex)).toEqual(['IX0001', 'IX0043']);
        expect(PANORAMA_INDEX_LABELS.IX0001).toBe('加權');
        expect(PANORAMA_INDEX_LABELS.IX0043).toBe('櫃買');
    });

    it('其他 singleton 面板不受影響', () => {
        expect(BLOCK_META.watchlist.singleton).toBe(true);
        expect(BLOCK_META.movers.singleton).toBe(true);
        expect(BLOCK_META.dock.singleton).toBe(true);
    });
});

describe('popout session param', () => {
    it('carries the panel choice into the popout URL', () => {
        expect(popoutSessionParam({ id: 'c', type: 'chart', pin: null, chartSession: 'day' })).toEqual({ session: 'day' });
        expect(popoutSessionParam({ id: 'i', type: 'intraday', pin: null, intradaySession: 'night' })).toEqual({ session: 'night' });
        expect(popoutSessionParam({ id: 'c', type: 'chart', pin: null })).toEqual({});
        expect(popoutSessionParam({ id: 'd', type: 'depth', pin: null })).toEqual({});
        const qs = new URLSearchParams({ popout: 'chart', code: 'TXFR1', ...popoutSessionParam({ id: 'c', type: 'chart', pin: null, chartSession: 'day' }) });
        expect(popoutSessionFromQuery(qs).chartSession).toBe('day');
    });

    it('carries the quote board fields of a chart panel into the popout URL', () => {
        const quoteBoard = { stock: { sections: ['stats', 'range'] as ('stats' | 'range')[] } };
        const param = popoutSessionParam({ id: 'c', type: 'chart', pin: null, quoteBoard });
        expect(Object.keys(param)).toEqual(['qb']);
        const back = popoutSessionFromQuery(new URLSearchParams(param)).quoteBoard;
        expect(back?.stock?.sections).toEqual(['stats', 'range']);
        expect(back?.index).toBeUndefined();
        expect(popoutSessionParam({ id: 'i', type: 'intraday', pin: null, quoteBoard })).toEqual({});
    });

    it('carries the K-line interval into the popout URL (#331)', () => {
        const block = { id: 'c', type: 'chart' as const, pin: null, chartSession: 'day' as const, chartInterval: '1D' as const };
        expect(popoutSessionParam(block)).toEqual({ session: 'day', interval: '1D' });
        expect(popoutSessionParam({ id: 'i', type: 'intraday', pin: null, chartInterval: '1D' })).toEqual({});
        const qs = new URLSearchParams(popoutSessionParam(block));
        expect(popoutSessionFromQuery(qs).chartInterval).toBe('1D');
        expect(popoutSessionFromQuery(new URLSearchParams({ interval: '2h' })).chartInterval).toBeUndefined();
    });

    it('persists the K-line interval with the saved workspace (#331)', () => {
        const ws = { blocks: [{ id: 'c1', type: 'chart' as const, pin: null }], layout: [] };
        const saved = JSON.parse(JSON.stringify(withBlockSessionConfig(ws, 'c1', { chartInterval: '15m' }))) as Workspace;
        expect(saved.blocks[0]!.chartInterval).toBe('15m');
    });

    it('reads back only known values per panel type', () => {
        const q = (v: string) => popoutSessionFromQuery(new URLSearchParams({ session: v }));
        expect(q('day')).toEqual({ chartSession: 'day', intradaySession: 'day' });
        expect(q('night')).toEqual({ chartSession: undefined, intradaySession: 'night' });
        expect(q('all')).toEqual({ chartSession: 'all', intradaySession: undefined });
        expect(q('ext')).toEqual({ chartSession: 'ext', intradaySession: 'ext' }); // 美股含盤前盤後
        expect(q('foo')).toEqual({ chartSession: undefined, intradaySession: undefined });
        expect(popoutSessionFromQuery(new URLSearchParams())).toEqual({ chartSession: undefined, intradaySession: undefined });
    });
});

describe('built-in layout presets', () => {
    const SECTOR_PRESETS = ['產業掃描', '持股健檢', '族群輪動', '個股研究'];
    const NEW_PRESETS = ['期貨當沖', '期現對照', '零股存股', '條件單監控', '選擇權組合', '盤勢總覽', '族群資金', ...SECTOR_PRESETS];
    const BANNED = ['原生', '免費', '交易終端', 'Claude', 'Codex'];
    const overlaps = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
        a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

    it('names are unique and avoid banned wording', () => {
        const names = LAYOUT_PRESETS.map((p) => p.name);
        expect(new Set(names).size).toBe(names.length);
        for (const p of LAYOUT_PRESETS) {
            for (const word of BANNED) {
                expect(p.name).not.toContain(word);
                expect(p.desc).not.toContain(word);
            }
        }
    });

    it('ships the new panel combinations and keeps the existing ones', () => {
        const names = LAYOUT_PRESETS.map((p) => p.name);
        for (const n of NEW_PRESETS) expect(names).toContain(n);
        for (const n of ['標準看盤', '當沖交易', '雙圖對照', '選擇權', '衍生商品探索', '鋪單交易', '閃電矩陣', '熱力選股', '市場脈動', '盤中雷達', 'AI 副駕', '分析研究']) {
            expect(names).toContain(n);
        }
    });

    for (const p of LAYOUT_PRESETS) {
        it(`「${p.name}」is a valid workspace`, () => {
            const ws = p.workspace;
            const ids = ws.blocks.map((b) => b.id);
            expect(new Set(ids).size).toBe(ids.length);
            // 每個面板恰好一個格子，沒有孤兒格子
            expect(ws.layout.map((l) => l.i).sort()).toEqual([...ids].sort());
            for (const b of ws.blocks) {
                const meta = BLOCK_META[b.type];
                expect(meta, b.type).toBeDefined();
                // 不可釘選的面板不能帶代碼
                if (!meta.pinnable) expect(b.pin, b.id).toBeNull();
                if (meta.singleton) expect(ws.blocks.filter((x) => x.type === b.type).length, b.type).toBe(1);
                // 連動群組只給閃電，且群組必須有代碼
                if (b.linkGroup) {
                    expect(b.type).toBe('flash');
                    expect(b.pin).toBeNull();
                    expect(ws.linkGroups?.[b.linkGroup]).toBeTruthy();
                }
            }
            for (const l of ws.layout) {
                expect(l.x).toBeGreaterThanOrEqual(0);
                expect(l.y).toBeGreaterThanOrEqual(0);
                expect(l.x + l.w).toBeLessThanOrEqual(GRID_COLS);
            }
            for (let i = 0; i < ws.layout.length; i++) {
                for (let j = i + 1; j < ws.layout.length; j++) {
                    expect(overlaps(ws.layout[i]!, ws.layout[j]!), `${ws.layout[i]!.i} × ${ws.layout[j]!.i}`).toBe(false);
                }
            }
        });
    }

    for (const name of NEW_PRESETS) {
        it(`「${name}」fills the 24×24 screen and respects panel minimum sizes`, () => {
            const p = LAYOUT_PRESETS.find((x) => x.name === name)!;
            const ws = p.workspace;
            const typeOf = new Map(ws.blocks.map((b) => [b.id, b.type]));
            let area = 0;
            for (const l of ws.layout) {
                const min = BLOCK_META[typeOf.get(l.i)!].defaultSize;
                expect(l.w, l.i).toBeGreaterThanOrEqual(min.minW * GRID_LEGACY_SCALE);
                expect(l.h, l.i).toBeGreaterThanOrEqual(min.minH);
                expect(l.minW).toBe(min.minW * GRID_LEGACY_SCALE);
                expect(l.minH).toBe(min.minH);
                expect(l.y + l.h).toBeLessThanOrEqual(24);
                area += l.w * l.h;
            }
            // 無重疊＋面積剛好 = 整個畫面鋪滿，沒有空洞
            expect(area).toBe(GRID_COLS * 24);
        });
    }

    it('期現對照 drives a stock ladder and a stock-futures ladder from one selection', () => {
        const ws = LAYOUT_PRESETS.find((x) => x.name === '期現對照')!.workspace;
        const flashes = ws.blocks.filter((b) => b.type === 'flash');
        expect(flashes.map((b) => b.flashLink?.kind).sort()).toEqual(['future', 'stock']);
        // 兩條梯都跟自選選取（同一個來源），不釘選也不進群組
        for (const b of flashes) {
            expect(b.pin).toBeNull();
            expect(b.linkGroup).toBeUndefined();
        }
    });

    it('期貨當沖 keeps every quote panel on the same futures contract', () => {
        const ws = LAYOUT_PRESETS.find((x) => x.name === '期貨當沖')!.workspace;
        const pins = ws.blocks.filter((b) => BLOCK_META[b.type].pinnable).map((b) => b.pin);
        expect(new Set(pins)).toEqual(new Set(['TXFR1']));
    });

    const preset = (name: string) => LAYOUT_PRESETS.find((x) => x.name === name)!.workspace;

    it('sector presets only carry valid panel view settings', () => {
        for (const name of SECTOR_PRESETS) {
            for (const b of preset(name).blocks) {
                if (b.chainView !== undefined) {
                    expect(b.type, b.id).toBe('chainmap');
                    expect(CHAIN_VIEWS).toContain(b.chainView);
                }
                if (b.chainKind !== undefined) {
                    expect(b.type, b.id).toBe('chainmap');
                    expect(CHAIN_KINDS).toContain(b.chainKind);
                }
                if (b.holdingForm !== undefined) {
                    expect(b.type, b.id).toBe('holdingmap');
                    expect(HOLDING_FORMS).toContain(b.holdingForm);
                }
                if (b.holdingGrouping !== undefined) {
                    expect(b.type, b.id).toBe('holdingmap');
                    expect(HOLDING_GROUPINGS).toContain(b.holdingGrouping);
                }
                if (b.chartInterval !== undefined) {
                    expect(b.type, b.id).toBe('chart');
                    expect(CHART_INTERVALS).toContain(b.chartInterval);
                }
                // 產業面板一律帶指定視圖，套用版面時不受上次的全域選擇影響
                if (b.type === 'chainmap') expect(b.chainView && b.chainKind, b.id).toBeTruthy();
                if (b.type === 'holdingmap') expect(b.holdingForm && b.holdingGrouping, b.id).toBeTruthy();
            }
        }
    });

    it('sector presets combine the new panels with a linked chart and are not copies of 族群資金', () => {
        const typeSet = (name: string) => [...new Set(preset(name).blocks.map((b) => b.type))].sort().join(',');
        const seen = new Set([typeSet('族群資金'), typeSet('盤勢總覽'), typeSet('熱力選股')]);
        for (const name of SECTOR_PRESETS) {
            const ws = preset(name);
            expect(ws.blocks.some((b) => ['heatmap', 'chainmap', 'holdingmap'].includes(b.type)), name).toBe(true);
            // 點族群／個股要有一張跟選取連動的 K 線（含報價欄）
            expect(ws.blocks.some((b) => b.type === 'chart' && b.pin === null), name).toBe(true);
            const key = typeSet(name);
            expect(seen.has(key), `${name} duplicates another preset's panel set`).toBe(false);
            seen.add(key);
        }
    });

    it('族群輪動 shows the rotation quadrant and the heat view side by side', () => {
        const views = preset('族群輪動').blocks.filter((b) => b.type === 'chainmap').map((b) => b.chainView);
        expect(views.sort()).toEqual(['heat', 'rotation']);
    });

    it('公司資料 follows the same selection as the chart wherever it is included', () => {
        for (const name of ['產業掃描', '持股健檢', '個股研究']) {
            const ws = preset(name);
            const company = ws.blocks.find((b) => b.type === 'company');
            expect(company, name).toBeDefined();
            expect(company!.pin).toBeNull();
            expect(ws.blocks.find((b) => b.type === 'chart')!.pin).toBeNull();
        }
    });

    // App 的渲染：rowHeight 30、margin 6、padding 6；密度依視窗寬（<1800 → 24 欄、<2800 → 48 欄）
    for (const width of [1440, 1920]) {
        it(`sector presets keep the data panels readable on a ${width}px-wide screen`, () => {
            const density = width < 1800 ? 1 : 2;
            const cols = GRID_LEGACY_COLS * density;
            const colW = (width - 2 * 6 - 6 * (cols - 1)) / cols;
            for (const name of SECTOR_PRESETS) {
                const ws = preset(name);
                const typeOf = new Map(ws.blocks.map((b) => [b.id, b.type]));
                for (const l of ws.layout) {
                    // 產業全景的面板庫預設寬（8 欄）在 1440 約 470px，其餘資料面板至少 500px
                    const min = { heatmap: 440, chainmap: 500, holdingmap: 500, chart: 500, company: 300 }[typeOf.get(l.i)! as string];
                    if (min === undefined) continue;
                    const { w } = toRenderGeom(l, density);
                    expect(w * colW + (w - 1) * 6, `${name} ${l.i}`).toBeGreaterThanOrEqual(min);
                }
            }
        });
    }

    it('panel view settings fall back when a saved value is unknown', () => {
        expect(panelPref('rotation', CHAIN_VIEWS, 'rank')).toBe('rotation');
        expect(panelPref('holdings', CHAIN_VIEWS, 'rank')).toBe('rank');
        expect(panelPref(undefined, HOLDING_FORMS, 'lanes')).toBe('lanes');
        expect(panelPref(3, CHAIN_KINDS, 'all')).toBe('all');
    });

    it('a 持股族群 popout opens on the panel 呈現 and 分組', () => {
        const holding = preset('持股健檢').blocks.find((b) => b.type === 'holdingmap')!;
        const q = new URLSearchParams(popoutSessionParam(holding));
        expect(popoutSessionFromQuery(q)).toMatchObject({ holdingForm: 'bubble', holdingGrouping: 'sector' });
        expect(popoutSessionParam({ id: 'h', type: 'holdingmap', pin: null })).toEqual({});
        const junk = popoutSessionFromQuery(new URLSearchParams({ form: 'pie', grouping: 'x' }));
        expect(junk.holdingForm).toBeUndefined();
        expect(junk.holdingGrouping).toBeUndefined();
        // 其他面板不帶持股設定
        expect(popoutSessionParam({ id: 'c', type: 'chart', pin: null, holdingForm: 'lanes' })).toEqual({});
    });

    it('a changed panel view is saved on that panel only', () => {
        const ws = preset('族群輪動');
        const next = withBlockSessionConfig(ws, 'heat-rt', { chainView: 'rank' });
        expect(next.blocks.find((b) => b.id === 'heat-rt')?.chainView).toBe('rank');
        expect(next.blocks.find((b) => b.id === 'rotation-rt')?.chainView).toBe('rotation');
    });
});

describe('unknown panel types from a newer version', () => {
    afterEach(() => vi.unstubAllGlobals());

    function stubStore() {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
            removeItem: (k: string) => void store.delete(k),
        });
        return store;
    }

    // 一個未來版本才有的面板類型，混在已知面板中間
    const mixed = {
        blocks: [
            { id: 'w', type: 'watchlist', pin: null },
            { id: 'f', type: 'futurepanel', pin: '2330', extra: { keep: 1 } },
            { id: 'c', type: 'chart', pin: null, chartInterval: '1D' },
        ],
        layout: [
            { i: 'w', x: 0, y: 0, w: 48, h: 14 },
            { i: 'f', x: 48, y: 0, w: 96, h: 14 },
            { i: 'c', x: 144, y: 0, w: 144, h: 14 },
        ],
    };

    it('skips unknown blocks together with their layout items', () => {
        const store = stubStore();
        store.set('sj-pro-workspace-v3', JSON.stringify(mixed));
        const w = loadWorkspace();
        expect(w.blocks.map((b) => b.id)).toEqual(['w', 'c']);
        expect(w.layout.map((l) => l.i)).toEqual(['w', 'c']);
        expect(w.blocks.every((b) => BLOCK_META[b.type])).toBe(true);
        expect(unsupportedPanelCount(w)).toBe(1);
    });

    it('keeps known blocks untouched', () => {
        const store = stubStore();
        store.set('sj-pro-workspace-v3', JSON.stringify(mixed));
        const w = loadWorkspace();
        expect(w.blocks[1]).toEqual(mixed.blocks[2]);
        expect(w.layout[1]).toEqual(mixed.layout[2]);
    });

    it('returns the same object when every type is known', () => {
        const ws: Workspace = structuredClone(DEFAULT_WORKSPACE);
        expect(sanitizeWorkspace(ws)).toBe(ws);
        expect(unsupportedPanelCount(ws)).toBe(0);
    });

    it('falls back to the default workspace when no known panel is left', () => {
        const store = stubStore();
        store.set(
            'sj-pro-workspace-v3',
            JSON.stringify({
                blocks: [{ id: 'f', type: 'futurepanel', pin: null }],
                layout: [{ i: 'f', x: 0, y: 0, w: 96, h: 14 }],
            }),
        );
        const w = loadWorkspace();
        expect(w.blocks.map((b) => b.id)).toEqual(DEFAULT_WORKSPACE.blocks.map((b) => b.id));
        expect(w.layout).toEqual(DEFAULT_WORKSPACE.layout);
        expect(unsupportedPanelCount(w)).toBe(1);
    });

    it('writes skipped panels back unchanged so a newer version gets them again', () => {
        const store = stubStore();
        store.set('sj-pro-workspace-v3', JSON.stringify(mixed));
        const w = loadWorkspace();
        // 使用者在舊版調整版面後存檔
        saveWorkspace({ ...w, layout: w.layout.map((l) => (l.i === 'w' ? { ...l, h: 20 } : l)) });
        const stored = JSON.parse(store.get('sj-pro-workspace-v3')!);
        expect(stored.unsupported).toBeUndefined();
        expect(stored.blocks.map((b: { id: string }) => b.id)).toEqual(['w', 'c', 'f']);
        expect(stored.blocks[2]).toEqual(mixed.blocks[1]);
        expect(stored.layout.find((l: { i: string }) => l.i === 'f')).toEqual(mixed.layout[1]);
        expect(stored.layout.find((l: { i: string }) => l.i === 'w').h).toBe(20);
        // 再讀一次（舊版重開）結果一樣，不會越存越多
        const again = loadWorkspace();
        expect(again.blocks.map((b) => b.id)).toEqual(['w', 'c']);
        expect(unsupportedPanelCount(again)).toBe(1);
    });

    it('keeps a skipped panel under a new id when its id is now used by a known panel', () => {
        const w = sanitizeWorkspace(structuredClone(mixed) as unknown as Workspace);
        const reused: Workspace = {
            ...w,
            blocks: [...w.blocks, { id: 'f', type: 'tape', pin: null }],
            layout: [...w.layout, { i: 'f', x: 0, y: 20, w: 48, h: 8 }],
        };
        const stored = toStoredWorkspace(reused);
        expect(stored.blocks.filter((b) => b.id === 'f')).toEqual([{ id: 'f', type: 'tape', pin: null }]);
        expect(stored.blocks.find((b) => b.id === 'f~1')).toEqual({ ...mixed.blocks[1], id: 'f~1' });
        expect(stored.layout.find((l) => l.i === 'f~1')).toEqual({ ...mixed.layout[1], i: 'f~1' });
        expect(stored.layout.filter((l) => l.i === 'f')).toHaveLength(1);
        // 存出來的仍是合法版面，再讀回來同樣略過一個
        const again = sanitizeWorkspace(stored);
        expect(again.blocks.map((b) => b.id)).toEqual(['w', 'c', 'f']);
        expect(unsupportedPanelCount(again)).toBe(1);
    });

    it('all-unknown fallback keeps a panel whose id matches a default panel, and its link groups', () => {
        const store = stubStore();
        store.set(
            'sj-pro-workspace-v3',
            JSON.stringify({
                blocks: [{ id: 'chart-0', type: 'futurepanel', pin: null, keep: 1 }],
                layout: [{ i: 'chart-0', x: 0, y: 0, w: 96, h: 14 }],
                linkGroups: { A: '2330' },
            }),
        );
        const w = loadWorkspace();
        expect(w.linkGroups).toEqual({ A: '2330' });
        saveWorkspace(w);
        const stored = JSON.parse(store.get('sj-pro-workspace-v3')!);
        expect(stored.linkGroups).toEqual({ A: '2330' });
        const hidden = stored.blocks.filter((b: { type: string }) => b.type === 'futurepanel');
        expect(hidden).toEqual([{ id: 'chart-0~1', type: 'futurepanel', pin: null, keep: 1 }]);
        expect(stored.layout.filter((l: { i: string }) => l.i === 'chart-0~1')).toHaveLength(1);
    });

    it('sanitizes the legacy v2 key as well', () => {
        const store = stubStore();
        store.set(
            'sj-pro-workspace-v2',
            JSON.stringify({
                blocks: [
                    { id: 'a', type: 'watchlist', pin: null },
                    { id: 'z', type: 'futurepanel', pin: null },
                ],
                layout: [
                    { i: 'a', x: 0, y: 0, w: 4, h: 14 },
                    { i: 'z', x: 4, y: 0, w: 4, h: 14 },
                ],
            }),
        );
        const w = loadWorkspace();
        expect(w.blocks.map((b) => b.id)).toEqual(['a']);
        expect(w.layout).toHaveLength(1);
    });

    it('profiles: skips unknown panels per profile and keeps them on save', () => {
        const store = stubStore();
        store.set(
            'sj-pro-profiles-v2',
            JSON.stringify([
                { name: '新版版面', icon: 'star', workspace: mixed },
                {
                    name: '全是新面板',
                    workspace: {
                        blocks: [{ id: 'f', type: 'futurepanel', pin: null }],
                        layout: [{ i: 'f', x: 0, y: 0, w: 96, h: 14 }],
                    },
                },
                { name: '一般', workspace: DEFAULT_WORKSPACE },
            ]),
        );
        const profiles = loadProfiles();
        expect(profiles.map((p) => p.name)).toEqual(['新版版面', '全是新面板', '一般']);
        expect(profiles[0]!.icon).toBe('star');
        expect(profiles[0]!.workspace.blocks.map((b) => b.id)).toEqual(['w', 'c']);
        expect(profiles[0]!.workspace.layout.map((l) => l.i)).toEqual(['w', 'c']);
        expect(profiles[1]!.workspace.blocks.map((b) => b.id)).toEqual(
            DEFAULT_WORKSPACE.blocks.map((b) => b.id),
        );
        expect(profiles[2]!.workspace).toEqual(DEFAULT_WORKSPACE);
        expect(profiles.map((p) => unsupportedPanelCount(p.workspace))).toEqual([1, 1, 0]);

        saveProfiles(profiles);
        const stored = JSON.parse(store.get('sj-pro-profiles-v2')!);
        expect(stored[0].workspace).toEqual({
            blocks: [mixed.blocks[0], mixed.blocks[2], mixed.blocks[1]],
            layout: [mixed.layout[0], mixed.layout[2], mixed.layout[1]],
        });
        expect(stored[2].workspace).toEqual(DEFAULT_WORKSPACE);
    });

    it('notice text counts the current workspace and the layout library', () => {
        expect(unsupportedPanelsNotice(0, 0)).toBeNull();
        expect(unsupportedPanelsNotice(2, 0)).toContain('目前版面 2 個');
        expect(unsupportedPanelsNotice(0, 3)).toContain('版面庫 3 個');
        expect(unsupportedPanelsNotice(1, 1)).toContain('請更新到最新版');
    });

    it('reset writes the default workspace and leaves profiles and the legacy key alone', () => {
        const store = stubStore();
        store.set('sj-pro-workspace-v3', JSON.stringify(mixed));
        store.set('sj-pro-workspace-v2', 'legacy');
        store.set('sj-pro-profiles-v2', '[]');
        resetSavedWorkspace();
        expect(JSON.parse(store.get('sj-pro-workspace-v3')!)).toEqual(DEFAULT_WORKSPACE);
        expect(store.get('sj-pro-workspace-v2')).toBe('legacy');
        expect(store.get('sj-pro-profiles-v2')).toBe('[]');
    });
});

describe('標準看盤（預設版面）', () => {
    afterEach(() => vi.unstubAllGlobals());
    const HEADER = 42; // 1440 寬以上的頁首高度
    const cellOf = (w: Workspace, type: string) => {
        const id = w.blocks.find((b) => b.type === type)!.id;
        return w.layout.find((l) => l.i === id)!;
    };

    it('面板組成：左自選；中左走勢、五檔、明細；中 K 線、持倉；右閃電整欄高', () => {
        expect(DEFAULT_WORKSPACE.blocks.map((b) => b.type)).toEqual(
            ['watchlist', 'intraday', 'chart', 'depth', 'tape', 'dock', 'flash'],
        );
        expect(LAYOUT_PRESETS.find((p) => p.name === STANDARD_PRESET_NAME)!.workspace).toEqual(DEFAULT_WORKSPACE);
        expect(standardWorkspace(null)).toEqual(DEFAULT_WORKSPACE);
        const [flash, intraday, depth, tape] = ['flash', 'intraday', 'depth', 'tape'].map((t) => cellOf(DEFAULT_WORKSPACE, t));
        expect(flash!.h).toBe(Math.max(...DEFAULT_WORKSPACE.layout.map((l) => l.y + l.h)));
        expect([depth!.x, tape!.x, depth!.y, tape!.y]).toEqual([intraday!.x, intraday!.x, intraday!.h, intraday!.h + depth!.h]);
        expect(cellOf(DEFAULT_WORKSPACE, 'chart').w).toBeGreaterThan(cellOf(DEFAULT_WORKSPACE, 'intraday').w);
    });

    it('格線列數換算：30px 列高、6px 間距與邊距', () => {
        expect(gridViewportRows(undefined)).toBeNull();
        expect(gridViewportRows(0)).toBeNull();
        expect(gridViewportRows(36 * 18 + 6)).toBe(18);
        expect(gridViewportRows(36 * 18 + 5)).toBe(17);
    });

    for (const height of [400, 720, 900, 1050, 1440]) {
        it(`視窗高 ${height}：鋪滿、不重疊、底部對齊、不小於最小高度`, () => {
            const rows = gridViewportRows(height - HEADER)!;
            const w = standardWorkspace(rows);
            const total = Math.max(rows, 16); // 走勢 5＋五檔 7＋明細 4，再矮就捲動
            const typeOf = new Map(w.blocks.map((b) => [b.id, b.type]));
            const filled = new Set<string>();
            let area = 0;
            for (const l of w.layout) {
                const min = BLOCK_META[typeOf.get(l.i)!].defaultSize;
                expect(l.h, l.i).toBeGreaterThanOrEqual(min.minH);
                expect(l.w, l.i).toBeGreaterThanOrEqual(min.minW * GRID_LEGACY_SCALE);
                area += l.w * l.h;
                expect(Number.isInteger(l.x) && Number.isInteger(l.w), l.i).toBe(true);
                for (let x = l.x; x < l.x + l.w; x++) {
                    for (let y = l.y; y < l.y + l.h; y++) filled.add(`${x},${y}`);
                }
            }
            // 每一格恰好被蓋一次 = 沒有重疊也沒有空洞，每欄都到同一個底
            expect(filled.size).toBe(GRID_COLS * total);
            expect(area).toBe(GRID_COLS * total);
            expect(Math.max(...w.layout.map((l) => l.y + l.h))).toBe(total);
        });
    }

    // [自選, 走勢, K 線, 閃電] 的欄數；1440（密度 1）閃電少於 5 欄時帳號截字、中間少於 5 欄時成交量截字
    for (const [width, widths] of [[1428, [5, 5, 9, 5]], [1908, [4.5, 5, 9.5, 5]]] as const) {
        it(`格線寬 ${width}：欄寬與每一列剛好排滿`, () => {
            const density = gridDensity(width);
            const shown = desktopGridLayout(standardWorkspace(25), width, density);
            const at = (type: string) => shown.find((l) => l.i === `${type}-0`)!;
            expect(['watchlist', 'intraday', 'chart', 'flash'].map((t) => at(t).w / density)).toEqual(widths);
            expect(at('intraday').x).toBe(at('watchlist').w);
            expect(at('chart').x).toBe(at('intraday').x + at('intraday').w);
            expect(at('flash').x).toBe(at('chart').x + at('chart').w);
            expect(at('flash').x + at('flash').w).toBe(GRID_LEGACY_COLS * density);
            for (const l of shown) expect(l.w, l.i).toBeGreaterThanOrEqual(l.minW!);
        });
    }

    it('只有標準看盤的自選帶自己的預設；存進版面庫再讀回來都在，沒有這個欄位的舊版面不會多出來', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
        const watch = (w: Workspace) => w.blocks.find((b) => b.type === 'watchlist')!;
        expect(watch(DEFAULT_WORKSPACE).watchDefaults).toEqual({ spark: false, columns: ['chg'] });
        for (const p of LAYOUT_PRESETS) {
            for (const b of p.workspace.blocks) expect(!!b.watchDefaults, `${p.name} ${b.id}`).toBe(p.name === '標準看盤' && b.type === 'watchlist');
        }
        const old = structuredClone(DEFAULT_WORKSPACE);
        delete watch(old).watchDefaults;
        saveProfiles([{ name: '新', workspace: DEFAULT_WORKSPACE }, { name: '舊', workspace: old }]);
        const [a, b] = loadProfiles();
        expect(watch(a!.workspace)).toEqual(watch(DEFAULT_WORKSPACE));
        expect('watchDefaults' in watch(b!.workspace)).toBe(false);
        vi.unstubAllGlobals();
    });

    it('視窗變高時，多的列只給自選、走勢／K 線與閃電', () => {
        const [a, b] = [standardWorkspace(27), standardWorkspace(38)];
        const grow = (t: string) => cellOf(b, t).h - cellOf(a, t).h;
        for (const t of ['watchlist', 'chart', 'flash']) expect(grow(t), t).toBe(11);
        for (const t of ['dock', 'depth']) expect(grow(t), t).toBe(0);
        expect(grow('intraday') + grow('tape')).toBe(11);
        expect(cellOf(b, 'tape').h).toBeLessThanOrEqual(8);
    });

    it('自動滿版只給標準看盤，其他內建版面照固定列高', () => {
        expect(standardWorkspace(27).fillHeight).toBe(true);
        for (const p of LAYOUT_PRESETS) expect(p.workspace.fillHeight, p.name).toBe(p.name === STANDARD_PRESET_NAME ? true : undefined);
    });

    it('下單方式與自動滿版跟著版面存、讀回不變；沒有這兩個欄位的舊版面不會被加上', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
        });
        const next = standardWorkspace(27);
        next.blocks = next.blocks.map((b) => (b.type === 'flash' ? { ...b, flashView: 'ticket' as const } : b));
        saveWorkspace(next);
        expect(loadSavedWorkspace()).toEqual(next);
        const old: Workspace = { blocks: next.blocks.map(({ flashView: _view, ...b }) => b), layout: next.layout };
        const raw = JSON.stringify(old);
        store.set('sj-pro-workspace-v3', raw);
        expect(JSON.stringify(loadSavedWorkspace())).toBe(raw);
        expect(store.get('sj-pro-workspace-v3')).toBe(raw);
    });

    it('已存的版面原樣讀回，和改版前的預設版面相同的也不換', () => {
        const store = new Map<string, string>();
        vi.stubGlobal('localStorage', {
            getItem: (k: string) => store.get(k) ?? null,
            setItem: (k: string, v: string) => void store.set(k, v),
        });
        expect(loadSavedWorkspace()).toBeNull();
        expect(loadWorkspace()).toEqual(DEFAULT_WORKSPACE);
        const oldDefault = upscaleLegacyWorkspace({
            blocks: (['watchlist', 'movers', 'chart', 'dock', 'depth', 'ticket', 'tape'] as const).map((type) => ({ id: `${type}-0`, type, pin: null })),
            layout: [
                { i: 'watchlist-0', x: 0, y: 0, w: 4, h: 14, minW: 3, minH: 6 },
                { i: 'movers-0', x: 0, y: 14, w: 4, h: 11, minW: 3, minH: 5 },
                { i: 'chart-0', x: 4, y: 0, w: 15, h: 16, minW: 6, minH: 7 },
                { i: 'dock-0', x: 4, y: 16, w: 15, h: 9, minW: 6, minH: 5 },
                { i: 'depth-0', x: 19, y: 0, w: 5, h: 8, minW: 4, minH: 7 },
                { i: 'ticket-0', x: 19, y: 8, w: 5, h: 11, minW: 4, minH: 10 },
                { i: 'tape-0', x: 19, y: 19, w: 5, h: 6, minW: 3, minH: 4 },
            ],
        });
        saveWorkspace(oldDefault);
        const raw = store.get('sj-pro-workspace-v3');
        expect(loadSavedWorkspace()).toEqual(oldDefault);
        expect(loadWorkspace()).toEqual(oldDefault);
        expect(store.get('sj-pro-workspace-v3')).toBe(raw);
    });
});
