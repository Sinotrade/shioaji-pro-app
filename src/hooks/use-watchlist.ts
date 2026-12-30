// Server watchlists are editable. The desktop holdings list is local only.
// First run migrates the old local list / creates a default one.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
    ensureContract,
    keepWarrantDetails,
    primeContract,
} from '../lib/contracts-cache';
import {
    addWatchlistContracts,
    createWatchlist,
    deleteWatchlist,
    fetchContractInfo,
    fetchContracts,
    fetchSnapshots,
    fetchWatchlists,
    removeWatchlistContracts,
    renameWatchlist,
    resolveContract as resolveContractV2,
    syncWatchlist,
    type ServerWatchlist,
    type ServerWatchlistContract,
} from '../lib/shioaji';
import { contractLinkKey, isUsKey, usIndexLinkKey, usLinkKey } from '../lib/contract-key';
import { canReplaceSnapshotTime } from '../lib/display-book';
import { createSnapshotRetry, type SnapshotRetry } from '../lib/snapshot-retry';
import { noteUsReference } from '../lib/us/us-quotes';
import { cachedUsInfo, loadUsInfo, resolveUsContract, toUsContractInfo } from '../lib/us/us-contracts';
import { cachedUsIndexInfo, loadUsIndexInfo, toUsIndexContractInfo } from '../lib/us/us-indices';
import { isWarrantContract } from '../lib/contract-market';
import { onContractEvent } from '../lib/stream';
import { notify } from '../lib/trade';
import { emitListRenamed, onWatchlistChanged, type WatchlistChangedDetail } from '../lib/watchlist-sync';
import { createLateBatch } from '../lib/late-batch';
import { expiredMembers, failedLookups, isExpiredMember, isWaitingMember, waitingMembers } from '../lib/watchlist-expired';
import { relocateView } from '../lib/watchlist-prefs';
import { sameMember, sameMembers, watchlistDoubt, watchlistErrorNotice, WatchlistWriteError } from '../lib/watchlist-confirm';
import { memberType, orWarrant, splitWarrant } from '../lib/watchlist-member-type';
import { isChildWindow } from '../lib/window-role';
import type { ContractInfo, SecurityType } from '../lib/types/contract';
import type { Snapshot } from '../lib/types/market';
import { fetchUsSnapshots, type UsSnapshot } from '../lib/us/us-history';
import { HOLDINGS_ID, type WatchlistHoldings } from '../lib/watchlist-holdings';
import { useHoldingsItems } from './use-holdings-items';
import { useUsMarketClock } from './use-us-market-clock';

export interface WatchItem {
    contract: ContractInfo;
    snapshot?: Snapshot;
    /** 美股快照（SDK 1.8.0b1）：沒有即時成交前的價格與漲跌 */
    usSnapshot?: UsSnapshot;
}

const US_SNAPSHOT_BATCH = 50;

/** 晚回來的舊請求（例如切換清單前送出的）不可蓋掉較新的快照 */
export function isNewerUsSnapshot(row: UsSnapshot, current: UsSnapshot | undefined): boolean {
    if (!current) return true;
    if (row.ts === null || current.ts === null) return row.ts !== null || current.ts === null;
    return row.ts >= current.ts;
}

const DEFAULT_LIST_NAME = '我的自選';
const DEFAULT_SYMBOLS: { code: string; type: SecurityType }[] = [
    { code: '2330', type: 'STK' },
    { code: '2317', type: 'STK' },
    { code: '2454', type: 'STK' },
    { code: '2603', type: 'STK' },
    { code: '0050', type: 'STK' },
    { code: 'TXFR1', type: 'FUT' },
];

const LEGACY_KEY = 'sj-pro-watchlist';
const ACTIVE_KEY = 'sj-pro-active-watchlist';

/** 第一次把美股加進自選時提示一次（舊版 SDK 讀含美股的清單會失敗） */
export const US_WATCHLIST_NOTICE_KEY = 'sj-pro-us-watchlist-notice:v1';

function noticeUsWatchlistOnce() {
    try {
        if (localStorage.getItem(US_WATCHLIST_NOTICE_KEY)) return;
        localStorage.setItem(US_WATCHLIST_NOTICE_KEY, '1');
    } catch {
        // 讀不到儲存空間：照樣提示，下次可能再提示一次
    }
    notify({
        kind: 'info',
        title: '自選清單已含美股',
        body: '含美股的自選清單：使用 SDK 1.7.x 的程式讀取時會失敗，請改用 1.8.0 以上版本',
    });
}

/** 自選成員（伺服器 wire 或 ContractInfo）共用的最小欄位 */
type MemberBase = { security_type: string | null; code: string; region?: string | null };

/** 成員的連動 key：美股 `US:CODE`、美股指數 `US:IND:CODE`，台股裸代碼（台股 `T` 與美股 `T` 不會撞名） */
export const memberLinkKey = (contract: MemberBase) =>
    contractLinkKey({
        code: contract.code,
        region: contract.region === 'US' ? 'US' : 'TW',
        security_type: contract.security_type === 'IND' ? 'IND' : null,
    });

const isUsMember = (contract: MemberBase) => contract.region === 'US';

// 伺服器上存的 target_code：和商品資料裡的可能不同，之後查不到商品資料時要照存的送回
const storedTargets = new WeakMap<ContractInfo, string | null>();
// 伺服器上存的類型：權證可能存成 STK，商品資料是 WRT。只用來原樣送回，下單與行情看 contract.security_type
const storedTypes = new WeakMap<ContractInfo, SecurityType>();

/** 記下伺服器目前替這些成員存的類型 */
function keepStoredTypes(contracts: readonly ContractInfo[], server: readonly ServerWatchlistContract[] | undefined) {
    const types = new Map(server?.map((member) => [membershipKey(member), member.security_type]));
    for (const contract of contracts) {
        const type = types.get(membershipKey(contract));
        if (type) storedTypes.set(contract, type);
    }
}

/** 寫回伺服器用：類型換回它存的那一種；相同就是原本的物件 */
function asStored(contract: ContractInfo): ContractInfo {
    const type = storedTypes.get(contract);
    return !type || type === contract.security_type ? contract : { ...contract, security_type: type };
}

/** ContractInfo → 伺服器清單的成員格式；美股帶 region（台股維持舊格式） */
function toWire(contract: ContractInfo): ServerWatchlistContract {
    const stored = storedTargets.get(contract);
    const target = stored === undefined ? contract.target_code : stored;
    return {
        security_type: asStored(contract).security_type,
        exchange: contract.exchange ?? '',
        code: contract.code,
        ...(contract.region === 'US' ? { region: 'US' as const } : {}),
        ...(target ? { target_code: target } : {}),
    };
}

async function resolveContract(
    code: string,
    type?: SecurityType | null,
): Promise<ContractInfo> {
    // 美股 `US:CODE` 一律走美股商品資訊，不打 region=TW 查詢
    if (isUsKey(code)) return ensureContract(code);
    // 權證只憑代碼查不到詳細資料：之前拿到過的留著
    if (type === 'WRT') return keepWarrantDetails(await resolveContractV2(code, type));
    if (type) return resolveContractV2(code, type);
    return ensureContract(code);
}

/**
 * 還原美股成員：名稱與前一日參考價取自美股商品資訊（今日快取優先），
 * 交易所以清單內存的實際交易所墊底；絕不以 region=TW 查詢。
 */
async function restoreUsMember(base: MemberBase & { exchange?: string | null }): Promise<ContractInfo> {
    // 美股指數（SDK 1.8.1）：伺服器自選原樣存 security_type IND，名稱與參考價走指數資訊
    if (base.security_type === 'IND') {
        const info = await loadUsIndexInfo(base.code).catch(() => cachedUsIndexInfo(base.code));
        return toUsIndexContractInfo(base.code, info, { exchange: base.exchange || 'NASDAQ' });
    }
    const info = await loadUsInfo(base.code).catch(() => cachedUsInfo(base.code));
    const contract = toUsContractInfo(base.code, info, { exchange: base.exchange ?? '' });
    if (!contract.exchange) throw new Error(`查不到美股 ${base.code} 的交易所`);
    return contract;
}

// 沿用的舊資料不寫進商品快取：快取可能已經換成較新的
const primeMember = (contract: ContractInfo) => {
    if (!expiredMembers.has(contract) && !failedLookups.has(contract)) primeContract(contract);
};

export function resolveWatchlistContract(
    base: ServerWatchlistContract,
    onWarrant?: () => void,
    warrantsLoaded = hasWarrants,
): Promise<ContractInfo> {
    if (isUsMember(base)) return restoreUsMember(base);
    // The watchlist already contains a Base contract. Fetch only the typed
    // details; preserve the generic lookup for legacy/missing types and WRT,
    // whose Info endpoint requires an underlying shard.
    const lookup = base.security_type
        ? orWarrant(base.code, base.security_type, (type) => {
            if (type !== 'WRT') return fetchContractInfo(base.code, type);
            onWarrant?.();
            return resolveContract(base.code, type);
        })
        : resolveContract(base.code, base.security_type);
    // A 404 never recovers on retry: keep the member as a removable row so
    // one expired or delisted contract cannot leave the list stuck in error.
    return lookup.catch((error: unknown) => {
        if ((error as { status?: unknown } | null)?.status !== 404) throw error;
        const gone = () => placeholder(base, '已到期或下市');
        if (!isWarrantContract({ security_type: base.security_type ?? undefined, code: base.code })) return gone();
        // 權證資料還沒有內容時，每一檔都是 404：不能當成下市
        return warrantsLoaded().then((loaded) => {
            if (!loaded) throw new Error('權證資料尚未載入');
            return gone();
        });
    });
}

let warrantCheck: Promise<boolean> | null = null;
/** 伺服器的權證資料有沒有內容；同時查的共用一次 */
function hasWarrants(): Promise<boolean> {
    return warrantCheck ??= fetchContracts('WRT', 1, 1).then(({ total }) => total > 0).finally(() => { warrantCheck = null; });
}

/** 載入一份清單時共用：到期的權證分散回來，也只確認一次 */
function warrantsCheckedOnce(): () => Promise<boolean> {
    let check: Promise<boolean> | undefined;
    return () => check ??= hasWarrants();
}

/** 查不到商品資料的成員：伺服器存的欄位原樣留著，整份清單存回時才不會弄丟或改掉它 */
function placeholder(base: ServerWatchlistContract, reason: string): ContractInfo {
    const contract = {
        ...base,
        target_code: base.target_code ?? null,
        name: reason,
        currency: isUsMember(base) ? 'USD' : 'TWD',
        reference: 0,
        limit_up: 0,
        limit_down: 0,
        day_trade: '',
        update_date: '',
        category: '',
        margin_trading_balance: 0,
        short_selling_balance: 0,
    } as ContractInfo;
    expiredMembers.add(contract);
    return contract;
}

/** 一檔查不到不能讓整份清單失敗：沿用先前查到的商品資料（known），沒有就留一列標出原因 */
async function resolveMember(base: ServerWatchlistContract, known?: ContractInfo, onWarrant?: () => void, warrantsLoaded?: () => Promise<boolean>): Promise<ContractInfo> {
    return noteStored(await lookupMember(base, known, onWarrant, warrantsLoaded), base);
}

function noteStored(contract: ContractInfo, base: ServerWatchlistContract): ContractInfo {
    storedTargets.set(contract, base.target_code ?? null);
    keepStoredTypes([contract], [base]);
    return contract;
}

/**
 * 載入一個成員，權證還在查時不用等：`early` 回來後，`shown()` 是目前能放進清單的列
 * （查到的、先前的商品資料、或只有代碼的替代列），`settled()` 是不是最後結果，`full` 是最後的結果。
 */
function loadMember(base: ServerWatchlistContract, known?: ContractInfo, warrantsLoaded?: () => Promise<boolean>) {
    let done: ContractInfo | undefined;
    const lookup = (onWarrant?: () => void) => resolveMember(base, known, onWarrant, warrantsLoaded).then((contract) => (done = contract));
    const { early, full } = isWarrantContract({ security_type: base.security_type ?? undefined, code: base.code })
        ? splitWarrant(lookup)
        : ((all) => ({ early: all, full: all }))(lookup());
    const shown = () => {
        if (done) return done;
        const contract = known ?? placeholder(base, base.code);
        if (!known) waitingMembers.add(contract);
        return noteStored(contract, base);
    };
    return { early, full, shown, settled: () => !!done };
}

/** 晚回來的成員：清單裡現在放的列，和查到的商品資料 */
type LateMember = { shown: ContractInfo; contract: ContractInfo };

/** 換上新查到的商品資料：參考價沒變才沿用畫面上的快照，否則漲跌會算錯 */
const refreshedItem = (contract: ContractInfo, shown?: WatchItem): WatchItem => ({
    contract,
    snapshot: shown && !isExpiredMember(contract) && shown.contract.reference === contract.reference ? shown.snapshot : undefined,
    usSnapshot: shown?.usSnapshot,
});

async function lookupMember(base: ServerWatchlistContract, known?: ContractInfo, onWarrant?: () => void, warrantsLoaded?: () => Promise<boolean>): Promise<ContractInfo> {
    try {
        const contract = await resolveWatchlistContract(base, onWarrant, warrantsLoaded);
        failedLookups.delete(contract);
        return contract;
    } catch (error) {
        // 沒有權限重試也不會好：和 404 一樣直接標在列上，不要求重試
        if ((error as { status?: unknown } | null)?.status === 403) return placeholder(base, '沒有查詢權限');
        const contract = known ?? placeholder(base, '資料讀取失敗');
        failedLookups.add(contract);
        return contract;
    }
}

/** 整份存回；存成功後伺服器上的 target_code 就是這次送出的。`server`：寫入前讀到的成員，類型照它存的送回 */
async function saveContracts(id: string, contracts: ContractInfo[], server: readonly ServerWatchlistContract[]) {
    // 整份覆寫只用來存順序或換代碼；移除最後一檔走成員 DELETE，不會用空的內容覆寫
    if (!contracts.length) throw new Error('沒有清單內容可存');
    keepStoredTypes(contracts, server);
    const saved = await syncWatchlist(id, contracts.map(asStored));
    keepStoredTypes(contracts, saved?.contracts);
    contracts.forEach((contract) => storedTargets.set(contract, contract.target_code ?? null));
}

const membershipKey = (contract: MemberBase) =>
    `${memberType(contract)}:${memberLinkKey(contract)}`;

/** 給合約就比型別＋連動 key（同代碼的股票與指數是兩檔）；只給連動 key 就比 key，呼叫端取第一檔 */
const matchesMember = (target: string | MemberBase) => typeof target === 'string'
    ? (contract: MemberBase) => memberLinkKey(contract) === target
    : (contract: MemberBase) => membershipKey(contract) === membershipKey(target);

/**
 * 這次開啟後加入或移除過的成員（key：membershipKey，同代碼的股票與指數分開記；值 null＝已移除）。
 * 舊清單的成員可能沒有型別，只能比連動 key；指數一定有型別，指數的異動不算到沒有型別的成員上。
 */
type MembershipChanges = ReadonlyMap<string, MemberBase | null>;
const hasMembershipChange = (changes: MembershipChanges, contract: MemberBase) =>
    changes.has(membershipKey(contract)) || (!contract.security_type &&
        [...changes.keys()].some((key) => !key.startsWith('IND:') && key.slice(key.indexOf(':') + 1) === memberLinkKey(contract)));

/**
 * True when the server list's members differ from what the panel is about
 * to save. This session's own confirmed adds/removes are overlaid first, so
 * a read from a slightly older server snapshot is not mistaken for a change.
 */
export function serverMembershipChanged(
    server: { contracts: readonly MemberBase[] },
    toSave: readonly MemberBase[],
    committed?: MembershipChanges,
): boolean {
    const members = new Set(server.contracts
        .filter((contract) => !committed || !hasMembershipChange(committed, contract))
        .map(membershipKey));
    for (const contract of committed?.values() ?? []) {
        if (contract) members.add(membershipKey(contract));
    }
    const saving = new Set(toSave.map(membershipKey));
    return members.size !== saving.size || [...saving].some((key) => !members.has(key));
}

/** 整份覆寫前的讀取：第一次讀不到、或還看得到已移除的商品，隔一下再讀一次 */
const WRITE_READ_GAP_MS = 500;

// 存不進偏好（例：容量滿）只影響下次開啟；切換本身要做完，不能留下前一份清單的列
function saveActiveList(id: string) {
    try {
        if (id) localStorage.setItem(ACTIVE_KEY, id);
        else localStorage.removeItem(ACTIVE_KEY);
    } catch { /* session only */ }
}

/** 伺服器出錯時清單列表也可能回 200 加空陣列：原本有清單時不採用 */
const EMPTY_LISTS = '伺服器沒有回任何清單，無法確認是否真的沒有清單';
/** 沒看過任何清單：再讀一次也是空的才算沒有；這台電腦存過使用中的清單：要多讀幾次 */
const EMPTY_READS = 2;
const EMPTY_READS_AFTER_LISTS = 5;
/** 使用者按重試：隔幾秒的兩次讀取都是空的就採用 */
const EMPTY_RETRY_GAP_MS = 3000;

function savedListId() {
    try {
        const id = localStorage.getItem(ACTIVE_KEY);
        return id === HOLDINGS_ID ? null : id;
    } catch { return null; }
}

export function useWatchlist(holdings?: WatchlistHoldings) {
    const [items, setItems] = useState<WatchItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [structureBusy, setStructureBusy] = useState(false);
    const structureBusyRef = useRef(false);
    const [loadError, setLoadError] = useState(false);
    const [retryKey, setRetryKey] = useState(0);
    const [serverLists, setServerLists] = useState<ServerWatchlist[]>([]);
    const supportsHoldings = !!holdings;
    const [activeListId, setActiveListId] = useState(() => {
        try { return supportsHoldings && localStorage.getItem(ACTIVE_KEY) === HOLDINGS_ID ? HOLDINGS_ID : ''; }
        catch { return ''; }
    });
    const inventory = activeListId === HOLDINGS_ID ? holdings : undefined;
    const initStarted = useRef(false);
    const booting = useRef(false);
    const loadSeq = useRef(0);
    const canReplaceList = useRef(false);
    const activeIdRef = useRef('');
    const serverListsRef = useRef<ServerWatchlist[]>([]);
    const refreshRequest = useRef(0);
    const refreshApplied = useRef(0);
    const pendingServerContracts = useRef(new Map<string, ServerWatchlist['contracts']>());
    const pendingRenames = useRef(new Map<string, ServerWatchlist>());
    const pendingCreates = useRef(new Map<string, ServerWatchlist>());
    const pendingDeletions = useRef(new Set<string>());
    // 連續讀到空的、已當成沒有清單（本機存的設定都留著）
    const emptyAccepted = useRef(false);
    // 使用者按了重試：連續讀到空的就相信伺服器
    const askedRetry = useRef(false);
    // 改名時新清單已送出建立、但沒能確認：同一份清單再用同一個名稱改名就接著做完
    const unfinishedRename = useRef<{ id: string; name: string } | null>(null);
    const committedMembership = useRef(new Map<string, Map<string, ContractInfo | null>>());
    // 送出加入、但沒有確認加入的成員（`清單 id:membershipKey`）。
    // 再搬一次時要重送確認，不能只看 GET
    const unconfirmedAdds = useRef(new Set<string>());
    // `${listId}:${key}` of removals queued or in flight: a double click on X sends one DELETE.
    const removing = useRef(new Set<string>());
    const committedOrder = useRef(new Map<string, readonly MemberBase[]>());
    const desiredContracts = useRef(new Map<string, ContractInfo[]>());
    const mutationTails = useRef(new Map<string, Promise<void>>());
    const pendingMutations = useRef(new Map<string, number>());
    const failedSaves = useRef(new Set<string>());
    const deferredContractEvents = useRef(new Set<string>());
    const replayContractEvent = useRef<(id: string) => void>(() => undefined);
    // 重新讀取 (#340): local edits in progress hold an external re-read until
    // they finish, so an Agent change never yanks a row out mid-drag.
    const [reloading, setReloading] = useState(false);
    const editingHolds = useRef(0);
    const deferredReload = useRef<WatchlistChangedDetail | null>(null);
    const flushDeferredReload = useRef<() => void>(() => undefined);
    // A panel save found the server list changed elsewhere: the re-read
    // runs as soon as the queue drains, even while 調整順序 holds re-reads.
    // 'told'：已說過排隊中的順序沒有存進去，同一次重新讀取前不重複說
    const conflictReload = useRef<boolean | 'told'>(false);
    activeIdRef.current = activeListId;
    const retryLoad = useCallback((options?: { auto?: boolean }) => {
        askedRetry.current = !options?.auto;
        initStarted.current = false;
        canReplaceList.current = false;
        // 沒存成的順序不留：重試又失敗時，商品檔異動不會把它當成已存的重新載入
        failedSaves.current.forEach((id) => desiredContracts.current.delete(id));
        failedSaves.current.clear();
        setLoadError(false);
        setLoading(true);
        setRetryKey((key) => key + 1);
    }, []);

    const attachUsSnapshots = useCallback((all: ContractInfo[]) => {
        // 美股快照另外批次抓（載入／加入時一次，之後只在美東時段界線再抓，不輪詢）；
        // 舊 SDK 或非正式環境拿不到就維持「參考價」顯示
        const us = all.filter((contract) => isUsMember(contract) && !isExpiredMember(contract));
        for (let i = 0; i < us.length; i += US_SNAPSHOT_BATCH) {
            const batch = us.slice(i, i + US_SNAPSHOT_BATCH);
            fetchUsSnapshots(batch)
                .then((rows) => {
                    const byKey = new Map<string, UsSnapshot>();
                    batch.forEach((c, n) => { const row = rows[n]; if (row && row.close > 0) byKey.set(contractLinkKey(c), row); });
                    if (byKey.size === 0) return;
                    setItems((prev) => prev.map((i) => {
                        const row = isUsMember(i.contract) ? byKey.get(contractLinkKey(i.contract)) : undefined;
                        if (row?.tradeDate) noteUsReference(row.securityType === 'IND' ? usIndexLinkKey(row.code) : usLinkKey(row.code), row.tradeDate, row.reference);
                        return row && isNewerUsSnapshot(row, i.usSnapshot) ? { ...i, usSnapshot: row } : i;
                    }));
                })
                .catch(() => undefined);
        }
    }, []);

    // 伺服器沒有回的列（例如流量用完，#650）：合成一批再查，見 snapshot-retry
    const snapshotRetry = useRef<SnapshotRetry>(null!);
    snapshotRetry.current ??= createSnapshotRetry(
        (contract) => itemsRef.current.some((i) => i.contract === contract && !i.snapshot),
        (contracts) => attachRef.current(contracts),
    );
    useEffect(() => { snapshotRetry.current.start(); return () => snapshotRetry.current.stop(); }, []);
    const attachRef = useRef<(all: ContractInfo[]) => void>(() => undefined);
    const attachSnapshots = useCallback((all: ContractInfo[]) => {
        attachUsSnapshots(all);
        const contracts = all.filter((contract) => !isUsMember(contract) && !expiredMembers.has(contract));
        if (contracts.length === 0) return;
        fetchSnapshots(contracts)
            .then((snaps) => {
                snapshotRetry.current.answered(contracts, snaps);
                const byCode = new Map(snaps.map((s) => [s.code, s]));
                setItems((prev) =>
                    prev.map((i) => {
                        if (isUsMember(i.contract) || isExpiredMember(i.contract)) return i;
                        const snap =
                            byCode.get(i.contract.code) ??
                            (i.contract.target_code
                                ? byCode.get(i.contract.target_code)
                                : undefined);
                        // 晚回來的舊快照不蓋掉新的（同美股）
                        return snap && canReplaceSnapshotTime({ date: snap.datetime }, i.snapshot?.datetime ?? '') ? { ...i, snapshot: snap } : i;
                    }),
                );
            })
            .catch(() => undefined);
    }, [attachUsSnapshots]);

    attachRef.current = attachSnapshots;
    const members = useHoldingsItems(inventory?.keys, items, setItems, attachSnapshots);
    const unread = inventory?.unread ?? 0;
    const readHoldings = useRef(inventory?.read);
    readHoldings.current = inventory?.read;
    const lastRead = useRef(0);
    useEffect(() => {
        // 同一次漏收只查一次：讀取中離開再回來，不取代還沒回來的查詢
        if (!unread || (unread > 0 && unread === lastRead.current)) return;
        lastRead.current = unread;
        readHoldings.current?.();
    }, [unread]);
    const refreshHeld = useRef(() => Promise.resolve());
    refreshHeld.current = () => members.refresh(contract => resolveWatchlistContract(toWire(contract)));

    // 美東時段界線（04:00、09:30、16:00、20:00 ET）一過就重抓美股快照：沒有即時成交的
    // 商品也會換到正確的狀態（盤前價、盤後價、收盤後轉灰、04:00 換日清掉）
    const usClock = useUsMarketClock();
    const itemsRef = useRef(items);
    itemsRef.current = items;
    const lastUsClock = useRef(usClock);
    useEffect(() => {
        if (lastUsClock.current === usClock) return;
        lastUsClock.current = usClock;
        attachUsSnapshots(itemsRef.current.map((i) => i.contract));
        // 伺服器剛過界線可能還沒換：30 秒後再抓一次（晚回來的舊快照由 isNewerUsSnapshot 擋掉）
        const again = setTimeout(() => attachUsSnapshots(itemsRef.current.map((i) => i.contract)), 30_000);
        return () => clearTimeout(again);
    }, [usClock, attachUsSnapshots]);

    const keepCommittedOrder = useCallback((id: string, list: ServerWatchlist) => {
        const anchor = committedOrder.current.get(id);
        if (!anchor) return list;
        const key = membershipKey;
        const byKey = new Map(list.contracts.map((contract) => [key(contract), contract]));
        const anchored = anchor.flatMap((contract) => {
            const base = byKey.get(key(contract));
            if (!base) return [];
            byKey.delete(key(contract));
            return [base];
        });
        return { ...list, contracts: [...anchored, ...byKey.values()] };
    }, []);

    const reconcileFailedMembership = useCallback((id: string, list: ServerWatchlist) => {
        const changes = committedMembership.current.get(id);
        if (!changes?.size) return keepCommittedOrder(id, list);
        // 伺服器清單裡已有的留在原位，只補上還沒出現的
        const kept = list.contracts.filter((contract) => changes.get(membershipKey(contract)) || !hasMembershipChange(changes, contract));
        const present = new Set(kept.map(membershipKey));
        const added = [...changes].flatMap(([key, contract]) => contract && !present.has(key) ? [toWire(contract)] : []);
        return keepCommittedOrder(id, { ...list, contracts: [...kept, ...added] });
    }, [keepCommittedOrder]);

    /**
     * 整份覆寫或改名前讀伺服器：讀不到、或只回空陣列就丟錯，不可以寫。
     * `readded`：這次移除過的商品又在清單裡（別處加回來，或讀到舊資料），本機的移除記錄不能再套用。
     */
    const readForWrite = useCallback(async (id: string) => {
        let read: { raw: ServerWatchlist | undefined; readded: boolean } | null = null;
        for (let attempt = 1; ; attempt++) {
            const lists = await fetchWatchlists().catch(() => []);
            if (lists.length) {
                const raw = lists.find((list) => list.id === id);
                const removed = new Map([...(committedMembership.current.get(id) ?? [])].filter(([, contract]) => !contract));
                read = { raw, readded: !!raw?.contracts.some((contract) => hasMembershipChange(removed, contract)) };
                if (!read.readded) return read;
            }
            if (attempt === 2) break;
            await new Promise((resolve) => setTimeout(resolve, WRITE_READ_GAP_MS));
        }
        if (!read) throw new Error('讀不到伺服器上的清單');
        return read;
    }, []);

    const refreshLists = useCallback(async (): Promise<ServerWatchlist[]> => {
        const request = ++refreshRequest.current;
        const answer = await fetchWatchlists();
        const saved = savedListId();
        if (!answer.length && (serverListsRef.current.length > 0 || (saved && !pendingDeletions.current.has(saved) && !emptyAccepted.current))) {
            throw new Error(EMPTY_LISTS);
        }
        let lists = answer.filter(l => l.id !== HOLDINGS_ID);
        if (lists.length) emptyAccepted.current = false;
        // An older response may still apply while a newer GET is pending;
        // this keeps the just-saved list available for its deferred reload.
        // Once a newer response has applied, an older one cannot replace it.
        if (request < refreshApplied.current) return serverListsRef.current;
        // A list this session created stays listed until a GET shows it.
        for (const [id, created] of pendingCreates.current) {
            if (lists.some((list) => list.id === id)) pendingCreates.current.delete(id);
            else lists = [...lists, created];
        }
        for (const [oldId, renamed] of pendingRenames.current) {
            if (lists.some((list) => list.id === renamed.id) &&
                !lists.some((list) => list.id === oldId)) {
                pendingRenames.current.delete(oldId);
            } else {
                lists = [...lists.filter((list) => list.id !== oldId && list.id !== renamed.id), renamed];
            }
        }
        for (const id of pendingDeletions.current) {
            if (!lists.some((list) => list.id === id)) pendingDeletions.current.delete(id);
            else lists = lists.filter((list) => list.id !== id);
        }
        lists = lists.map((list) => {
            // A single successful GET is not a consistency barrier: a later
            // read can still come from an older server snapshot. Keep this
            // session's confirmed membership edits until they are superseded.
            const reconciled = reconcileFailedMembership(list.id, list);
            const expected = pendingServerContracts.current.get(list.id);
            if (!expected) return reconciled;
            if (expected.length === reconciled.contracts.length && expected.every((contract, index) =>
                reconciled.contracts[index] !== undefined &&
                membershipKey(contract) === membershipKey(reconciled.contracts[index]!))) {
                pendingServerContracts.current.delete(list.id);
                return reconciled;
            }
            return { ...reconciled, contracts: expected };
        });
        refreshApplied.current = request;
        serverListsRef.current = lists;
        setServerLists(lists);
        return lists;
    }, [reconcileFailedMembership]);

    // 清單 id 由使用者與清單名稱算出：刪掉再建同名、改名再改回來，都會拿到同一個 id。
    // 這個 id 換成另一份清單（或已刪除）時，之前記的都不算數。
    const forgetList = useCallback((id: string) => {
        for (const map of [desiredContracts, pendingServerContracts, committedMembership, committedOrder, pendingRenames, pendingCreates]) {
            map.current.delete(id);
        }
        for (const set of [pendingDeletions, failedSaves, deferredContractEvents]) set.current.delete(id);
        for (const key of [...unconfirmedAdds.current]) if (key.startsWith(`${id}:`)) unconfirmedAdds.current.delete(key);
    }, []);

    /** 伺服器沒有確認這次寫入：佇列清空後重新讀取，不留著猜的內容。須在佇列裡的工作結束前呼叫。 */
    const rereadIfDoubtful = useCallback((error: unknown) => {
        if (!watchlistDoubt(error)) return;
        conflictReload.current = true;
        deferredReload.current = { ...deferredReload.current };
    }, []);
    const rereadOnDoubt = useCallback(async <T,>(write: () => Promise<T>): Promise<T> => {
        try {
            return await write();
        } catch (error) {
            rereadIfDoubtful(error);
            throw error;
        }
    }, [rereadIfDoubtful]);

    const applyLocalLists = useCallback((lists: ServerWatchlist[]) => {
        // A server mutation has committed. Invalidate older GET responses so
        // a failed or slow follow-up read cannot restore the old snapshot.
        refreshApplied.current = ++refreshRequest.current;
        serverListsRef.current = lists;
        setServerLists(lists);
    }, []);

    const patchLocalContracts = useCallback((id: string, contracts: ContractInfo[]) => {
        pendingServerContracts.current.set(id, contracts.map(toWire));
        applyLocalLists(serverListsRef.current.map((list) => list.id === id
            ? { ...list, contracts: pendingServerContracts.current.get(id)! }
            : list));
    }, [applyLocalLists]);

    const enqueueMutation = useCallback((id: string, task: () => Promise<void>) => {
        pendingMutations.current.set(id, (pendingMutations.current.get(id) ?? 0) + 1);
        const write = (mutationTails.current.get(id) ?? Promise.resolve()).then(task);
        mutationTails.current.set(id, write.then(() => undefined, () => undefined));
        void write.then(
            () => finish(),
            () => finish(),
        );
        function finish() {
            const remaining = (pendingMutations.current.get(id) ?? 1) - 1;
            if (remaining > 0) pendingMutations.current.set(id, remaining);
            else {
                pendingMutations.current.delete(id);
                if (!failedSaves.current.has(id) && deferredContractEvents.current.delete(id)) {
                    replayContractEvent.current(id);
                }
                if (pendingMutations.current.size === 0) flushDeferredReload.current();
            }
        }
        return write;
    }, []);

    // push the current items to the server (PUT replaces all contracts)
    const persistItems = useCallback(
        (id: string) => {
            if (!id || !canReplaceList.current) return;
            // Every list mutation shares this list's queue. Read the latest
            // desired order when the PUT starts so a preceding add/remove is
            // included even if the user moved another row while it was pending.
            const write = enqueueMutation(id, async () => {
                if (conflictReload.current) {
                    if (conflictReload.current !== 'told') notify({ kind: 'info', title: '順序沒有存進去，請再排一次', body: '正在重新讀取伺服器上的最新清單' });
                    conflictReload.current = 'told';
                    return;
                }
                const contractsToSave = desiredContracts.current.get(id);
                if (!contractsToSave) {
                    // 沒有本機內容可存：寫入空陣列會清空整份清單，改為重新載入
                    deferredContractEvents.current.add(id);
                    return;
                }
                // The PUT replaces the whole list and the API has no version
                // check. Read the server first: if its membership differs from
                // this panel's snapshot (an Agent, the CLI or another device
                // added or removed symbols), saving would silently undo that.
                // Without a proven read nothing is written: the save fails and
                // the panel shows its error with 重試.
                const read = await readForWrite(id).catch((error: unknown) => {
                    failedSaves.current.add(id);
                    throw error;
                });
                if (!read.raw || read.readded || serverMembershipChanged(read.raw, contractsToSave, committedMembership.current.get(id))) {
                    conflictReload.current = true;
                    deferredReload.current = { ...deferredReload.current };
                    notify({
                        kind: 'info',
                        title: '自選清單已在其他地方變更',
                        body: '已取消這次調整，並重新讀取伺服器上的最新清單',
                    });
                    return;
                }
                try {
                    await saveContracts(id, contractsToSave, read.raw.contracts);
                } catch (error) {
                    failedSaves.current.add(id);
                    throw error;
                }
                // 整份清單已存成功：之前失敗的存檔不再需要復原
                failedSaves.current.delete(id);
                committedOrder.current.set(id, contractsToSave);
                patchLocalContracts(id, contractsToSave);
                // The PUT committed. A failed follow-up GET must not make us
                // roll the visible order back to the previous list snapshot.
                await refreshLists().catch(() => undefined);
            });
            void write
                .catch((error: unknown) => {
                    // 存檔期間切走再切回也要看得到重試，不比對載入序號
                    if (activeIdRef.current === id) {
                        canReplaceList.current = false;
                        setLoadError(true);
                    }
                    // A later POST/DELETE does not save a failed PUT's order.
                    // Queue the authoritative read after this list's pending
                    // writes. New writes will then use its corrected order.
                    deferredContractEvents.current.add(id);
                    void enqueueMutation(id, async () => {
                        if (!failedSaves.current.has(id)) return;
                        // The optimistic reorder was rejected; a later POST
                        // may have committed only membership. Read the raw
                        // server order for recovery, without our commit overlay.
                        pendingServerContracts.current.delete(id);
                        const lists = await fetchWatchlists();
                        const raw = lists.find((candidate) => candidate.id === id);
                        if (!raw) throw new Error('自選清單已不存在');
                        const list = reconcileFailedMembership(id, raw);
                        const previous = new Map(
                            (desiredContracts.current.get(id) ?? []).map((contract) => [
                                membershipKey(contract),
                                contract,
                            ]),
                        );
                        // 還在查的權證先放替代列：這裡做完會重新載入清單
                        const authoritative = await Promise.all(list.contracts.map((base) => {
                            const contract = previous.get(membershipKey(base));
                            if (contract) return contract;
                            const member = loadMember(base);
                            return member.early.then(member.shown);
                        }));
                        desiredContracts.current.set(id, authoritative);
                        pendingServerContracts.current.set(id, list.contracts);
                        // Merge this list's raw recovery result into the
                        // current snapshot; a newer update to another list
                        // must not invalidate or replace this read.
                        const current = serverListsRef.current;
                        applyLocalLists(current.some((candidate) => candidate.id === id)
                            ? current.map((candidate) => candidate.id === id ? list : candidate)
                            : [...current, list]);
                        failedSaves.current.delete(id);
                    }).catch(() => undefined);
                    notify(watchlistErrorNotice(error, '自選清單同步'));
                });
        },
        [enqueueMutation, patchLocalContracts, applyLocalLists, reconcileFailedMembership, refreshLists, readForWrite],
    );

    const lateBatch = useRef<ReturnType<typeof createLateBatch<LateMember>>>(undefined);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; lateBatch.current?.cancel(); };
    }, []);
    /** 晚回來的權證一批補進清單。已切換清單、重新載入或移除那一檔時，結果不用 */
    const showLate = useCallback((seq: number, batch: LateMember[]) => {
        if (loadSeq.current !== seq) return;
        const found = new Map(batch.map(({ shown, contract }) => [shown, contract]));
        // 等待期間清單改名會換 id：用列本身找
        const [id, held] = [...desiredContracts.current].find(([, contracts]) => contracts.some((c) => found.has(c))) ?? [];
        if (!id || !held) return;
        const late = new Map(held.flatMap((c) => found.has(c) ? [[c, found.get(c)!] as const] : []));
        desiredContracts.current.set(id, held.map((c) => late.get(c) ?? c));
        late.forEach(primeMember);
        setItems((prev) => prev.map((item) => {
            const contract = late.get(item.contract);
            return contract ? refreshedItem(contract, item) : item;
        }));
        attachSnapshots([...late.values()]);
    }, [attachSnapshots]);

    const loadList = useCallback(
        async (list: ServerWatchlist, preserveVisible = false, retried = false): Promise<void> => {
            const seq = ++loadSeq.current;
            lateBatch.current?.cancel();
            canReplaceList.current = false;
            setLoading(true);
            setLoadError(false);
            const known = new Map([
                ...(desiredContracts.current.get(list.id) ?? []),
                ...(preserveVisible ? itemsRef.current.map((item) => item.contract) : []),
            ].filter((contract) => !isExpiredMember(contract)).map((contract) => [membershipKey(contract), contract]));
            if (!preserveVisible) setItems([]);
            try {
                const warrantsLoaded = warrantsCheckedOnce();
                const loads = list.contracts.map((base) => loadMember(base, known.get(membershipKey(base)), warrantsLoaded));
                // The linked panels only need one symbol to stop showing
                // "等待商品…". Let the first available one render immediately;
                // the full list can keep loading without holding the workspace.
                // Editing stays locked until every contract has been checked.
                let finished = false;
                if (!preserveVisible) {
                    // A placeholder must not be the row the panels open on.
                    void Promise.any(loads.map(({ full }) => full.then((c) => (isExpiredMember(c) ? Promise.reject(c) : c)))).then((first) => {
                        if (loadSeq.current !== seq || finished) return;
                        primeMember(first);
                        setItems([{ contract: first }]);
                    }).catch(() => undefined);
                }
                // 權證還在查的不等：先放先前的資料或只有代碼的列，查到再換上
                await Promise.all(loads.map(({ early }) => early));
                finished = true;
                const contracts = loads.map(({ shown }) => shown());
                const late = loads.flatMap(({ full, settled }, i) => settled() ? [] : [{ full, shown: contracts[i]! }]);
                if (loadSeq.current !== seq) return;
                const migrated = contracts.some(
                    (contract, index) =>
                        contract.code !== list.contracts[index]?.code,
                );
                contracts.forEach(primeMember);
                setItems((prev) => {
                    // A re-read keeps the prices on screen until the new snapshots
                    // arrive; a changed reference makes the old TW snapshot wrong.
                    const old = new Map(prev.map((item) => [membershipKey(item.contract), item]));
                    return contracts.map((contract) => refreshedItem(contract, old.get(membershipKey(contract))));
                });
                attachSnapshots(contracts);
                if (!migrated) desiredContracts.current.set(list.id, contracts);
                if (migrated) {
                    // PUT 會換掉整份清單：和其他異動排同一個佇列，寫入前重讀。成員和這次載入的不同
                    // （例：剛從別的清單搬進來）就不寫，用新的內容重新載入一次；還是不同就當載入失敗。
                    // 寫入成功前不留本機內容，切走再切回來時才不會拿還沒存的代碼編輯。
                    desiredContracts.current.delete(list.id);
                    let latest = null as ServerWatchlist | null;
                    await enqueueMutation(list.id, async () => {
                        const { raw, readded } = await readForWrite(list.id);
                        if (!raw) throw new Error('找不到清單');
                        // 移除過的商品又出現：照伺服器的內容，不再藏著（下面會因為成員不同而重新載入）
                        if (readded) {
                            const changes = committedMembership.current.get(list.id);
                            changes?.forEach((contract, key) => { if (!contract) changes.delete(key); });
                        }
                        const now = reconcileFailedMembership(list.id, raw);
                        const loaded = new Set(list.contracts.map(membershipKey));
                        const members = new Set(now.contracts.map(membershipKey));
                        if (members.size !== loaded.size || [...members].some((key) => !loaded.has(key))) {
                            latest = now;
                            return;
                        }
                        await saveContracts(list.id, contracts, raw.contracts);
                        desiredContracts.current.set(list.id, contracts);
                        await refreshLists();
                    });
                    if (latest) {
                        if (loadSeq.current !== seq) return;
                        if (retried) throw new Error('清單內容持續變動');
                        return await loadList(latest, true, true);
                    }
                }
                if (loadSeq.current === seq) {
                    canReplaceList.current = true;
                    if (!late.length || !mounted.current) return;
                    const batch = lateBatch.current = createLateBatch<LateMember>(late.length, (members) => showLate(seq, members));
                    late.forEach(({ full, shown }) => void full.then((contract) => batch.push({ shown, contract })));
                }
            } catch {
                if (loadSeq.current === seq) setLoadError(true);
            } finally {
                if (loadSeq.current === seq) setLoading(false);
            }
        },
        [attachSnapshots, refreshLists, enqueueMutation, reconcileFailedMembership, readForWrite, showLate],
    );

    const setActiveList = useCallback(
        (listId: string, listsOverride?: ServerWatchlist[]) => {
            if (structureBusyRef.current) return;
            const leaveForEmpty = !listId && activeIdRef.current === HOLDINGS_ID && !serverLists.length;
            if (listId === HOLDINGS_ID || leaveForEmpty) {
                if (!supportsHoldings || activeIdRef.current === listId) return;
                ++loadSeq.current;
                canReplaceList.current = false;
                activeIdRef.current = listId;
                setActiveListId(listId);
                saveActiveList(leaveForEmpty ? '' : listId);
                setItems([]);
                // 伺服器清單還沒讀到過：離開庫存時照實顯示讀取中或失敗，不當成沒有清單
                const unread = leaveForEmpty && refreshApplied.current === 0;
                setLoading(unread && booting.current);
                setLoadError(unread && !booting.current);
                return;
            }
            const list = (listsOverride ?? serverLists).find(
                (l) => l.id === listId,
            );
            if (!list) return;
            setActiveListId(listId);
            activeIdRef.current = listId;
            saveActiveList(listId);
            if (pendingMutations.current.has(listId) || failedSaves.current.has(listId)) {
                ++loadSeq.current;
                // The picker still holds the pre-save server snapshot. Show
                // the desired order and reload from the server after the last
                // queued mutation settles instead of undoing the local move.
                const desired = desiredContracts.current.get(listId);
                canReplaceList.current = !!desired && !failedSaves.current.has(listId);
                setItems(desired?.map((contract) => ({ contract })) ?? []);
                // 儲存失敗又沒有本機內容：寫入回來也不會重新載入，留著錯誤讓使用者重試
                setLoading(!desired && !failedSaves.current.has(listId));
                setLoadError(failedSaves.current.has(listId));
                if (desired) attachSnapshots(desired);
                deferredContractEvents.current.add(listId);
                return;
            }
            void loadList(list);
        },
        [serverLists, loadList, attachSnapshots, supportsHoldings],
    );

    replayContractEvent.current = (id) => {
        if (activeIdRef.current !== id) return;
        // 存檔失敗、還沒讀回伺服器順序：重新載入會把沒存成的順序當成已存，留著錯誤等重試
        if (pendingMutations.current.has(id) || failedSaves.current.has(id)) {
            deferredContractEvents.current.add(id);
            return;
        }
        const list = serverListsRef.current.find((candidate) => candidate.id === id);
        if (list) {
            const desired = desiredContracts.current.get(id);
            const contracts = desired?.map(toWire) ?? list.contracts;
            void loadList({ ...list, contracts }, true);
        } else if (id) {
            // 等待重新載入的清單已經不在伺服器上：結束載入，讓使用者重試
            ++loadSeq.current;
            canReplaceList.current = false;
            setLoading(false);
            setLoadError(true);
        }
    };

    const addSymbol = useCallback(
        async (
            code: string,
            type?: SecurityType,
            resolved?: ContractInfo,
        ) => {
            if (activeIdRef.current === HOLDINGS_ID || activeListId === HOLDINGS_ID) throw new Error('庫存由持倉自動更新，請切換到其他清單');
            if (loading) throw new Error('自選清單載入中，請稍後再試');
            if (structureBusyRef.current) throw new Error('自選清單更新中，請稍後再試');
            const id = activeIdRef.current;
            if (!id) throw new Error('自選清單尚未就緒');
            let contract = resolved ?? (await resolveContract(code, type));
            // 美股：搜尋建議的合約可能還沒有參考價，加入前補齊商品資訊；
            // 送出的 exchange 必須是實際交易所（NASDAQ／NYSE／BATS／TXSE）
            // 美股指數沒有 us_reference（參考價在 reference），不可改查個股（COMP 會變成 NYSE 個股）
            if (isUsMember(contract) && contract.security_type !== 'IND' && (!contract.us_reference || !contract.exchange)) {
                const usContract = contract;
                contract = await resolveUsContract(usContract.code).catch(() => usContract);
            }
            if (isUsMember(contract) && !contract.exchange) {
                throw new Error(`查不到美股 ${contract.code} 的交易所，無法加入自選`);
            }
            const key = memberLinkKey(contract);
            // 組合商品（合成合約）不能進自選 — server 端自選清單只收
            // 一般合約 code，同步會 400；組合請用「組合商品」面板
            if (contract.combo) {
                throw new Error(
                    '組合商品暫不支援加入自選，請使用「組合商品」面板',
                );
            }
            primeContract(contract);
            if (items.some((i) => memberLinkKey(i.contract) === key)) {
                return contract;
            }
            // Resolution can outlive a rename that replaced this list ID.
            // Do not queue a POST against the retired list.
            if (structureBusyRef.current || activeIdRef.current !== id) {
                throw new Error('自選清單已切換，請重新新增商品');
            }
            await enqueueMutation(id, async () => {
                const desired = desiredContracts.current.get(id);
                // A partly loaded list has no local copy; this session's confirmed adds still catch a double add.
                if (desired?.some((item) => memberLinkKey(item) === key) ||
                    [...(committedMembership.current.get(id)?.values() ?? [])].some((item) => item && memberLinkKey(item) === key)) return;
                const changes = committedMembership.current.get(id) ?? new Map();
                // 送出後回應可能遺失但已加入：先清掉舊的移除記錄，否則之後改名會漏掉它（同 transferSymbols）
                if (changes.get(membershipKey(contract)) === null) changes.delete(membershipKey(contract));
                // 沒收到回應前都算結果不明：讀不到伺服器內容時，整份存檔不能把它蓋掉（同 transferSymbols）
                const pendingKey = `${id}:${membershipKey(contract)}`;
                unconfirmedAdds.current.add(pendingKey);
                const saved = await rereadOnDoubt(() => addWatchlistContracts(id, [contract]));
                unconfirmedAdds.current.delete(pendingKey);
                if (saved?.contracts && !saved.contracts.some((member) => sameMember(member, contract))) {
                    const error = new WatchlistWriteError('unconfirmed', '伺服器沒有加入這檔商品');
                    rereadIfDoubtful(error);
                    throw error;
                }
                keepStoredTypes([contract], saved?.contracts);
                if (isUsMember(contract)) noticeUsWatchlistOnce();
                // 寫入回應是目前的清單：之前的移除記錄若已不成立就清掉（同 transferSymbols）
                saved?.contracts?.forEach((member) => {
                    if (changes.get(membershipKey(member)) === null) changes.delete(membershipKey(member));
                });
                changes.set(membershipKey(contract), contract);
                committedMembership.current.set(id, changes);
                // A move can update the desired order while POST is in flight.
                const latest = desiredContracts.current.get(id) ?? desired;
                // A partly loaded list has no full local copy to extend:
                // inventing one from [] would later replace the server list.
                if (latest) {
                    desiredContracts.current.set(id, [...latest, contract]);
                    patchLocalContracts(id, desiredContracts.current.get(id)!);
                }
                if (activeIdRef.current === id) {
                    setItems((prev) => [...prev, { contract }]);
                    attachSnapshots([contract]);
                }
                await refreshLists().catch(() => undefined);
            });
            return contract;
        },
        [
            items,
            activeListId,
            loading,
            attachSnapshots,
            enqueueMutation,
            patchLocalContracts,
            refreshLists,
            rereadIfDoubtful,
            rereadOnDoubt,
        ],
    );

    // 批次移除也走成員 DELETE，不能用不完整的本機清單覆寫整份清單。
    const removeMembers = useCallback(async (id: string, contracts: ContractInfo[]) => {
        await rereadOnDoubt(() => removeWatchlistContracts(id, contracts.map(asStored)));
        const changes = committedMembership.current.get(id) ?? new Map();
        const gone = new Set(contracts.map(membershipKey));
        const desired = desiredContracts.current.get(id);
        gone.forEach(key => changes.set(key, null));
        committedMembership.current.set(id, changes);
        if (desired) {
            const remaining = desired.filter(c => !gone.has(membershipKey(c)));
            desiredContracts.current.set(id, remaining);
            patchLocalContracts(id, remaining);
        } else {
            // 部分讀取的清單沒有完整的本機順序：至少把移除的成員從已知的清單拿掉，重讀失敗時切走再切回才不會又出現
            applyLocalLists(serverListsRef.current.map(list => list.id === id ? reconcileFailedMembership(id, list) : list));
        }
        if (activeIdRef.current === id) {
            setItems(prev => prev.filter(i => !gone.has(membershipKey(i.contract))));
        }
        await refreshLists().catch(() => undefined);
    }, [applyLocalLists, patchLocalContracts, reconcileFailedMembership, refreshLists, rereadOnDoubt]);

    // 傳合約時只取那一檔；傳連動 key 時取第一檔符合的（同代碼的股票與指數 key 相同，不能一次動到兩檔）
    const selectMembers = useCallback((selection: string | ContractInfo | readonly (string | ContractInfo)[]) => {
        const targets = new Set((Array.isArray(selection) ? selection : [selection]).map(target => {
            const found = typeof target === 'string' ? members.visible.find(i => memberLinkKey(i.contract) === target)?.contract : target;
            return found ? membershipKey(found) : null;
        }));
        return { wanted: targets.size, contracts: members.visible.map(i => i.contract).filter(c => targets.has(membershipKey(c))) };
    }, [members.visible]);

    const removeSymbol = useCallback(async (selection: string | ContractInfo | ContractInfo[]) => {
        const id = activeIdRef.current;
        if (!id || id === HOLDINGS_ID || loading || structureBusyRef.current || activeListId !== id) return;
        const contracts = selectMembers(selection).contracts.filter(c => !removing.current.has(`${id}:${membershipKey(c)}`));
        if (!contracts.length) return;
        const locks = contracts.map(c => `${id}:${membershipKey(c)}`);
        locks.forEach(lock => removing.current.add(lock));
        try {
            await enqueueMutation(id, () => removeMembers(id, contracts));
        } catch (error) {
            notify(watchlistErrorNotice(error, '移除'));
        } finally {
            locks.forEach(lock => removing.current.delete(lock));
        }
    }, [activeListId, selectMembers, loading, enqueueMutation, removeMembers]);

    // 先由加入的回應確認目的清單已收齊，再從來源移除。兩份清單各自的寫入都須排在先前的異動之後。
    const transferSymbols = useCallback(async (selection: readonly (string | ContractInfo)[], target: string, move: boolean) => {
        const id = activeIdRef.current;
        if (!id || id !== activeListId || target === id || target === HOLDINGS_ID || structureBusyRef.current) return;
        if (id === HOLDINGS_ID ? move : !canReplaceList.current) return;
        const { contracts, wanted } = selectMembers(selection);
        if (!contracts.length || contracts.length !== wanted) {
            if (id === HOLDINGS_ID) notify({ kind: 'err', title: '未加到其他清單', body: '選取的商品已不在庫存，請重新選取' });
            return;
        }
        structureBusyRef.current = true;
        setStructureBusy(true);
        let copied = false;
        // 寫入回應確認這次加入的商品；只有這些會從來源移除
        let moved: ContractInfo[] = [];
        try {
            await enqueueMutation(id, async () => {
                await enqueueMutation(target, async () => {
                    const dest = (await fetchWatchlists()).find(list => list.id === target);
                    if (!dest) throw new Error('找不到目的清單');
                    const members = new Set(dest.contracts.map(membershipKey));
                    const changes = committedMembership.current.get(target) ?? new Map();
                    const additions = contracts.filter(c => !members.has(membershipKey(c)) || changes.get(membershipKey(c)) === null ||
                        unconfirmedAdds.current.has(`${target}:${membershipKey(c)}`));
                    // 舊的 GET 可能漏掉先前已確認加入的：仍然重送確認，但那不是這次加入的
                    const added = additions.filter(c => !changes.get(membershipKey(c)));
                    if (!additions.length) return;
                    // 送出後回應可能遺失但已加入：先清掉舊的移除記錄，否則之後改名會漏掉它
                    additions.forEach(c => {
                        if (changes.get(membershipKey(c)) === null) changes.delete(membershipKey(c));
                        unconfirmedAdds.current.add(`${target}:${membershipKey(c)}`);
                    });
                    const saved = await rereadOnDoubt(() => addWatchlistContracts(target, additions.map(asStored)));
                    if (id === HOLDINGS_ID && additions.some(isUsMember)) noticeUsWatchlistOnce();
                    const present = new Set(saved.contracts.map(membershipKey));
                    if (saved.id !== target) throw new Error('未確認加入');
                    // 寫入回應是目前的清單：之前的移除記錄若已不成立就清掉，否則改名會把它漏掉
                    present.forEach(key => { if (changes.get(key) === null) changes.delete(key); });
                    // 回應裡有的都記成已確認的成員（含原本就在的）：之後的舊 GET 少了哪一檔，改名或存順序時都不會漏掉
                    contracts.filter(c => present.has(membershipKey(c))).forEach(c => {
                        changes.set(membershipKey(c), c);
                        unconfirmedAdds.current.delete(`${target}:${membershipKey(c)}`);
                    });
                    committedMembership.current.set(target, changes);
                    // 只收到一部分也照回應更新：舊的本機內容少了已加入的那檔，之後存順序會把它蓋掉。
                    // 先前存失敗的順序也以這份為準
                    desiredContracts.current.delete(target);
                    pendingServerContracts.current.delete(target);
                    failedSaves.current.delete(target);
                    committedOrder.current.set(target, saved.contracts);
                    applyLocalLists(serverListsRef.current.map(list => list.id === target ? saved : list));
                    if (!contracts.every(c => present.has(membershipKey(c)))) throw new Error('未確認加入');
                    moved = added;
                });
                copied = true;
                // 只有寫入的回應能證明商品在目的清單。GET 可能是舊快照（剛被移除、整份清單剛刪掉），
                // 只憑它就刪來源，商品會從兩份清單一起消失。
                // 目的清單原本就有的留在來源（使用者決定）。
                if (move && moved.length) await removeMembers(id, moved);
            });
            const kept = contracts.length - moved.length;
            if (move && !moved.length) notify({ kind: 'info', title: '目的清單已有這些商品',
                body: '來源清單保留不動；不需要的話，請在來源清單移除' });
            else if (move && kept) notify({ kind: 'info', title: `已移動 ${moved.length} 檔，${kept} 檔留在來源清單`,
                body: `目的清單已有這 ${kept} 檔；不需要的話，請在來源清單移除` });
            else notify({ kind: 'ok', title: move ? '已移到其他清單' : '已加到其他清單', body: `共 ${contracts.length} 檔` });
        } catch (error) {
            const body = '請重新讀取並核對兩份清單';
            notify(copied ? watchlistErrorNotice(error, '已加入，來源清單移除', body)
                : { kind: 'err', title: '無法確認加入，未移除來源商品', body });
        } finally {
            structureBusyRef.current = false;
            setStructureBusy(false);
            queueMicrotask(() => flushDeferredReload.current());
        }
    }, [activeListId, selectMembers, enqueueMutation, applyLocalLists, removeMembers, rereadOnDoubt]);

    // drag-to-reorder: move `from` to the position of `to`
    const reorderSymbol = useCallback(
        (from: string | ContractInfo, to: string | ContractInfo) => {
            const id = activeIdRef.current;
            if (!id || id !== activeListId || !canReplaceList.current) return;
            const current = desiredContracts.current.get(id) ?? items.map((item) => item.contract);
            const fromIdx = current.findIndex(matchesMember(from));
            const toIdx = current.findIndex(matchesMember(to));
            if (fromIdx === -1 || toIdx === -1 || fromIdx === toIdx) return;
            const next = [...current];
            const [moved] = next.splice(fromIdx, 1);
            next.splice(toIdx, 0, moved!);
            desiredContracts.current.set(id, next);
            setItems((prev) => {
                const byKey = new Map(prev.map((item) => [membershipKey(item.contract), item]));
                return next.map((contract) => byKey.get(membershipKey(contract)) ?? { contract });
            });
            persistItems(id);
        },
        [activeListId, items, persistItems],
    );

    const moveToTop = useCallback((targets: readonly (string | ContractInfo)[]) => {
        const id = activeIdRef.current;
        if (!id || id !== activeListId || !canReplaceList.current || structureBusyRef.current) return;
        const current = desiredContracts.current.get(id);
        if (!current) return;
        const selected = new Set(targets.map(t => {
            const found = typeof t === 'string' ? current.find(matchesMember(t)) : t;
            return found && membershipKey(found);
        }));
        const first = (c: ContractInfo) => selected.has(membershipKey(c));
        if (!current.some(first)) return;
        desiredContracts.current.set(id, [...current.filter(first), ...current.filter(c => !first(c))]);
        setItems(prev => [...prev.filter(i => first(i.contract)), ...prev.filter(i => !first(i.contract))]);
        persistItems(id);
    }, [activeListId, persistItems]);

    const createList = useCallback(
        async (name: string, copy = false) => {
            const source = activeIdRef.current;
            if (source === HOLDINGS_ID || source !== activeListId || structureBusyRef.current || (copy && !canReplaceList.current)) return;
            const contracts = copy ? items.map(i => i.contract) : [];
            const wl = await createWatchlist(name, contracts.map(asStored)).catch(async (error: unknown) => {
                const doubt = watchlistDoubt(error);
                const lists = doubt ? await refreshLists().catch(() => []) : [];
                notify(doubt === 'duplicate' ? { kind: 'err', title: '清單名稱重複', body: `已有名為「${name}」的清單` }
                    : lists.some((list) => list.name === name) ? { kind: 'info', title: '沒有收到建立的結果，但清單已在選單裡', body: `核對「${name}」的內容後，可直接切換過去` }
                    : doubt ? { kind: 'err', title: '無法確認清單已建立', body: '伺服器沒有確認結果，請先看清單選單裡有沒有這份清單' }
                    : { kind: 'err', title: '建立清單失敗', body: '與伺服器同步時發生錯誤' });
                // Rethrown so the name field stays open for another try.
                throw error;
            });
            // The list now exists: a failed or stale read must not hide it,
            // or the next try would create a second list with the same name.
            if (copy) relocateView(source, wl.id, true);
            // 剛刪掉（或改名）的同名清單可能還在舊的讀取結果裡：同一個 id，以這次建立的內容為準
            const reused = pendingDeletions.current.has(wl.id) || pendingRenames.current.has(wl.id);
            forgetList(wl.id);
            if (reused) pendingServerContracts.current.set(wl.id, wl.contracts);
            pendingCreates.current.set(wl.id, wl);
            const fetched = await refreshLists().catch(() => serverListsRef.current);
            const lists = fetched.some((list) => list.id === wl.id) ? fetched : [...fetched, wl];
            if (lists !== fetched) applyLocalLists(lists);
            setActiveList(wl.id, lists);
            notify({
                kind: 'ok',
                title: '已建立清單',
                body: `「${name}」已建立並切換`,
            });
        },
        [refreshLists, applyLocalLists, setActiveList, items, activeListId, forgetList],
    );

    // rename = recreate + delete on the server (no rename endpoint), so the
    // active id changes; items stay as-is because the contracts are identical.
    // Returns false when rejected (duplicate name) so the UI can stay in edit.
    const renameCurrentList = useCallback(
        async (name: string): Promise<boolean> => {
            const id = activeIdRef.current;
            const list = serverLists.find((l) => l.id === id);
            const trimmed = name.trim();
            if (!id || id !== activeListId || !list || !trimmed) return false;
            if (structureBusyRef.current) return false;
            if (trimmed === list.name) return true;
            // A load that finishes mid-rename would leave reorder silently off.
            if (loading) {
                notify({ kind: 'info', title: '清單載入中', body: '請等清單載入完成再重新命名' });
                return false;
            }
            const resume = unfinishedRename.current?.id === id && unfinishedRename.current.name === trimmed;
            if (!resume && serverLists.some((l) => l.id !== id && l.name === trimmed)) {
                notify({
                    kind: 'err',
                    title: '清單名稱重複',
                    body: `已有名為「${trimmed}」的清單`,
                });
                return false;
            }
            const wasReplaceable = canReplaceList.current;
            canReplaceList.current = false;
            structureBusyRef.current = true;
            setStructureBusy(true);
            let oldKept = false;
            let changed = false;
            let reloadRows = false;
            try {
                await enqueueMutation(id, async () => {
                    // A preceding queued move may have changed the contracts
                    // since this render. Rename from the latest server list.
                    const { raw, readded } = await readForWrite(id);
                    if (!raw || readded) throw new WatchlistWriteError('changed', '清單剛在其他地方變更');
                    const recovering = failedSaves.current.has(id);
                    // A successful POST/PUT may still be absent from a stale
                    // GET; recreate from confirmed local commits in either case.
                    const current = reconcileFailedMembership(id, raw);
                    const authoritative = recovering
                        ? await Promise.all(current.contracts.map((base) => {
                            const member = loadMember(base);
                            return member.early.then(member.shown);
                        }))
                        : null;
                    const { oldDeleted, oldChanged, ...created } = await renameWatchlist(current, trimmed, raw, resume);
                    oldKept = oldDeleted === false;
                    changed = oldChanged === true;
                    // 改回原來的名稱會拿回原來的 id
                    if (created.id !== id) forgetList(created.id);
                    relocateView(id, created.id, oldKept);
                    // No full local copy (partly loaded list): keep none.
                    const desired = authoritative ?? desiredContracts.current.get(id);
                    if (desired) keepStoredTypes(desired, created.contracts);
                    // 畫面照伺服器上的新清單：別處加過或換過順序時，重新載入這份清單的列
                    const local = desired?.map(toWire);
                    reloadRows = !local || !!authoritative?.some(isWaitingMember) || !sameMembers(created.contracts, local) ||
                        created.contracts.some(({ target_code }, i) => target_code && target_code !== local[i]!.target_code);
                    if (desired && !reloadRows) desiredContracts.current.set(created.id, desired);
                    desiredContracts.current.delete(id);
                    pendingServerContracts.current.delete(id);
                    const membership = committedMembership.current.get(id);
                    if (membership) committedMembership.current.set(created.id, membership);
                    committedMembership.current.delete(id);
                    for (const key of [...unconfirmedAdds.current]) {
                        if (!key.startsWith(`${id}:`)) continue;
                        unconfirmedAdds.current.delete(key);
                        unconfirmedAdds.current.add(created.id + key.slice(id.length));
                    }
                    const order = committedOrder.current.get(id);
                    if (order) committedOrder.current.set(created.id, order);
                    committedOrder.current.delete(id);
                    // The old list could not be deleted: leave it listed so
                    // the user can delete it, instead of hiding it as renamed.
                    if (!oldKept) {
                        pendingRenames.current.set(id, created);
                        pendingCreates.current.delete(id);
                    } else pendingCreates.current.set(created.id, created);
                    if (recovering) {
                        failedSaves.current.delete(id);
                        if (activeIdRef.current === id) {
                            setItems((authoritative ?? []).map((contract) => ({ contract })));
                        }
                    }
                    activeIdRef.current = created.id;
                    setActiveListId(created.id);
                    saveActiveList(created.id);
                    applyLocalLists(serverListsRef.current.flatMap((candidate) => candidate.id === id
                        ? (oldKept ? [candidate, created] : [created]) : [candidate]));
                    emitListRenamed({ from: id, to: created.id, name: trimmed, oldKept });
                    await refreshLists().catch(() => undefined);
                    if (deferredContractEvents.current.delete(id) || reloadRows) {
                        reloadRows = true;
                        replayContractEvent.current(created.id);
                    }
                });
                unfinishedRename.current = null;
                // 重新載入中的清單由載入完成時開放調整
                if (activeIdRef.current !== id && !reloadRows) canReplaceList.current = wasReplaceable;
                notify(changed ? {
                    kind: 'info',
                    title: '已用新名稱建立，舊清單保留',
                    body: `「${list.name}」剛在其他地方變更，兩份都留著；核對後再刪除不需要的`,
                } : oldKept ? {
                    kind: 'info',
                    title: '已重新命名，舊清單未刪除',
                    body: `「${list.name}」還留著，可切換到該清單後刪除`,
                } : {
                    kind: 'ok',
                    title: '已重新命名',
                    body: `「${list.name}」→「${trimmed}」`,
                });
                return true;
            } catch (error) {
                if (activeIdRef.current === id) canReplaceList.current = wasReplaceable;
                await refreshLists().catch(() => undefined);
                const doubt = watchlistDoubt(error);
                if (doubt === 'changed') rereadIfDoubtful(error);
                // 接著做又失敗（讀不到、前一次的建立這時才完成而回名稱重複）：記錄留著，下次還能接著做
                if (doubt === 'unconfirmed') unfinishedRename.current = { id, name: trimmed };
                else if (!resume) unfinishedRename.current = null;
                notify(doubt === 'duplicate' ? {
                    kind: 'err',
                    title: '清單名稱重複',
                    body: `已有名為「${trimmed}」的清單`,
                } : {
                    kind: 'err',
                    title: '重新命名沒有完成，原清單還在',
                    body: doubt === 'changed' ? '清單剛在其他地方變更，已重新讀取，請再試一次'
                        : doubt ? `新清單「${trimmed}」可能已經建立。用同樣的名稱再改一次，確認內容完整就會接著完成`
                        : '與伺服器同步時發生錯誤',
                });
                return false;
            } finally {
                structureBusyRef.current = false;
                setStructureBusy(false);
                queueMicrotask(() => flushDeferredReload.current());
            }
        },
        [activeListId, serverLists, loading, enqueueMutation, applyLocalLists, reconcileFailedMembership, refreshLists, forgetList, rereadIfDoubtful, readForWrite],
    );

    const deleteCurrentList = useCallback(async () => {
        const id = activeIdRef.current;
        const list = serverLists.find((l) => l.id === id);
        if (!id || id !== activeListId || !list || structureBusyRef.current) return;
        const wasReplaceable = canReplaceList.current;
        canReplaceList.current = false;
        structureBusyRef.current = true;
        setStructureBusy(true);
        let lists: ServerWatchlist[] = [];
        try {
            await enqueueMutation(id, async () => {
                // 404: already deleted elsewhere (same rule as renameWatchlist's old id).
                try {
                    await rereadOnDoubt(() => deleteWatchlist(id));
                } catch (error) {
                    if ((error as { status?: unknown } | null)?.status !== 404) throw error;
                }
                forgetList(id);
                pendingDeletions.current.add(id);
                // 改名成這份清單的舊 id 也一起藏起來，舊的讀取結果才不會把它帶回來
                for (const [old, renamed] of [...pendingRenames.current]) {
                    if (renamed.id !== id) continue;
                    pendingRenames.current.delete(old);
                    pendingDeletions.current.add(old);
                }
                relocateView(id);
                applyLocalLists(serverListsRef.current.filter((candidate) => candidate.id !== id));
                lists = await refreshLists().catch(() => serverListsRef.current);
            });
        } catch (error) {
            if (activeIdRef.current === id) canReplaceList.current = wasReplaceable;
            notify(watchlistErrorNotice(error, '刪除清單'));
            return;
        } finally {
            structureBusyRef.current = false;
            setStructureBusy(false);
            queueMicrotask(() => flushDeferredReload.current());
        }
        notify({
            kind: 'ok',
            title: '已刪除清單',
            body: `「${list.name}」已刪除`,
        });
        const fallback = lists[0];
        if (activeIdRef.current !== id) return;
        if (fallback) {
            setActiveList(fallback.id, lists);
        } else {
            // No list left: a load still running for the deleted list must
            // not bring its rows back or leave the panel loading forever.
            ++loadSeq.current;
            activeIdRef.current = '';
            saveActiveList('');
            setItems([]);
            setActiveListId('');
            setLoading(false);
            setLoadError(false);
        }
    }, [activeListId, serverLists, enqueueMutation, applyLocalLists, refreshLists, setActiveList, forgetList, rereadOnDoubt]);

    // 重新讀取 (#340): read the server lists again after another program (the
    // AI Agent, the CLI, another device) changed them. Explicit only: the
    // reload button or the in-App WATCHLIST_CHANGED_EVENT; nothing polls.
    // Returns 'deferred' while a local edit (pending save, rename/delete,
    // 調整順序 mode, inline rename/create) is in progress; the re-read then
    // runs when that edit settles, so it never overwrites unsaved work.
    const reloadFromServer = useCallback(
        async (request: WatchlistChangedDetail = {}): Promise<'reloaded' | 'deferred' | 'failed'> => {
            const held = editingHolds.current > 0 && !conflictReload.current;
            if (structureBusyRef.current || pendingMutations.current.size > 0 || held) {
                const first = !deferredReload.current;
                deferredReload.current = { ...deferredReload.current, ...request };
                if (first) {
                    notify({
                        kind: 'info',
                        title: request.source === 'agent' ? '自選清單已由 Agent 變更' : '稍後重新讀取自選清單',
                        body: '你正在編輯或儲存清單，完成後會自動重新讀取伺服器上的最新清單',
                    });
                }
                return 'deferred';
            }
            deferredReload.current = null;
            conflictReload.current = false;
            // An explicit re-read trusts the server: drop this session's
            // read-your-writes overlays so an outside reorder or removal is
            // not masked by an older local commit.
            const dropOverlays = () => {
                committedMembership.current.clear();
                committedOrder.current.clear();
                pendingServerContracts.current.clear();
                deferredContractEvents.current.clear();
                desiredContracts.current.clear();
                // 別處可能又建了同名（同 id）的清單：不再藏著
                pendingDeletions.current.clear();
                pendingRenames.current.clear();
            };
            if (failedSaves.current.size > 0 && activeIdRef.current !== HOLDINGS_ID) {
                // A rejected save already left the panel in its error state;
                // a full re-read from the server is the same as 重試.
                dropOverlays();
                // 不是使用者按的：讀到空的不採用
                retryLoad({ auto: request.source !== 'user' });
                return 'reloaded';
            }
            // Lock edits for the whole re-read: an add, remove or move that
            // started now would mix with the snapshot being replaced.
            structureBusyRef.current = true;
            setStructureBusy(true);
            canReplaceList.current = false;
            setReloading(true);
            try {
                dropOverlays();
                const lists = await refreshLists();
                if (activeIdRef.current === HOLDINGS_ID) {
                    // 一般清單走上面的 retryLoad；庫存沒有清單可重載，只清掉失敗標記，切回去時照伺服器載入
                    failedSaves.current.clear();
                    return 'reloaded';
                }
                const target =
                    (request.select ? lists.find((list) => list.id === request.select) : undefined) ??
                    lists.find((list) => list.id === activeIdRef.current) ??
                    // 曾經讀到空的而沒有使用中的清單：回到存著的那一份（同開 App 時）
                    lists.find((list) => list.id === savedListId()) ??
                    lists[0];
                if (!target) {
                    ++loadSeq.current;
                    activeIdRef.current = '';
                    if (!emptyAccepted.current) saveActiveList('');
                    setActiveListId('');
                    setItems([]);
                    setLoading(false);
                    return 'reloaded';
                }
                const sameList = target.id === activeIdRef.current;
                activeIdRef.current = target.id;
                setActiveListId(target.id);
                saveActiveList(target.id);
                await loadList(target, sameList);
                return 'reloaded';
            } catch {
                setLoadError(true);
                notify({ kind: 'err', title: '重新讀取自選清單失敗', body: '無法讀取伺服器上的自選清單，請稍後再試' });
                return 'failed';
            } finally {
                structureBusyRef.current = false;
                setStructureBusy(false);
                setReloading(false);
                queueMicrotask(() => flushDeferredReload.current());
            }
        },
        [refreshLists, loadList, retryLoad],
    );

    flushDeferredReload.current = () => {
        const request = deferredReload.current;
        const held = editingHolds.current > 0 && !conflictReload.current;
        if (!request || structureBusyRef.current || pendingMutations.current.size > 0 || held) return;
        deferredReload.current = null;
        void reloadFromServer(request);
    };

    /** The panel holds external re-reads while the user is editing. */
    const holdReload = useCallback((held: boolean) => {
        editingHolds.current = Math.max(0, editingHolds.current + (held ? 1 : -1));
        if (!held) queueMicrotask(() => flushDeferredReload.current());
    }, []);

    useEffect(() => onWatchlistChanged((detail) => {
        void reloadFromServer(detail);
    }), [reloadFromServer]);

    // boot: load lists; migrate legacy local list / create default if empty.
    // The first fetch can race a server that is still warming up after an
    // app update/restart — retry with backoff instead of giving up (the
    // poll-based panels recover on their own; this one must too).
    useEffect(() => {
        if (initStarted.current) return;
        initStarted.current = true;
        booting.current = true;
        setLoadError(false);
        (async () => {
            try {
                let lists: ServerWatchlist[] = [];
                let lastErr: unknown = null;
                let empty = 0;
                const hadLists = !!savedListId() || serverListsRef.current.length > 0;
                const asked = askedRetry.current;
                askedRetry.current = false;
                for (let attempt = 0; attempt < 10; attempt++) {
                    try {
                        lists = await refreshLists();
                        lastErr = null;
                        if (lists.length > 0 || activeIdRef.current === HOLDINGS_ID || ++empty >= EMPTY_READS) break;
                        await new Promise((r) => setTimeout(r, 1500));
                    } catch (e) {
                        lastErr = e;
                        if (e instanceof Error && e.message === EMPTY_LISTS) {
                            // 每次都回空的：可能真的在別處刪光了，或換了帳號。讓使用者能建新清單，但不自動建、不清掉本機設定。
                            if (++empty >= (asked ? EMPTY_READS : EMPTY_READS_AFTER_LISTS)) {
                                // 這次開啟後讀到過清單：使用者按重試才採用，否則留著錯誤
                                if (serverListsRef.current.length > 0 && !asked) break;
                                emptyAccepted.current = true;
                                pendingCreates.current.clear();
                                pendingRenames.current.clear();
                                applyLocalLists([]);
                                lastErr = null;
                                break;
                            }
                        } else empty = 0;
                        // 403 = this API key has no watchlist permission;
                        // waiting cannot change that. No sleep after the last try.
                        if ((e as { status?: unknown } | null)?.status === 403 || attempt === 9) break;
                        // A healthy HTTP server can still be waiting for its
                        // Shioaji session. Keep retrying in the background;
                        // the terminal itself never waits for this one list.
                        await new Promise((r) =>
                            setTimeout(r, asked ? EMPTY_RETRY_GAP_MS : 1500 + attempt * 1000),
                        );
                    }
                }
                if (lastErr) throw lastErr;
                if (activeIdRef.current === HOLDINGS_ID) return;
                // Only the main window seeds: the tray or a popout seeding too
                // could create a second default list.
                if (lists.length === 0 && !hadLists && activeListId !== HOLDINGS_ID && !isChildWindow()) {
                    // first run — migrate the old local list or use defaults
                    let seed = DEFAULT_SYMBOLS as {
                        code: string;
                        type: SecurityType | null;
                    }[];
                    try {
                        const raw = localStorage.getItem(LEGACY_KEY);
                        if (raw) {
                            const parsed = JSON.parse(raw);
                            if (Array.isArray(parsed) && parsed.length > 0) {
                                seed = parsed;
                            }
                        }
                    } catch {
                        // defaults
                    }
                    const resolved = await Promise.allSettled(
                        seed.map((s) =>
                            resolveContract(s.code, s.type ?? undefined),
                        ),
                    );
                    if (resolved.some((r) => r.status === 'rejected')) {
                        throw new Error('自選清單合約尚未全數解析，稍後重試');
                    }
                    const contracts = resolved
                        .filter(
                            (
                                r,
                            ): r is PromiseFulfilledResult<ContractInfo> =>
                                r.status === 'fulfilled',
                        )
                        .map((r) => r.value);
                    if (activeIdRef.current === HOLDINGS_ID) return;
                    const seeded = await createWatchlist(DEFAULT_LIST_NAME, contracts);
                    if (seeded?.id) pendingCreates.current.set(seeded.id, seeded);
                    lists = await refreshLists();
                }
                if (activeIdRef.current === HOLDINGS_ID) return;
                const saved = localStorage.getItem(ACTIVE_KEY);
                const target =
                    lists.find((l) => l.id === saved) ??
                    lists.find((l) => l.name === DEFAULT_LIST_NAME) ??
                    lists[0];
                if (target) {
                    // 重試同一份清單時留著畫面上的列，讀到新的再換
                    const shown = target.id === activeIdRef.current && itemsRef.current.length > 0;
                    setActiveListId(target.id);
                    if (saved !== HOLDINGS_ID || supportsHoldings) saveActiveList(target.id);
                    await loadList(target, shown);
                } else {
                    ++loadSeq.current;
                    activeIdRef.current = '';
                    setActiveListId('');
                    setItems([]);
                    setLoading(false);
                }
            } catch {
                setLoadError(true);
                setLoading(false);
            } finally {
                booting.current = false;
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [retryKey]);

    useEffect(() => {
        // 商品快取由 contract-refresh 在每個視窗重讀，這裡只重讀清單
        let timer: ReturnType<typeof setTimeout> | null = null;
        const off = onContractEvent((event) => {
            if (!event.base_changed && !event.info_changed) return;
            if (timer) clearTimeout(timer);
            timer = setTimeout(() => {
                const id = activeIdRef.current;
                if (id === HOLDINGS_ID) void refreshHeld.current();
                else if (pendingMutations.current.has(id)) deferredContractEvents.current.add(id);
                else replayContractEvent.current(id);
                timer = null;
            }, 250);
        });
        return () => {
            off();
            if (timer) clearTimeout(timer);
        };
    }, [loadList]);

    return {
        items: members.visible,
        holdings: inventory,
        loading: inventory ? inventory.phase === 'loading' || members.loading : loading || structureBusy,
        structureBusy,
        loadError: inventory ? members.error || inventory.phase === 'error' || inventory.phase === 'partial' : loadError,
        retryLoad: (inventory ? () => {
            if (members.error) members.retry();
            if (inventory.phase === 'error' || inventory.phase === 'partial') inventory.retry();
        } : retryLoad) as typeof retryLoad,
        addSymbol,
        removeSymbol,
        reorderSymbol,
        moveToTop,
        transferSymbols,
        serverLists,
        activeListId,
        setActiveList,
        createList,
        renameCurrentList,
        deleteCurrentList,
        reloadFromServer,
        reloading,
        holdReload,
    };
}
