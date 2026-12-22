// src/lib/broker-branch.ts — 帳號前的分公司代號顯示成中文名稱（萬盛-1234567），設定可改回代號。persisted.
//
// 對照表：證交所 OpenAPI「證券商分公司基本資料」OpenData_BRK02（出表日期 1151221）的永豐金分公司，
// 去掉「永豐金-」前綴；9A00 是「證券商總公司基本資料」的永豐金總公司；F002000 是期交所期貨商名冊的永豐期貨。
// 代號分大小寫（9A9J 板新、9A9j 嘉義）。
// shortcut: 內建靜態表，分公司新設或裁撤要手動更新（查不到時顯示代號）；要自動更新時改由 shioaji-data 提供。
// 只用在畫面顯示：當識別碼的 key、成交匯出 CSV、伺服器檢查的回報內容維持代號。

import { useSyncExternalStore } from 'react';

const BRANCH_NAMES = new Map<string, string>([
    ['9A00', '總公司'],
    ['9A0T', '自營'],
    ['9A61', '鳳山'],
    ['9A69', '屏東'],
    ['9A79', '埔里'],
    ['9A81', '匯立'],
    ['9A82', '林口簡易'],
    ['9A88', '國際證券'],
    ['9A89', '敦北'],
    ['9A8F', '敦南'],
    ['9A91', '松山'],
    ['9A92', '萬盛'],
    ['9A97', '新竹'],
    ['9A98', '大園'],
    ['9A99', '中壢'],
    ['9A9a', '亞灣'],
    ['9A9A', '羅東'],
    ['9A9B', '中和'],
    ['9A9b', '虎尾'],
    ['9A9c', '永康'],
    ['9A9C', '員林'],
    ['9A9D', '忠孝'],
    ['9A9d', '古亭'],
    ['9A9e', '高雄'],
    ['9A9g', '內湖'],
    ['9A9G', '天母'],
    ['9A9H', '新莊'],
    ['9A9h', '台南'],
    ['9A9i', '新店'],
    ['9A9J', '板新'],
    ['9A9j', '嘉義'],
    ['9A9K', '三重'],
    ['9A9L', '台中'],
    ['9A9M', '南投'],
    ['9A9N', '桃盛'],
    ['9A9P', '竹北'],
    ['9A9Q', '豐原'],
    ['9A9q', '潮州'],
    ['9A9r', '北高雄'],
    ['9A9R', '信義'],
    ['9A9S', '南京'],
    ['9A9s', '彰化'],
    ['9A9U', '中正'],
    ['9A9W', '市政'],
    ['9A9X', '竹科'],
    ['9A9x', '桃園'],
    ['9A9Y', '板盛'],
    ['9A9Z', '復興'],
    ['F002000', '永豐期貨'],
]);

/** 對照得到的中文名稱（語音播報遮帳號用） */
export const BRANCH_NAME_LIST: readonly string[] = [...BRANCH_NAMES.values()];

export function brokerLabel(brokerId: string, names: boolean): string {
    return (names ? BRANCH_NAMES.get(brokerId) : undefined) ?? brokerId;
}

const KEY = 'sj-pro-branch-names';

// 存 '0' 才算關；讀不到或其他值都當開
function readStored(): boolean {
    try {
        return localStorage.getItem(KEY) !== '0';
    } catch {
        return true;
    }
}

let enabled = readStored();
const listeners = new Set<() => void>();

function emit() {
    listeners.forEach((l) => l());
}

// 彈出視窗與 Agent 核可視窗：設定在主視窗改，同源 storage 事件同步其他視窗
try {
    window.addEventListener('storage', (e) => {
        if (e.key !== KEY && e.key !== null) return;
        const next = readStored();
        if (next !== enabled) {
            enabled = next;
            emit();
        }
    });
} catch {
    // non-browser environment
}

export function getBranchNames(): boolean {
    return enabled;
}

export function setBranchNames(v: boolean) {
    if (v === enabled) return;
    enabled = v;
    try {
        localStorage.setItem(KEY, v ? '1' : '0');
    } catch {
        // session only
    }
    emit();
}

function subscribe(l: () => void): () => void {
    listeners.add(l);
    return () => {
        listeners.delete(l);
    };
}

export function useBranchNames(): boolean {
    return useSyncExternalStore(subscribe, getBranchNames);
}
