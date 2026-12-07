// 無副作用的小模組：自選面板列與 App 判斷替代列時不必載入整個自選 hook
import type { ContractInfo } from './types/contract';

/** 查無商品（404：已到期或下市）的成員替代列：不進商品快取、不抓快照 */
export const expiredMembers = new WeakSet<ContractInfo>();
export const isExpiredMember = (contract: ContractInfo) => expiredMembers.has(contract);
