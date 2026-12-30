// scripts/isolated-worker-plugin.ts — `import code from './x-worker.ts?isolated-worker'`
// 把 worker 進入點連同相依模組打成一段可單獨執行的程式碼（字串）。
// src/lib/isolated-worker.ts 在沒有網路、讀不到 App 的框架裡啟動它，那裡載不了任何網址，
// 所以不能用一般的 `new Worker(new URL(...))`。開發、正式打包與測試走同一條路。

import path from 'node:path';
import { build, type Plugin, type ResolvedConfig } from 'vite';

const QUERY = '?isolated-worker';

export function isolatedWorkerPlugin(): Plugin {
    let config: ResolvedConfig;
    return {
        name: 'sj-isolated-worker',
        enforce: 'pre',
        // 主 App 與 approval 共用同一份設定
        sharedDuringBuild: true,
        configResolved(resolved) {
            config = resolved;
        },
        async resolveId(source, importer) {
            if (!source.endsWith(QUERY)) return null;
            const found = await this.resolve(source.slice(0, -QUERY.length), importer, { skipSelf: true });
            return found ? `${found.id}${QUERY}` : null;
        },
        async load(id) {
            if (!id.endsWith(QUERY)) return null;
            const entry = id.slice(0, -QUERY.length);
            const result = await build({
                configFile: false,
                envDir: false,
                root: config.root,
                logLevel: 'warn',
                resolve: { alias: config.resolve.alias },
                build: {
                    write: false,
                    minify: config.command === 'build',
                    target: config.build.target,
                    copyPublicDir: false,
                    rolldownOptions: {
                        input: entry,
                        output: { format: 'iife', codeSplitting: false },
                    },
                },
            });
            const output = (Array.isArray(result) ? result : [result]).flatMap((r) => ('output' in r ? r.output : []));
            const chunks = output.filter((o) => o.type === 'chunk');
            if (chunks.length !== 1) {
                throw new Error(`${path.basename(entry)} 必須打成單一段程式碼（現在是 ${chunks.length} 段）`);
            }
            const [chunk] = chunks;
            for (const file of chunk!.moduleIds) {
                if (path.isAbsolute(file)) this.addWatchFile(file);
            }
            return { code: `export default ${JSON.stringify(chunk!.code)};`, map: null };
        },
    };
}
