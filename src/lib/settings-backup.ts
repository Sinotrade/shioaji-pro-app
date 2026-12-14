// src/lib/settings-backup.ts — JSON 匯出／匯入設定檔（跨 Chrome Profile／瀏覽器移轉）

import { isLinkGroup, type LinkGroupId } from './flash-link';
import {
    loadProfiles,
    loadWorkspace,
    sanitizeWorkspace,
    toStoredWorkspace,
    unsupportedPanelCount,
    upscaleLegacyWorkspace,
    validWorkspace,
    type Profile,
    type Workspace,
} from './workspace';

export const SETTINGS_BACKUP_FORMAT = 'fubon-trading-settings' as const;
export const SETTINGS_BACKUP_VERSION = 1 as const;
export const MAX_BACKUP_FILE_BYTES = 5 * 1024 * 1024;

const WS_STORAGE_KEY = 'sj-pro-workspace-v3';
const WS_LEGACY_KEY = 'sj-pro-workspace-v2';
const PROFILES_STORAGE_KEY = 'sj-pro-profiles-v2';
const PROFILES_LEGACY_KEY = 'sj-pro-profiles-v1';

const RISK_STORAGE_KEY = 'sj-pro-risk';
const CHART_ORDER_DEFAULTS_KEY = 'sj-pro-chart-order-defaults';
const FLASH_ORDER_DEFAULTS_KEY = 'sj-pro-flash-order-defaults';
const CONDITIONAL_SETTINGS_KEY = 'sj-pro-conditional-settings';

export const APPEARANCE_PREF_KEYS = [
    'sj-pro-theme',
    'sj-pro-watchlist-limit-style',
    'sj-pro-toast-scale',
    'sj-pro-header-items',
    'sj-pro-sound',
    'sj-pro-privacy-mode',
    'sj-pro-privacy-money',
    'fubon-workspace-ruler-precision',
] as const;

export const CHART_PREF_KEYS = [
    'sj-pro-chart-quick-intervals',
    'sj-pro-chart-hover-price',
    'sj-pro-chart-grid-style',
    'sj-pro-indicators-v3',
    'sj-pro-ind-defaults-v1',
    'sj-pro-ind-favs',
    // Executable custom JS indicator scripts (`sj-pro-custom-inds-v1`) are excluded from JSON backups.
    'fubon-ma-groups-v1',
    'sj-pro-chart-drawings',
    'sj-pro-chart-drawing-settings',
    'sj-pro-chart-drawing-tombstones',
    'fubon.chartAi.prefs.v1',
    'sj-pro-intraday-scale-mem',
    'sj-pro-intraday-style',
    'sj-pro-intraday-vol',
    'sj-pro-intraday-legend',
    'sj-pro-intraday-linewidth',
    'sj-pro-wall-display-v2',
    'sj-pro-watchlist-spark',
    'sj-pro-tray-sections',
    'sj-pro-tray-spark',
    'sj-pro-chainmap-theme',
    'sj-pro-chainmap-kind',
    'sj-pro-chainmap-heat-window',
    'sj-pro-chainmap-heat-form',
    'sj-pro-chainmap-view',
    'sj-pro-chainmap-rank-metric',
    'sj-pro-chainmap-holding-form',
    'sj-pro-chainmap-holding-grouping',
    'sj-pro-heatmap-cat',
    'sj-pro-panorama-size',
    'sj-pro-panorama-index',
    'sj-pro-scanner-mode',
    'sj-pro-panel-recents-v1',
] as const;

// 不納入 sj-pro-stock-order-conds：該鍵存放當日依 broker/account/seqno 紀錄的委託狀態，非可攜偏好設定。
export const TRADING_PREF_KEYS = [
    RISK_STORAGE_KEY,
    CHART_ORDER_DEFAULTS_KEY,
    FLASH_ORDER_DEFAULTS_KEY,
    'sj-pro-order-lot-preferences',
    'sj-pro-odd-spread-prefs-v1',
    CONDITIONAL_SETTINGS_KEY,
] as const;

export const PORTABLE_PREF_KEYS = [
    ...APPEARANCE_PREF_KEYS,
    ...CHART_PREF_KEYS,
    ...TRADING_PREF_KEYS,
] as const;

export const PORTABLE_PREF_KEY_SET = new Set<string>(PORTABLE_PREF_KEYS);
const APPEARANCE_KEY_SET = new Set<string>(APPEARANCE_PREF_KEYS);
const CHART_KEY_SET = new Set<string>(CHART_PREF_KEYS);
const TRADING_KEY_SET = new Set<string>(TRADING_PREF_KEYS);

export interface SettingsBackupV1 {
    format: typeof SETTINGS_BACKUP_FORMAT;
    version: typeof SETTINGS_BACKUP_VERSION;
    exportedAt: string;
    workspace?: Workspace;
    profiles?: Profile[];
    preferences?: Record<string, string>;
}

export interface SettingsBackupSummary {
    exportedAt: string | null;
    hasWorkspace: boolean;
    panelCount: number;
    profileCount: number;
    profileNames: string[];
    appearanceCount: number;
    chartCount: number;
    tradingCount: number;
    totalPrefCount: number;
    unsupportedPanelCount: number;
    ignoredKeyCount: number;
}

export interface ParsedSettingsBackup {
    backup: SettingsBackupV1;
    summary: SettingsBackupSummary;
}

export type ParseSettingsBackupResult =
    | { ok: true; data: ParsedSettingsBackup }
    | { ok: false; error: string };

export interface ApplySettingsBackupOptions {
    includeWorkspace?: boolean;
    includeProfiles?: boolean;
    profileMode?: 'merge' | 'replace';
    includePreferences?: boolean;
    storage?: Storage;
}

export interface ApplySettingsBackupResult {
    workspace?: Workspace;
    profiles?: Profile[];
    appliedPrefCount: number;
    needsReload: boolean;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return !!value && typeof value === 'object' && !Array.isArray(value);
}

function defaultStorage(): Storage | undefined {
    try {
        return typeof localStorage !== 'undefined' ? localStorage : undefined;
    } catch {
        return undefined;
    }
}

function scrubBlockAccounts(block: Record<string, unknown>): void {
    delete block.flashAccounts;
    if (!isPlainObject(block.chartOrder)) {
        delete block.chartOrder;
        return;
    }
    const cleanedOrder: Record<string, unknown> = {};
    for (const [market, entry] of Object.entries(block.chartOrder)) {
        if (!isPlainObject(entry)) continue;
        const { accountKey: _ignored, ...rest } = entry;
        if (Object.keys(rest).length > 0) cleanedOrder[market] = rest;
    }
    if (Object.keys(cleanedOrder).length > 0) block.chartOrder = cleanedOrder;
    else delete block.chartOrder;
}

function scrubRuntimeWorkspaceAccounts(w: Workspace): Workspace {
    const cloned = structuredClone(w);
    for (const block of cloned.blocks) {
        scrubBlockAccounts(block as unknown as Record<string, unknown>);
    }
    if (cloned.unsupported) {
        for (const block of cloned.unsupported.blocks) {
            scrubBlockAccounts(block);
        }
    }
    return cloned;
}

/** 將版面轉為可攜存檔格式，並清除所有綁定帳戶的欄位（flashAccounts、chartOrder.accountKey）。 */
export function scrubWorkspaceAccounts(w: Workspace): Workspace {
    const stored = structuredClone(toStoredWorkspace(w));
    for (const block of stored.blocks) {
        scrubBlockAccounts(block as unknown as Record<string, unknown>);
    }
    return stored;
}

function normalizeRiskBase(obj: Record<string, unknown>): Record<string, unknown> {
    const maxQty = Number(obj.maxQty);
    const maxDailyLoss = Number(obj.maxDailyLoss);
    return {
        enabled: !!obj.enabled,
        maxQty: Number.isFinite(maxQty) && maxQty > 0 ? maxQty : 0,
        maxDailyLoss: Number.isFinite(maxDailyLoss) && maxDailyLoss > 0 ? maxDailyLoss : 0,
        escCancelAll: !!obj.escCancelAll,
        confirmManualOrders: !!obj.confirmManualOrders,
        orderLineLock: !!obj.orderLineLock,
    };
}

/** 匯出風控設定時移除本機鎖定狀態 `locked`，避免將緊急鎖定／解鎖狀態帶到別處。 */
export function sanitizeRiskForExport(raw: string): string | null {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPlainObject(parsed)) return null;
        return JSON.stringify(normalizeRiskBase(parsed));
    } catch {
        return null;
    }
}

/** 匯入風控設定時保留目標端既有的 Kill Switch `locked` 狀態，絕不由匯入檔覆寫。 */
export function sanitizeRiskForImport(raw: string, currentRaw: string | null): string | null {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPlainObject(parsed)) return null;
        let currentLocked = false;
        if (currentRaw) {
            try {
                const currentParsed = JSON.parse(currentRaw) as unknown;
                if (isPlainObject(currentParsed)) currentLocked = !!currentParsed.locked;
            } catch {
                currentLocked = false;
            }
        }
        return JSON.stringify({
            ...normalizeRiskBase(parsed),
            locked: currentLocked,
        });
    } catch {
        return null;
    }
}

/** 清除預設下單設定裡可能殘留的 `accountKey`。 */
export function sanitizeOrderDefaults(raw: string): string | null {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPlainObject(parsed)) return null;
        const out: Record<string, unknown> = {};
        for (const [market, entry] of Object.entries(parsed)) {
            if (!isPlainObject(entry)) continue;
            const { accountKey: _ignored, ...rest } = entry;
            out[market] = rest;
        }
        return JSON.stringify(out);
    } catch {
        return null;
    }
}

/** 強制重置條件單匯入後的安全預設（關閉自動重啟、未支援策略與同步暫停停損旗標）。 */
export function sanitizeConditionalSettings(raw: string): string | null {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!isPlainObject(parsed)) return null;
        return JSON.stringify({
            ...parsed,
            autoRearm: false,
            autoProtectLateFill: false,
            pauseStopsExits: false,
        });
    } catch {
        return null;
    }
}

function sanitizePreferenceForExport(key: string, raw: string): string | null {
    if (key === RISK_STORAGE_KEY) return sanitizeRiskForExport(raw);
    if (key === CHART_ORDER_DEFAULTS_KEY || key === FLASH_ORDER_DEFAULTS_KEY) {
        return sanitizeOrderDefaults(raw);
    }
    if (key === CONDITIONAL_SETTINGS_KEY) return sanitizeConditionalSettings(raw);
    return raw;
}

function sanitizePreferenceForImport(key: string, raw: string, storage: Storage | undefined): string | null {
    if (key === RISK_STORAGE_KEY) {
        return sanitizeRiskForImport(raw, storage?.getItem(RISK_STORAGE_KEY) ?? null);
    }
    if (key === CHART_ORDER_DEFAULTS_KEY || key === FLASH_ORDER_DEFAULTS_KEY) {
        return sanitizeOrderDefaults(raw);
    }
    if (key === CONDITIONAL_SETTINGS_KEY) return sanitizeConditionalSettings(raw);
    return raw;
}

function validateAndSanitizeWorkspace(raw: unknown): Workspace | null {
    if (!isPlainObject(raw)) return null;
    const { unsupported: _ignoredUnsupported, ...candidate } = raw;
    if (!validWorkspace(candidate)) return null;

    const seenIds = new Set<string>();
    for (const block of candidate.blocks) {
        if (typeof block.id !== 'string' || !block.id.trim()) return null;
        if (seenIds.has(block.id)) return null;
        seenIds.add(block.id);
        if (typeof block.type !== 'string' || !block.type.trim()) return null;
    }

    const seenLayoutIds = new Set<string>();
    for (const item of candidate.layout) {
        if (typeof item.i !== 'string' || !seenIds.has(item.i) || seenLayoutIds.has(item.i)) {
            return null;
        }
        seenLayoutIds.add(item.i);
        if (
            !Number.isFinite(item.x) || item.x < 0 ||
            !Number.isFinite(item.y) || item.y < 0 ||
            !Number.isFinite(item.w) || item.w <= 0 ||
            !Number.isFinite(item.h) || item.h <= 0
        ) {
            return null;
        }
    }

    let cleanedLinkGroups: Partial<Record<LinkGroupId, string>> | undefined;
    if (candidate.linkGroups !== undefined) {
        if (!isPlainObject(candidate.linkGroups)) return null;
        const groups: Partial<Record<LinkGroupId, string>> = {};
        for (const [group, code] of Object.entries(candidate.linkGroups)) {
            if (isLinkGroup(group) && typeof code === 'string' && code.trim()) {
                groups[group] = code;
            }
        }
        if (Object.keys(groups).length > 0) cleanedLinkGroups = groups;
    }

    const cleanCandidate: Workspace = {
        ...structuredClone(candidate),
        ...(typeof candidate.preciseGrid === 'boolean' ? { preciseGrid: candidate.preciseGrid } : {}),
    };
    if (cleanedLinkGroups) cleanCandidate.linkGroups = cleanedLinkGroups;
    else delete cleanCandidate.linkGroups;

    return scrubRuntimeWorkspaceAccounts(sanitizeWorkspace(cleanCandidate));
}

function readWorkspaceFromStorage(storage: Storage | undefined): Workspace | undefined {
    if (!storage) return undefined;
    if (storage === defaultStorage()) return loadWorkspace();
    try {
        const raw = storage.getItem(WS_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as unknown;
            const validated = validateAndSanitizeWorkspace(parsed);
            if (validated) return validated;
        }
    } catch {
        // fall through to legacy
    }
    try {
        const legacyRaw = storage.getItem(WS_LEGACY_KEY);
        if (legacyRaw) {
            const parsed = JSON.parse(legacyRaw) as unknown;
            if (isPlainObject(parsed)) {
                const { unsupported: _u, ...rest } = parsed;
                if (validWorkspace(rest)) {
                    return validateAndSanitizeWorkspace(upscaleLegacyWorkspace(rest)) ?? undefined;
                }
            }
        }
    } catch {
        // fall through
    }
    return undefined;
}

function readProfilesFromStorage(storage: Storage | undefined): Profile[] {
    if (!storage) return [];
    if (storage === defaultStorage()) return loadProfiles();
    const parseArray = (raw: string, legacy: boolean): Profile[] | null => {
        const arr = JSON.parse(raw) as unknown;
        if (!Array.isArray(arr)) return null;
        const out: Profile[] = [];
        for (const item of arr) {
            if (!isPlainObject(item) || typeof item.name !== 'string' || !item.name.trim()) continue;
            const sourceWs = legacy && isPlainObject(item.workspace) && validWorkspace(item.workspace)
                ? upscaleLegacyWorkspace(item.workspace)
                : item.workspace;
            const ws = validateAndSanitizeWorkspace(sourceWs);
            if (!ws) continue;
            out.push({
                name: item.name,
                workspace: ws,
                ...(typeof item.icon === 'string' && item.icon ? { icon: item.icon } : {}),
            });
        }
        return out;
    };
    try {
        const raw = storage.getItem(PROFILES_STORAGE_KEY);
        if (raw) {
            const parsed = parseArray(raw, false);
            if (parsed) return parsed;
        }
    } catch {
        // fall through
    }
    try {
        const legacy = storage.getItem(PROFILES_LEGACY_KEY);
        if (legacy) {
            const parsed = parseArray(legacy, true);
            if (parsed) return parsed;
        }
    } catch {
        // fall through
    }
    return [];
}

/** 建立可匯出的版面與偏好設定備份 JSON 物件。 */
export function buildSettingsBackup(opts: {
    workspace?: Workspace;
    profiles?: Profile[];
    storage?: Storage;
    now?: Date;
} = {}): SettingsBackupV1 {
    const storage = opts.storage ?? defaultStorage();
    const sourceWorkspace = opts.workspace ?? readWorkspaceFromStorage(storage);
    const sourceProfiles = opts.profiles ?? readProfilesFromStorage(storage);

    const preferences: Record<string, string> = {};
    if (storage) {
        for (const key of PORTABLE_PREF_KEYS) {
            const raw = storage.getItem(key);
            if (typeof raw !== 'string') continue;
            const clean = sanitizePreferenceForExport(key, raw);
            if (clean !== null) preferences[key] = clean;
        }
    }

    return {
        format: SETTINGS_BACKUP_FORMAT,
        version: SETTINGS_BACKUP_VERSION,
        exportedAt: (opts.now ?? new Date()).toISOString(),
        ...(sourceWorkspace ? { workspace: scrubWorkspaceAccounts(sourceWorkspace) } : {}),
        ...(sourceProfiles.length > 0
            ? {
                profiles: sourceProfiles.map((p) => ({
                    name: p.name,
                    workspace: scrubWorkspaceAccounts(p.workspace),
                    ...(p.icon ? { icon: p.icon } : {}),
                })),
            }
            : {}),
        ...(Object.keys(preferences).length > 0 ? { preferences } : {}),
    };
}

/** 產生預設下載檔名（`fubon-trading-settings-YYYY-MM-DD.json`）。 */
export function backupFilename(now = new Date()): string {
    const year = now.getFullYear();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${SETTINGS_BACKUP_FORMAT}-${year}-${month}-${day}.json`;
}

/** 將設定備份以 JSON 檔觸發瀏覽器下載，並回傳檔名。 */
export function downloadSettingsBackup(backup: SettingsBackupV1, now = new Date()): string {
    const filename = backupFilename(now);
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return filename;
}

/** 解析並驗證使用者上傳的設定檔 JSON，過濾不安全／不支援的鍵值。 */
export function parseSettingsBackup(text: string): ParseSettingsBackupResult {
    if (text.length > MAX_BACKUP_FILE_BYTES || new TextEncoder().encode(text).byteLength > MAX_BACKUP_FILE_BYTES) {
        return { ok: false, error: '設定檔超過 5 MB 上限，請確認檔案是否正確。' };
    }

    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return { ok: false, error: '設定檔不是有效的 JSON 格式，無法讀取。' };
    }

    if (!isPlainObject(raw)) {
        return { ok: false, error: '設定檔內容格式不正確（必須為 JSON 物件）。' };
    }
    if (raw.format !== SETTINGS_BACKUP_FORMAT) {
        return { ok: false, error: '這不是 Fubon Trading 的設定備份檔。' };
    }
    if (raw.version !== SETTINGS_BACKUP_VERSION) {
        return { ok: false, error: `不支援的設定檔版本（version: ${String(raw.version ?? '未知')}）。` };
    }

    let workspace: Workspace | undefined;
    if (raw.workspace !== undefined) {
        const validated = validateAndSanitizeWorkspace(raw.workspace);
        if (!validated) {
            return { ok: false, error: '設定檔內的目前版面資料無效或已損毀。' };
        }
        workspace = validated;
    }

    let profiles: Profile[] | undefined;
    if (raw.profiles !== undefined) {
        if (!Array.isArray(raw.profiles)) {
            return { ok: false, error: '設定檔格式不正確：profiles 必須為陣列。' };
        }
        const byName = new Map<string, Profile>();
        for (const item of raw.profiles) {
            if (!isPlainObject(item) || typeof item.name !== 'string' || !item.name.trim()) {
                return { ok: false, error: '設定檔內的自訂版面缺少名稱或格式無效。' };
            }
            const ws = validateAndSanitizeWorkspace(item.workspace);
            if (!ws) {
                return { ok: false, error: `自訂版面「${item.name.trim()}」的版面資料無效。` };
            }
            const name = item.name.trim();
            if (byName.has(name)) byName.delete(name);
            byName.set(name, {
                name,
                workspace: ws,
                ...(typeof item.icon === 'string' && item.icon.trim() ? { icon: item.icon.trim() } : {}),
            });
        }
        profiles = [...byName.values()];
    }

    const cleanPrefs: Record<string, string> = {};
    let ignoredKeyCount = 0;
    if (raw.preferences !== undefined) {
        if (!isPlainObject(raw.preferences)) {
            return { ok: false, error: '設定檔格式不正確：preferences 必須為物件。' };
        }
        for (const [key, value] of Object.entries(raw.preferences)) {
            if (!PORTABLE_PREF_KEY_SET.has(key) || typeof value !== 'string') {
                ignoredKeyCount += 1;
                continue;
            }
            const cleaned = sanitizePreferenceForExport(key, value);
            if (cleaned === null) {
                ignoredKeyCount += 1;
                continue;
            }
            cleanPrefs[key] = cleaned;
        }
    }

    const hasProfiles = (profiles?.length ?? 0) > 0;
    const totalPrefCount = Object.keys(cleanPrefs).length;
    if (!workspace && !hasProfiles && totalPrefCount === 0) {
        return { ok: false, error: '設定檔內沒有可匯入的版面或偏好設定。' };
    }

    let appearanceCount = 0;
    let chartCount = 0;
    let tradingCount = 0;
    for (const key of Object.keys(cleanPrefs)) {
        if (APPEARANCE_KEY_SET.has(key)) appearanceCount += 1;
        else if (CHART_KEY_SET.has(key)) chartCount += 1;
        else if (TRADING_KEY_SET.has(key)) tradingCount += 1;
    }

    const exportedAt =
        typeof raw.exportedAt === 'string' && raw.exportedAt.trim() ? raw.exportedAt.trim() : null;
    const skippedPanels =
        (workspace ? unsupportedPanelCount(workspace) : 0) +
        (profiles?.reduce((n, p) => n + unsupportedPanelCount(p.workspace), 0) ?? 0);

    return {
        ok: true,
        data: {
            backup: {
                format: SETTINGS_BACKUP_FORMAT,
                version: SETTINGS_BACKUP_VERSION,
                exportedAt: exportedAt ?? new Date().toISOString(),
                ...(workspace ? { workspace } : {}),
                ...(hasProfiles ? { profiles } : {}),
                ...(totalPrefCount > 0 ? { preferences: cleanPrefs } : {}),
            },
            summary: {
                exportedAt,
                hasWorkspace: !!workspace,
                panelCount: workspace?.blocks.length ?? 0,
                profileCount: profiles?.length ?? 0,
                profileNames: profiles?.map((p) => p.name) ?? [],
                appearanceCount,
                chartCount,
                tradingCount,
                totalPrefCount,
                unsupportedPanelCount: skippedPanels,
                ignoredKeyCount,
            },
        },
    };
}

/** 將已驗證的備份寫入儲存（與選項過濾後的範圍），並回傳需要即時套用或重整的結果。 */
export function applySettingsBackup(
    parsed: ParsedSettingsBackup,
    options: ApplySettingsBackupOptions = {},
): ApplySettingsBackupResult {
    const storage = options.storage ?? defaultStorage();
    const includeWorkspace = options.includeWorkspace ?? true;
    const includeProfiles = options.includeProfiles ?? true;
    const profileMode = options.profileMode ?? 'merge';
    const includePreferences = options.includePreferences ?? true;

    const previousValues = new Map<string, string | null>();
    const writeKey = (key: string, value: string) => {
        if (!storage) return;
        if (!previousValues.has(key)) {
            previousValues.set(key, storage.getItem(key));
        }
        storage.setItem(key, value);
    };

    let appliedWorkspace: Workspace | undefined;
    let appliedProfiles: Profile[] | undefined;
    let appliedPrefCount = 0;

    try {
        if (includeWorkspace && parsed.backup.workspace) {
            appliedWorkspace = scrubRuntimeWorkspaceAccounts(sanitizeWorkspace(parsed.backup.workspace));
            writeKey(WS_STORAGE_KEY, JSON.stringify(toStoredWorkspace(appliedWorkspace)));
        }

        if (includeProfiles && parsed.backup.profiles && parsed.backup.profiles.length > 0) {
            const incoming = parsed.backup.profiles.map((p) => ({
                name: p.name,
                workspace: scrubRuntimeWorkspaceAccounts(sanitizeWorkspace(p.workspace)),
                ...(p.icon ? { icon: p.icon } : {}),
            }));
            if (profileMode === 'replace') {
                appliedProfiles = incoming;
            } else {
                const existing = readProfilesFromStorage(storage);
                const incomingNames = new Set(incoming.map((p) => p.name));
                appliedProfiles = [
                    ...existing.filter((p) => !incomingNames.has(p.name)),
                    ...incoming,
                ];
            }
            writeKey(
                PROFILES_STORAGE_KEY,
                JSON.stringify(
                    appliedProfiles.map((p) => ({
                        ...p,
                        workspace: toStoredWorkspace(p.workspace),
                    })),
                ),
            );
        }

        if (includePreferences && parsed.backup.preferences && storage) {
            for (const [key, rawValue] of Object.entries(parsed.backup.preferences)) {
                if (!PORTABLE_PREF_KEY_SET.has(key) || typeof rawValue !== 'string') continue;
                const prepared = sanitizePreferenceForImport(key, rawValue, storage);
                if (prepared === null) continue;
                writeKey(key, prepared);
                appliedPrefCount += 1;
            }
        }
    } catch (err) {
        if (storage) {
            if (typeof storage.removeItem === 'function') {
                for (const key of previousValues.keys()) {
                    try {
                        storage.removeItem(key);
                    } catch {
                        // Best-effort cleanup to free quota before restoring previous values.
                    }
                }
            }
            for (const [key, prev] of previousValues) {
                if (prev === null) continue;
                try {
                    storage.setItem(key, prev);
                } catch {
                    // Best-effort rollback if storage cannot recover.
                }
            }
        }
        throw err;
    }

    return {
        ...(appliedWorkspace ? { workspace: appliedWorkspace } : {}),
        ...(appliedProfiles ? { profiles: appliedProfiles } : {}),
        appliedPrefCount,
        needsReload: appliedPrefCount > 0,
    };
}
