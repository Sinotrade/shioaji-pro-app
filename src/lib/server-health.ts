// /health can return HTTP 200 while the broker session is unavailable.
// A recovering session also rejects data requests, so neither state may
// trigger the post-start reload or be shown as ready.
export function serverHealthReady(health: {
    status?: string;
    session_recovering?: boolean;
}): boolean {
    return (health.status === 'healthy' || health.status === 'degraded') &&
        health.session_recovering !== true;
}

/** Why a reachable server is not ready (its /health report, 200 or 503).
 *  - recovering：session 斷線自癒中，會自己回來
 *  - disconnected：status unhealthy 且沒有在自癒 — SDK 1.8.1 起 401（token
 *    被撤銷／封鎖）斷線、或 token 已過期。不會自己恢復，要重啟伺服器重新登入 */
export function serverHealthIssue(health: {
    status?: string;
    session_recovering?: boolean;
} | null | undefined): 'recovering' | 'disconnected' | null {
    if (!health) return null;
    if (health.session_recovering === true) return 'recovering';
    if (health.status === 'unhealthy') return 'disconnected';
    return null;
}

export const SERVER_DISCONNECTED_TEXT =
    '與券商的連線已中斷或登入已失效（例如 API 金鑰被撤銷），不會自動恢復；請重新啟動伺服器重新登入';
