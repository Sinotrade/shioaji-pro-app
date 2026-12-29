// src/vite-env.d.ts
/// <reference types="vite/client" />

// injected by vite define from the repo-root SHIOAJI_VERSION file —
// the single source of truth for the bundled server version
declare const __SHIOAJI_APP_VERSION__: string;
declare const __SHIOAJI_BUILD_VERSION__: string;
declare const __SHIOAJI_SERVER_VERSION__: string;

// scripts/isolated-worker-plugin.ts：把 worker 進入點打成一段可單獨執行的程式碼
declare module '*?isolated-worker' {
    const code: string;
    export default code;
}
