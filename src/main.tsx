// src/main.tsx

// polyfills MUST stay the first import — patches globals (structuredClone,
// AbortSignal.timeout, …) before any dependency module evaluates
import './lib/polyfills';
import { StrictMode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { TooltipProvider } from './ui';
import { AppGate } from './app-gate';
import { AppErrorBoundary } from './components/app-error-boundary';
import './index.css';
import { startAnalytics } from './lib/analytics';
import { startContractRefresh } from './lib/contract-refresh';
import { bootstrap } from './lib/boot';
import { initTheme } from './lib/theme-store';
import { startBracketRuntime } from './lib/bracket';
import { startBackgroundExecution } from './lib/execution/background';
import { startOddSpreadService } from './lib/odd-spread-service';
import { startTriggerEngine } from './lib/trigger-engine';
import { startConditionalRuntime } from './lib/conditional/runtime';

initTheme();
startAnalytics();
// 每個視窗（含彈出視窗）各自跟著商品異動重讀自己用到的商品
startContractRefresh();
// both are no-ops outside the main window (#102: main-only execution)
startTriggerEngine();
startBracketRuntime();
// 整零價差兩腳送單：接回重新整理前的執行並追蹤成交（只在執行中的主視窗）
startOddSpreadService();
// #201 「背景持續執行（實驗）」: mirror the App's background engine (desktop
// only; every window displays, the main window keeps its quotes)
startBackgroundExecution();
// #226 收盤前平倉 time orders run 全平並取消 in the executing main window
startConditionalRuntime();
bootstrap();
// #201 ③ dev only: `?mockPendingConfirm` shows fake 委託待確認 cards until the
// background engine implements the contract. Never part of a release build.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('mockPendingConfirm')) {
    void import('./lib/execution/pending-confirm-dev').then(m => m.installMockPendingConfirm());
}

// #226 dev only: `?condDemo` fills the 條件單管理面板 with sample rows (no
// trigger, order or server state behind them). Never part of a release build.
if (import.meta.env.DEV && new URLSearchParams(location.search).has('condDemo')) {
    void import('./lib/conditional/demo-install').then(m => m.installConditionalDemo());
}

// dev only: `?quoteTiming` (or VITE_QUOTE_TIMING=1 for every window) times each
// quote until it is drawn; `__quoteTiming.report()` in the console. Nothing is
// shown, stored or sent. Never part of a release build. scripts/quote-load/README.md
if (import.meta.env.DEV && (import.meta.env.VITE_QUOTE_TIMING || new URLSearchParams(location.search).has('quoteTiming'))) {
    void import('./lib/quote-timing-dev').then(m => m.installQuoteTiming());
}

const rootElement = document.getElementById('root');
if (!rootElement) {
    throw new Error('Root element #root not found');
}

// Vite can re-evaluate this entry module during HMR. Keep the Root on the DOM
// node so a hot update renders into the existing tree instead of calling
// createRoot twice (which also duplicated background bootstrap side effects).
const rootHost = rootElement as HTMLElement & { __shioajiRoot?: Root };
const root = rootHost.__shioajiRoot ?? createRoot(rootHost);
rootHost.__shioajiRoot = root;
root.render(
    <StrictMode>
        <AppErrorBoundary>
            <TooltipProvider><AppGate /></TooltipProvider>
        </AppErrorBoundary>
    </StrictMode>,
);
