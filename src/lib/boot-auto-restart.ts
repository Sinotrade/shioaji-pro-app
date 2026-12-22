// src/lib/boot-auto-restart.ts — 開機自動重啟的上限（#506）。
//
// 開機看到本 App 自己的伺服器不能用（版本、模式、協定不符或不健康）時會停掉重啟，
// 健康後重新載入畫面再檢查一次。重啟後如果還是同樣的問題，以前會一直重啟下去：
// 例如 sidecar 比前端預期的舊（1.8.0 對 1.8.1），每次重啟起來的都是同一個舊執行檔。
//
// - 版本不符：重啟一次（可能只是舊版 App 留下來還在跑的伺服器）；重啟後仍不符就停止，
//   說明目前是哪一版、需要哪一版、去哪裡拿。
// - 其他原因：10 分鐘內最多自動重啟 3 次，之後停止並請使用者到伺服器面板查看。
// 次數記在 sessionStorage（重新載入畫面還在，關掉 App 就清掉）；開機成功接上伺服器時清除。

import { canonicalServerVersion, sameServerVersion } from './runtime';

const KEY = 'shioaji:boot-auto-restart';
const WINDOW_MS = 10 * 60_000;
export const MAX_AUTO_RESTARTS = 3;

interface RestartRecord {
    count: number;
    /** 曾因版本不符重啟過：重啟前伺服器回報的版本 */
    versionFrom?: string;
    /** 第一次重啟的時間；超過 WINDOW_MS 就重算 */
    since: number;
}

export type AutoRestartVerdict =
    | { kind: 'restart'; reason: 'version' | 'unhealthy' }
    | { kind: 'version-stuck'; running: string; expected: string }
    | { kind: 'too-many'; count: number };

function versionMismatch(version: string | undefined, expected: string): version is string {
    return expected !== '' && !!version && !sameServerVersion(version, expected);
}

function read(now: number): RestartRecord | null {
    try {
        const raw = sessionStorage.getItem(KEY);
        if (!raw) return null;
        const rec = JSON.parse(raw) as RestartRecord;
        if (typeof rec?.count !== 'number' || typeof rec.since !== 'number') return null;
        return now - rec.since > WINDOW_MS ? null : rec;
    } catch {
        return null;
    }
}

/** 這次開機要不要自動重啟本 App 的伺服器。 */
export function autoRestartVerdict(
    status: { version?: string },
    expected: string,
    now = Date.now(),
): AutoRestartVerdict {
    const rec = read(now);
    if (versionMismatch(status.version, expected)) {
        if (rec?.versionFrom) {
            return { kind: 'version-stuck', running: canonicalServerVersion(status.version), expected: canonicalServerVersion(expected) };
        }
    }
    if (rec && rec.count >= MAX_AUTO_RESTARTS) return { kind: 'too-many', count: rec.count };
    return { kind: 'restart', reason: versionMismatch(status.version, expected) ? 'version' : 'unhealthy' };
}

/** 記下一次自動重啟。 */
export function noteAutoRestart(status: { version?: string }, expected: string, now = Date.now()): void {
    const rec = read(now) ?? { count: 0, since: now };
    rec.count += 1;
    if (versionMismatch(status.version, expected)) rec.versionFrom = status.version;
    try { sessionStorage.setItem(KEY, JSON.stringify(rec)); } catch { /* storage unavailable: unbounded as before */ }
}

/** 開機已接上可用的伺服器：之後的異常重新計算。 */
export function clearAutoRestarts(): void {
    try { sessionStorage.removeItem(KEY); } catch { /* storage unavailable */ }
}

/** 版本不符、重啟也沒有用時的說明：需要哪一版、去哪裡拿（開發套件與正式 App 不同）。 */
export function versionMismatchNotice(running: string, expected: string, devkit: boolean): { title: string; body: string } {
    const head = `目前的 shioaji server 是 v${running}，這版 App 需要 v${expected}，重啟後仍不符。`;
    return {
        title: '伺服器版本不符，已停止自動重啟',
        body: devkit
            ? `${head}請到 Shioaji 官方 release 下載 v${expected}（同公開 repo 的 SHIOAJI_VERSION），放到 src-tauri/binaries/shioaji-<target-triple>，或設 SJPRO_DEVKIT_SIDECAR；步驟見開發套件 README「放 sidecar」。換好後到「伺服器」面板重新啟動。`
            : `${head}App 內建對應版本的伺服器：請結束其他還在執行的 shioaji 程序後重開 App；仍不符請重新安裝最新版 Shioaji Pro。`,
    };
}

export const TOO_MANY_RESTARTS_NOTICE = {
    title: '伺服器多次自動重啟仍異常，已停止自動重啟',
    body: '請到「伺服器」面板查看狀態與紀錄後手動重新啟動。',
};

/** 是不是桌面開發套件（bundle id 以 .devkit 結尾）；讀不到就當正式 App。 */
export async function isDevkitShell(): Promise<boolean> {
    try {
        const { getIdentifier } = await import('@tauri-apps/api/app');
        return (await getIdentifier()).endsWith('.devkit');
    } catch {
        return false;
    }
}
