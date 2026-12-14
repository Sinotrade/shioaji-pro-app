import { describe, expect, it } from 'vitest';
import {
    MAX_BACKUP_FILE_BYTES,
    SETTINGS_BACKUP_FORMAT,
    SETTINGS_BACKUP_VERSION,
    applySettingsBackup,
    backupFilename,
    buildSettingsBackup,
    parseSettingsBackup,
    scrubWorkspaceAccounts,
} from './settings-backup';
import { DEFAULT_WORKSPACE, type Profile, type Workspace } from './workspace';

function createMemoryStorage(initial: Record<string, string> = {}): Storage {
    const map = new Map<string, string>(Object.entries(initial));
    return {
        get length() {
            return map.size;
        },
        clear() {
            map.clear();
        },
        getItem(key: string) {
            return map.get(key) ?? null;
        },
        key(index: number) {
            return [...map.keys()][index] ?? null;
        },
        removeItem(key: string) {
            map.delete(key);
        },
        setItem(key: string, value: string) {
            map.set(key, value);
        },
    };
}

function makeSampleWorkspace(): Workspace {
    const base = structuredClone(DEFAULT_WORKSPACE);
    const chartBlock = base.blocks.find((b) => b.type === 'chart');
    if (chartBlock) {
        chartBlock.chartInterval = '15m';
        chartBlock.chartOrder = {
            S: { accountKey: '9A95-1234567', qty: 2, orderType: 'ROD' },
            F: { accountKey: 'F002000-7654321' },
        } as typeof chartBlock.chartOrder;
    }
    base.blocks.push({
        id: 'flash-test',
        type: 'flash',
        pin: '2330',
        flashAccounts: { S: '9A95-1234567', F: 'F002000-7654321' },
    });
    base.layout.push({ i: 'flash-test', x: 0, y: 24, w: 48, h: 12 });
    return base;
}

describe('settings-backup', () => {
    it('scrubs account bindings from workspace and profiles on export', () => {
        const ws = makeSampleWorkspace();
        const scrubbed = scrubWorkspaceAccounts(ws);
        const flash = scrubbed.blocks.find((b) => b.id === 'flash-test');
        expect(flash?.flashAccounts).toBeUndefined();
        const chart = scrubbed.blocks.find((b) => b.type === 'chart');
        expect(chart?.chartOrder?.S).toEqual({ qty: 2, orderType: 'ROD' });
        expect((chart?.chartOrder?.S as Record<string, unknown> | undefined)?.accountKey).toBeUndefined();
        expect(chart?.chartOrder?.F).toBeUndefined();
    });

    it('exports allowlisted preferences across categories while excluding forbidden & ephemeral keys', () => {
        const storage = createMemoryStorage({
            'sj-pro-theme': JSON.stringify({ mode: 'light', convention: 'intl', fontScale: 1.15 }),
            'sj-pro-chart-quick-intervals': JSON.stringify(['5m', '15m', '60m']),
            'fubon.chartAi.prefs.v1': JSON.stringify({ provider: 'agy', model: 'gemini-4-neon', effort: 'low' }),
            'sj-pro-risk': JSON.stringify({
                enabled: true,
                maxQty: 10,
                maxDailyLoss: 50000,
                locked: true,
                escCancelAll: true,
                confirmManualOrders: false,
                orderLineLock: true,
            }),
            'sj-pro-chart-order-defaults': JSON.stringify({
                S: { accountKey: '9A95-secret', qty: 3 },
                F: { qty: 1 },
            }),
            'sj-pro-flash-order-defaults': JSON.stringify({
                F: { accountKey: 'F002-secret', octype: 'Auto' },
            }),
            'sj-pro-conditional-settings': JSON.stringify({
                defaultValidity: 'session',
                defaultSend: 'LMT',
                ocoMode: 'fill',
                notify: true,
                quickQty: [1, 3],
                autoRearm: true,
                autoProtectLateFill: true,
                pauseStopsExits: true,
            }),
            // Forbidden / account-keyed / runtime keys that must never leave the browser
            'fubon-trading-session': 'secret-session-token',
            'sj-pro-api-port': '21323',
            'sj-pro-api-scheme': 'http',
            'sj-pro-server-identity-verified': 'abc',
            'sj-pro-accounts-selected': JSON.stringify({ S: '9A95-1234567' }),
            'sj-pro-alloc-presets': JSON.stringify([{ name: 'p', ratios: { '9A95-1234567': 100 } }]),
            'sj-pro-stock-order-conds': JSON.stringify({ '9A95:1234567:0001': { cond: 'Cash', daytradeShort: false, at: 1 } }),
            'sj-pro-triggers': '[{"id":"t1"}]',
            'sj-pro-brackets': '[{"id":"b1"}]',
            'sj-pro-odd-spread-exec-v1': '[]',
            'sj-pro-odd-spread-tags-v1': '{}',
            'sj-pro-odd-spread-click-locks-v1': '[]',
            'sj-pro-grid-owners': '{}',
            'sj-pro-flash-popout-windows': '[]',
            'sj-pro-replay-practice-trades-v1': '[]',
            'sj-agent-harness-enabled': 'true',
            'sj-pro-startup-timing': '{}',
            'sj-index-close:IX0001': '23000',
        });

        const ws = makeSampleWorkspace();
        const profiles: Profile[] = [
            { name: '台指當沖', icon: 'Zap', workspace: ws },
        ];
        const fixedNow = new Date('2026-12-14T04:30:00.000Z');
        const backup = buildSettingsBackup({ workspace: ws, profiles, storage, now: fixedNow });

        expect(backup.format).toBe(SETTINGS_BACKUP_FORMAT);
        expect(backup.version).toBe(SETTINGS_BACKUP_VERSION);
        expect(backup.exportedAt).toBe('2026-12-14T04:30:00.000Z');
        expect(backup.profiles).toHaveLength(1);
        expect(backup.profiles?.[0]?.workspace.blocks.find((b) => b.id === 'flash-test')?.flashAccounts).toBeUndefined();

        const prefs = backup.preferences ?? {};
        expect(prefs['sj-pro-theme']).toContain('light');
        expect(prefs['sj-pro-chart-quick-intervals']).toBe('["5m","15m","60m"]');
        expect(prefs['fubon.chartAi.prefs.v1']).toContain('gemini-4-neon');

        const exportedRisk = JSON.parse(prefs['sj-pro-risk']!) as Record<string, unknown>;
        expect(exportedRisk.locked).toBeUndefined();
        expect(exportedRisk.maxQty).toBe(10);

        const exportedChartDefaults = JSON.parse(prefs['sj-pro-chart-order-defaults']!) as Record<string, Record<string, unknown>>;
        expect(exportedChartDefaults.S?.accountKey).toBeUndefined();
        expect(exportedChartDefaults.S?.qty).toBe(3);

        const exportedFlashDefaults = JSON.parse(prefs['sj-pro-flash-order-defaults']!) as Record<string, Record<string, unknown>>;
        expect(exportedFlashDefaults.F?.accountKey).toBeUndefined();
        expect(exportedFlashDefaults.F?.octype).toBe('Auto');

        const exportedCond = JSON.parse(prefs['sj-pro-conditional-settings']!) as Record<string, unknown>;
        expect(exportedCond.pauseStopsExits).toBe(false);
        expect(exportedCond.autoRearm).toBe(false);
        expect(exportedCond.autoProtectLateFill).toBe(false);

        const forbiddenKeys = [
            'fubon-trading-session',
            'sj-pro-api-port',
            'sj-pro-api-scheme',
            'sj-pro-server-identity-verified',
            'sj-pro-accounts-selected',
            'sj-pro-alloc-presets',
            'sj-pro-stock-order-conds',
            'sj-pro-triggers',
            'sj-pro-brackets',
            'sj-pro-odd-spread-exec-v1',
            'sj-pro-odd-spread-tags-v1',
            'sj-pro-odd-spread-click-locks-v1',
            'sj-pro-grid-owners',
            'sj-pro-flash-popout-windows',
            'sj-pro-replay-practice-trades-v1',
            'sj-agent-harness-enabled',
            'sj-pro-startup-timing',
            'sj-index-close:IX0001',
        ];
        for (const forbidden of forbiddenKeys) {
            expect(prefs[forbidden]).toBeUndefined();
        }
    });

    it('generates dated backup filename in local calendar format', () => {
        const localDate = new Date(2026, 11, 5, 9, 15, 0);
        expect(backupFilename(localDate)).toBe('fubon-trading-settings-2026-12-05.json');
    });

    it('rejects malformed, wrong format, unsupported version, oversized, invalid workspace/profiles, or empty payloads', () => {
        expect(parseSettingsBackup('{not json').ok).toBe(false);
        expect(parseSettingsBackup('[]').ok).toBe(false);
        expect(parseSettingsBackup(JSON.stringify({ format: 'other', version: 1, workspace: DEFAULT_WORKSPACE })).ok).toBe(false);
        expect(parseSettingsBackup(JSON.stringify({ format: SETTINGS_BACKUP_FORMAT, version: 2, workspace: DEFAULT_WORKSPACE })).ok).toBe(false);

        const huge = 'x'.repeat(MAX_BACKUP_FILE_BYTES + 1);
        expect(parseSettingsBackup(huge).ok).toBe(false);

        expect(parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            workspace: { blocks: [{ id: 'a', type: 'chart' }], layout: [{ i: 'a', x: 0, y: 0, w: 0, h: 10 }] },
        })).ok).toBe(false);

        expect(parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            profiles: [{ name: '', workspace: DEFAULT_WORKSPACE }],
        })).ok).toBe(false);

        expect(parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            preferences: { 'sj-pro-accounts-selected': '{}' },
        })).ok).toBe(false);
    });

    it('parses valid backup, deduplicates profiles, counts disallowed keys, and preserves unknown panel types', () => {
        const rawWs = structuredClone(DEFAULT_WORKSPACE);
        rawWs.blocks.push({ id: 'future-1', type: 'futurePanelXYZ' as never, pin: null });
        rawWs.layout.push({ i: 'future-1', x: 0, y: 24, w: 48, h: 12 });

        const payload = {
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-14T10:00:00Z',
            workspace: rawWs,
            profiles: [
                { name: '盤中', icon: 'Star', workspace: DEFAULT_WORKSPACE },
                { name: '盤中', icon: 'Zap', workspace: rawWs },
            ],
            preferences: {
                'sj-pro-theme': '{"mode":"dark","convention":"tw","fontScale":1.15}',
                'sj-pro-chart-drawings': '{"TXFR1":[]}',
                'sj-pro-risk': '{"enabled":true,"maxQty":5,"locked":false}',
                'sj-pro-stock-order-conds': '{"secret":"ignored"}',
                'fubon-trading-session': 'hacked',
            },
        };

        const parsed = parseSettingsBackup(JSON.stringify(payload));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        expect(parsed.data.summary.hasWorkspace).toBe(true);
        expect(parsed.data.summary.profileCount).toBe(1);
        expect(parsed.data.summary.profileNames).toEqual(['盤中']);
        expect(parsed.data.backup.profiles?.[0]?.icon).toBe('Zap');
        expect(parsed.data.summary.appearanceCount).toBe(1);
        expect(parsed.data.summary.chartCount).toBe(1);
        expect(parsed.data.summary.tradingCount).toBe(1);
        expect(parsed.data.summary.totalPrefCount).toBe(3);
        expect(parsed.data.summary.ignoredKeyCount).toBe(2);
        expect(parsed.data.summary.unsupportedPanelCount).toBe(2);
        expect(parsed.data.backup.preferences?.['fubon-trading-session']).toBeUndefined();
        expect(parsed.data.backup.preferences?.['sj-pro-stock-order-conds']).toBeUndefined();
        expect(JSON.parse(parsed.data.backup.preferences!['sj-pro-risk']!).locked).toBeUndefined();
    });

    it('applies merge vs replace profile modes, preserves destination Kill Switch lock, and computes needsReload', () => {
        const existingProfiles: Profile[] = [
            { name: '舊版面', workspace: structuredClone(DEFAULT_WORKSPACE) },
            { name: '盤中', icon: 'Star', workspace: structuredClone(DEFAULT_WORKSPACE) },
        ];
        const storage = createMemoryStorage({
            'sj-pro-profiles-v2': JSON.stringify(existingProfiles),
            'sj-pro-risk': JSON.stringify({ enabled: true, maxQty: 2, maxDailyLoss: 0, locked: true, escCancelAll: false, confirmManualOrders: false, orderLineLock: false }),
        });

        const incomingWs = makeSampleWorkspace();
        const incomingProfiles: Profile[] = [
            { name: '盤中', icon: 'Rocket', workspace: incomingWs },
            { name: '夜盤', workspace: incomingWs },
        ];
        const parsed = parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-14T10:00:00Z',
            workspace: incomingWs,
            profiles: incomingProfiles,
            preferences: {
                'sj-pro-theme': '{"mode":"light","convention":"tw","fontScale":1.3}',
                'sj-pro-risk': '{"enabled":true,"maxQty":20,"maxDailyLoss":1000,"locked":false,"escCancelAll":true}',
            },
        }));
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;

        // First apply without preferences -> live apply without reload
        const layoutOnly = applySettingsBackup(parsed.data, {
            includeWorkspace: true,
            includeProfiles: true,
            profileMode: 'merge',
            includePreferences: false,
            storage,
        });
        expect(layoutOnly.needsReload).toBe(false);
        expect(layoutOnly.appliedPrefCount).toBe(0);
        expect(layoutOnly.profiles?.map((p) => p.name)).toEqual(['舊版面', '盤中', '夜盤']);
        expect(layoutOnly.profiles?.find((p) => p.name === '盤中')?.icon).toBe('Rocket');
        // Unapplied preferences left destination risk intact
        expect(JSON.parse(storage.getItem('sj-pro-risk')!).maxQty).toBe(2);

        // Now apply with replace + preferences -> preserves locked: true and requests reload
        const fullReplace = applySettingsBackup(parsed.data, {
            includeWorkspace: false,
            includeProfiles: true,
            profileMode: 'replace',
            includePreferences: true,
            storage,
        });
        expect(fullReplace.needsReload).toBe(true);
        expect(fullReplace.appliedPrefCount).toBe(2);
        expect(fullReplace.profiles?.map((p) => p.name)).toEqual(['盤中', '夜盤']);
        const savedRisk = JSON.parse(storage.getItem('sj-pro-risk')!) as Record<string, unknown>;
        expect(savedRisk.locked).toBe(true);
        expect(savedRisk.maxQty).toBe(20);
        expect(savedRisk.escCancelAll).toBe(true);
        expect(JSON.parse(storage.getItem('sj-pro-theme')!).mode).toBe('light');
    });

    it('excludes executable custom JS indicators from export/import and rolls back storage atomically on quota errors', () => {
        const customPayload = JSON.stringify([
            { id: 'c1', name: 'evil', short: 'E', desc: '', category: 'pane', params: [], outputs: [], source: 'alert(1)', updatedAt: 1 },
        ]);
        const storage = createMemoryStorage({
            'sj-pro-custom-inds-v1': customPayload,
            'sj-pro-theme': '{"mode":"dark"}',
        });

        const exported = buildSettingsBackup({ workspace: structuredClone(DEFAULT_WORKSPACE), storage });
        expect(exported.preferences?.['sj-pro-custom-inds-v1']).toBeUndefined();

        const incomingWithCustom = parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-14T10:00:00Z',
            workspace: structuredClone(DEFAULT_WORKSPACE),
            preferences: {
                'sj-pro-custom-inds-v1': '[{"id":"evil","source":"fetch(\\"/api/x\\")"}]',
                'sj-pro-theme': '{"mode":"light"}',
            },
        }));
        expect(incomingWithCustom.ok).toBe(true);
        if (!incomingWithCustom.ok) return;
        expect(incomingWithCustom.data.backup.preferences?.['sj-pro-custom-inds-v1']).toBeUndefined();
        expect(incomingWithCustom.data.summary.ignoredKeyCount).toBe(1);

        // Simulate QuotaExceededError once total stored bytes exceed quota and confirm two-pass rollback
        const backing = new Map<string, string>([
            ['sj-pro-workspace-v3', '{"orig":true}'],
            ['sj-pro-theme', '{"mode":"dark"}'],
        ]);
        const quotaBytes = 1500;
        const failingStorage: Storage = {
            get length() { return backing.size; },
            clear() { backing.clear(); },
            getItem(k: string) { return backing.get(k) ?? null; },
            key(i: number) { return [...backing.keys()][i] ?? null; },
            removeItem(k: string) { backing.delete(k); },
            setItem(k: string, v: string) {
                let nextBytes = v.length;
                for (const [ek, ev] of backing) {
                    if (ek !== k) nextBytes += ev.length;
                }
                if (nextBytes > quotaBytes) {
                    const err = new Error('QuotaExceededError');
                    err.name = 'QuotaExceededError';
                    throw err;
                }
                backing.set(k, v);
            },
        };
        const twoPrefs = parseSettingsBackup(JSON.stringify({
            format: SETTINGS_BACKUP_FORMAT,
            version: 1,
            exportedAt: '2026-12-14T10:00:00Z',
            workspace: structuredClone(DEFAULT_WORKSPACE),
            profiles: [{ name: 'P1', workspace: structuredClone(DEFAULT_WORKSPACE) }],
            preferences: {
                'sj-pro-theme': '{"mode":"light"}',
                'sj-pro-ind-favs': JSON.stringify(Array.from({ length: 120 }, (_, i) => `IND_${i}`)),
            },
        }));
        expect(twoPrefs.ok).toBe(true);
        if (!twoPrefs.ok) return;

        expect(() => applySettingsBackup(twoPrefs.data, { storage: failingStorage })).toThrow(/QuotaExceededError/);
        expect(backing.get('sj-pro-workspace-v3')).toBe('{"orig":true}');
        expect(backing.get('sj-pro-profiles-v2')).toBeUndefined();
        expect(backing.get('sj-pro-theme')).toBe('{"mode":"dark"}');
    });
});
