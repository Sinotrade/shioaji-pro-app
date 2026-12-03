import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
// @ts-expect-error 純 node 腳本，沒有型別宣告
import { scan } from './check-design-system.mjs';

let dir: string | undefined;
afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
});

function fixture(files: Record<string, string>) {
    dir = mkdtempSync(path.join(tmpdir(), 'ds-lint-'));
    for (const [rel, body] of Object.entries(files)) {
        const p = path.join(dir, rel);
        mkdirSync(path.dirname(p), { recursive: true });
        writeFileSync(p, body);
    }
    return dir;
}

it('原生 range input 在 components（ui/ 以外）會失敗，三種寫法都抓到', () => {
    const root = fixture({
        'src/components/a.tsx': `<input type='range' />\n<input type="range" />`,
        'src/components/b.tsx': `createElement('input', { type: 'range' })`,
        'src/components/ui/slider.tsx': `// ui 內部允許 type='range'\nconst x = { type: 'range' };`,
        'src/components/c.tsx': `return type !== 'range' && type !== 'checkbox';`,
        'src/components/d.test.tsx': `n.props.type === 'range' || <input type='range' />`,
    });
    const { errors } = scan(root);
    expect(errors).toHaveLength(3);
    expect(errors.every((e: string) => e.includes('ui/slider'))).toBe(true);
});

it('寫死色碼：一般元件只計數不失敗；ui/ 元件直接失敗；註解不算', () => {
    const root = fixture({
        'src/components/a.css.ts': `// 對比 #b85e6e\nexport const a = { color: '#fff', background: 'rgba(0, 0, 0, 0.3)' };`,
        'src/components/ui/x.css.ts': `export const x = { color: '#123456' };`,
    });
    const { errors, colorCounts } = scan(root);
    expect(colorCounts.get('src/components/a.css.ts')).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('src/components/ui/x.css.ts:1');
});

it('目前的 repo 通過檢查', () => {
    const { errors } = scan(path.resolve(__dirname, '..'));
    expect(errors).toEqual([]);
});
