#!/usr/bin/env node
// 設計系統防退步檢查（docs/DESIGN_SYSTEM.md「自動檢查」）。
//
// 失敗（exit 1）：
//   - src/components 下（ui/ 以外）出現原生 range：type='range'／type="range"／type: 'range'。
//     滑桿一律用 src/components/ui/slider。
//   - src/components/ui/ 的樣式寫死色碼（#hex、rgb()/rgba()/hsl()）：共用元件只能用 vars。
// 只報告、不失敗：
//   - 其他元件 *.css.ts 寫死的色碼數量（既有存量，之後逐步收斂成 vars）。
//
// 用法：node scripts/check-design-system.mjs [--verbose]

import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RANGE_RE = /\btype\s*(?:=\s*\{?\s*|:\s*)(['"`])range\1/g;
const COLOR_RE = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g;

function walk(dir) {
    const out = [];
    for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) out.push(...walk(p));
        else if (/\.(tsx?|mts|mjs|js|jsx)$/.test(name)) out.push(p);
    }
    return out;
}

function lineOf(text, index) {
    return text.slice(0, index).split('\n').length;
}

// 註解裡提到的色碼／range 不算（例如說明對比度的 #b85e6e）
function stripComments(text) {
    return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));
}

/**
 * @param {string} root repo 根目錄
 * @returns {{ errors: string[], colorCounts: Map<string, number> }}
 */
export function scan(root) {
    const componentsDir = path.join(root, 'src', 'components');
    const uiDir = path.join(componentsDir, 'ui') + path.sep;
    const errors = [];
    const colorCounts = new Map();
    for (const file of walk(componentsDir)) {
        const rel = path.relative(root, file).split(path.sep).join('/');
        const inUi = file.startsWith(uiDir);
        if (/\.test\.[cm]?[jt]sx?$/.test(file)) continue;
        const text = stripComments(readFileSync(file, 'utf8'));
        if (!inUi) {
            for (const m of text.matchAll(RANGE_RE)) {
                errors.push(`${rel}:${lineOf(text, m.index)} 原生 range input，請改用 src/components/ui/slider`);
            }
        }
        if (file.endsWith('.css.ts')) {
            const hits = [...text.matchAll(COLOR_RE)];
            if (inUi) {
                for (const m of hits) {
                    errors.push(`${rel}:${lineOf(text, m.index)} ui/ 元件寫死色碼 ${m[0]}，請改用 vars.color.*`);
                }
            } else if (hits.length > 0) {
                colorCounts.set(rel, hits.length);
            }
        }
    }
    return { errors, colorCounts };
}

function main() {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const verbose = process.argv.includes('--verbose');
    const { errors, colorCounts } = scan(root);
    const total = [...colorCounts.values()].reduce((a, b) => a + b, 0);
    console.log(`[design-system] 寫死色碼（只報告）：${total} 處，${colorCounts.size} 支 *.css.ts`);
    if (verbose) {
        for (const [f, n] of [...colorCounts].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(4)}  ${f}`);
    }
    if (errors.length > 0) {
        console.error(`[design-system] ${errors.length} 個違規：`);
        for (const e of errors) console.error(`  ${e}`);
        console.error('規範見 docs/DESIGN_SYSTEM.md');
        process.exit(1);
    }
    console.log('[design-system] OK');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
