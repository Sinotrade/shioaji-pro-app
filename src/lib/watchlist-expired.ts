// 無副作用的小模組：自選面板列與 App 判斷替代列時不必載入整個自選 hook
import type { ContractInfo } from './types/contract';

/** 查不到商品資料的成員替代列（到期、下市、沒有權限、讀取失敗），原因寫在 name：不進商品快取、不抓快照、不能連動 */
export const expiredMembers = new WeakSet<ContractInfo>();
export const isExpiredMember = (contract: ContractInfo) => expiredMembers.has(contract);

/** 權證還在查的成員替代列（也是 expiredMembers，同樣不能連動）：name 是代碼，不標無法載入 */
export const waitingMembers = new WeakSet<ContractInfo>();
export const isWaitingMember = (contract: ContractInfo) => waitingMembers.has(contract);

/** 這次沒查到、重試可能就好的成員：替代列，或沿用先前商品資料的列 */
export const failedLookups = new WeakSet<ContractInfo>();
