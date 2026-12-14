// src/components/settings-backup-controls.tsx — 跨 Chrome Profile 匯出／匯入設定檔 UI

import { useCallback, useId, useRef, useState, type ChangeEvent } from 'react';
import { Download, Upload, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
    MAX_BACKUP_FILE_BYTES,
    applySettingsBackup,
    buildSettingsBackup,
    downloadSettingsBackup,
    parseSettingsBackup,
    type ParsedSettingsBackup,
} from '../lib/settings-backup';
import type { Profile, Workspace } from '../lib/workspace';
import * as hud from './hud-header.css';
import * as styles from './settings-backup-controls.css';

export interface SettingsBackupApplied {
    workspace?: Workspace;
    profiles?: Profile[];
}

export interface UseSettingsBackupOptions {
    currentWorkspace?: Workspace;
    profiles?: Profile[];
    onImportApplied?: (applied: SettingsBackupApplied) => void;
    onAfterLiveApply?: () => void;
    reloadPage?: () => void;
}

export interface PendingBackupImport {
    fileName: string;
    parsed: ParsedSettingsBackup;
}

export type SettingsBackupController = ReturnType<typeof useSettingsBackup>;

/** 讀取使用者選取的設定檔純文字內容，兼顧未實作 File.prototype.text() 的環境。 */
export async function readFileText(file: File): Promise<string> {
    if (typeof file.text === 'function') {
        return file.text();
    }
    if (typeof FileReader === 'undefined') {
        throw new Error('環境不支援讀取檔案內容');
    }
    return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('無法讀取檔案'));
        reader.readAsText(file);
    });
}

function formatExportedAt(raw: string | null): string {
    if (!raw) return '';
    const d = new Date(raw);
    if (Number.isNaN(d.getTime())) return raw;
    return d.toLocaleString('zh-TW', { hour12: false });
}

function summarizeExportToast(
    hasWorkspace: boolean,
    profileCount: number,
    prefCount: number,
    filename: string,
): string {
    const parts: string[] = [];
    if (hasWorkspace) parts.push('目前版面');
    if (profileCount > 0) parts.push(`${profileCount} 個自訂版面`);
    if (prefCount > 0) parts.push(`${prefCount} 項偏好設定`);
    return parts.length > 0
        ? `已匯出 ${parts.join('、')}（${filename}）`
        : `已匯出設定檔（${filename}）`;
}

/** 管理匯出、選檔解析、匯入範圍勾選與套用後行為的共用 hook。 */
export function useSettingsBackup({
    currentWorkspace,
    profiles,
    onImportApplied,
    onAfterLiveApply,
    reloadPage,
}: UseSettingsBackupOptions = {}) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [pending, setPending] = useState<PendingBackupImport | null>(null);
    const [error, setError] = useState('');
    const [includeWorkspace, setIncludeWorkspace] = useState(true);
    const [includeProfiles, setIncludeProfiles] = useState(true);
    const [includePreferences, setIncludePreferences] = useState(true);
    const [profileMode, setProfileMode] = useState<'merge' | 'replace'>('merge');

    const reset = useCallback(() => {
        setPending(null);
        setError('');
    }, []);

    const handleExport = useCallback(() => {
        try {
            const backup = buildSettingsBackup({
                workspace: currentWorkspace,
                profiles,
            });
            const filename = downloadSettingsBackup(backup);
            toast.success(
                summarizeExportToast(
                    !!backup.workspace,
                    backup.profiles?.length ?? 0,
                    Object.keys(backup.preferences ?? {}).length,
                    filename,
                ),
            );
        } catch (cause) {
            toast.error(cause instanceof Error ? cause.message : '匯出設定檔失敗');
        }
    }, [currentWorkspace, profiles]);

    const handlePickImport = useCallback(() => {
        fileInputRef.current?.click();
    }, []);

    const handleFileChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
        const input = event.target;
        const file = input.files?.[0];
        input.value = '';
        if (!file) return;

        setError('');
        setPending(null);

        if (file.size > MAX_BACKUP_FILE_BYTES) {
            setError('設定檔超過 5 MB 上限，請確認檔案是否正確。');
            return;
        }

        let text: string;
        try {
            text = await readFileText(file);
        } catch {
            setError('無法讀取選擇的檔案，請重新選擇或確認檔案權限。');
            return;
        }

        const result = parseSettingsBackup(text);
        if (!result.ok) {
            setError(result.error);
            return;
        }

        const { summary } = result.data;
        setIncludeWorkspace(summary.hasWorkspace);
        setIncludeProfiles(summary.profileCount > 0);
        setIncludePreferences(summary.totalPrefCount > 0);
        setProfileMode('merge');
        setPending({ fileName: file.name, parsed: result.data });
    }, []);

    const canConfirm = !!pending && (
        (pending.parsed.summary.hasWorkspace && includeWorkspace) ||
        (pending.parsed.summary.profileCount > 0 && includeProfiles) ||
        (pending.parsed.summary.totalPrefCount > 0 && includePreferences)
    );

    const handleConfirmImport = useCallback(() => {
        if (!pending) return;
        const { summary } = pending.parsed;
        const applyWs = summary.hasWorkspace && includeWorkspace;
        const applyProfiles = summary.profileCount > 0 && includeProfiles;
        const applyPrefs = summary.totalPrefCount > 0 && includePreferences;
        if (!applyWs && !applyProfiles && !applyPrefs) return;

        let applied: ReturnType<typeof applySettingsBackup>;
        try {
            applied = applySettingsBackup(pending.parsed, {
                includeWorkspace: applyWs,
                includeProfiles: applyProfiles,
                profileMode,
                includePreferences: applyPrefs,
            });
        } catch (err) {
            const isQuota =
                (err instanceof Error && (err.name === 'QuotaExceededError' || /quota/i.test(err.message))) ||
                false;
            const detail = err instanceof Error && err.message ? err.message : '儲存寫入失敗';
            const msg = isQuota
                ? '瀏覽器儲存空間不足，無法匯入設定檔（已還原原有設定）'
                : `匯入設定檔失敗：${detail}`;
            setError(msg);
            toast.error(msg);
            return;
        }
        setPending(null);
        setError('');

        if (applied.needsReload) {
            toast.success('已匯入設定檔，正在重新載入介面…');
            (reloadPage ?? (() => window.location.reload()))();
            return;
        }

        onImportApplied?.({
            ...(applied.workspace ? { workspace: applied.workspace } : {}),
            ...(applied.profiles ? { profiles: applied.profiles } : {}),
        });
        toast.success('已匯入版面設定');
        onAfterLiveApply?.();
    }, [
        pending,
        includeWorkspace,
        includeProfiles,
        includePreferences,
        profileMode,
        reloadPage,
        onImportApplied,
        onAfterLiveApply,
    ]);

    return {
        fileInputRef,
        pending,
        error,
        includeWorkspace,
        setIncludeWorkspace,
        includeProfiles,
        setIncludeProfiles,
        includePreferences,
        setIncludePreferences,
        profileMode,
        setProfileMode,
        canConfirm,
        reset,
        handleExport,
        handlePickImport,
        handleFileChange,
        handleConfirmImport,
    };
}

/** 顯示設定檔匯入錯誤或匯入前預覽／範圍選擇卡片。 */
export function SettingsBackupImportCard({ backup }: { backup: SettingsBackupController }) {
    const idPrefix = useId();
    const { pending, error } = backup;
    if (!error && !pending) return null;

    if (error) {
        return (
            <div role="alert" className={styles.errorAlert}>
                <span className={styles.errorText}>{error}</span>
                <Button
                    size="compact-icon"
                    variant="ghost"
                    aria-label="關閉錯誤提示"
                    title="關閉提示"
                    onClick={backup.reset}
                >
                    <X size={12} />
                </Button>
            </div>
        );
    }

    if (!pending) return null;
    const { summary } = pending.parsed;
    const exportedLabel = formatExportedAt(summary.exportedAt);
    const previewNames = summary.profileNames.slice(0, 4).join('、');
    const extraProfiles = Math.max(0, summary.profileNames.length - 4);
    const willApplyPrefs = summary.totalPrefCount > 0 && backup.includePreferences;

    const prefDetailParts: string[] = [];
    if (summary.appearanceCount > 0) prefDetailParts.push(`外觀 ${summary.appearanceCount}`);
    if (summary.chartCount > 0) prefDetailParts.push(`圖表與畫線 ${summary.chartCount}`);
    if (summary.tradingCount > 0) prefDetailParts.push(`下單與風控預設 ${summary.tradingCount}`);

    const wsId = `${idPrefix}-ws`;
    const profId = `${idPrefix}-profiles`;
    const prefId = `${idPrefix}-prefs`;

    return (
        <div className={styles.importCard} role="region" aria-label="匯入設定檔預覽">
            <div className={styles.cardHeader}>
                <span className={styles.cardTitle}>準備匯入：{pending.fileName}</span>
                {exportedLabel && (
                    <span className={styles.cardMeta}>匯出時間 {exportedLabel}</span>
                )}
            </div>

            <div className={styles.optionList}>
                {summary.hasWorkspace && (
                    <div className={styles.checkRow}>
                        <Checkbox
                            id={wsId}
                            checked={backup.includeWorkspace}
                            onCheckedChange={(v) => backup.setIncludeWorkspace(v === true)}
                        />
                        <label htmlFor={wsId} className={styles.checkLabel}>
                            <span className={styles.checkTitle}>
                                目前版面（{summary.panelCount} 個面板）
                            </span>
                            <span className={styles.checkDetail}>
                                套用匯入檔的面板配置與圖表預設（已自動移除綁定帳號）
                            </span>
                        </label>
                    </div>
                )}

                {summary.profileCount > 0 && (
                    <div className={styles.checkRow}>
                        <Checkbox
                            id={profId}
                            checked={backup.includeProfiles}
                            onCheckedChange={(v) => backup.setIncludeProfiles(v === true)}
                        />
                        <div className={styles.checkLabel}>
                            <label htmlFor={profId} className={styles.checkTitle}>
                                自訂版面庫（{summary.profileCount} 個版面）
                            </label>
                            <span className={styles.checkDetail}>
                                {previewNames}
                                {extraProfiles > 0 ? `…等 ${summary.profileNames.length} 個` : ''}
                            </span>
                            {backup.includeProfiles && (
                                <div className={styles.modeRow}>
                                    <span className={styles.modeLabel}>匯入方式：</span>
                                    <Button
                                        size="compact"
                                        variant={backup.profileMode === 'merge' ? 'secondary' : 'outline'}
                                        className={styles.cardActionBtn}
                                        aria-pressed={backup.profileMode === 'merge'}
                                        onClick={() => backup.setProfileMode('merge')}
                                    >
                                        合併現有
                                    </Button>
                                    <Button
                                        size="compact"
                                        variant={backup.profileMode === 'replace' ? 'secondary' : 'outline'}
                                        className={styles.cardActionBtn}
                                        aria-pressed={backup.profileMode === 'replace'}
                                        onClick={() => backup.setProfileMode('replace')}
                                    >
                                        取代全部
                                    </Button>
                                </div>
                            )}
                        </div>
                    </div>
                )}

                {summary.totalPrefCount > 0 && (
                    <div className={styles.checkRow}>
                        <Checkbox
                            id={prefId}
                            checked={backup.includePreferences}
                            onCheckedChange={(v) => backup.setIncludePreferences(v === true)}
                        />
                        <label htmlFor={prefId} className={styles.checkLabel}>
                            <span className={styles.checkTitle}>
                                外觀、圖表、指標、畫線與操作偏好（{summary.totalPrefCount} 項）
                            </span>
                            {prefDetailParts.length > 0 && (
                                <span className={styles.checkDetail}>
                                    包含：{prefDetailParts.join('／')}
                                </span>
                            )}
                        </label>
                    </div>
                )}
            </div>

            {summary.unsupportedPanelCount > 0 && (
                <span className={styles.noteText}>
                    檔案含 {summary.unsupportedPanelCount} 個此版本尚未支援的面板，將暫時略過並保留資料。
                </span>
            )}
            {summary.ignoredKeyCount > 0 && (
                <span className={styles.reloadNote}>
                    已自動略過 {summary.ignoredKeyCount} 項非可攜設定或安全隔離欄位。
                </span>
            )}
            {willApplyPrefs && (
                <span className={styles.reloadNote}>
                    套用偏好設定後將自動重新整理分頁（維持目前登入狀態）
                </span>
            )}

            <div className={styles.footerRow}>
                <Button
                    size="compact"
                    variant="default"
                    className={styles.cardActionBtn}
                    disabled={!backup.canConfirm}
                    onClick={backup.handleConfirmImport}
                >
                    確認匯入
                </Button>
                <Button
                    size="compact"
                    variant="outline"
                    className={styles.cardActionBtn}
                    onClick={backup.reset}
                >
                    取消
                </Button>
            </div>
        </div>
    );
}

/** 放在「設定 → 版面」內的完整備份與移轉區塊。 */
export function SettingsBackupPanel({
    currentWorkspace,
    profiles,
    onImportApplied,
    onAfterLiveApply,
    reloadPage,
}: UseSettingsBackupOptions) {
    const backup = useSettingsBackup({
        currentWorkspace,
        profiles,
        onImportApplied,
        onAfterLiveApply,
        reloadPage,
    });

    return (
        <div className={styles.panel}>
            <span className={hud.settingLabel}>設定檔備份與移轉 Backup</span>
            <div className={styles.actionRow}>
                <Button
                    size="compact"
                    variant="outline"
                    className={styles.actionBtn}
                    onClick={backup.handleExport}
                >
                    <Download size={13} /> 匯出設定檔
                </Button>
                <Button
                    size="compact"
                    variant="outline"
                    className={styles.actionBtn}
                    onClick={backup.handlePickImport}
                >
                    <Upload size={13} /> 匯入設定檔…
                </Button>
                <input
                    ref={backup.fileInputRef}
                    type="file"
                    accept=".json,application/json"
                    aria-label="選擇設定備份檔"
                    className={styles.hiddenInput}
                    onChange={backup.handleFileChange}
                />
            </div>
            <SettingsBackupImportCard backup={backup} />
            <span className={hud.emptyHint}>
                可將目前版面、自訂版面庫與外觀／圖表／畫線／操作偏好匯出成 JSON，再到另一個
                Chrome Profile 或瀏覽器匯入。登入 token、綁定帳戶、Kill Switch 鎖定狀態與進行中的條件單／委託不會納入匯出。
            </span>
        </div>
    );
}
