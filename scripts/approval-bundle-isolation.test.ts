import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBuilder, type Rolldown } from 'vite';

// #515：正式版核可視窗全白。approval.html 與主 App 同一次打包，共用
// vendor／agent chunk，而那幾顆 chunk 彼此循環 import；從核可頁進入循環
// 時模組還沒初始化就被呼叫（`ee is not a function`），整頁沒有掛載。
// 這裡照 `vite build` 的方式建出兩個頁面，檢查核可頁自己的 chunk 圖。

type Chunk = Rolldown.OutputChunk;

const root = path.resolve(import.meta.dirname, '..');

// 只取檔名：VITE_BASE 有前綴時 src 會是 /<base>/xxx.js（產出是平的）
function entryOf(html: string, chunks: Map<string, Chunk>): string {
    const match = /<script type="module"[^>]*src="([^"]+)"/.exec(html);
    if (!match) throw new Error('html 沒有 module entry');
    const name = match[1]!.split('/').pop()!;
    if (!chunks.get(name)?.isEntry) throw new Error(`找不到 entry chunk ${name}`);
    return name;
}

function graphOf(entry: string, chunks: Map<string, Chunk>): string[] {
    const seen = new Set<string>();
    const visit = (name: string) => {
        if (seen.has(name)) return;
        const chunk = chunks.get(name);
        // node: 等外部 import 不是 chunk（主 App 的 vendor 才有）
        if (!chunk) return;
        seen.add(name);
        chunk.imports.forEach(visit);
    };
    visit(entry);
    return [...seen];
}

function hasCycle(entry: string, chunks: Map<string, Chunk>): boolean {
    const state = new Map<string, 'open' | 'done'>();
    const visit = (name: string): boolean => {
        if (state.get(name) === 'open') return true;
        if (state.get(name) === 'done') return false;
        state.set(name, 'open');
        const cyclic = (chunks.get(name)?.imports ?? []).some(visit);
        state.set(name, 'done');
        return cyclic;
    };
    return visit(entry);
}

describe('正式打包的 Agent 交易核可頁（#515）', () => {
    const chunks = new Map<string, Chunk>();
    const html = new Map<string, string>();

    beforeAll(async () => {
        // 照正式 build：vitest 預設 NODE_ENV=test 會改用 React 開發版，
        // chunk 圖和正式版不同
        const nodeEnv = process.env.NODE_ENV;
        process.env.NODE_ENV = 'production';
        const builder = await createBuilder({
            root,
            configFile: path.join(root, 'vite.config.ts'),
            logLevel: 'silent',
            build: { write: false },
            plugins: [
                {
                    name: 'capture-app-bundles',
                    enforce: 'post',
                    generateBundle(_options, bundle) {
                        for (const file of Object.values(bundle)) {
                            if (file.type === 'chunk') {
                                const prior = chunks.get(file.fileName);
                                if (prior && prior.code !== file.code) {
                                    throw new Error(`兩次打包產出同名不同內容的 ${file.fileName}`);
                                }
                                chunks.set(file.fileName, file);
                            } else if (file.fileName.endsWith('.html')) {
                                html.set(
                                    file.fileName,
                                    typeof file.source === 'string'
                                        ? file.source
                                        : new TextDecoder().decode(file.source),
                                );
                            }
                        }
                    },
                },
            ],
        });
        try {
            await builder.buildApp();
        } finally {
            process.env.NODE_ENV = nodeEnv;
        }
    }, 300_000);

    it('核可頁與主 App 都有產出', () => {
        expect([...html.keys()].sort()).toEqual(['approval.html', 'index.html']);
    });

    it('核可頁不載入主 App 或 Agent 的任何 chunk', () => {
        const approval = graphOf(entryOf(html.get('approval.html')!, chunks), chunks);
        const main = new Set(graphOf(entryOf(html.get('index.html')!, chunks), chunks));
        expect(approval.filter((name) => main.has(name))).toEqual([]);
        const foreign = approval
            .flatMap((name) => chunks.get(name)!.moduleIds)
            .filter((id) => /[\\/]modules[\\/]|[\\/]src[\\/](main|App)\.tsx$/.test(id));
        expect(foreign).toEqual([]);
    });

    it('核可頁的 chunk 之間沒有循環 import', () => {
        expect(hasCycle(entryOf(html.get('approval.html')!, chunks), chunks)).toBe(false);
    });
});
