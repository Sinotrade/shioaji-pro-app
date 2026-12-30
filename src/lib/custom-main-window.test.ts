// 使用者寫的程式碼（自訂指標）不在主視窗執行：背景執行環境起不來時也一樣，只回報原因。
// 這裡不替換 isolated-worker：node 沒有 iframe 與 Worker，剛好就是「起不來」的情況。
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { CustomFeed } from './custom-compute';
import { customType, deleteCustom, saveCustom, validateCustom } from './custom-indicators';
import { DEF_BY_TYPE } from './indicator-defs';
import { ISOLATED_START_ERROR } from './isolated-worker';
import type { Candle } from './types/market';

const SOURCE = `globalThis.ranInMainWindow = (globalThis.ranInMainWindow ?? 0) + 1; plot('a', close)`;
const main = globalThis as { ranInMainWindow?: number };
const bars = [1, 2].map((time) => ({ time, open: 1, high: 1, low: 1, close: 1, volume: 1 })) as Candle[];

afterEach(() => { delete main.ranInMainWindow; });

it('驗證時背景執行環境起不來，只回報原因，不改在主視窗執行', async () => {
    expect(typeof Worker).toBe('undefined');
    const res = await validateCustom(SOURCE, {});
    expect(res.error).toBe(ISOLATED_START_ERROR);
    expect(main.ranInMainWindow).toBeUndefined();
});

it('圖表也一樣：指標留白並帶出原因', async () => {
    saveCustom({ id: 'no-worker', name: 'n', short: 'n', desc: '', category: 'pane', params: [], updatedAt: 0,
        outputs: [{ key: 'a', label: 'a', kind: 'line', color: '#000000' }], source: SOURCE });
    const def = DEF_BY_TYPE.get(customType('no-worker'))!;
    const onChange = vi.fn();
    const feed = new CustomFeed(onChange);
    feed.read('i', def, bars, {}, 'TXF', 1);
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled());
    expect(feed.read('i', def, bars, {}, 'TXF', 1)).toEqual({ points: { a: [{ time: 1 }, { time: 2 }] }, error: ISOLATED_START_ERROR });
    feed.close();
    deleteCustom('no-worker');
    expect(main.ranInMainWindow).toBeUndefined();
});

it('把文字當程式碼執行的模組，只有背景執行緒的進入點能引用', () => {
    const root = path.resolve(__dirname, '..');
    const files = readdirSync(root, { recursive: true, encoding: 'utf8' })
        .map((f) => f.replaceAll('\\', '/'))
        .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const text = new Map(files.map((f) => [f, readFileSync(path.join(root, f), 'utf8')]));
    const using = (pattern: RegExp) => files.filter((f) => pattern.test(text.get(f)!)).sort();
    expect(using(/new Function\s*\(/)).toEqual(['lib/custom-runtime.ts']);
    // `import type` 不會帶進程式
    expect(using(/import (?!type\b)[^;]*?from '[^']*custom-runtime'/)).toEqual(['lib/custom-worker.ts']);
    expect(using(/from '[^']*custom-worker(\.ts)?'|new URL\([^)]*custom-worker/)).toEqual([]);
});
