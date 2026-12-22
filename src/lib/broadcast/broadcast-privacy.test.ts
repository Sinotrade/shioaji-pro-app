// 語音播報的最後一道帳號遮蔽：分公司顯示成中文名稱（萬盛-1234567）時，
// 沒有標記、也不在已知帳戶清單的帳號仍要遮，分公司名稱照念
import { describe, expect, it, vi } from 'vitest';

vi.mock('../account-store', () => ({ getAccountState: () => ({ accounts: [] }) }));

import { protectBroadcastText, SPOKEN_MASK } from './broadcast-privacy';

describe('protectBroadcastText', () => {
    it.each([
        ['萬盛', '1234567'],
        ['永豐期貨', '7654321'],
        ['總公司', '1234567'],
        ['9A95', '1234567'],
        ['F002000', '7654321'],
    ])('分倉帳號 %s-%s 只遮帳號', (branch, id) => {
        expect(protectBroadcastText(`分倉送出：${branch}-${id}×2`, [])).toBe(`分倉送出：${branch}-${SPOKEN_MASK}×2`);
    });
});
