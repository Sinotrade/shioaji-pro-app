// src/lib/broadcast/broadcast-privacy.ts — 語音播報的帳號／金額遮蔽（純文字處理）。
//
// 規則（UX-DATA-4）：
//   - 帳號：語音、「最近播報」、trace 匯出**一律遮**，不跟隱私模式開關走。
//     念出來的帳號旁邊的人都聽得到，trace 檔案會被貼給別人看；兩者都不該有完整帳號
//     （例如分倉送單通知裡的 `broker_id-account_id`）。
//   - 金額：跟「遮金額」開關走。開關是「念／顯示／匯出的那一刻」的值 ——
//     所以存起來的句子保留 secretMoney 的標記，到輸出時才決定遮不遮。
//     中途打開遮金額，排隊中的句子、「最近播報」、trace 都會跟著遮。
//
// 兩步：
//   protectBroadcastText()：文字進播報層時呼叫一次 —— 帳號直接遮掉（不留原值），金額保留標記
//   resolveBroadcastText()：念、顯示、匯出時呼叫 —— 依目前的遮金額開關處理金額，並去掉標記

import { getAccountState } from '../account-store';
import { BRANCH_NAME_LIST } from '../broker-branch';
import { getPrivacyMoney } from '../privacy';

/** 念出來的遮罩文字（不念「點點點」） */
export const SPOKEN_MASK = '（已隱藏）';

// lib/privacy.ts 的 secretMoney／secretAccount 標記字元
const MONEY_START = '⁡';
const ACCOUNT_START = '⁢';
const SECRET_END = '⁣';
const ACCOUNT_MARK_RE = /⁢[^⁡⁢⁣]*⁣/g;
const MONEY_MARK_RE = /⁡([^⁡⁢⁣]*)⁣/g;
// 產生當下隱私已開：maskMoney → '•••••'；maskAccountId → '••••12'（保留末兩碼）
const MASKED_RE = /•+[0-9A-Za-z]{0,2}/g;
// 分倉帳號「分公司-帳號」：沒有標記、也不在已知帳戶清單時的最後一道
// （例：9A95-9801234、F002000-9801234、萬盛-9801234）。只遮帳號部分，分公司不是個人資料。
const SPLIT_ACCOUNT_RE = new RegExp(
    `(?<![0-9A-Za-z])([0-9A-Za-z]{4,7}|${BRANCH_NAME_LIST.map(escapeRe).join('|')})-([0-9]{6,10})(?![0-9A-Za-z])`,
    'g',
);

function escapeRe(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function knownAccountIds(): string[] {
    try {
        return getAccountState().accounts.map((a) => a.account_id);
    } catch {
        return [];
    }
}

function maskAccounts(text: string, accountIds: readonly string[]): string {
    let out = text.replace(ACCOUNT_MARK_RE, SPOKEN_MASK);
    const ids = [...new Set(accountIds.filter((id) => id && id.length >= 4))].sort(
        (a, b) => b.length - a.length,
    );
    if (ids.length) {
        const re = new RegExp(
            `(?<![0-9A-Za-z])(?:${ids.map(escapeRe).join('|')})(?![0-9A-Za-z])`,
            'g',
        );
        out = out.replace(re, SPOKEN_MASK);
    }
    return out.replace(SPLIT_ACCOUNT_RE, (_m, branch: string) => `${branch}-${SPOKEN_MASK}`);
}

/**
 * 文字進播報層時呼叫：帳號一律遮掉（不留原值），金額保留標記到輸出時再決定。
 * `accountIds` 預設讀目前的帳戶清單（測試可傳入）。
 */
export function protectBroadcastText(
    text: string,
    accountIds: readonly string[] = knownAccountIds(),
): string {
    return maskAccounts(text, accountIds);
}

/**
 * 念、顯示、匯出時呼叫：依「現在」的遮金額開關處理金額標記，帳號再遮一次，
 * 已遮罩的片段（•••••）念成「已隱藏」。輸出沒有任何標記字元。
 */
export function resolveBroadcastText(
    text: string,
    opts: { privMoney: boolean; accountIds?: readonly string[] } = {
        privMoney: getPrivacyMoney(),
        accountIds: knownAccountIds(),
    },
): string {
    const money = text.replace(MONEY_MARK_RE, (_m, value: string) =>
        opts.privMoney ? SPOKEN_MASK : value,
    );
    return maskAccounts(money, opts.accountIds ?? [])
        .replace(MASKED_RE, SPOKEN_MASK)
        .split(MONEY_START)
        .join('')
        .split(ACCOUNT_START)
        .join('')
        .split(SECRET_END)
        .join('');
}
