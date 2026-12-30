import {
    ArrowUpToLine, Check, ChevronDown, Copy, Ellipsis, FolderInput, Layers, ListChecks, ListPlus,
    Palette, PencilLine, Plus, RefreshCw, SlidersHorizontal, Star, Trash2, X,
} from 'lucide-react';
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type RefObject } from 'react';
import { watchlistKey } from '../hooks/use-hotkeys';
import type { WatchItem } from '../hooks/use-watchlist';
import type { ServerWatchlist } from '../lib/shioaji';
import { watchlistDoubt } from '../lib/watchlist-confirm';
import { isTauri } from '../lib/runtime';
import type { ContractInfo, SecurityType } from '../lib/types/contract';
import { suggestionLinkKey, type ProductSuggestion } from '../lib/product-search';
import { contractLinkKey } from '../lib/contract-key';
import { useWatchPrefs, writeWatchPrefs } from '../lib/watchlist-prefs';
import { ConfirmDialog, Dialog, Menu, TooltipProvider } from '../ui';
import { ROOT_PX, vars } from '../theme.css';
import { PanelChrome } from './panel-chrome';
import { failedLookups } from '../lib/watchlist-expired';
import { HOLDINGS_ID, type WatchlistHoldings } from '../lib/watchlist-holdings';
import { HoldingsAccounts, HoldingsStatus, holdingsChoice, serverListLabel } from './watchlist-holdings';
import { Tool, ViewMenu } from './watchlist-view';
import { category, memberOf, WatchRow, WatchHead, useWatchRows, sectionTitle, type RowAction } from './watchlist-rows';
import * as controls from './controls.css';
import { AsyncStatus } from './async-status';
import { ProductSearchDetails } from './product-search-details';
import { optionId, ProductSuggestionRow, productIdentity, StaleSuggestionRows } from './product-suggestion-row';
import { useAnchoredPopup } from '../hooks/use-anchored-popup';
import { useProductSearch } from '../hooks/use-product-search';
import * as panel from './panel.css';
import * as styles from './watchlist.css';

// 按 Esc 或單按修飾鍵不算操作，不改變「最後操作在哪個面板」
const NOT_INPUT = new Set(['Escape', 'Shift', 'Control', 'Alt', 'Meta']);

// 剛加入的列標示多久（毫秒）：watchlist.css.ts 的 addedOverlay 停 1.3 秒再淡出 0.3 秒，合計同這個值
const ADDED_MS = 1600;

const keyOf = (item: WatchItem) => contractLinkKey(item.contract);
const suggestionKey = (s: ProductSuggestion) => s.region === 'US' ? suggestionLinkKey(s) : s.code;
// onAdd 回傳的合約；上層沒有回傳時是 null
const contractOf = (value: unknown) => value && typeof value === 'object' && 'code' in value && 'security_type' in value ? value as ContractInfo : null;

export function Watchlist({
    defaults,
    items,
    holdings,
    selectedCode, selectedType,
    onSelect,
    onAdd,
    onRemove,
    onReorder,
    serverLists,
    activeListId,
    onSelectList,
    onCreateList,
    onRenameList,
    onDeleteList,
    loading,
    structureBusy,
    loadError,
    onRetryLoad,
    onReload,
    reloading = false,
    onHoldReload,
    onClosePanel, onChart, onAppearance, onTransfer, onToTop, onRemoveMany,
}: {
    onClosePanel?: () => void;
    onChart?: (key: string, alert: boolean) => void;
    onAppearance?: () => void;
    onTransfer?: (contracts: ContractInfo[], target: string, move: boolean) => Promise<void>;
    onToTop?: (contracts: ContractInfo[]) => void;
    onRemoveMany?: (contracts: ContractInfo[]) => void;
    /** 版面給這個面板的預設呈現（Block.watchDefaults，未驗證） */
    defaults?: unknown;
    items: WatchItem[];
    holdings?: WatchlistHoldings;
    /** 目前選取商品的連動 key（contractLinkKey：台股裸代碼、美股 `US:CODE`） */
    selectedCode: string | null;
    /** 選取商品的型別：清單裡有同代碼的股票與指數時，只標選的那一檔 */
    selectedType?: SecurityType | null;
    onSelect: (c: ContractInfo) => void;
    /** 回傳加入的合約（已在清單時也回傳）：清單會捲到那一列並標示 */
    onAdd: (
        code: string,
        type?: SecurityType,
        resolved?: ContractInfo,
    ) => Promise<unknown>;
    onRemove: (contract: ContractInfo) => void;
    onReorder: (from: ContractInfo, to: ContractInfo) => void;
    serverLists: ServerWatchlist[];
    activeListId: string;
    onSelectList: (id: string) => void;
    onCreateList: (name: string, copy?: boolean) => Promise<unknown>;
    // resolves false when the rename is rejected (e.g. duplicate name)
    onRenameList: (name: string) => Promise<boolean>;
    onDeleteList: () => Promise<unknown>;
    loading: boolean;
    structureBusy: boolean;
    loadError: boolean;
    onRetryLoad: () => void;
    /** 重新讀取 (#340): pull lists changed outside this panel (Agent / CLI) */
    onReload?: () => unknown;
    reloading?: boolean;
    /** hold outside re-reads while the user is editing (排序 / 改名 / 新增) */
    onHoldReload?: (held: boolean) => void;
}) {
    const [searchOpen, setSearchOpen] = useState(false);
    const [copy, setCopy] = useState(false);
    const [saving, setSaving] = useState(false);
    const saveLock = useRef(false);
    const [input, setInput] = useState('');
    const [busy, setBusy] = useState(false);
    const [creating, setCreating] = useState(false);
    // Final rows only: this popup can grow upward, so partial rows would shift
    // under the pointer while later sources fill in.
    const search = useProductSearch(input, { limit: 10, resetKey: activeListId });
    const { suggestions, staleSuggestions, searching, searchError, activeIdentity, setActiveIdentity } = search;
    // Rows of the previous query stay drawn while the next one runs: same height, nothing to pick.
    const stale = staleSuggestions.length > 0;
    const [addError, setAddError] = useState<string | false>(false);
    // 剛加入的那一列（memberOf）：捲到看得到的位置並標示，ADDED_MS 後消失。visit 是加入時在第幾次換到的清單，
    // note 是只給螢幕閱讀器的那一句
    const [added, setAdded] = useState<{ visit: number; key: string; at: number; note: string } | null>(null);
    const [addRow, setAddRow] = useState<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const listId = useId();
    const suggestBoxRef = useRef<HTMLDivElement>(null);
    const suggestRowRefs = useRef(new Map<string, HTMLButtonElement>());
    const submitBusy = useRef(false);
    const activeListRef = useRef(activeListId);
    // 換了幾次清單。加入的標示只在送出時的那一次有效：換走就作廢，切回同一份清單也不算
    const listVisit = useRef(0);
    if (activeListRef.current !== activeListId) listVisit.current += 1;
    activeListRef.current = activeListId;
    const suggestionIdentities = useMemo(() => suggestions.map(productIdentity), [suggestions]);
    const explicitIndex = suggestionIdentities.indexOf(activeIdentity ?? '');
    const activeIndex = explicitIndex >= 0 ? explicitIndex : searching ? -1 : 0;
    const popupOpen = suggestions.length > 0 || searchError || searching || addError;
    const renderedVersion = search.renderedVersion;
    useEffect(() => {
        setActiveIdentity(current => current && suggestionIdentities.includes(current) ? current : null);
    }, [suggestionIdentities]);
    const activeSuggestion = suggestionIdentities[activeIndex];
    useEffect(() => {
        const row = activeSuggestion ? suggestRowRefs.current.get(activeSuggestion) : undefined;
        row?.scrollIntoView?.({ block: 'nearest' });
    }, [activeSuggestion, suggestionIdentities]);
    // Closing keeps the typed text, like Esc: the popup never stays behind at a stale place.
    const closePopup = () => {
        search.clear();
        setAddError(false);
    };
    // Only rows hidden by an outside press come back on focus; Esc and typing keep them closed.
    const reopenOnFocus = useRef(false);
    // Focus inside the popup is lost to the page when its rows are replaced; give it back to the input.
    const focusInPopup = useRef(false);
    useEffect(() => {
        const doc = inputRef.current?.ownerDocument;
        if (focusInPopup.current && doc?.activeElement === doc?.body) inputRef.current?.focus();
    });
    const addButtonRef = useRef<HTMLButtonElement>(null);
    const { style: popupStyle, portal } = useAnchoredPopup({
        anchor: popupOpen ? addRow : null,
        popup: suggestBoxRef,
        onDismiss: () => {
            reopenOnFocus.current = true;
            focusInPopup.current = false;
            closePopup();
        },
        // Above the add row's padding box, inset like the row's content; below it when the
        // space above is too short to read and the space below is larger.
        place: (row, { height }) => {
            const rect = row.getBoundingClientRect();
            const above = Math.floor(rect.top - 8);
            const below = Math.floor(height - rect.bottom - 8);
            const down = above < 120 && below > above;
            return {
                left: rect.left,
                right: row.ownerDocument.documentElement.clientWidth - rect.right,
                ...(down ? { top: rect.bottom, boxShadow: vars.shadow.popover } : { bottom: height - rect.top - row.clientTop }),
                maxHeight: `min(24rem, 50vh, ${Math.max(0, down ? below : above)}px)`,
            };
        },
    });
    const [newName, setNewName] = useState('');
    const [confirmDelete, setConfirmDelete] = useState(false);
    // inline rename (issue #9) — WKWebView has no working window.prompt,
    // so the picker row swaps to an input: Enter/blur commit, Esc cancels
    const [renaming, setRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState('');
    const renameBusy = useRef(false);
    const renameEscaped = useRef(false);
    // 剛被拒絕的名稱：失焦時不再送一次（否則多跳一次錯誤提示、卡在編輯狀態）
    const renameRejected = useRef<string | null>(null);
    const readOnly = activeListId === HOLDINGS_ID;
    const activeList = serverLists.find((l) => l.id === activeListId);
    const count = readOnly ? (items.length || (holdings?.phase === 'empty' ? 0 : null)) : activeList?.contracts.length;
    const listName = readOnly ? '庫存' : activeList && serverListLabel(activeList.name);
    // 用鍵盤離開改名／建立後，焦點回到開啟它的按鈕，不掉到 <body>
    const renameBtnRef = useRef<HTMLButtonElement>(null);
    const refocus = useRef<RefObject<HTMLButtonElement | null> | null>(null);
    useEffect(() => {
        if (creating || renaming) return;
        const btn = refocus.current?.current;
        refocus.current = null;
        // 只在焦點掉到 <body> 時補回；使用者已移到別處就不搶
        if (btn && btn.ownerDocument.activeElement === btn.ownerDocument.body) btn.focus();
    }, [creating, renaming]);

    const startRename = () => {
        if (loading || !activeList) return;
        renameEscaped.current = false;
        renameRejected.current = null;
        setRenameValue(activeList.name);
        setRenaming(true);
    };

    const commitRename = async () => {
        if (renameBusy.current) return;
        const name = renameValue.trim();
        if (!name || name === activeList?.name) {
            setRenaming(false);
            return;
        }
        renameBusy.current = true;
        try {
            const ok = await onRenameList(name);
            // rejected (duplicate name) → stay in edit so the user can fix it
            if (ok) setRenaming(false);
            else renameRejected.current = name;
        } finally {
            renameBusy.current = false;
        }
    };
    const submit = async (picked?: ProductSuggestion) => {
        if (search.isComposing() || !search.isCurrent(renderedVersion) || activeListRef.current !== activeListId) return;
        if (busy || submitBusy.current || loading || !activeListId) return;
        const rawCode = input.trim().toUpperCase();
        const isDirectCode = /^[A-Z0-9]+$/.test(rawCode);
        if (!picked && searching && !isDirectCode && activeIdentity === null) return;
        const item = picked ?? suggestions[activeIndex];
        if (item && search.isStale()) {
            search.retry();
            return;
        }
        const code = item?.code ?? rawCode;
        if (!code || !item && !isDirectCode) return;
        search.clear();
        reopenOnFocus.current = false;
        const submitVersion = search.currentVersion();
        const visit = listVisit.current;
        setAddError(false);
        submitBusy.current = true;
        setBusy(true);
        try {
            let result: unknown;
            // 美股建議以連動 key（`US:CODE`／指數 `US:IND:CODE`）加入（不帶型別，避免以 region=TW 查詢）
            if (item?.region === 'US') result = await onAdd(suggestionLinkKey(item), undefined, item.contract);
            else if (item) result = await onAdd(item.code, item.security_type, item.contract);
            else result = await onAdd(code);
            if (search.isCurrent(submitVersion) && activeListRef.current === activeListId) setInput('');
            // 只標示，不選取那一檔、不移動焦點：K 線圖與下單面板不變，搜尋框可以接著加下一檔。
            // 送出後換過清單的不標示，換走又切回來才等到結果的也一樣
            const contract = contractOf(result);
            if (contract && listVisit.current === visit) {
                const key = memberOf({ contract });
                // 用語同其他面板加入自選的通知；本來就在清單裡的，同搜尋結果的「已在清單」
                const said = items.some(i => memberOf(i) === key) ? '已在清單' : '已加入自選';
                setAdded({ visit, key, at: Date.now(), note: `${said} ${contract.code} ${contract.name}` });
            }
        } catch (error) {
            if (search.isCurrent(submitVersion) && activeListRef.current === activeListId) {
                setAddError(watchlistDoubt(error) === 'unconfirmed' ? '加入自選結果未確認，正在重新讀取清單，請核對後再加' : '加入自選失敗，可重新搜尋');
            }
        } finally {
            submitBusy.current = false;
            setBusy(false);
        }
    };

    // 搜尋結果點星號（或按 Enter）：已在清單裡的先問是否移除，其他的直接加入
    const pick = (item: ProductSuggestion) => {
        if (!isMember(item)) return submit(item);
        if (!canRemove || !search.isCurrent(renderedVersion) || search.isStale()) return;
        closePopup();
        askRemove(items.filter(i => isMember(item, i)), 'search');
    };

    const closeCreate = () => {
        refocus.current = renameBtnRef;
        setCreating(false);
        setCopy(false);
        setNewName('');
    };

    const submitNewList = async () => {
        const name = newName.trim();
        if (!name || loading || loadError || saveLock.current) return;
        saveLock.current = true;
        setSaving(true);
        try {
            await onCreateList(name, copy);
            closeCreate();
        } catch {
            // notified upstream
        } finally {
            saveLock.current = false;
            setSaving(false);
        }
    };

    const [settings, setSettings] = useState(false);
    const [edit, setEdit] = useState(false);
    const [checked, setChecked] = useState<string[]>([]);
    const [pending, setPending] = useState<WatchItem[] | null>(null);
    const [transfer, setTransfer] = useState<{ items: WatchItem[]; move: boolean } | null>(null);
    const [dragging, setDragging] = useState<string | null>(null);
    const [drop, setDrop] = useState<string | null>(null);
    const source = useRef<string | null>(null);
    const stored = useWatchPrefs(activeListId, defaults);
    const prefs = useMemo(() => readOnly ? { ...stored, sort: 'custom' as const } : stored, [readOnly, stored]);
    const table = prefs.mode === 'table';
    const cards = prefs.mode === 'chart' || prefs.mode === 'grid';
    const { list, markActive, layout, rows, opened } = useWatchRows(items, activeListId, prefs, edit);
    const rowsRef = useRef(rows);
    rowsRef.current = rows;
    // 剛加入的列在第幾列：排序或分區讓它換位置（例：快照晚到）時，標示與捲動位置跟著同一檔
    const marked = added?.visit === listVisit.current ? added : null;
    const markedAt = marked ? rows.findIndex(i => memberOf(i) === marked.key) : -1;
    // 這一次標示，程式把清單捲到哪裡。之後清單不在那個位置，就是使用者自己捲過（滾輪、觸控、拖捲軸、鍵盤都會改到位置）：
    // 這一次標示不再自動捲動，只留標示。程式自己捲的那一次，位置和記下的相同，不會算成使用者捲的
    const placed = useRef<{ mark: object; top: number; left: number; free: boolean } | null>(null);
    const tookOver = (box: HTMLElement) => {
        const at = placed.current;
        if (!marked || at?.mark !== marked) return false;
        if (Math.abs(box.scrollTop - at.top) >= 1 || Math.abs(box.scrollLeft - at.left) >= 1) at.free = true;
        return at.free;
    };
    // scroll 事件晚一個畫格才送到：畫面更新前先看一次，剛捲完、事件還沒到的也算。
    // 只能在這裡看，不能等到下面定位時：那時列已經換了位置，瀏覽器可能為了讓畫面不動自己調過捲動位置
    if (marked && list.current) tookOver(list.current);
    useLayoutEffect(() => {
        const box = list.current;
        const row = markedAt < 0 ? undefined : box?.querySelectorAll<HTMLElement>('[data-key]')[markedAt];
        if (!box || !row || !marked) return;
        if (placed.current?.mark === marked && placed.current.free) return;
        // 只動清單自己的捲動位置、直接到位。不用 scrollIntoView：它會連工作區一起捲，武裝中的閃電下單會在游標下移動（見 App.tsx 的 scrollToBlock）
        const head = table ? box.querySelector('thead') : cards ? null : row.parentElement?.firstElementChild;
        const view = box.getBoundingClientRect();
        const at = row.getBoundingClientRect();
        // 固定表頭蓋住的部分不算看得到
        const top = view.top + (head?.getBoundingClientRect().height ?? 0);
        const bottom = view.top + box.clientHeight;
        if (at.top < top) box.scrollTop -= top - at.top;
        else if (at.bottom > bottom) box.scrollTop += Math.min(at.bottom - bottom, at.top - top);
        placed.current = { mark: marked, top: box.scrollTop, left: box.scrollLeft, free: false };
    }, [marked, markedAt, table, cards]);
    useEffect(() => {
        if (!added) return;
        const timer = setTimeout(() => setAdded(null), ADDED_MS);
        return () => clearTimeout(timer);
    }, [added]);
    const fetching = loading && (!structureBusy || reloading);
    // 移除只送那幾檔的 DELETE，部分商品讀取失敗時也安全；其他編輯要等整份清單讀齊
    const canRemove = !(readOnly || loading || busy || !activeListId);
    const locked = readOnly ? structureBusy : !canRemove || loadError;
    const targets = serverLists.filter(l => l.id !== activeListId);
    const isMember = (s: ProductSuggestion, item?: WatchItem): boolean => item
        ? keyOf(item) === suggestionKey(s) && item.contract.security_type === s.security_type
        : items.some(i => isMember(s, i));
    const selection = useMemo(() => new Set(checked), [checked]);
    const selected = useMemo(() => items.filter(i => selection.has(memberOf(i))), [items, selection]);
    const reset = () => { setEdit(false); setChecked([]); setPending(null); };
    const finish = () => { keepFocus.current = true; reset(); };
    const cancelDrag = useCallback(() => {
        source.current = null;
        setDragging(null);
        setDrop(null);
    }, []);
    const searchToggleRef = useRef<HTMLButtonElement>(null);
    const frameRef = useRef<HTMLDivElement>(null);
    const moreRef = useRef<HTMLButtonElement>(null);
    const removeRef = useRef<HTMLButtonElement>(null);
    const doneRef = useRef<HTMLButtonElement>(null);
    // 移除確認從哪裡開的：確認列收起後，焦點回到那裡（row 是那一列的 memberOf）
    const removeFrom = useRef<{ from: 'row' | 'search' | 'edit'; row?: string }>({ from: 'row' });
    const askRemove = useCallback((targets: WatchItem[], from: 'row' | 'search' | 'edit') => {
        if (!targets.length) return;
        removeFrom.current = { from, row: memberOf(targets[0]!) };
        setPending(targets);
    }, []);
    const closePending = () => { keepFocus.current = true; setPending(null); };
    // 確認列、編輯工具列收起或換掉時，原本有焦點的按鈕跟著卸載。焦點掉到 <body> 就補回面板裡，
    // 否則下一下 Esc 不經過面板，會算成雙擊 Esc 全部刪單的第一下（UX-KEY-1）。
    // 只有使用者在面板裡操作造成的才補（keepFocus）：已經離開面板的不搶回來。
    const keepFocus = useRef(false);
    const wasPending = useRef(false);
    const wasEdit = useRef(false);
    useEffect(() => {
        const closed = wasPending.current && !pending;
        const toggled = wasEdit.current !== edit;
        wasPending.current = !!pending;
        wasEdit.current = edit;
        const keep = keepFocus.current;
        keepFocus.current = false;
        if (!keep || (!closed && !toggled)) return;
        const frame = frameRef.current;
        const restore = () => {
            if (!frame?.isConnected || frame.ownerDocument.activeElement !== frame.ownerDocument.body) return;
            const { from, row } = removeFrom.current;
            const usable = (node: HTMLButtonElement | null) => node && !node.disabled ? node : null;
            const target = edit ? (closed && usable(removeRef.current)) || doneRef.current
                : !closed ? moreRef.current
                    : from === 'search' ? inputRef.current
                        : frame.querySelectorAll<HTMLElement>('[data-key]')[rowsRef.current.findIndex(i => memberOf(i) === row)];
            (target ?? searchToggleRef.current)?.focus();
        };
        restore();
        // 從「更多」選單進入編輯模式時，選單收起後才放開焦點
        const timer = setTimeout(restore);
        return () => clearTimeout(timer);
    }, [pending, edit]);
    // 關掉搜尋列時候選已清掉、文字還在：再打開就重新搜尋
    useEffect(() => { if (searchOpen && input.trim()) search.retry(); }, [searchOpen]);
    const toggleSearch = () => {
        if (searchOpen) closePopup();
        setSearchOpen(!searchOpen);
    };
    // 搜尋列、編輯模式、移除確認都是面板裡常駐的狀態，不是蓋在最上層的視窗：Esc 只在焦點在自選清單裡時處理，
    // 不登記 useEscClose。登記了會讓整個 App 的 Esc 都先被它吃掉：雙擊 Esc 全部刪單要多按一下、
    // 閃電下單的 Esc 解除也失效、K 線圖的 Esc 畫圖操作停用（UX-KEY-1）。
    const nameInputRef = useRef<HTMLInputElement>(null);
    const closeLayer = (target: EventTarget | null) => {
        if (pending) closePending();
        else if (searchOpen && !(target as Element | null)?.closest?.('[data-code]')) {
            if (popupOpen) closePopup();
            else {
                setSearchOpen(false);
                searchToggleRef.current?.focus();
            }
        } else if (edit) finish();
        else return false;
        return true;
    };
    const layered = edit || !!pending || searchOpen;
    const escape = (event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent?.isComposing) return;
        // 最後操作的是面板外、但對方沒有搶走焦點（例：閃電價梯的標記、滾輪）：這下 Esc 留給別人（解除閃電、雙擊 Esc）
        if (layered && outside.current) return;
        // 清單名稱的輸入框、搜尋框收起結果：各自處理自己的 Esc，一下只收一層（在輸入框裡的 Esc 本來就不算進雙擊 Esc）
        const { target } = event;
        if (target && (target === nameInputRef.current || (popupOpen && target === inputRef.current))) return;
        // 按住 Esc 的連發不往下一層收（同 useEscClose）
        if (event.repeat ? layered : closeLayer(target)) event.preventDefault();
    };
    // 編輯模式、移除確認或搜尋列開著時，有焦點的按鈕可能停用、卸載，或點了按鈕但沒拿到焦點（macOS 的 WKWebView），
    // 這時 Esc 的目標是 <body>，不經過面板。最後一次操作（點選、按鍵、滾輪）還在面板裡（含它的選單、對話框）
    // 就照樣處理；最後操作在別處就不吃，照常算進雙擊 Esc。
    // 取得焦點本身不算操作：選單收起、列換位置都會由程式還原焦點。只有按 Tab 移過來的才算，一次 Tab 只算一次。
    const outside = useRef(false);
    const tabbed = useRef(false);
    const enter = (event: { type: string; key?: string }) => {
        if (event.key && NOT_INPUT.has(event.key)) return;
        outside.current = false;
    };
    const closeLayerRef = useRef(closeLayer);
    closeLayerRef.current = closeLayer;
    useEffect(() => {
        outside.current = false;
        tabbed.current = false;
        const doc = frameRef.current?.ownerDocument;
        if (!layered || !doc) return;
        const leave = (event: Event & { key?: string }) => {
            if (event.key && NOT_INPUT.has(event.key)) return;
            if (event.type !== 'focusin') tabbed.current = event.key === 'Tab';
            // 有焦點的列換位置時，React 還原焦點不會觸發 onFocus，所以面板裡的一律留給 onFocus 判斷
            else if (!tabbed.current || frameRef.current?.contains(event.target as Node)) return;
            outside.current = true;
        };
        const onKey = (event: globalThis.KeyboardEvent) => {
            if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || outside.current || event.target !== doc.body) return;
            if (event.repeat || closeLayerRef.current(doc.body)) event.preventDefault();
        };
        // 捕獲階段先當成離開；事件其實在面板裡時，外框的 enter 接著改回來
        const events = ['pointerdown', 'focusin', 'keydown', 'wheel'];
        events.forEach(type => doc.addEventListener(type, leave, { capture: true, passive: true }));
        doc.addEventListener('keydown', onKey);
        // 冒泡到 document 時 onFocus 已經處理完：這次 Tab 到此為止，之後程式還原的焦點不算
        const settle = () => { tabbed.current = false; };
        doc.addEventListener('focusin', settle);
        return () => {
            events.forEach(type => doc.removeEventListener(type, leave, true));
            doc.removeEventListener('keydown', onKey);
            doc.removeEventListener('focusin', settle);
        };
    }, [layered]);
    useEffect(() => {
        reset();
        cancelDrag();
        setConfirmDelete(false);
        setTransfer(null);
        setSettings(false);
        setRenaming(false);
        setCreating(false);
        setCopy(false);
        setNewName('');
        // 庫存沒有搜尋列：留著開啟狀態，看不到的那一層會吃掉 Esc
        if (readOnly) setSearchOpen(false);
    }, [activeListId, readOnly, cancelDrag]);
    useEffect(() => {
        if (!pending) return;
        const timer = setTimeout(() => {
            const frame = frameRef.current;
            keepFocus.current = !outside.current && !!frame?.contains(frame.ownerDocument.activeElement);
            setPending(null);
        }, 5000);
        return () => clearTimeout(timer);
    }, [pending]);
    const held = !!(edit || renaming || creating || busy || confirmDelete || pending || dragging || transfer);
    useEffect(() => {
        if (!held || !onHoldReload) return;
        onHoldReload(true);
        return () => onHoldReload(false);
    }, [held, onHoldReload]);
    useEffect(() => { if (locked || prefs.sort !== 'custom') cancelDrag(); }, [locked, prefs.sort, cancelDrag]);

    const drag = useCallback((type: 'start' | 'over' | 'drop' | 'end', item: WatchItem, event: DragEvent) => {
        if (type === 'end') return cancelDrag();
        const key = memberOf(item);
        if (type === 'start') {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData?.('text/plain', keyOf(item));
            source.current = key;
            setDragging(key);
            return;
        }
        const from = source.current;
        if (!from) return;
        event.preventDefault();
        if (type === 'over') return setDrop(key);
        cancelDrag();
        const moved = from !== key && rowsRef.current.find(i => memberOf(i) === from);
        if (moved) onReorder(moved.contract, item.contract);
    }, [cancelDrag, onReorder]);

    const action = useCallback((item: WatchItem, type: RowAction) => {
        if (type === 'select') return onSelect(item.contract);
        if (type === 'chart' || type === 'alert') return onChart?.(keyOf(item), type === 'alert');
        if (type === 'remove') return canRemove ? askRemove([item], 'row') : undefined;
        if (locked || (readOnly && type !== 'add')) return;
        if (type === 'check') {
            setPending(null);
            const member = memberOf(item);
            setChecked(prev => prev.includes(member) ? prev.filter(k => k !== member) : [...prev, member]);
        } else if (type === 'add') setTransfer({ items: [item], move: false });
        else if (prefs.sort === 'custom') {
            if (type === 'top' || type === 'bottom') {
                const to = items[type === 'top' ? 0 : items.length - 1];
                if (to && to !== item) onReorder(item.contract, to.contract);
                return;
            }
            // 上下移看畫面上的相鄰列；依類別分區時不跨區（跨區只改到儲存的順序，畫面不會動）
            const shown = rowsRef.current;
            const to = shown[shown.indexOf(item) + (type === 'up' ? -1 : 1)];
            if (!to || (prefs.grouped && category(to) !== category(item))) return;
            // 分區的先後看每一區第一檔的位置：往下移改成把下一列移上來，第一檔的位置才不變
            if (prefs.grouped && type === 'down') onReorder(to.contract, item.contract);
            else onReorder(item.contract, to.contract);
        }
    }, [items, locked, readOnly, canRemove, askRemove, onSelect, onChart, onReorder, prefs.sort, prefs.grouped]);

    const create = (duplicate: boolean) => {
        setCopy(duplicate);
        setNewName(duplicate ? `${activeList?.name} 副本` : '');
        setCreating(true);
    };
    const toggleEdit = () => { keepFocus.current = true; setPending(null); setSearchOpen(false); closePopup(); setEdit(true); };
    const overflow = rows.length && layout.overflow ? `${layout.overflow / ROOT_PX}rem` : '';
    const dragDown = !!drop && rows.findIndex(i => memberOf(i) === dragging) < rows.findIndex(i => memberOf(i) === drop);
    const current = rows.filter(i => keyOf(i) === selectedCode);
    const exact = current.filter(i => i.contract.security_type === selectedType);
    // 庫存的合約一定有型別：選的是同代碼的指數時，不退回只比代碼
    const highlighted = new Set((exact.length || (readOnly && selectedType) ? exact : current).map(memberOf));
    const content = rows.map((item, index) => {
        const key = memberOf(item);
        const heading = prefs.grouped && sectionTitle(rows, index);
        return <Fragment key={key}>
            {heading && (table ? <tr><th className={controls.th} scope="rowgroup" colSpan={layout.cols.length + 1}>
                <span className={styles.section}>{heading}</span>
            </th></tr> : <div className={styles.section}>{heading}</div>)}
            <WatchRow readOnly={readOnly} item={item} opened={opened.get(key)} layout={layout} prefs={prefs} selected={!edit && highlighted.has(key)}
                edit={edit && !readOnly} checked={!readOnly && selection.has(key)} locked={locked} canRemove={canRemove} canTransfer={targets.length > 0}
                drop={drop === key && key !== dragging ? dragDown ? 'after' : 'before' : null} added={marked?.key === key ? marked.at : undefined}
                onAction={action} drag={drag} />
        </Fragment>;
    });
    return <TooltipProvider>
        <div ref={frameRef} data-panel-focus className={styles.frame} onFocus={e => { if (tabbed.current) enter(e); }} onPointerDownCapture={enter} onKeyDownCapture={enter} onWheelCapture={enter} onKeyDown={e => {
            escape(e);
            if (readOnly || watchlistKey(e) !== '/' || locked || edit || creating || renaming || !e.currentTarget.contains(e.target as Node)) return;
            e.preventDefault();
            setSearchOpen(true);
            inputRef.current?.focus();
        }}>
            <PanelChrome title="" actions={onClosePanel && <Tool label="關閉面板" glyph={X} onClick={onClosePanel} />} toolbar={<div className={styles.toolbar}>
                {creating ? (
                    <>
                        <input
                            autoFocus
                            className={`${controls.input({ size: 'sm' })} ${styles.addInput}`}
                            ref={nameInputRef} aria-label='新清單名稱' placeholder='新清單名稱'
                            value={newName} readOnly={saving}
                            onChange={(e) => setNewName(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') submitNewList();
                                if (!saving && e.key === 'Escape') closeCreate();
                            }}
                        />
                        <Tool label={copy ? '確認複製' : '建立'} glyph={Check} disabled={saving || !newName.trim()} aria-busy={saving} onClick={submitNewList} />
                        <Tool label="取消" glyph={X} disabled={saving} onClick={closeCreate} />
                    </>
                ) : renaming ? (
                    <input
                        autoFocus
                        className={`${controls.input({ size: 'sm' })} ${styles.addInput}`}
                        ref={nameInputRef} aria-label='清單名稱' placeholder='清單名稱'
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onFocus={(e) => e.currentTarget.select()}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                                refocus.current = renameBtnRef;
                                void commitRename();
                            }
                            if (e.key === 'Escape') {
                                renameEscaped.current = true;
                                refocus.current = renameBtnRef;
                                setRenaming(false);
                            }
                        }}
                        onBlur={() => {
                            if (renameEscaped.current) return;
                            // 焦點是使用者自己移走的，不搶回來
                            refocus.current = null;
                            if (renameValue.trim() === renameRejected.current) {
                                setRenaming(false);
                                return;
                            }
                            void commitRename();
                        }}
                    />

                ) : edit ? <>
                    <span className={styles.count}>已選 {selected.length}／{items.length}</span>
                    <Tool label="移到最上" glyph={ArrowUpToLine} disabled={!selected.length || locked || prefs.sort !== 'custom'}
                        onClick={() => onToTop?.(selected.map(i => i.contract))} />
                    <Tool label="移到其他清單" glyph={FolderInput} disabled={!selected.length || locked || !targets.length}
                        onClick={() => setTransfer({ items: selected, move: true })} />
                    <Tool ref={removeRef} label="移除" glyph={Trash2} disabled={!selected.length || !canRemove} onClick={() => askRemove(selected, 'edit')} />
                    <Tool ref={doneRef} label="完成" glyph={Check} onClick={finish} />
                </> : <>
                    <Menu label="自選清單" triggerRef={renameBtnRef} triggerLabel={`切換清單，${listName ?? '自選清單'}`}
                        triggerClassName={`${controls.button({ tone: 'ghost', size: 'sm' })} ${styles.picker}`}
                        trigger={<><span className={styles.name} title={listName}>{listName ?? '自選清單'}</span>
                            <span className={styles.count}>{count}</span>
                            <ChevronDown className={controls.icon.sm} aria-hidden /></>}
                        groups={[
                            { value: activeListId, onChange: id => { if (id !== activeListId) onSelectList(id); },
                                radios: [{ ...holdingsChoice, disabled: structureBusy }, ...serverLists.map(l => ({
                                    value: l.id, label: `${serverListLabel(l.name)}（${l.contracts.length}）`, disabled: structureBusy,
                                }))] },
                            { items: [
                                ...(readOnly && !serverLists.length ? [{ key: 'exit', label: '回到自選清單',
                                    disabled: structureBusy, onSelect: () => onSelectList('') }] : []),
                                ...(readOnly ? [] : [{ key: 'new', label: '新增清單', icon: <ListPlus className={controls.icon.sm} />, disabled: loading || loadError || saving, onSelect: () => create(false) },
                                { key: 'rename', label: '重新命名清單', icon: <PencilLine className={controls.icon.sm} />, disabled: loading || !activeList, onSelect: startRename },
                                { key: 'copy', label: '複製成新清單', icon: <Copy className={controls.icon.sm} />, disabled: locked || saving, onSelect: () => create(true) }]),
                                { key: 'reload', label: '重新讀取清單', description: 'Agent 或 SDK 改過清單時用', icon: <RefreshCw className={controls.icon.sm} />,
                                    disabled: structureBusy || !onReload, onSelect: () => void onReload?.() },
                            ] },
                            ...(readOnly ? [] : [{ items: [{ key: 'delete', label: '刪除目前清單', icon: <Trash2 className={controls.icon.sm} />, tone: 'danger' as const,
                                disabled: loading || !activeList, onSelect: () => { if (!loading && activeList) setConfirmDelete(true); } }] }]),
                        ]} />
                    <ViewMenu key={activeListId} id={activeListId} prefs={prefs} settings={settings} setSettings={setSettings} />
                    {!readOnly && <Tool ref={searchToggleRef} label="加入商品（/）" glyph={Plus} aria-pressed={searchOpen} aria-expanded={searchOpen} aria-keyshortcuts="/"
                        disabled={!activeListId} onClick={toggleSearch} />}
                    <Menu label="更多操作" tooltip triggerRef={moreRef} triggerLabel="更多" triggerClassName={controls.iconButton()} align="end"
                        trigger={<Ellipsis className={controls.icon.sm} aria-hidden />} groups={[{ items: [
                            ...(readOnly ? [] : [{ key: 'edit', label: '編輯清單', icon: <ListChecks className={controls.icon.sm} />, disabled: locked, onSelect: toggleEdit }]),
                            { key: 'settings', label: '呈現設定…', icon: <SlidersHorizontal className={controls.icon.sm} />, disabled: !activeListId, onSelect: () => setSettings(true) },
                            { key: 'group', label: '依類別分區', icon: <Layers className={controls.icon.sm} />, checked: prefs.grouped,
                                onSelect: () => writeWatchPrefs({ group: prefs.grouped ? 'off' : 'type' }) },
                            { key: 'style', label: '漲跌停與閃動樣式…', icon: <Palette className={controls.icon.sm} />, onSelect: () => onAppearance?.() },
                        ] }]} />
                </>}
            </div>} />
            <ConfirmDialog open={confirmDelete} title="刪除自選清單" confirm="確認刪除清單" disabled={loading || !activeList}
                onClose={() => setConfirmDelete(false)} onConfirm={() => { setConfirmDelete(false); void onDeleteList(); }}>
                將刪除「{activeList?.name}」及其中 {activeList?.contracts.length} 檔商品，無法復原。
            </ConfirmDialog>
            <Dialog open={!!transfer} title={transfer?.move ? '移到其他清單' : '加到其他清單'} onClose={() => setTransfer(null)}>
                {targets.map(target => <button key={target.id} className={controls.button()} disabled={locked}
                    onClick={() => {
                        if (transfer) void onTransfer?.(transfer.items.map(i => i.contract), target.id, transfer.move);
                        setTransfer(null);
                        setChecked([]);
                    }}>{serverListLabel(target.name)}</button>)}
            </Dialog>
            {pending && <div className={styles.confirmBar}>
                {pending.length === 1 && <span>{pending[0]!.contract.code}</span>}
                <button autoFocus className={controls.button({ size: 'sm' })} onClick={closePending}>取消</button>
                <button className={controls.button({ tone: 'danger', size: 'sm' })} disabled={!canRemove} onClick={() => {
                    // 列要等伺服器確認才消失：先把焦點目標換成相鄰的列
                    const index = rows.findIndex(i => memberOf(i) === removeFrom.current.row);
                    const next = rows[index + 1] ?? rows[index - 1];
                    removeFrom.current.row = next && memberOf(next);
                    if (pending.length === 1) onRemove(pending[0]!.contract);
                    else onRemoveMany?.(pending.map(i => i.contract));
                    closePending();
                    setChecked([]);
                }}>確認移除 {pending.length} 檔</button>
            </div>}
            {holdings && <HoldingsAccounts holdings={holdings} />}
            {!readOnly && searchOpen && <div ref={setAddRow} className={styles.addRow}>
                {popupOpen && portal(
                    <div ref={suggestBoxRef} className={styles.suggestBox} style={popupStyle}
                        // Kept rows are inert, so a press on them lands here: keep the focus in the input.
                        onMouseDown={(e) => { if (stale) e.preventDefault(); }}
                        onFocus={() => { focusInPopup.current = true; }} onBlur={(e) => {
                        // A removed row blurs with no next target; only a real move elsewhere ends it.
                        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) focusInPopup.current = false;
                    }} onKeyDown={(e) => {
                        // The popup sits at the end of the page: Tab order runs input → popup → add button.
                        if (e.key === 'Tab') {
                            const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('details:not([inert]) > summary, button:not([role=option])')];
                            const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
                            if (e.target !== edge) return;
                            e.preventDefault();
                            (e.shiftKey ? inputRef.current : addButtonRef.current)?.focus();
                            return;
                        }
                        // Expanded details handle their own Esc; anything else closes and returns to the input.
                        if (e.key !== 'Escape') return;
                        e.preventDefault();
                        inputRef.current?.focus();
                        closePopup();
                    }}>
                        {suggestions.length > 0 && <div id={listId} role='listbox' aria-label='搜尋結果'>
                        {suggestions.map((s, index) => {
                            const identity = suggestionIdentities[index]!;
                            return (
                                <ProductSuggestionRow
                                    key={identity}
                                    item={s}
                                    id={optionId(listId, identity)}
                                    active={index === activeIndex}
                                    className={styles.suggestRow}
                                    disabled={busy || loading || !activeListId}
                                    rowRef={(node) => { if (node) suggestRowRefs.current.set(identity, node); else suggestRowRefs.current.delete(identity); }}
                                    trailing={<>
                                        <Star className={controls.icon.sm} aria-hidden fill={isMember(s) ? 'currentColor' : 'none'} />
                                        {isMember(s) && <span className={styles.srOnly}>已在清單</span>}
                                    </>}
                                    onSelect={() => pick(s)}
                                />
                            );
                        })}
                        </div>}
                        {stale && <StaleSuggestionRows rows={staleSuggestions} rowClassName={styles.suggestRow} />}
                        <ProductSearchDetails item={suggestions[activeIndex] ?? staleSuggestions[0]} stale={stale} onToggle={(details) => {
                            // Opening adds content below the rows; bring it into the popup's view.
                            if (details.open) details.scrollIntoView?.({ block: 'nearest' });
                        }} />
                        {isTauri && <div role='status' className={styles.loadingHint}>原生版官方名稱更新未啟用，使用券商與內建名稱</div>}
                        {(searchError || searching || addError) && <AsyncStatus phase={searchError || addError ? 'error' : 'loading'}
                            text={addError || (searchError ? '搜尋失敗，可重試' : '搜尋中…')}
                            // Under kept rows a visible line would push the popup up a row per keystroke.
                            className={stale && !addError ? styles.srOnly : styles.loadingHint}
                            action={searchError || addError ? <button type='button' onMouseDown={(event) => event.preventDefault()} onClick={() => {
                                setAddError(false);
                                search.retry();
                                // The button disappears with the error; keep typing in the input.
                                inputRef.current?.focus();
                            }}>{addError ? '重新搜尋' : '重試'}</button> : undefined} />}
                    </div>,
                )}
                <input
                    ref={inputRef}
                    className={`${controls.input({ size: 'sm' })} ${styles.addInput}`}
                    aria-label="搜尋商品" autoFocus
                    placeholder='股票、期貨、指數或美股（如 台積電期、AAPL、蘋果）'
                    role='combobox'
                    aria-autocomplete='list'
                    aria-expanded={suggestions.length > 0}
                    aria-controls={suggestions.length > 0 ? listId : undefined}
                    aria-activedescendant={activeIndex >= 0 && suggestionIdentities[activeIndex]
                        ? optionId(listId, suggestionIdentities[activeIndex]!) : undefined}
                    disabled={loading || !activeListId}
                    value={input}
                    // Rows cleared by an outside press come back when the input is focused again.
                    onFocus={() => {
                        focusInPopup.current = false;
                        if (!reopenOnFocus.current) return;
                        reopenOnFocus.current = false;
                        if (input.trim()) search.retry();
                    }}
                    onCompositionStart={() => {
                        search.startComposition();
                        setAddError(false);
                    }}
                    onCompositionEnd={(e) => {
                        search.endComposition();
                        setInput(e.currentTarget.value);
                    }}
                    onChange={(e) => {
                        reopenOnFocus.current = false;
                        search.change(e.target.value);
                        setInput(e.target.value);
                        setAddError(false);
                    }}
                    onKeyDown={(e) => {
                        if (search.isComposing() || e.nativeEvent?.isComposing || e.keyCode === 229) return;
                        if (e.key === 'ArrowDown' && suggestions.length > 0) {
                            e.preventDefault();
                            setActiveIdentity(suggestionIdentities[(activeIndex + 1) % suggestions.length]!);
                        }
                        if (e.key === 'ArrowUp' && suggestions.length > 0) {
                            e.preventDefault();
                            setActiveIdentity(suggestionIdentities[activeIndex < 0 ? suggestions.length - 1 : (activeIndex - 1 + suggestions.length) % suggestions.length]!);
                        }
                        if (e.key === 'Enter') {
                            const item = suggestions[activeIndex];
                            void (item && isMember(item) ? pick(item) : submit());
                        }
                        if (e.key === 'Escape') closePopup();
                        // The popup is portaled to the end of the page; Tab reaches its details and retry first.
                        if (e.key === 'Tab' && !e.shiftKey && popupOpen) {
                            const next = suggestBoxRef.current?.querySelector<HTMLElement>('details:not([inert]) > summary, button:not([role=option])');
                            if (next) {
                                e.preventDefault();
                                next.focus();
                            }
                        }
                    }}
                />

                <Tool ref={addButtonRef} label="確認加入" glyph={Check} onClick={() => void submit()} aria-busy={busy} disabled={busy || loading || !activeListId} />
                <Tool label="關閉搜尋" glyph={X} onClick={toggleSearch} />
            </div>}
            {/* 只給螢幕閱讀器：剛加入的是哪一檔。一直掛著、平常是空的，內容變了才會唸；列裡不加字，不會唸兩次 */}
            <span role="status" className={styles.srOnly}>{markedAt >= 0 ? marked?.note : ''}</span>
            <div className={panel.panelBody}>
                <div ref={list} className={styles.list}
                    style={table ? { scrollPaddingLeft: `${(layout.symbol + layout.lead) / ROOT_PX}rem`, scrollPaddingTop: vars.controlHeight.sm } : undefined}
                    onScroll={e => {
                        tookOver(e.currentTarget);
                        if (table) e.currentTarget.toggleAttribute('data-scrolled', e.currentTarget.scrollLeft > 0);
                    }}
                    onPointerMove={markActive} onKeyDown={markActive} onFocus={markActive}>
                    {/* 整份和最寬的列一樣寬，左右捲動時狀態與重試才能固定在看得到的地方 */}
                    <div className={styles.track} style={overflow ? { ['--overflow' as string]: overflow, width: `calc(100% + ${overflow})` } : undefined}>
                        {holdings && <HoldingsStatus phase={holdings.phase} retained={holdings.retained} reconcile={holdings.reconcile} loading={loading} error={loadError} hasRows={!!items.length} retry={onRetryLoad} />}
                        {!readOnly && fetching && items.length === 0 && (
                            <AsyncStatus phase='loading' text='載入清單…' className={styles.loadingHint} />
                        )}
                        {!readOnly && !fetching && loadError && (
                            <AsyncStatus phase='error' text='自選清單讀取或同步失敗。'
                                action={<button className={controls.button()} type="button" disabled={loading} onClick={onRetryLoad}>重試</button>}
                                className={styles.loadingHint} />
                        )}
                        {/* 只影響這幾檔：清單照樣能編輯。重新讀取時保留畫面上的列 */}
                        {!readOnly && !fetching && !loadError && items.some(i => failedLookups.has(i.contract)) && (
                            <AsyncStatus phase='error' text='部分商品資料讀取失敗。'
                                action={<button className={controls.button()} type="button" disabled={loading} onClick={() => void (onReload ?? onRetryLoad)()}>重試</button>}
                                className={styles.loadingHint} />
                        )}
                        {!readOnly && !fetching && !loadError && items.length === 0 && (activeListId ? (
                            <AsyncStatus phase='empty' text='清單是空的，按「加入商品」搜尋'
                                className={styles.loadingHint} />
                        ) : (
                            // 沒有清單時下方輸入框是停用的，改給建立清單的入口
                            <AsyncStatus phase='empty' text='還沒有自選清單'
                                action={<button className={controls.button()} type="button" disabled={loading} onClick={() => setCreating(true)}>建立清單</button>}
                                className={styles.loadingHint} />
                        ))}

                        {rows.length > 0 && (table ? <table className={`${controls.table} ${styles.table}`} aria-label="自選清單">
                            <WatchHead table readOnly={readOnly} layout={layout} sort={prefs.sort} />
                            <tbody>{content}</tbody>
                        </table> : cards ? <>
                            {prefs.sort !== 'custom' && <button className={controls.button({ size: 'sm', tone: 'ghost' })}
                                onClick={() => writeWatchPrefs({ sort: 'custom' })}>回到自訂順序</button>}
                            <div className={styles.cards} style={{ gridTemplateColumns: `repeat(${layout.count}, minmax(0, 1fr))` }}>{content}</div>
                        </> : <div>
                            <WatchHead readOnly={readOnly} layout={layout} sort={prefs.sort} />
                            {content}
                        </div>)}
                        {(readOnly ? loading && !loadError : fetching) && items.length > 0 && (
                            <AsyncStatus phase='loading' text={readOnly ? '更新庫存…' : '載入其餘商品…'} className={styles.loadingHint} />
                        )}
                    </div>
                </div>
            </div>
        </div>
    </TooltipProvider>;
}
