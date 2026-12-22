// 隱私模式：確認視窗的帳號與底部 dock 同規則（只露末兩碼）；關閉時維持只露末四碼
import { describe, expect, it, vi } from 'vitest';

const p = vi.hoisted(() => ({ on: false, names: true }));
vi.mock('./privacy', async (orig) => ({ ...(await orig<typeof import('./privacy')>()), getPrivacyMode: () => p.on }));
vi.mock('./broker-branch', async (orig) => ({ ...(await orig<typeof import('./broker-branch')>()), getBranchNames: () => p.names }));
vi.mock('./runtime', () => ({ getApiBase: () => '' }));
vi.mock('./shioaji', () => ({ fetchInfo: vi.fn() }));

import { accountConfirmLabel, privacyAccountLabel } from './order-confirm';

describe('accountConfirmLabel', () => {
    const account = { broker_id: '9A95', account_id: '9816502' };
    it('keeps the last four digits when privacy mode is off', () => {
        p.on = false;
        expect(accountConfirmLabel(account)).toBe('9A95-***6502');
    });
    it('masks like the bottom dock when privacy mode is on', () => {
        p.on = true;
        expect(accountConfirmLabel(account)).toBe('9A95-•••••02');
        expect(accountConfirmLabel(account)).not.toContain('6502');
    });
    it('分公司依設定顯示中文名稱或代號；隱私模式照樣遮帳號', () => {
        const branch = { broker_id: '9A92', account_id: '1234567' };
        p.on = false;
        p.names = true;
        expect(accountConfirmLabel(branch)).toBe('萬盛 9A92-***4567');
        p.names = false;
        expect(accountConfirmLabel(branch)).toBe('9A92-***4567');
        p.names = true;
        expect(privacyAccountLabel(accountConfirmLabel(branch), true)).toBe('萬盛 9A92-•••••67');
        // 代號只差大小寫的兩家分公司、查不到名稱的代號
        expect(accountConfirmLabel({ ...branch, broker_id: '9A9J' })).toBe('板新 9A9J-***4567');
        expect(accountConfirmLabel({ ...branch, broker_id: '9A9j' })).toBe('嘉義 9A9j-***4567');
        expect(accountConfirmLabel({ ...branch, broker_id: '9A95' })).toBe('9A95-***4567');
    });
    it('re-masks a label captured before privacy mode was turned on', () => {
        expect(privacyAccountLabel('9A95-***6502', true)).toBe('9A95-•••••02');
        expect(privacyAccountLabel('9A95-***6502', false)).toBe('9A95-***6502');
        expect(privacyAccountLabel('9A95-•••••02', true)).toBe('9A95-•••••02');
    });
    it('#268 re-masks every account of a split-order label (帳號×數量)', () => {
        const split = '分倉 2 戶：9A95-***6502×3、9A95-***1121×12';
        const masked = privacyAccountLabel(split, true);
        expect(masked).toBe('分倉 2 戶：9A95-•••••02×3、9A95-•••••21×12');
        expect(masked).not.toMatch(/6502|1121/);
        expect(privacyAccountLabel(split, false)).toBe(split);
    });
});
