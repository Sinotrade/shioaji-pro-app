// #506：開機自動重啟要有上限。版本不符時重啟一次（可能是舊版 App 留下的伺服器）；
// 重啟後仍是同一個錯的版本就停止重啟，說明需要哪一版、去哪裡拿。其他異常最多重啟 3 次。
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    autoRestartVerdict,
    clearAutoRestarts,
    MAX_AUTO_RESTARTS,
    noteAutoRestart,
    versionMismatchNotice,
} from './boot-auto-restart';

const session = new Map<string, string>();
beforeEach(() => {
    session.clear();
    vi.stubGlobal('sessionStorage', {
        getItem: (k: string) => session.get(k) ?? null,
        setItem: (k: string, v: string) => void session.set(k, v),
        removeItem: (k: string) => void session.delete(k),
    });
});

const expected = '1.8.1';
const old = { version: '1.8.0' };
const right = { version: '1.8.1' };

describe('autoRestartVerdict', () => {
    it('restarts once for a version mismatch, then stops (#506)', () => {
        expect(autoRestartVerdict(old, expected, 0)).toEqual({ kind: 'restart', reason: 'version' });
        noteAutoRestart(old, expected, 0);
        expect(autoRestartVerdict(old, expected, 1000)).toEqual({ kind: 'version-stuck', running: '1.8.0', expected });
    });

    it('treats PEP 440 and semver spellings of the same version as a match', () => {
        expect(autoRestartVerdict({ version: '1.8.0-beta.2' }, '1.8.0b2', 0)).toEqual({ kind: 'restart', reason: 'unhealthy' });
    });

    it('bounds restarts for other unhealthy causes', () => {
        for (let i = 0; i < MAX_AUTO_RESTARTS; i++) {
            expect(autoRestartVerdict(right, expected, i)).toEqual({ kind: 'restart', reason: 'unhealthy' });
            noteAutoRestart(right, expected, i);
        }
        expect(autoRestartVerdict(right, expected, 10)).toEqual({ kind: 'too-many', count: MAX_AUTO_RESTARTS });
    });

    it('a version restart also counts toward the bound', () => {
        noteAutoRestart(old, expected, 0);
        noteAutoRestart(right, expected, 1);
        noteAutoRestart(right, expected, 2);
        expect(autoRestartVerdict(right, expected, 3)).toEqual({ kind: 'too-many', count: 3 });
    });

    it('a healthy adoption clears the record', () => {
        noteAutoRestart(old, expected, 0);
        clearAutoRestarts();
        expect(autoRestartVerdict(old, expected, 1)).toEqual({ kind: 'restart', reason: 'version' });
    });

    it('forgets restarts older than the window', () => {
        noteAutoRestart(old, expected, 0);
        expect(autoRestartVerdict(old, expected, 11 * 60_000)).toEqual({ kind: 'restart', reason: 'version' });
    });

    it('no expected version (web build) or unknown server version is never a version mismatch', () => {
        expect(autoRestartVerdict(old, '', 0)).toEqual({ kind: 'restart', reason: 'unhealthy' });
        expect(autoRestartVerdict({}, expected, 0)).toEqual({ kind: 'restart', reason: 'unhealthy' });
    });

    it('works without sessionStorage (restarts, as before)', () => {
        vi.stubGlobal('sessionStorage', undefined);
        noteAutoRestart(old, expected, 0);
        expect(autoRestartVerdict(old, expected, 1)).toEqual({ kind: 'restart', reason: 'version' });
    });
});

describe('versionMismatchNotice', () => {
    it('App: says which version is bundled and to reinstall', () => {
        const n = versionMismatchNotice('1.8.0', '1.8.1', false);
        expect(n.title).toBe('伺服器版本不符，已停止自動重啟');
        expect(n.body).toContain('v1.8.0');
        expect(n.body).toContain('v1.8.1');
        expect(n.body).toContain('重新安裝');
    });

    it('devkit: points at the sidecar download and binaries path from the devkit README', () => {
        const n = versionMismatchNotice('1.8.0', '1.8.1', true);
        expect(n.body).toContain('v1.8.0');
        expect(n.body).toContain('v1.8.1');
        expect(n.body).toContain('src-tauri/binaries/');
        expect(n.body).toContain('SJPRO_DEVKIT_SIDECAR');
        expect(n.body).toContain('README');
        expect(n.body).not.toContain('重新安裝');
    });
});
