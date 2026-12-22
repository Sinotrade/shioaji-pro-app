// src/ui/tab-group/tab-group-body-geometry.ts — 瀏覽器不支援 CSS anchor positioning 時（舊版 WKWebView），
// 改用 ResizeObserver 量每個 group body 相對於容器的位置，給 RetainedPaneHost 疊上去。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/retained-pane/tab-group-body-geometry.ts
// 和 Orca 的差異：同一個 groupId 可以有多個 body（畫面上可能有多個分割版面），
// 每個容器只量包在自己裡面的那一個（D7：查詢範圍不跨實例）

export interface TabGroupBodyRect {
    top: number;
    left: number;
    width: number;
    height: number;
}

type TabGroupBodyRectListener = (rect: TabGroupBodyRect | null) => void;

interface GroupBodyGeometrySource {
    groupId: string;
    /** RetainedPaneHost 排在裡面的容器；量到的位置以它為準 */
    container: HTMLElement;
    listeners: Set<TabGroupBodyRectListener>;
    observer: ResizeObserver | null;
    observedBody: HTMLElement | null;
    rect: TabGroupBodyRect | null;
}

const RECT_MIN_CHANGE_PX = 1;

const bodiesByGroupId = new Map<string, Set<HTMLElement>>();
const sourcesByGroupId = new Map<string, Set<GroupBodyGeometrySource>>();

function isSameRect(prev: TabGroupBodyRect | null, next: TabGroupBodyRect | null): boolean {
    if (!prev || !next) return prev === next;
    // 小於 1px 的抖動不更新，不然 ResizeObserver 會一直互相放大
    return (
        Math.abs(prev.top - next.top) < RECT_MIN_CHANGE_PX &&
        Math.abs(prev.left - next.left) < RECT_MIN_CHANGE_PX &&
        Math.abs(prev.width - next.width) < RECT_MIN_CHANGE_PX &&
        Math.abs(prev.height - next.height) < RECT_MIN_CHANGE_PX
    );
}

function measureSource(source: GroupBodyGeometrySource): void {
    const body = source.observedBody;
    let next: TabGroupBodyRect | null = null;
    if (body) {
        const containerRect = source.container.getBoundingClientRect();
        const bodyRect = body.getBoundingClientRect();
        next = { top: bodyRect.top - containerRect.top, left: bodyRect.left - containerRect.left, width: bodyRect.width, height: bodyRect.height };
    }
    if (isSameRect(source.rect, next)) return;
    source.rect = next;
    for (const listener of source.listeners) listener(next);
}

function measureAllSources(): void {
    for (const sources of sourcesByGroupId.values()) for (const source of sources) measureSource(source);
}

function bodyFor(source: GroupBodyGeometrySource): HTMLElement | null {
    for (const body of bodiesByGroupId.get(source.groupId) ?? []) if (source.container.contains(body)) return body;
    return null;
}

function syncObservedBody(source: GroupBodyGeometrySource): void {
    const body = bodyFor(source);
    if (body === source.observedBody) return;
    if (source.observedBody) source.observer?.unobserve(source.observedBody);
    if (body) source.observer?.observe(body);
    source.observedBody = body;
}

function onGroupBodyChanged(groupId: string): void {
    for (const source of sourcesByGroupId.get(groupId) ?? []) {
        syncObservedBody(source);
        measureSource(source);
    }
}

/** TabGroupPanel 掛上 body 時登記；回傳取消登記 */
export function registerTabGroupBody(groupId: string, body: HTMLElement): () => void {
    let bodies = bodiesByGroupId.get(groupId);
    if (!bodies) {
        bodies = new Set();
        bodiesByGroupId.set(groupId, bodies);
    }
    bodies.add(body);
    onGroupBodyChanged(groupId);
    return () => {
        const current = bodiesByGroupId.get(groupId);
        if (!current?.delete(body)) return;
        if (current.size === 0) bodiesByGroupId.delete(groupId);
        onGroupBodyChanged(groupId);
    };
}

function acquireSource(groupId: string, container: HTMLElement): GroupBodyGeometrySource {
    let sources = sourcesByGroupId.get(groupId);
    for (const existing of sources ?? []) if (existing.container === container) return existing;
    const source: GroupBodyGeometrySource = { groupId, container, listeners: new Set(), observer: null, observedBody: null, rect: null };
    source.observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => measureSource(source));
    source.observer?.observe(container);
    syncObservedBody(source);
    if (sourcesByGroupId.size === 0) window.addEventListener('resize', measureAllSources);
    if (!sources) {
        sources = new Set();
        sourcesByGroupId.set(groupId, sources);
    }
    sources.add(source);
    return source;
}

function releaseSource(source: GroupBodyGeometrySource): void {
    source.observer?.disconnect();
    const sources = sourcesByGroupId.get(source.groupId);
    sources?.delete(source);
    if (sources?.size === 0) sourcesByGroupId.delete(source.groupId);
    if (sourcesByGroupId.size === 0) window.removeEventListener('resize', measureAllSources);
}

/** 馬上回報一次 body 相對於容器的位置，之後變了再回報 */
export function subscribeTabGroupBodyRect(groupId: string, container: HTMLElement, listener: TabGroupBodyRectListener): () => void {
    const source = acquireSource(groupId, container);
    // 只移動、沒縮放時 ResizeObserver 不會通知；重新出現的內容自己再量一次
    measureSource(source);
    listener(source.rect);
    // 每次訂閱一個獨立的項目：同一個 listener 訂兩次時，取消也只取消一次
    const entry: TabGroupBodyRectListener = (rect) => listener(rect);
    source.listeners.add(entry);
    return () => {
        if (!source.listeners.delete(entry)) return;
        if (source.listeners.size === 0) releaseSource(source);
    };
}
