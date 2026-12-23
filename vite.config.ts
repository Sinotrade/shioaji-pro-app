// vite.config.ts

import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { buildVersionLabel } from './src/lib/build-version';
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, searchForWorkspaceRoot } from 'vite';
import { configDefaults } from 'vitest/config';
import { etfMetadataProxyPlugin } from './scripts/dev-etf-proxy';

// closed-source modules (AI Agent, future tiered features) live in the
// private repo, checked out into ./modules on desktop builds; open-source
// builds resolve '@modules' to the empty stub manifest
const modulesDir = path.resolve(__dirname, './modules/index.ts');
const modulesTarget = fs.existsSync(modulesDir)
    ? modulesDir
    : path.resolve(__dirname, './src/modules-stub/index.ts');
// In the split public/private worktree, ./modules is a symlink into the
// private checkout. Vite resolves Worker URLs to that real path, so explicitly
// allow the resolved modules directory without hard-coding either repository.
const modulesAllowDir = path.dirname(fs.realpathSync(modulesTarget));
const pkg = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8'),
) as { version?: string };

export default defineConfig(({ mode, command }) => {
    const env = loadEnv(mode, process.cwd(), '');
    // QA bundle（pnpm desktop:qa）以 --mode qa 建置，與 dev 一樣鎖定隔離埠；
    // 未設定時 build 失敗，不可產出會連到正式 21322／8080 的 QA App。
    const devPort = command === 'serve' || mode === 'qa' ? env.VITE_DEV_SERVER_PORT : undefined;
    if (mode === 'qa' && !devPort) {
        throw new Error('QA build 必須設定 VITE_DEV_SERVER_PORT（例如 21323），拒絕建置');
    }
    const isolatedApi = devPort ? `http://127.0.0.1:${Number(devPort)}` : undefined;
    if (devPort && (!Number.isInteger(Number(devPort)) || Number(devPort) < 1024 || Number(devPort) > 65535)) {
        throw new Error('VITE_DEV_SERVER_PORT 必須是 1024–65535');
    }
    if (isolatedApi && env.VITE_API_TARGET && env.VITE_API_TARGET !== isolatedApi) {
        throw new Error('隔離 dev 服務與 VITE_API_TARGET 不一致，拒絕啟動');
    }
    let revision: string | undefined;
    let dirty = false;
    try {
        revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
        dirty = execFileSync('git', ['status', '--porcelain', '--untracked-files=normal'], { cwd: __dirname, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim().length > 0;
    } catch {
        // Source archives remain explicitly dev/unknown, never a stale release.
    }
    const displayVersion = buildVersionLabel({
        command, revision, dirty,
        refType: process.env.GITHUB_REF_TYPE,
        refName: process.env.GITHUB_REF_NAME,
    });
    return {
        base: env.VITE_BASE ?? '/',
        // shioaji app upload flattens nested paths — emit a flat bundle.
        // target: old Intel Macs run older WKWebView (Safari 13–15 era);
        // Vite 8's default (baseline-widely-available ≈ Safari 16) emits
        // syntax those webviews cannot parse → white screen on launch (#4)
        build: {
            assetsDir: '',
            target: ['es2020', 'safari13'],
            rolldownOptions: {
                // 主 App；核可頁在下方 approval environment 另外打包
                input: { main: path.resolve(__dirname, 'index.html') },
                output: {
                    // vendor 依 maxSize 拆成多顆後彼此循環 import（例：@floating-ui 的
                    // createCoords 在另一顆 vendor 還沒初始化就被呼叫，正式版開機
                    // 「b is not a function」）。保證跨 chunk 依原始模組順序執行。
                    strictExecutionOrder: true,
                    codeSplitting: {
                        groups: [
                            {
                                name: 'agent',
                                test: /[\\/]modules[\\/]agent[\\/]/,
                                priority: 4,
                            },
                            {
                                name: 'backtest',
                                test: /[\\/]modules[\\/]backtest[\\/]/,
                                priority: 3,
                            },
                            {
                                name: 'markdown',
                                test: /node_modules[\\/](?:react-markdown|remark-|rehype-|unified|micromark|mdast|hast)/,
                                priority: 2,
                            },
                            {
                                name: 'vendor',
                                test: /node_modules/,
                                priority: 1,
                                maxSize: 400_000,
                            },
                        ],
                    },
                },
            },
        },
        // react-draggable (react-grid-layout dep) reads process.env at runtime
        define: {
            'process.env': {},
            // feature-flag service client key (publishable) — from .env
            // locally, or the STATSIG_CLIENT_KEY secret in CI builds
            __STATSIG_CLIENT_KEY__: JSON.stringify(
                env.STATSIG_CLIENT_KEY ??
                    process.env.STATSIG_CLIENT_KEY ??
                    '',
            ),
            __SHIOAJI_APP_VERSION__: JSON.stringify(pkg.version ?? ''),
            __SHIOAJI_BUILD_VERSION__: JSON.stringify(displayVersion),
            // bundled server version（repo 根目錄 SHIOAJI_VERSION —
            // 與 CI 下載 sidecar 的同一個來源）— app 開機做版本握手
            __SHIOAJI_SERVER_VERSION__: JSON.stringify(
                fs
                    .readFileSync(
                        path.resolve(__dirname, 'SHIOAJI_VERSION'),
                        'utf8',
                    )
                    .trim(),
            ),
        },
        plugins: [vanillaExtractPlugin(), react(), etfMetadataProxyPlugin()],
        test: {
            setupFiles: ['./src/test/offline-shioaji-data.ts'],
            // The desktop overlay is mirrored here for Tauri dev/CI, but its
            // Rust-adjacent Node tests use node:test rather than Vitest.
            exclude: [
                ...configDefaults.exclude,
                'src-tauri/**',
                'plugins/**/test/*.test.mjs',
            ],
        },
        resolve: {
            alias: {
                '@modules': modulesTarget,
                '@': path.resolve(__dirname, './src'),
            },
        },
        server: {
            // honor a harness-assigned port (preview tooling sets PORT);
            // default stays 5173 for tauri dev. Bind loopback only so Vite
            // is never exposed to the LAN.
            host: '127.0.0.1',
            port: Number(process.env.PORT) || 5173,
            fs: {
                allow: [searchForWorkspaceRoot(process.cwd()), modulesAllowDir],
            },
            proxy: {
                // dev 打自帶 sidecar（scripts/dev-api.sh，與 CI 打包同版
                // binary、port 21322）— 確保 API/UI 版本相符，不依賴使用
                // 者自裝在 8080 的 CLI。要打別台時用 VITE_API_TARGET 蓋掉
                '/api': env.VITE_API_TARGET ?? isolatedApi ?? 'http://127.0.0.1:21322',
                // 美股帳務能力判斷讀 sidecar 的 /openapi.json（dev 才需要 proxy）
                '/openapi.json': env.VITE_API_TARGET ?? isolatedApi ?? 'http://127.0.0.1:21322',
                // 名人發文面板（contrib/post-watch）：本機偵測程式的 API；偵測程式要自己另外開
                '/postwatch': env.VITE_POSTWATCH_TARGET ?? 'http://127.0.0.1:21348',
            },
        },
        preview: { host: '127.0.0.1' },
        // Agent 交易核可視窗（approval.html）是 native 信任邊界，獨立打包
        // （docs/design/order-confirm-split.md）。和主 App 同一次打包時它會
        // 共用 vendor／agent chunk，那幾顆 chunk 彼此循環 import；從核可頁
        // 進入循環時模組還沒初始化就被呼叫，整頁沒掛載、正式版視窗全白
        // （#515）。分成兩個 environment，核可頁只打成自己一顆 JS。
        environments: {
            approval: {
                consumer: 'client',
                build: {
                    // 主 App 先建（清空 dist），核可頁再寫進同一個 dist
                    emptyOutDir: false,
                    copyPublicDir: false,
                    rolldownOptions: {
                        // 字串（不是物件）才會取代、而不是併入上面主 App 的 input
                        input: path.resolve(__dirname, 'approval.html'),
                        output: { codeSplitting: false },
                    },
                },
            },
        },
        builder: {
            async buildApp(builder) {
                await builder.build(builder.environments.client!);
                await builder.build(builder.environments.approval!);
            },
        },
    };
});
