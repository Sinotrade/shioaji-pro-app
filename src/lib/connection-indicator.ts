// src/lib/connection-indicator.ts — 頂欄「伺服器」按鈕的單一指示點：伺服器與行情串流合成一個顏色。
// 綠（ok）：伺服器運行中且行情即時；黃（warning）：啟動、暖機、自癒中，或串流同步中／資料停住；
// 紅（danger）：伺服器停止、連線中斷，或串流斷線。兩層各自的狀態在按鈕的浮層裡分開顯示。

import type { StreamStatus } from './stream';

/** 伺服器管理員算出的生命週期（server-manager.tsx 的 phase） */
export type ServerPhase = 'starting' | 'connecting' | 'recovering' | 'disconnected' | 'ok' | 'down';

/** 指示點的三種顏色：ok＝綠、warn＝黃、down＝紅 */
export type IndicatorTone = 'ok' | 'warn' | 'down';

/** 浮層裡「伺服器」那一層的狀態 */
export type ServerLayer = 'starting' | 'connecting' | 'warming' | 'running' | 'recovering' | 'disconnected' | 'stopped';

/** 行情串流的中文狀態（代號 LIVE／SYNC／STALE／LOST 見 STREAM_CODE，debug 面板也用） */
export const STREAM_LABEL: Record<StreamStatus, string> = {
    live: '即時',
    connecting: '同步中',
    stale: '資料停住',
    down: '斷線',
};

export const STREAM_CODE: Record<StreamStatus, string> = {
    live: 'LIVE',
    connecting: 'SYNC',
    stale: 'STALE',
    down: 'LOST',
};

/**
 * 合成的顏色取最差的那一層。啟動中（使用者剛按啟動／重啟）串流本來就還沒連上，
 * 這時算黃不算紅，避免每次啟動都閃紅。
 */
export function indicatorTone(phase: ServerPhase, stream: StreamStatus): IndicatorTone {
    if (phase === 'ok' && stream === 'live') return 'ok';
    if (phase === 'down' || phase === 'disconnected') return 'down';
    if (phase === 'starting') return 'warn';
    if (stream === 'down') return 'down';
    return 'warn';
}

/** 浮層「伺服器」那一層：只看伺服器本身，不看串流 */
export function serverLayer(phase: ServerPhase, running: boolean, healthy: boolean | undefined): ServerLayer {
    if (phase === 'starting') return 'starting';
    if (phase === 'recovering') return 'recovering';
    if (phase === 'disconnected') return 'disconnected';
    // 只有生命週期判定停止才算未運行；狀態還沒讀到、或串流有動靜但伺服器狀態未確認時是「連線中」
    if (phase === 'down') return 'stopped';
    if (!running) return 'connecting';
    return healthy ? 'running' : 'warming';
}

export function serverLayerTone(layer: ServerLayer): IndicatorTone {
    if (layer === 'running') return 'ok';
    if (layer === 'disconnected' || layer === 'stopped') return 'down';
    return 'warn';
}

export const SERVER_LAYER_LABEL: Record<ServerLayer, string> = {
    starting: '啟動中',
    connecting: '連線中',
    warming: '暖機中',
    running: '運行中',
    recovering: '行情恢復中',
    disconnected: '連線中斷',
    stopped: '未運行',
};

/** 按鈕的無障礙名稱與提示：以畫面上的字開頭，再說兩層的狀態 */
export function indicatorLabel(visible: string, layer: ServerLayer, stream: StreamStatus): string {
    return `${visible}：伺服器${SERVER_LAYER_LABEL[layer]}，行情串流${STREAM_LABEL[stream]}`;
}
