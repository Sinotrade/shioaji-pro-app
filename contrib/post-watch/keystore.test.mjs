// AI 金鑰的系統保管處：各平台叫的工具、金鑰只從標準輸入給（不在命令列參數裡）、讀回來、刪掉、工具不在時的訊息
import { describe, expect, it } from 'vitest';
import { createKeystore } from './keystore.mjs';

// 測試用的假金鑰（含引號、反斜線、空白以外的符號）
const KEY = 'test-key_"quoted"\\back$slash';

function fakeRun(reply = {}) {
    const calls = [];
    const run = (cmd, args, opts) => {
        calls.push({ cmd, args, input: opts?.input ?? '' });
        const r = typeof reply === 'function' ? reply(cmd, args) : reply;
        return { status: 0, stdout: '', ...r };
    };
    return { calls, run };
}

const argsHaveKey = (calls) => calls.some((c) => c.args.some((a) => a.includes(KEY) || a.includes(Buffer.from(KEY).toString('hex'))));

describe('AI 金鑰的系統保管處', () => {
    it('macOS：用 security 的互動模式存進鑰匙圈（金鑰用十六進位、從標準輸入給）、讀回來、刪掉', () => {
        const f = fakeRun((cmd, args) => (args[0] === 'find-generic-password' ? { stdout: `${KEY}\n` } : {}));
        const ks = createKeystore({ platform: 'darwin', run: f.run });
        const ref = ks.protect(KEY);
        expect(ref).toBe('keychain:shioaji-pro-postwatch/ai-key');
        expect(f.calls[0]).toMatchObject({ cmd: 'security', args: ['-i'] });
        expect(f.calls[0].input).toBe(`add-generic-password -U -s shioaji-pro-postwatch -a ai-key -X ${Buffer.from(KEY).toString('hex')}\n`);
        expect(ks.unprotect(ref)).toBe(KEY);
        ks.forget(ref);
        expect(f.calls.at(-1)).toMatchObject({ cmd: 'security', args: ['delete-generic-password', '-s', 'shioaji-pro-postwatch', '-a', 'ai-key'] });
        expect(argsHaveKey(f.calls)).toBe(false);
        expect(() => ks.unprotect('別台存的')).toThrow('重新貼一次');
    });

    it('Linux：secret-tool 存（金鑰從標準輸入給）、讀回來、刪掉；沒有金鑰時要重貼', () => {
        let stored = '';
        const f = fakeRun((cmd, args) => (args[0] === 'lookup' ? { stdout: stored } : {}));
        const ks = createKeystore({ platform: 'linux', run: f.run });
        const ref = ks.protect(KEY);
        stored = KEY;
        expect(ref).toBe('secret-service:shioaji-pro-postwatch/ai-key');
        expect(f.calls[0]).toMatchObject({ cmd: 'secret-tool', input: KEY });
        expect(f.calls[0].args.slice(0, 1)).toEqual(['store']);
        expect(ks.unprotect(ref)).toBe(KEY);
        ks.forget(ref);
        expect(f.calls.at(-1)).toMatchObject({ cmd: 'secret-tool', args: ['clear', 'service', 'shioaji-pro-postwatch', 'account', 'ai-key'] });
        expect(argsHaveKey(f.calls)).toBe(false);
        stored = '';
        expect(() => ks.unprotect(ref)).toThrow('沒有金鑰');
    });

    it('工具不在、或失敗：寫清楚原因，不把金鑰寫進訊息', () => {
        const missing = createKeystore({ platform: 'linux', run: () => ({ error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }) }) });
        expect(() => missing.protect(KEY)).toThrow('這台電腦沒有 secret-tool');
        const failed = createKeystore({ platform: 'darwin', run: () => ({ status: 1, stdout: '' }) });
        let msg = '';
        try {
            failed.protect(KEY);
        } catch (e) {
            msg = e.message;
        }
        expect(msg).toContain('存進鑰匙圈失敗');
        expect(msg).not.toContain(KEY);
    });

    it('Windows：用 DPAPI（加密字串存在設定檔，刪金鑰時不用另外處理）', () => {
        const ks = createKeystore({ platform: 'win32' });
        expect(ks.kind).toBe('Windows DPAPI');
        expect(() => ks.forget('anything')).not.toThrow();
    });
});
