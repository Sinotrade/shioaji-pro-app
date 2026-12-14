// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LayoutLibrary } from './layout-library';
import { SettingsBackupPanel } from './settings-backup-controls';
import { SettingsDialog } from './settings-dialog';
import { SETTINGS_BACKUP_FORMAT, buildSettingsBackup } from '../lib/settings-backup';
import { DEFAULT_WORKSPACE, type Profile } from '../lib/workspace';
import { escStackDepth } from '../hooks/use-esc-close';

vi.mock('sonner', () => ({
    toast: {
        success: vi.fn(),
        error: vi.fn(),
        info: vi.fn(),
    },
}));

vi.mock('../lib/account-store', () => ({
    useAccounts: () => ({ accounts: [], selectedStock: null, selectedFutures: null, loaded: true }),
    ensureAccounts: () => undefined,
    refreshAccounts: async () => undefined,
    selectAccount: vi.fn(),
}));

const scrollIntoViewDescriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');

function createJsonFile(content: string, name = 'fubon-trading-settings-2026-12-14.json'): File {
    const file = new File([content], name, { type: 'application/json' });
    Object.defineProperty(file, 'text', {
        configurable: true,
        value: async () => content,
    });
    return file;
}

beforeEach(() => {
    localStorage.clear();
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        unobserve() {}
        disconnect() {}
    });
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
    })));
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
    Element.prototype.hasPointerCapture = () => false;
    Element.prototype.setPointerCapture = vi.fn();
    Element.prototype.releasePointerCapture = vi.fn();
});

afterEach(() => {
    cleanup();
    localStorage.clear();
    expect(escStackDepth()).toBe(0);
    if (scrollIntoViewDescriptor) {
        Object.defineProperty(Element.prototype, 'scrollIntoView', scrollIntoViewDescriptor);
    } else {
        Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('SettingsBackupControls & wiring', () => {
    it('exports settings backup as dated JSON download', async () => {
        localStorage.setItem('sj-pro-theme', JSON.stringify({ mode: 'light', convention: 'tw', fontScale: 1.15 }));
        let capturedBlob: Blob | undefined;
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((obj: Blob | MediaSource) => {
            capturedBlob = obj as Blob;
            return 'blob:backup-test';
        });
        const revokeObjectURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            expect(this.download).toMatch(/^fubon-trading-settings-\d{4}-\d{2}-\d{2}\.json$/);
        });

        const user = userEvent.setup();
        render(
            <SettingsBackupPanel
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                profiles={[{ name: '測試版面', workspace: structuredClone(DEFAULT_WORKSPACE) }]}
            />,
        );

        await user.click(screen.getByRole('button', { name: '匯出設定檔' }));

        expect(createObjectURL).toHaveBeenCalledTimes(1);
        expect(anchorClick).toHaveBeenCalledTimes(1);
        expect(capturedBlob).toBeDefined();
        const text = await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsText(capturedBlob!);
        });
        const parsed = JSON.parse(text) as { format: string; version: number; profiles?: Profile[]; preferences?: Record<string, string> };
        expect(parsed.format).toBe(SETTINGS_BACKUP_FORMAT);
        expect(parsed.version).toBe(1);
        expect(parsed.profiles?.map((p) => p.name)).toEqual(['測試版面']);
        expect(parsed.preferences?.['sj-pro-theme']).toContain('light');
        revokeObjectURL.mockRestore();
    });

    it('previews valid backup and applies layouts live without reloading when preferences are unchecked', async () => {
        const reloadPage = vi.fn();
        const onImportApplied = vi.fn();
        const onAfterLiveApply = vi.fn();
        const backup = buildSettingsBackup({
            workspace: structuredClone(DEFAULT_WORKSPACE),
            profiles: [{ name: '波段觀察', workspace: structuredClone(DEFAULT_WORKSPACE) }],
        });
        backup.preferences = {
            'sj-pro-theme': JSON.stringify({ mode: 'light', convention: 'intl', fontScale: 1.15 }),
        };

        const user = userEvent.setup();
        render(
            <SettingsBackupPanel
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                profiles={[]}
                onImportApplied={onImportApplied}
                onAfterLiveApply={onAfterLiveApply}
                reloadPage={reloadPage}
            />,
        );

        const input = screen.getByLabelText('選擇設定備份檔') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [createJsonFile(JSON.stringify(backup))] } });

        await waitFor(() => expect(screen.getByRole('region', { name: '匯入設定檔預覽' })).toBeDefined());
        expect(screen.getByText(/自訂版面庫（1 個版面）/)).toBeDefined();
        expect(screen.getByText(/外觀、圖表、指標、畫線與操作偏好（1 項）/)).toBeDefined();

        // Uncheck preferences to apply only layouts without reloading.
        const prefCheckbox = screen.getByRole('checkbox', { name: /外觀、圖表、指標、畫線與操作偏好/ });
        await user.click(prefCheckbox);
        await user.click(screen.getByRole('button', { name: '確認匯入' }));

        expect(reloadPage).not.toHaveBeenCalled();
        expect(onImportApplied).toHaveBeenCalledTimes(1);
        expect(onAfterLiveApply).toHaveBeenCalledTimes(1);
        const call = onImportApplied.mock.calls[0]?.[0] as { workspace?: unknown; profiles?: Profile[] };
        expect(call.workspace).toBeDefined();
        expect(call.profiles?.map((p) => p.name)).toEqual(['波段觀察']);
        expect(localStorage.getItem('sj-pro-theme')).toBeNull();
    });

    it('writes preferences (keeping existing locked flag) and invokes reloadPage when preferences are selected', async () => {
        localStorage.setItem('sj-pro-risk', JSON.stringify({ enabled: false, maxQty: 1, maxDailyLoss: 0, locked: true }));
        const reloadPage = vi.fn();
        const onImportApplied = vi.fn();
        const backup = buildSettingsBackup({
            workspace: structuredClone(DEFAULT_WORKSPACE),
            profiles: [],
        });
        backup.preferences = {
            'sj-pro-theme': JSON.stringify({ mode: 'light', convention: 'intl', fontScale: 1.3 }),
            'sj-pro-risk': JSON.stringify({ enabled: true, maxQty: 15, maxDailyLoss: 2000, locked: false }),
        };

        const user = userEvent.setup();
        render(
            <SettingsBackupPanel
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                profiles={[]}
                onImportApplied={onImportApplied}
                reloadPage={reloadPage}
            />,
        );

        const input = screen.getByLabelText('選擇設定備份檔') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [createJsonFile(JSON.stringify(backup))] } });

        await waitFor(() => expect(screen.getByRole('button', { name: '確認匯入' })).toBeDefined());
        await user.click(screen.getByRole('button', { name: '確認匯入' }));

        expect(reloadPage).toHaveBeenCalledTimes(1);
        expect(onImportApplied).not.toHaveBeenCalled();
        expect(JSON.parse(localStorage.getItem('sj-pro-theme')!).mode).toBe('light');
        expect(JSON.parse(localStorage.getItem('sj-pro-risk')!)).toMatchObject({
            enabled: true,
            maxQty: 15,
            locked: true,
        });
    });

    it('shows error alert on invalid JSON without altering localStorage', async () => {
        localStorage.setItem('sj-pro-theme', 'existing-theme');
        render(
            <SettingsBackupPanel
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                profiles={[]}
            />,
        );

        const input = screen.getByLabelText('選擇設定備份檔') as HTMLInputElement;
        fireEvent.change(input, { target: { files: [createJsonFile('{broken', 'bad.json')] } });

        await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
        expect(screen.getByRole('alert').textContent).toContain('JSON');
        expect(localStorage.getItem('sj-pro-theme')).toBe('existing-theme');
    });

    it('renders backup buttons in LayoutLibrary header and SettingsDialog 版面 tab', async () => {
        const user = userEvent.setup();
        const onCloseLib = vi.fn();
        render(
            <LayoutLibrary
                open={true}
                onClose={onCloseLib}
                profiles={[]}
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                onSaveProfile={vi.fn()}
                onLoadProfile={vi.fn()}
                onDeleteProfile={vi.fn()}
                onRenameProfile={vi.fn()}
                onLoadPreset={vi.fn()}
            />,
        );
        expect(screen.getByRole('button', { name: '匯出' })).toBeDefined();
        expect(screen.getByRole('button', { name: '匯入' })).toBeDefined();
        await user.click(screen.getByTitle('關閉（Esc）'));
        expect(onCloseLib).toHaveBeenCalledTimes(1);
        cleanup();

        render(
            <SettingsDialog
                open={true}
                onClose={vi.fn()}
                onResetWorkspace={vi.fn()}
                onOpenLayoutLibrary={vi.fn()}
                currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                profiles={[]}
            />,
        );
        await user.click(screen.getByRole('tab', { name: /版面/ }));
        expect(screen.getByText(/設定檔備份與移轉/)).toBeDefined();
        expect(screen.getByRole('button', { name: '匯出設定檔' })).toBeDefined();
        expect(screen.getByRole('button', { name: '匯入設定檔…' })).toBeDefined();
    });

    it('shows error alert, rolls back storage, and does not reload when localStorage write fails', async () => {
        const user = userEvent.setup();
        localStorage.setItem('sj-pro-theme', '{"mode":"dark"}');
        const backup = buildSettingsBackup({
            workspace: structuredClone(DEFAULT_WORKSPACE),
            storage: localStorage,
        });
        const reloadPage = vi.fn();

        const setItemSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
            const err = new Error('quota exceeded');
            err.name = 'QuotaExceededError';
            throw err;
        });

        try {
            render(
                <SettingsBackupPanel
                    currentWorkspace={structuredClone(DEFAULT_WORKSPACE)}
                    profiles={[]}
                    reloadPage={reloadPage}
                />,
            );

            const input = screen.getByLabelText('選擇設定備份檔') as HTMLInputElement;
            fireEvent.change(input, { target: { files: [createJsonFile(JSON.stringify(backup))] } });
            await waitFor(() => expect(screen.getByRole('button', { name: '確認匯入' })).toBeDefined());
            await user.click(screen.getByRole('button', { name: '確認匯入' }));

            await waitFor(() => expect(screen.getByRole('alert')).toBeDefined());
            expect(screen.getByRole('alert').textContent).toContain('儲存空間不足');
            expect(reloadPage).not.toHaveBeenCalled();
            expect(localStorage.getItem('sj-pro-theme')).toBe('{"mode":"dark"}');
        } finally {
            setItemSpy.mockRestore();
        }
    });
});
