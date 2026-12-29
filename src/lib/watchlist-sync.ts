// src/lib/watchlist-sync.ts — in-App signal that the server watchlists were
// changed outside the 自選 panel (AI Agent tools, #340). The panel re-reads
// the server lists when it hears this; nothing polls. The private Agent
// overlay dispatches the same event name directly, so the name and detail
// shape are a wire contract: change both sides together.

export const WATCHLIST_CHANGED_EVENT = 'sj-pro:watchlist-changed';

export interface WatchlistChangedDetail {
    /** list id to switch the panel to after the re-read (select / rename) */
    select?: string;
    /** who changed the lists; only used for wording */
    source?: 'agent' | 'user';
}

export function emitWatchlistChanged(detail: WatchlistChangedDetail = {}): void {
    if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
    window.dispatchEvent(new CustomEvent<WatchlistChangedDetail>(WATCHLIST_CHANGED_EVENT, { detail }));
}

/** Normalize an untrusted event detail (other code dispatches it by name). */
export function watchlistChangedDetail(value: unknown): WatchlistChangedDetail {
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
    return {
        ...(typeof raw.select === 'string' && raw.select ? { select: raw.select } : {}),
        ...(raw.source === 'agent' || raw.source === 'user' ? { source: raw.source } : {}),
    };
}

export function onWatchlistChanged(handler: (detail: WatchlistChangedDetail) => void): () => void {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => undefined;
    const listener = (event: Event) => handler(watchlistChangedDetail((event as CustomEvent).detail));
    window.addEventListener(WATCHLIST_CHANGED_EVENT, listener);
    return () => window.removeEventListener(WATCHLIST_CHANGED_EVENT, listener);
}

// ---- 清單改名 ----
// 伺服器沒有改名：改名＝用新名稱重建再刪掉舊的，清單 id 會變。記著舊 id 的面板（當日走勢牆）
// 靠這個跟到新的清單。經 BroadcastChannel 也通知這台電腦上開著的其他視窗；不存檔。

export interface ListRenamed {
    from: string;
    to: string;
    name: string;
    /** 舊清單還留著（刪不掉，或剛在別處變更） */
    oldKept?: boolean;
}

/** `elsewhere`：在這台電腦的另一個視窗改的名 */
type RenameHandler = (renamed: ListRenamed, elsewhere: boolean) => void;
const renameHandlers = new Set<RenameHandler>();
const renameChannel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('sj-watchlist-renamed') : null;

function tellRenamed(renamed: ListRenamed, elsewhere: boolean) {
    for (const handler of renameHandlers) {
        // 清單已在伺服器改名成功：面板跟不上（例：本機儲存空間已滿）不能讓改名被當成失敗
        try { handler(renamed, elsewhere); } catch (error) { console.warn('[watchlist] 清單改名後更新面板失敗', error); }
    }
}
renameChannel?.addEventListener('message', (event) => {
    const { from, to, name, oldKept } = (event.data ?? {}) as Partial<ListRenamed>;
    if (typeof from === 'string' && from && typeof to === 'string' && to && typeof name === 'string') {
        tellRenamed({ from, to, name, oldKept: oldKept === true }, true);
    }
});

export function emitListRenamed(renamed: ListRenamed): void {
    tellRenamed(renamed, false);
    renameChannel?.postMessage(renamed);
}

export function onListRenamed(handler: RenameHandler): () => void {
    renameHandlers.add(handler);
    return () => void renameHandlers.delete(handler);
}

/** 不重新讀取，直接把手上的清單列表換成改名後的樣子（商品相同） */
export function withListRenamed<L extends { id: string; name: string }>(lists: L[], { from, to, name, oldKept }: ListRenamed): L[] {
    if (from === to || !lists.some((list) => list.id === from)) return lists;
    return lists.filter((list) => list.id !== to)
        .flatMap((list) => list.id === from ? [...(oldKept ? [list] : []), { ...list, id: to, name }] : [list]);
}
