// contrib/post-watch/keystore.mjs — AI 金鑰的系統保管處（各平台）
//
// 使用者自己的 AI 金鑰不寫進任何檔案的明文，也不進 git：
//   Windows：DPAPI（綁目前登入的 Windows 使用者）加密，設定檔只存加密後的字串。
//   macOS：鑰匙圈（security），設定檔只記保管處的名稱。
//   Linux：Secret Service（secret-tool，libsecret），設定檔只記保管處的名稱。
// 金鑰一律從標準輸入交給系統工具，不放在命令列參數（同一台電腦的其他程式看得到參數）。
// macOS 的 security 用互動模式（-i）讀指令，金鑰用十六進位（-X）傳，避免引號、反斜線被當成指令的一部分。

import { spawnSync } from 'node:child_process';
import { dpapiProtect, dpapiUnprotect } from './ai.mjs';

const SERVICE = 'shioaji-pro-postwatch';
const ACCOUNT = 'ai-key';
const MAC_REF = `keychain:${SERVICE}/${ACCOUNT}`;
const LINUX_REF = `secret-service:${SERVICE}/${ACCOUNT}`;

function runTool(run, cmd, args, input, what) {
    const r = run(cmd, args, { input: input ?? '', encoding: 'utf8', windowsHide: true, timeout: 20_000 });
    if (r.error && r.error.code === 'ENOENT') throw new Error(`這台電腦沒有 ${cmd}，沒辦法安全地存 AI 金鑰`);
    if (r.status !== 0 || typeof r.stdout !== 'string') throw new Error(`${what}失敗（${cmd}）`);
    return r.stdout;
}

/**
 * platform：process.platform；run：spawnSync（測試換掉）。
 * 回傳 { kind, protect(金鑰) → 存進設定檔的字串, unprotect(字串) → 金鑰, forget(字串) → 從保管處拿掉 }
 */
export function createKeystore({ platform = process.platform, run = spawnSync } = {}) {
    if (platform === 'win32') {
        return { kind: 'Windows DPAPI', protect: dpapiProtect, unprotect: dpapiUnprotect, forget: () => {} };
    }
    if (platform === 'darwin') {
        return {
            kind: 'macOS 鑰匙圈',
            protect(text) {
                const hex = Buffer.from(String(text), 'utf8').toString('hex');
                runTool(run, 'security', ['-i'], `add-generic-password -U -s ${SERVICE} -a ${ACCOUNT} -X ${hex}\n`, '金鑰存進鑰匙圈');
                return MAC_REF;
            },
            unprotect(ref) {
                if (ref !== MAC_REF) throw new Error('設定檔裡的金鑰不是這台 Mac 存的，請重新貼一次');
                return runTool(run, 'security', ['find-generic-password', '-s', SERVICE, '-a', ACCOUNT, '-w'], '', '從鑰匙圈讀金鑰').replace(/\r?\n$/, '');
            },
            forget(ref) {
                if (ref === MAC_REF) runTool(run, 'security', ['delete-generic-password', '-s', SERVICE, '-a', ACCOUNT], '', '從鑰匙圈刪金鑰');
            },
        };
    }
    return {
        kind: 'Linux Secret Service',
        protect(text) {
            runTool(run, 'secret-tool', ['store', '--label=Shioaji Pro 名人發文 AI 金鑰', 'service', SERVICE, 'account', ACCOUNT], String(text), '金鑰存進 Secret Service');
            return LINUX_REF;
        },
        unprotect(ref) {
            if (ref !== LINUX_REF) throw new Error('設定檔裡的金鑰不是這台電腦存的，請重新貼一次');
            const out = runTool(run, 'secret-tool', ['lookup', 'service', SERVICE, 'account', ACCOUNT], '', '從 Secret Service 讀金鑰');
            if (!out) throw new Error('Secret Service 裡沒有金鑰，請重新貼一次');
            return out.replace(/\r?\n$/, '');
        },
        forget(ref) {
            if (ref === LINUX_REF) runTool(run, 'secret-tool', ['clear', 'service', SERVICE, 'account', ACCOUNT], '', '從 Secret Service 刪金鑰');
        },
    };
}
