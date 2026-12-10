// src/hooks/use-product-search.ts：命令面板與自選共用的商品名稱搜尋
//
// 停止輸入 PRODUCT_SEARCH_DEBOUNCE_MS 後才查。換字、組字、重試、關閉，或商品
// 目錄／名稱目錄改版，都會取消在途查詢，晚到的結果一律不採用。progressive
// 時先顯示已完成來源的部分結果，其餘來源補齊後再換成最終結果。

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { searchProducts, type ProductSuggestion } from '../lib/product-search';
import { ensureUsContracts, subscribeUsContracts, usCatalogStatus } from '../lib/us/us-contracts';
import { ensureUsNames, hasUsNameHit, subscribeUsNames, usNamesVersion, wantsUsNameData } from '../lib/us/us-names';
import { ensureUsIndices, subscribeUsIndices, usIndexCatalogStatus } from '../lib/us/us-indices';
import { getProductCatalogVersion, useProductCatalogVersion } from '../lib/product-catalog-version';
import { getProductNamesVersion } from '../lib/product-names-version';
import { PRODUCT_SEARCH_DEBOUNCE_MS } from '../lib/search-request';
import { useProductNamesVersion } from './use-product-names-version';

const usCatalogReady = () => usCatalogStatus() === 'ready';
const usIndexReady = () => usIndexCatalogStatus() === 'ready';
// 與 product-search 的 looksLikeUsCode 相同：英文字母開頭才可能是美股代碼
const looksLikeUsCode = (raw: string) => /^[A-Za-z][A-Za-z0-9.\-]{0,9}$/.test(raw.trim());

const currentScope = () => JSON.stringify([getProductCatalogVersion(), getProductNamesVersion()]);
const NO_ROWS: ProductSuggestion[] = [];

export function useProductSearch(query: string, { limit, enabled = true, resetKey, progressive = false }: {
    limit: number;
    /** False while the surface is closed: nothing runs, and reopening starts clean. */
    enabled?: boolean;
    /** Restarts the search when the destination changes, for example the active list. */
    resetKey?: unknown;
    /** Publish partial rows while slower sources fill in. */
    progressive?: boolean;
}) {
    const [suggestions, setSuggestions] = useState<ProductSuggestion[]>([]);
    // The last published rows, drawn (never selectable) while the next query is pending,
    // so the popup does not collapse and grow back on every keystroke.
    const [lastRows, setLastRows] = useState(NO_ROWS);
    // Selection by product identity survives rows inserted ahead of it.
    const [activeIdentity, setActiveIdentity] = useState<string | null>(null);
    const [searching, setSearching] = useState(false);
    const [searchError, setSearchError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const composing = useRef(false);
    // Bumped by every cancel; handlers built for an older version are stale.
    const version = useRef(0);
    const controller = useRef<AbortController | null>(null);
    const rowsScope = useRef('');
    const catalogVersion = useProductCatalogVersion();
    const namesVersion = useProductNamesVersion();
    // 美股清單（約 1.3 萬檔代碼）在第一次輸入像美股代碼、或命中美股名稱（apple、蘋果）時才載入；
    // 載入完成後重查一次，讓美股命中併進結果
    const usReady = useSyncExternalStore(subscribeUsContracts, usCatalogReady, usCatalogReady);
    // 美股名稱資料（shioaji-data）在第一次輸入中文或英文字時才讀；讀到或改版後重查一次。讀不到就只是沒有名稱命中
    const usNames = useSyncExternalStore(subscribeUsNames, usNamesVersion, usNamesVersion);
    const wantsNameData = enabled && wantsUsNameData(query);
    useEffect(() => {
        if (wantsNameData) void ensureUsNames();
    }, [wantsNameData, query]);
    const nameHit = useMemo(() => enabled && hasUsNameHit(query), [enabled, query, usNames]);
    const wantsUs = enabled && (looksLikeUsCode(query) || nameHit);
    useEffect(() => {
        if (wantsUs && !usReady) void ensureUsContracts().catch(() => undefined);
    }, [wantsUs, usReady]);
    // 美股指數清單（34 筆）在第一次輸入非純數字時載入：代碼與中文別名（那斯達克、費半）都要找得到；
    // 台股數字代碼不觸發
    const usIndicesReady = useSyncExternalStore(subscribeUsIndices, usIndexReady, usIndexReady);
    const wantsUsIndex = enabled && /[^\d\s]/.test(query.trim());
    useEffect(() => {
        if (wantsUsIndex && !usIndicesReady) void ensureUsIndices().catch(() => undefined);
    }, [wantsUsIndex, usIndicesReady]);

    // A fresh array on purpose: the re-render refreshes renderedVersion after a version bump.
    const dropRows = () => setSuggestions([]);
    const clearRows = () => {
        dropRows();
        setActiveIdentity(null);
    };
    const cancel = () => {
        version.current += 1;
        controller.current?.abort();
        controller.current = null;
        setSearching(false);
    };

    useEffect(() => {
        if (!enabled) return;
        composing.current = false;
        version.current += 1;
        clearRows();
        setLastRows(NO_ROWS);
        // Closing or unmounting also invalidates a submit still in flight.
        return () => { version.current += 1; };
    }, [enabled]);

    useEffect(() => {
        const text = query.trim();
        if (!enabled || !text || composing.current) {
            dropRows();
            // Composing keeps the previous rows on screen; an empty or closed input closes for good.
            if (!enabled || !text) setLastRows(NO_ROWS);
            setSearchError(false);
            setSearching(enabled && composing.current && !!text);
            return;
        }
        let active = true;
        let completed = false;
        const request = new AbortController();
        controller.current = request;
        const requestVersion = ++version.current;
        const requestScope = currentScope();
        const isCurrent = () => active && !request.signal.aborted && requestVersion === version.current
            && requestScope === currentScope() && !composing.current;
        const publish = (rows: ProductSuggestion[]) => {
            rowsScope.current = requestScope;
            setSuggestions(rows);
            setLastRows(rows);
        };
        clearRows();
        setSearchError(false);
        setSearching(true);
        const timer = setTimeout(() => {
            void searchProducts(text, limit, {
                includeWarrants: true,
                signal: request.signal,
                ...(progressive ? { onUpdate: (rows: ProductSuggestion[]) => { if (isCurrent() && !completed) publish(rows); } } : {}),
            })
                .then((rows) => {
                    completed = true;
                    if (!isCurrent()) return;
                    publish(rows);
                    setSearching(false);
                })
                .catch(() => {
                    completed = true;
                    if (!isCurrent()) return;
                    // Ordinary source failures resolve with usable rows in the core.
                    // A rejection (for example a server switch) invalidates every row.
                    clearRows();
                    setLastRows(NO_ROWS);
                    setSearchError(true);
                    setSearching(false);
                });
        }, PRODUCT_SEARCH_DEBOUNCE_MS);
        request.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
        return () => {
            active = false;
            request.abort();
            if (controller.current === request) controller.current = null;
        };
    }, [enabled, query, attempt, catalogVersion, namesVersion, resetKey, limit, progressive, usReady, usNames, usIndicesReady]);

    const clear = () => {
        cancel();
        clearRows();
        setLastRows(NO_ROWS);
        setSearchError(false);
    };

    return {
        suggestions,
        /** The previous rows while the next search is pending: draw them in place, inert. */
        staleSuggestions: searching && !suggestions.length ? lastRows : NO_ROWS,
        searching,
        searchError,
        activeIdentity,
        setActiveIdentity,
        /** The version this render was built from. */
        renderedVersion: version.current,
        currentVersion: () => version.current,
        isCurrent: (snapshot: number) => snapshot === version.current,
        isComposing: () => composing.current,
        /** The shown rows predate a catalog or name update and must be fetched again. */
        isStale: () => rowsScope.current !== currentScope(),
        /** Stops the search; kept rows leave the screen with it and do not come back. */
        cancel: () => {
            cancel();
            setLastRows(suggestions);
        },
        /** Esc or a completed submit: drop the rows and any pending search. */
        clear,
        /** The query is changing: old rows stop being selectable now, the new search waits for the debounce. */
        change: (next: string) => {
            cancel();
            clearRows();
            setSearchError(false);
            setSearching(!!next.trim());
        },
        retry: () => {
            if (composing.current) return;
            clear();
            setAttempt((count) => count + 1);
        },
        startComposition: () => {
            composing.current = true;
            cancel();
            clearRows();
            // The value the search effect sets one commit later; without it the kept rows blink out.
            setSearching(!!query.trim());
            setAttempt((count) => count + 1);
        },
        endComposition: () => {
            composing.current = false;
            cancel();
            setSearching(!!query.trim());
            setAttempt((count) => count + 1);
        },
    };
}
