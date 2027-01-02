import { canTrade } from './account-tradable';
// src/lib/order-account.ts — capture the order account BEFORE a manual
// confirmation and re-check it after (issue #139). The selection can change
// within this window while a confirmation dialog is open (another panel's
// account menu, a hotkey); resolving it again at send time would silently
// reroute the order to an account the user never confirmed.

import { getAccountState } from './account-store';
import { accountMatches } from './flash-account';
import { getApiBase } from './runtime';
import { knownServerInfo, lastConfirmedMode } from './server-info-store';
import type { Account } from './types/portfolio';

/** The currently selected, tradable account of this market (or undefined). */
export function captureSelectedAccount(type: 'S' | 'F'): Account | undefined {
    const state = getAccountState();
    const account = type === 'S' ? state.selectedStock : state.selectedFutures;
    return account && canTrade(account) && account.account_type === type ? account : undefined;
}

/** Still a tradable account in the current list. */
export function isAccountAvailable(account: Account): boolean {
    return getAccountState().accounts.some((a) => canTrade(a) && accountMatches(a, account));
}

/** The app-wide selection still points at `captured` and it is still usable. */
export function isSelectedAccountUnchanged(captured: Account): boolean {
    return accountMatches(captureSelectedAccount(captured.account_type as 'S' | 'F'), captured)
        && isAccountAvailable(captured);
}

/**
 * Armed automatic paths (combo price-watch, grid follow) capture their
 * account when armed; each fire re-checks it. undefined = stop, don't send.
 */
export function usableCapturedAccount(captured: Account | undefined): Account | undefined {
    return captured && isAccountAvailable(captured) ? captured : undefined;
}

/** This window's app-wide selection, for pinning a new flash popout. */
export function mainFlashSelection(): { S: Account | null; F: Account | null } {
    const state = getAccountState();
    return { S: state.selectedStock, F: state.selectedFutures };
}

export const ACCOUNT_CHANGED_MESSAGE = '確認期間帳戶已變更或不可用，未送出，請重新確認';
/** 按下送出後、等 /info 的那一下改了內容 */
export const ORDER_INPUT_CHANGED_MESSAGE = '按下送出後帳戶、商品或委託內容已變更，這筆沒有送出，請重新確認';

/**
 * 按下當下記住選擇的帳戶；等待之後呼叫回傳的函式取得它，期間改選了就丟錯。
 * 模式未知時未簽署的模擬帳戶暫時不可交易，所以這裡先記選擇，等待後才檢查能不能交易。
 */
export function pressedAccount(type: 'S' | 'F'): () => Account | undefined {
    const pick = () => { const s = getAccountState(); return type === 'S' ? s.selectedStock : s.selectedFutures; };
    const pressed = pick();
    return () => {
        const now = pick();
        if (pressed ? !accountMatches(now, pressed) : now) throw Object.assign(new Error(ACCOUNT_CHANGED_MESSAGE), { mutationNotStarted: true as const });
        return captureSelectedAccount(type);
    };
}

/** 按第一下確認時，畫面上的帳戶、伺服器位址與環境（未知時是最後確認過的；從來沒確認過是 undefined） */
export interface ShownOrderPlace { account: Account | null; base: string; simulation: boolean | undefined }

/**
 * 直接和現在的帳戶與環境比，不等畫面更新。環境未知時和 captureServerMode 的規則相同：
 * 用最後確認過的比；從來沒確認過時，得知是正式就不算同一個。
 */
export function isShownPlaceCurrent(shown: ShownOrderPlace | null, type: 'S' | 'F'): boolean {
    if (!shown?.account || shown.base !== getApiBase()) return false;
    const state = getAccountState();
    const account = type === 'S' ? state.selectedStock : state.selectedFutures;
    const simulation = knownServerInfo()?.simulation ?? lastConfirmedMode();
    return accountMatches(account ?? undefined, shown.account)
        && (shown.simulation === undefined ? simulation !== false : simulation === shown.simulation);
}
