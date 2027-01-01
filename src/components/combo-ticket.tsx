import { SharedOrderLock } from './shared-order-lock';
import { isSharedOrder } from '../lib/shared-order';
import { AsyncStatus } from './async-status';
import { RefreshButton } from './refresh-button';
import { classifyOrderError, reportOrderError } from '../lib/order-outcome';
import { isNoTradePermissionError, noTradePermissionNotice } from '../lib/trade-permission';
import { useDisplayBook } from '../hooks/use-display-book';
// src/components/combo-ticket.tsx — 期貨/選擇權組合單（managed 語意，issue #32）
//
// 腳不帶買賣別：整體 買進/賣出組合 是唯一方向，兩腳實際方向由
// 「組合型別 × 整體 action」展開並即時預覽（舊 directed 模式的整體
// action 被 server 忽略、腳 action 才算數 — 兩套並存是誤操作根源）。
// 期貨組合走 server 驗證（canonical 腳序）＋原生組合商品報價/5檔；
// 選擇權組合行情編碼未實作 → client 端 canonical 排序＋合成參考價，
// 下單時 server 以 Contract V2 Info 再驗一次。

import { Crosshair, Link2, Lock, Unlock, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TICKET_ACTION_EVENT } from '../hooks/use-hotkeys';
import { useQuery } from '../hooks/use-query';
import { useQuote, useTradingLive } from '../hooks/use-stream';
import { getAccountState, useAccounts } from '../lib/account-store';
import { getApiBase } from '../lib/runtime';
import {
    COMBO_TYPE_LABEL,
    comboContractInfo,
    comboMonthsLabel,
    comboPairKey,
    deriveOptionShape,
    legActionsFor,
    orderFuturesLegs,
    syntheticComboQuote,
} from '../lib/combo';
import { useComboPick } from '../lib/combo-pick';
import { ensureContract } from '../lib/contracts-cache';
import { useOptionLegPick } from '../lib/option-pick';
import { usePickedPrice } from '../lib/price-sync';
import { retainContractQuotes } from '../lib/quote-ownership';
import {
    buildComboContract,
    cancelComboOrder,
    comboLegReq,
    fetchComboSnapshot,
    fetchComboTrades,
    placeComboOrder,
    type ComboTrade,
    type ComboType,
    type ManagedComboContract
} from '../lib/shioaji';
import { checkOrderAllowed } from '../lib/risk';
import { captureServerMode, knownServerInfo, lastConfirmedMode, SERVER_MODE_CHANGED_MESSAGE, useServerInfo } from '../lib/server-info-store';
import { ensureServerMode } from '../lib/server-mode-ready';
import { AUTO_SEND_MODE_CHANGED, pinAutoSendMode, type AutoSendModePin } from '../lib/auto-send-mode';
import { assertTradingLive, notify } from '../lib/trade';
import { captureSelectedAccount, ORDER_INPUT_CHANGED_MESSAGE, pressedAccount, usableCapturedAccount } from '../lib/order-account';
import { maskAccountId, usePrivacyMode } from '../lib/privacy';
import type { Account } from '../lib/types/portfolio';
import type { ContractInfo } from '../lib/types/contract';
import type { Snapshot } from '../lib/types/market';
import { fmtPrice } from '../lib/utils/format';
import { marketTime } from '../lib/display-book';
import { sessionOpened } from '../lib/session-price';
import { lastOpen } from '../lib/limit-state';
import * as dock from './bottom-dock.css';
import { OptionStrategyBuilder, type Strategy } from './combo-strategy';
import * as css from './combo-ticket.css';
import { DepthLadder } from './depth-ladder';
import * as styles from './order-ticket.css';
import * as panel from './panel.css';
import { vars } from '../theme.css';
import { orderStatusLabel, orderStatusWithNumber } from '../lib/order-status-label';

interface LegState {
    input: string;
    contract: ContractInfo | null;
    error: boolean;
    locked: boolean; // 連動模式下鎖定的腳不被 T 字點擊覆寫
}

const EMPTY_LEG: LegState = {
    input: '',
    contract: null,
    error: false,
    locked: false,
};

const legKeyOf = (legs: LegState[]) => legs.map((l) => `${l.contract?.security_type ?? ''}${l.contract?.code ?? ''}`).join('|');

// 兩腳解析後的組合判定結果
interface ComboResolution {
    legKey: string; // 是哪兩腳的結果；換腳後、重新判定前不能拿來送單
    kind: 'fut' | 'opt';
    combo: ManagedComboContract | null; // fut：server 驗證回的 canonical 合約
    comboType: ComboType | null; // opt：client 推導（曖昧時 null）
    ambiguous: ComboType[] | null;
}

function LegQuoteRow({ contract }: { contract: ContractInfo }) {
    const { book } = useDisplayBook(contract.code, undefined, contract);
    const bid = book?.bids[0]?.price;
    const ask = book?.asks[0]?.price;
    return (
        <span className={css.legQuoteRow}>
            <span />
            <span>
                {contract.name}
                {contract.delivery_month &&
                !contract.name.includes(contract.delivery_month)
                    ? ` ${contract.delivery_month}`
                    : ''}
            </span>
            <span className={css.legQuoteRight}>
                買 {fmtPrice(bid)}／賣 {fmtPrice(ask)}{book?.source === 'snapshot' && '（快照）'}
            </span>
        </span>
    );
}

// 一張組合單的內容；和啟動監控、或按第一下時不同就不送
interface OrderContent {
    legs: string;
    comboType: ComboType | null;
    action: 'Buy' | 'Sell';
    quantity: number;
    target: string;
    orderType: 'IOC' | 'FOK' | 'ROD';
    price: string | null; // 手動淨價；跟著報價自動帶入是 null
}

const WATCH_FIELD_LABEL = {
    legs: '兩腳合約',
    comboType: '組合型別',
    action: '買賣方向',
    quantity: '數量',
    target: '目標淨價',
};
// 到價監控與手動送單各看哪些內容
const WATCH_FIELDS = ['legs', 'comboType', 'action', 'quantity', 'target'] as const;
const MANUAL_FIELDS = ['legs', 'comboType', 'action', 'quantity', 'orderType', 'price'] as const;
const pickFields = <K extends keyof OrderContent>(content: OrderContent, fields: readonly K[]) =>
    Object.fromEntries(fields.map((k) => [k, content[k]])) as Pick<OrderContent, K>;

// 按下「啟動監控」時記下的一份
interface WatchedOrder {
    content: Pick<OrderContent, (typeof WATCH_FIELDS)[number]>;
    combo: { legs: ReturnType<typeof comboLegReq>[]; combo_type: ComboType | null };
    action: 'Buy' | 'Sell';
    quantity: number;
    target: number;
    account: Account;
    dirSummary: string;
}

// 組合單到哪裡核對（手動送單與到價監控共用）。「委託」分頁不讀組合委託；IOC 成交或取消後
// 也不在「在途組合單」裡；口數沒變可能是沒成交或還沒更新到，所以都不能當成沒送出
const CHECK_POSITIONS = '到「持倉」按「更新持倉」核對口數，無法確認時先不要重送；口數沒變或「在途組合單」查不到，都不代表沒送出';

// 組合單送出失敗或結果不確定的通知。分類、停止與自動更新都照共用的，只換說明文字
const reportComboError = (label: string, e: unknown, watching = false) => {
    // 逾時的共用說明會叫人查詢委託，改寫原因；其他標記原樣保留
    const timedOut = classifyOrderError(e) === 'unknown' && (e as { requestTimedOut?: unknown } | null)?.requestTimedOut === true;
    return reportOrderError(label, timedOut ? Object.assign(new Error('連線逾時，沒有收到回覆'), e) : e, notify,
        `${watching ? '到價監控已停止，' : ''}委託可能已經成立。請${CHECK_POSITIONS}。`);
};

/** 送到哪裡：期貨帳戶、伺服器位址、模擬或正式（從來沒確認過是 undefined） */
interface OrderPlace { account: string; base: string; simulation: boolean | undefined }
const accountKey = (account: Account | null) => (account ? `${account.broker_id}-${account.account_id}` : '');
/** 直接和現在的資料比，不等畫面更新；從來沒確認過環境時，得知是正式就不算同一個 */
const isSamePlace = (then: OrderPlace | null) => {
    const simulation = knownServerInfo()?.simulation ?? lastConfirmedMode();
    return !!then && then.account === accountKey(getAccountState().selectedFutures) && then.base === getApiBase()
        && (then.simulation === undefined ? simulation !== false : simulation === then.simulation);
};

const LEGS_PENDING_MESSAGE = '兩腳合約還在查詢，這筆沒有送出；查到後請重新確認';
/** 確定還沒送出的錯誤 */
const notSent = (message: string) => Object.assign(new Error(message), { mutationNotStarted: true as const });

const watchChangedMessage = (what: string) => ({
    body: `監控中${what}已變更，沒有再送單；確認後請重新啟動`,
    sentBody: `監控中${what}已變更，已停止監控；前一筆可能已送出。請${CHECK_POSITIONS}`,
});
// 共用的 AUTO_SEND_MODE_CHANGED 不知道有沒有送出中的委託，這裡自己補
const WATCH_MODE_CHANGED = {
    body: AUTO_SEND_MODE_CHANGED,
    sentBody: `伺服器或模擬／正式模式已變更，已停止監控；前一筆可能已在原本的環境送出。請在原本的環境${CHECK_POSITIONS}`,
};

// 手動送單與到價監控共用；空白或不是數字回 null
const parseNetPrice = (text: string): number | null => {
    const price = Number(text);
    return text.trim() && Number.isFinite(price) ? price : null;
};

// 組合淨價可以是 0 或負值，價格本身不能當「這一側存在」的訊號 —
// 用掛量判斷（空側量為 0）
const sideOk = (price: number, volume: number | undefined) =>
    Number.isFinite(price) && (volume ?? 0) > 0;

// 原生組合商品簿 — 有即時 BidAsk 就用標準五檔梯（DepthLadder，點價
// 直接帶入淨價欄），還沒有事件時以快照墊一行 L1（明標「快照」）
function ComboBook({
    combo,
    snapshot,
}: {
    combo: ManagedComboContract;
    snapshot: Snapshot | null;
}) {
    const contract = comboContractInfo(combo, combo.code);
    const { quote, snapshot: initialSnapshot, book } = useDisplayBook(combo.code, snapshot ?? undefined, contract);
    const last = quote?.tick
        ? Number(quote.tick.close)
        : initialSnapshot && initialSnapshot.total_volume > 0
          ? initialSnapshot.close
          : undefined;
    return (
        <div className={css.section}>
            <span className={css.sectionTitle}>
                <span>組合簿</span>
                {last !== undefined && <span>成交 {fmtPrice(last)}</span>}
            </span>
            {book ? <DepthLadder code={combo.code} snapshot={initialSnapshot} contract={contract} /> : <span className={styles.costRow}>等待組合行情…</span>}
        </div>
    );
}

// 兩腳 L1 → canonical 合成報價（選擇權主用；期貨僅參考）。
// 任一腳單邊空簿即回 null — 缺一側的合成價會誤導到價監控
function useSynthetic(
    legs: LegState[],
    comboType: ComboType | null,
): { bid: number; ask: number } | null {
    const q0 = useQuote(legs[0]?.contract?.code ?? null);
    const q1 = useQuote(legs[1]?.contract?.code ?? null);
    if (!comboType) return null;
    const l1 = (q: typeof q0) => {
        const ba = q?.bidask;
        if (!ba) return null;
        const bid = Number(ba.bid_price[0]);
        const ask = Number(ba.ask_price[0]);
        return sideOk(bid, ba.bid_volume[0]) && sideOk(ask, ba.ask_volume[0])
            ? { bid, ask }
            : null;
    };
    return syntheticComboQuote(comboType, [l1(q0), l1(q1)]);
}

const ACTIVE_COMBO = new Set(['PendingSubmit', 'PreSubmitted', 'Submitted', 'PartFilled']);

export function ComboTicket() {
    const [legs, renderLegs] = useState<LegState[]>([
        { ...EMPTY_LEG },
        { ...EMPTY_LEG },
    ]);
    // 兩腳以這份為準：改的當下就更新，不等畫面；送單前的比對與 T 字連動都看它
    const legsRef = useRef(legs);
    const setLegs = (update: LegState[] | ((prev: LegState[]) => LegState[])) => {
        legsRef.current = typeof update === 'function' ? update(legsRef.current) : update;
        renderLegs(legsRef.current);
    };
    const [action, setAction] = useState<'Buy' | 'Sell'>('Buy');
    const [price, setPrice] = useState('');
    const [qty, setQty] = useState(1);
    // 目前的淨價是為哪兩腳、哪個型別填的；和現在的不符就不能送
    const [priceFor, setPriceFor] = useState<{ legs: string; type: ComboType | null }>({ legs: '', type: null });
    const [armed, setArmed] = useState(false);
    // 按第一下時的內容；之後要求改內容就清掉，要重新按第一下
    const confirmedRef = useRef<Partial<OrderContent> | null>(null);
    // 按第一下時畫面上的帳戶與環境
    const confirmedPlaceRef = useRef<OrderPlace | null>(null);
    const [busy, setBusy] = useState(false);
    const [orderType, setOrderType] = useState<'IOC' | 'FOK' | 'ROD'>('IOC');
    const [linkChain, setLinkChain] = useState(false); // 連動 T 字
    const linkChainRef = useRef(false);
    const [sbOpen, setSbOpen] = useState(false); // 選擇權策略快建
    const [strategy, setStrategy] = useState<Strategy>('vertical');
    // 兩腳最後是策略快建帶入的，還是之後又手動、T 字、列表改過；改過就不再讓晚到的快建結果蓋掉
    const strategyOwnsLegs = useRef(true);
    // 快建剛按下、還沒把兩腳交過來：不知道會不會換，這時不能送
    const strategyPending = useRef(false);
    const [resolution, setResolution] = useState<ComboResolution | null>(null);
    const [comboError, setComboError] = useState<string | null>(null);
    // 曖昧型別（同履約價 C+P）由使用者明選 — 跨式與轉換/逆轉的腳方向
    // 完全不同，絕不能替使用者猜
    // 選的型別連同兩腳一起記，只對那一組有效；手動選與策略快建帶入共用
    const [typePick, setTypePick] = useState<{ pair: string; type: ComboType } | null>(null);
    const [comboSnapshot, setComboSnapshot] = useState<Snapshot | null>(null);
    const live = useTradingLive();
    // 點選的當下就處理，不等畫面更新
    const optPick = useOptionLegPick((pick) => takeOptPick(pick));

    const { selectedFutures } = useAccounts();
    const waitingForMode = lastConfirmedMode() === undefined;
    const accountPrompt = waitingForMode ? '帳戶載入中' : '請選擇帳戶';
    // 帳戶選擇或模式（模擬／正式）改變就解除送單武裝（與下單面板一致），避免第二下送到新帳戶或另一個環境
    const simulation = useServerInfo()?.simulation;
    const selectedFuturesKey = accountKey(selectedFutures);
    useEffect(() => {
        setArmed(false);
    }, [selectedFuturesKey, simulation]);
    const tradesQuery = useQuery<ComboTrade[]>(
        useCallback(() => fetchComboTrades(), [selectedFutures]),
        `combo-trades:${selectedFutures?.broker_id}:${selectedFutures?.account_id}`, !!selectedFutures,
        selectedFutures ? [selectedFutures] : [],
    );

    // 到價監控 (issue #2): combos only fill IOC, so watch the book and fire
    // when it crosses the target — bounded attempts + cooldown so a
    // flickering quote can't machine-gun orders
    const [watchOn, setWatchOn] = useState(false);
    const [watchPrice, setWatchPrice] = useState('');
    const [attempts, setAttempts] = useState(0);
    const watchRef = useRef({ lastFire: 0, firing: false, dispatched: false }); // dispatched：請求可能已送出、還沒回覆
    // 按下「啟動監控」時的委託內容；監控只送這一份，停止後清掉。
    // 帳戶也固定用當時的（#139），之後改選帳戶不影響監控
    const watchedRef = useRef<WatchedOrder | null>(null);
    const endWatch = () => {
        watchedRef.current = null;
        setWatchOn(false);
    };
    // 停止監控並說明原因；已經停了就不重複通知。前一筆可能已送出、還沒回覆時用 sentBody
    const stopWatch = ({ body, sentBody = body, kind = 'err' }: { body: string; sentBody?: string; kind?: 'info' | 'err' }) => {
        if (!watchedRef.current) return;
        endWatch();
        notify({ kind, title: '🎯 到價監控停止', body: watchRef.current.dispatched ? sentBody : body });
    };
    // 使用者要求改內容的當下呼叫：就算還在查詢、之後查詢失敗，啟動監控與按第一下時的那一份都不再送
    const requestChange = (field: keyof OrderContent) => {
        confirmedRef.current = null;
        setArmed(false);
        if (field in WATCH_FIELD_LABEL) stopWatch(watchChangedMessage(WATCH_FIELD_LABEL[field as keyof typeof WATCH_FIELD_LABEL]));
    };
    // same account, for display next to the toggle while the watch runs
    const [watchAccount, setWatchAccount] = useState<Account | undefined>(undefined);
    const priv = usePrivacyMode();
    // 監控啟動時的伺服器與模式：未知時不送單，確認是同一個才繼續，換了就停止
    const watchModeRef = useRef<AutoSendModePin | null>(null);
    const [watchPaused, setWatchPaused] = useState(false);
    // 未知期間到過價：確認後用最新報價重新判斷一次
    const watchHeldRef = useRef(false);
    const [watchResumed, setWatchResumed] = useState(0);
    useEffect(() => {
        if (!watchOn) return;
        const pin = pinAutoSendMode(state => {
            setWatchPaused(state === 'unknown');
            if (state === 'changed') stopWatch(WATCH_MODE_CHANGED);
            else if (state === 'same' && watchHeldRef.current) {
                setWatchResumed((n) => n + 1);
            }
        });
        const watched = watchedRef.current;
        watchModeRef.current = pin;
        watchHeldRef.current = false;
        setWatchPaused(pin.state() === 'unknown');
        return () => {
            pin.stop();
            watchModeRef.current = null;
            // 只清自己那一份：清除之前可能已經重新啟動
            if (watchedRef.current === watched) watchedRef.current = null;
            setWatchPaused(false);
        };
    }, [watchOn]);
    const MAX_ATTEMPTS = 3;
    const COOLDOWN_MS = 5000;

    const setLeg = (i: number, patch: Partial<LegState>) =>
        setLegs((prev) =>
            prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)),
        );

    // 每腳在途的查詢 — 快速連按策略/列表、或查詢中又改打代碼時，只有最新
    // 那筆能落地（否則慢的舊查詢會蓋掉新的輸入）；換序時跟著腳一起換
    const lookups = useRef<({ code: string; tries: number } | null)[]>([null, null]);
    /** 有一腳已要求換成別的合約，還沒查到；查到之前，腳上還是舊合約 */
    const legPending = () =>
        legsRef.current.some((l, i) => l.contract && (lookups.current[i]?.code ?? l.contract.code) !== l.contract.code);
    const resolveCode = async (i: number, raw: string, delayMs = 0) => {
        const code = raw.trim().toUpperCase();
        if (!code) return;
        // 同一個代碼還沒回就再查一次：先查到的就採用，失敗只看最後一次。
        // 是不是真的再送一次請求由 ensureContract 決定（剛送出的會共用）
        const current = lookups.current[i];
        const lookup = current?.code === code ? current : { code, tries: 0 };
        const attempt = ++lookup.tries;
        lookups.current[i] = lookup;
        const land = (patch: Partial<LegState>) => {
            const at = lookups.current.indexOf(lookup);
            if (at < 0) return; // 已被較新的查詢或輸入取代
            lookups.current[at] = null;
            setLeg(at, patch);
        };
        if (delayMs) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            if (!lookups.current.includes(lookup)) return;
        }
        try {
            let c = await ensureContract(code);
            if (c.security_type !== 'FUT' && c.security_type !== 'OPT') {
                throw new Error('組合單只支援期貨/選擇權');
            }
            // R1/R2 連續月別名不能當組合腳 — 換成真實近月合約，
            // delivery_month 等資訊才正確
            if (/R[12]$/.test(c.code) && c.target_code) {
                c = await ensureContract(c.target_code);
            }
            land({ contract: c, error: false, input: c.code });
        } catch {
            // 留下查不到的那個代碼；留著舊的，離開欄位會把已換掉的合約又查回來
            if (attempt === lookup.tries) land({ contract: null, error: true, input: code });
        }
    };
    const swapLegs = () => {
        lookups.current.reverse();
        setLegs((prev) => [prev[1]!, prev[0]!]);
    };
    // 按 Enter 或離開欄位都走這裡：正在查的重查同一個代碼（可能是 T 字帶入的，和欄位裡
    // 的不同），沒在查又還沒有合約才查欄位裡的。沒改字就不會換掉要求的合約；
    // 真的改了字，onChange 已經清掉正在查的
    const lookUpLeg = (i: number) => {
        const leg = legsRef.current[i]!;
        const pending = lookups.current[i];
        if (pending) void resolveCode(i, pending.code);
        else if (!leg.contract) void resolveCode(i, leg.input);
    };

    // 連動 T 字 (issue #1): a click in the 選擇權 T 字 fills the next
    // unlocked leg, alternating — lock a leg to pin it while you pick the
    // other.
    const takenPick = useRef(0); // 處理過的那一次點選
    const takeOptPick = (pick: typeof optPick) => {
        if (!linkChainRef.current || !pick || pick.seq === takenPick.current) return;
        takenPick.current = pick.seq;
        const cur = legsRef.current;
        // prefer an empty unlocked leg, else the first unlocked leg
        let target = cur.findIndex((l) => !l.locked && !l.contract);
        if (target < 0) target = cur.findIndex((l) => !l.locked);
        if (target < 0) return; // both locked
        setArmed(false);
        // 就是這一腳現在的合約：不用重查，萬一查不到反而清掉它；兩腳沒變，快建照樣連動
        if (cur[target]!.contract?.code === pick.code && !lookups.current[target]) return;
        strategyOwnsLegs.current = false;
        if ((lookups.current[target]?.code ?? cur[target]!.contract?.code) !== pick.code) requestChange('legs');
        void resolveCode(target, pick.code);
    };

    // 組合商品列表點擊 → 兩腳整組帶入（canonical 序，明確意圖故不看
    // locked）；解析後走既有 legKey 流程再過一次 server 驗證
    const takenCombo = useRef(0);
    const takeComboPick = (pick: typeof comboPick) => {
        if (!pick || pick.seq === takenCombo.current) return;
        takenCombo.current = pick.seq;
        const [l0, l1] = pick.combo.legs;
        if (!l0 || !l1) return;
        setArmed(false);
        // 就是現在這一組：不用重查，監控與淨價都不動
        if (contentRef.current.legs && !changedSince({ legs: contentRef.current.legs }) &&
            comboPairKey([l0.code, l1.code]) === comboPairKey(legsRef.current.map((l) => l.contract!.code))) return;
        strategyOwnsLegs.current = false;
        requestChange('legs');
        setLegs([
            { ...EMPTY_LEG, input: l0.code },
            { ...EMPTY_LEG, input: l1.code },
        ]);
        void resolveCode(0, l0.code);
        void resolveCode(1, l1.code);
    };
    const comboPick = useComboPick((pick) => takeComboPick(pick));
    useEffect(() => {
        takeComboPick(comboPick);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [comboPick?.seq]);
    useEffect(() => {
        takeOptPick(optPick);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [optPick?.seq, linkChain]);

    // 兩腳都解析後：canonical 排序（可見的自動換序）＋型別判定。
    // 期貨走 server 驗證並訂閱原生組合報價；選擇權 client 端推導。
    const legKey = legKeyOf(legs);
    // 組合判定是不是這兩腳的；換腳後那一次畫面還拿著前一組的結果
    const settled = resolution?.legKey === legKey;
    // server 說反序的自動換序每組腳只試一次（key 為無序腳對）
    const swapTried = useRef(new Set<string>());
    useEffect(() => {
        const [a, b] = [legs[0]?.contract, legs[1]?.contract];
        setResolution(null);
        setComboError(null);
        setComboSnapshot(null);
        if (!a || !b) return;
        if (a.security_type !== b.security_type) {
            setComboError('兩腳需同為期貨或同為選擇權');
            return;
        }
        if (a.code === b.code) {
            setComboError('兩腳不可為同一合約');
            return;
        }
        let stale = false;
        if (a.security_type === 'OPT') {
            const shape = deriveOptionShape(a, b);
            if (shape.error) {
                setComboError(shape.error);
                return;
            }
            if (shape.swapped) {
                // 換成 canonical 腳序（effect 會因 legKey 變動重跑一次）
                swapLegs();
                return;
            }
            setResolution({
                legKey,
                kind: 'opt',
                combo: null,
                comboType: shape.comboType,
                ambiguous: shape.ambiguous,
            });
            return;
        }
        // FUT：先本地近月在前，再交給 server 驗 canonical＋家族
        const { swapped } = orderFuturesLegs(a, b);
        if (swapped) {
            swapLegs();
            return;
        }
        (async () => {
            try {
                const combo = await buildComboContract([
                    comboLegReq(a),
                    comboLegReq(b),
                ]);
                if (stale) return;
                setResolution({
                    legKey,
                    kind: 'fut',
                    combo,
                    comboType: combo.combo_type,
                    ambiguous: null,
                });

                const snap = await fetchComboSnapshot(combo).catch(() => null);
                if (!stale) setComboSnapshot(snap);
            } catch (e) {
                if (stale) return;
                const msg = e instanceof Error ? e.message : String(e);
                const pairKey = [a.code, b.code].sort().join('|');
                if (/reversed/i.test(msg) && !swapTried.current.has(pairKey)) {
                    // server 認定的 canonical 序與本地排序不同（如同月週/月）
                    // — 每組腳只自動換一次，換過還被拒就直接顯示錯誤，
                    // 避免對無解訊息無限 ping-pong
                    swapTried.current.add(pairKey);
                    swapLegs();
                } else {
                    setComboError(msg);
                }
            }
        })();
        return () => {
            stale = true;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [legKey]);

    useEffect(() => {
        const combo = resolution?.combo;
        if (!combo) return;
        return retainContractQuotes({ security_type: 'FUT', exchange: 'TAIFEX', code: combo.code, target_code: null, combo } as import('../lib/types/contract').ContractBase);
    }, [resolution?.combo]);

    // 兩腳都查到時的 key；還沒齊是空字串
    const legPair = legs.every((l) => l.contract)
        ? comboPairKey(legs.map((l) => l.contract!.code))
        : '';
    const pickType = legPair && typePick?.pair === legPair ? typePick.type : null;
    // 生效的組合型別：期貨由 server、選擇權由推導、曖昧由使用者選
    const effectiveType: ComboType | null =
        resolution?.comboType ??
        (resolution?.ambiguous ? pickType : null) ??
        null;
    useEffect(() => {
        // 換成另一組腳就忘掉選過的型別。兩腳先後查到，只齊一腳時不清，
        // 等兩腳齊了才判斷
        if (legPair && typePick?.pair !== legPair) {
            setTypePick(null);
        }
        // 換組合後淨價回到自動帶入 — 殘留上一組的手動價會誤導
        setPriceTouched(false);
        setPrice('');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [legKey]);

    // 跨式↔轉逆：策略按鈕與「型別」按鈕共用。型別不同淨價就不同，手動打的也不
    // 沿用；第一次選（原本沒有型別）和重按同一個都不清手動打的
    const changeType = (pair: string, type: ComboType | null) => {
        const before = typePick?.pair === pair ? typePick.type : null;
        if (before === type) return;
        requestChange('comboType');
        setTypePick(type && { pair, type });
        if (before) setPriceTouched(false);
    };
    // 策略快建的選擇有變、或再按一次策略：帶入兩腳與型別。plan 是 null 表示
    // 選的內容湊不出兩腳，清空，不留著前一組
    const applyStrategy = (
        plan: { codes: [string, string]; intended: ComboType | null } | null,
        byUser: boolean,
        delayMs: number,
    ) => {
        strategyPending.current = false;
        if (byUser) strategyOwnsLegs.current = true;
        else if (!strategyOwnsLegs.current) return;
        const pair = plan ? comboPairKey(plan.codes) : '';
        // 已載入的腳看合約，不看還在查的：查到之前能送出的是合約那一組
        const current = legsRef.current.map((l, i) => l.contract?.code ?? lookups.current[i]?.code ?? '');
        if (plan && comboPairKey(current) === pair) {
            // 兩腳相同（跨式↔轉逆、重複按同一個策略）：只換型別，手動淨價保留；
            // 還在查的換腳撤回，還沒查到的腳再查一次
            if (legPending()) requestChange('legs');
            legsRef.current.forEach((l, i) => { if (l.contract) lookups.current[i] = null; });
            changeType(pair, plan.intended);
            if (byUser) lookups.current.forEach((lookup, i) => lookup && void resolveCode(i, lookup.code, delayMs));
            return;
        }
        requestChange('legs');
        setTypePick(plan?.intended ? { pair, type: plan.intended } : null);
        lookups.current = [null, null];
        setLegs([
            { ...EMPTY_LEG, input: plan?.codes[0] ?? '' },
            { ...EMPTY_LEG, input: plan?.codes[1] ?? '' },
        ]);
        plan?.codes.forEach((code, i) => void resolveCode(i, code, delayMs));
    };
    // 面板上的兩腳與型別，給策略快建比對要不要亮；兩腳都空白時是空字串
    const inputPair = comboPairKey(legs.map((l) => l.input));
    const ticketKey = legs.some((l) => l.input)
        ? `${inputPair}:${typePick?.pair === inputPair ? typePick.type : ''}`
        : '';

    const nativeQuote = useQuote(resolution?.combo?.code ?? null);
    // 即時原生 L1（雙邊都有掛量才算）— 到價監控只吃這個或合成，
    // 絕不吃快照：快照可能是前一節/收盤的殘值，盤前用它觸發等於
    // 對死資料自動下單
    const liveL1 = (() => {
        const ba = nativeQuote?.bidask;
        if (!ba) return null;
        const bid = Number(ba.bid_price[0]);
        const ask = Number(ba.ask_price[0]);
        return sideOk(bid, ba.bid_volume[0]) && sideOk(ask, ba.ask_volume[0])
            ? { bid, ask }
            : null;
    })();
    const synth = useSynthetic(legs, effectiveType);
    // 已經開盤：組合或任何一腳收過這個時段的報價
    const leg0Quote = useQuote(legs[0]?.contract?.code ?? null);
    const leg1Quote = useQuote(legs[1]?.contract?.code ?? null);
    const legContract = legs[0]?.contract;
    const opened = legContract ? lastOpen(legContract) : 0;
    const reopened = [nativeQuote, leg0Quote, leg1Quote].some(q => sessionOpened(q, undefined, opened));
    const snapL1 =
        comboSnapshot &&
        // 已經開盤就不用上一個時段的帶價
        !(reopened && marketTime(comboSnapshot.datetime) < opened) &&
        sideOk(comboSnapshot.buy_price, comboSnapshot.buy_volume) &&
        sideOk(comboSnapshot.sell_price, comboSnapshot.sell_volume)
            ? {
                  bid: comboSnapshot.buy_price,
                  ask: comboSnapshot.sell_price,
              }
            : null;
    // 淨價自動帶入：原生即時 → 快照 → 合成（快照只用於帶價，不觸發）
    const refQuote = liveL1 ?? snapL1 ?? synth;
    // 到價監控基準：只用即時資料
    const watchQuote = liveL1 ?? synth;

    const hasOpt = legs.some((l) => l.contract?.security_type === 'OPT');
    const decimals = hasOpt ? 1 : 0;
    // autofill price from reference mid until the user edits it
    const [priceTouched, setPriceTouched] = useState(false);
    // 自動帶入的淨價只對算出它的那組兩腳與型別有效：任一個變了就清掉，等新的
    // 報價，沒有就留白。換腳的那一次更新，型別還是前一組的，算出來的不能留著，
    // 所以型別跟著變時要再清一次。要排在帶入的 effect 前面
    // 換了腳或型別，按過的第一下也不算
    useEffect(() => {
        if (!priceTouched) setPrice('');
        setArmed(false);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [legKey, effectiveType]);
    useEffect(() => {
        // 換腳後、重新判定前，型別與原生組合報價還是前一組的，不能拿來帶價
        if (!priceTouched && refQuote && settled) {
            setPrice(((refQuote.bid + refQuote.ask) / 2).toFixed(decimals));
            setPriceFor({ legs: legKey, type: effectiveType });
        }
    }, [refQuote?.bid, refQuote?.ask, priceTouched, decimals, legKey, effectiveType, settled]); // eslint-disable-line react-hooks/exhaustive-deps

    // 組合五檔梯點價 → 直接帶入淨價（比照一般下單面板的點價行為）
    const picked = usePickedPrice(resolution?.combo?.code ?? null, { onPick: () => requestChange('price') });
    useEffect(() => {
        if (!picked || !settled) return; // 還是前一組的梯點價
        requestChange('price');
        setPriceTouched(true);
        setPrice(String(picked.price));
        setPriceFor({ legs: legKey, type: effectiveType });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [picked?.seq]);

    const ready =
        legs.every((l) => l.contract) &&
        !comboError &&
        !!resolution &&
        !!effectiveType &&
        (resolution.kind !== 'fut' || !!resolution.combo);
    const allFut =
        legs.length > 0 &&
        legs.every((l) => l.contract?.security_type === 'FUT');
    // 標準選擇權組合不可 ROD（期交所 9927 退單）；期貨跨月價差盤中可 ROD
    const orderTypes: ('IOC' | 'FOK' | 'ROD')[] = allFut
        ? ['IOC', 'FOK', 'ROD']
        : ['IOC', 'FOK'];
    // keep the selected order type valid as legs change
    useEffect(() => {
        if (!orderTypes.includes(orderType)) setOrderType('IOC');
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allFut, hasOpt]);

    // B/S hotkeys switch the combo direction (issue #1 — was inert here)
    useEffect(() => {
        const onAction = (e: Event) => {
            const a = (e as CustomEvent).detail?.action;
            if (a === 'Buy' || a === 'Sell') {
                if (a !== contentRef.current.action) requestChange('action');
                setAction(a);
                setArmed(false);
            }
        };
        window.addEventListener(TICKET_ACTION_EVENT, onAction);
        return () => window.removeEventListener(TICKET_ACTION_EVENT, onAction);
    }, []);

    // 每腳實際方向預覽 — 使用者下單前一定看得到兩腳各自會買還是賣
    const legDirs: ['Buy' | 'Sell', 'Buy' | 'Sell'] | null = effectiveType
        ? legActionsFor(effectiveType, action)
        : null;
    const dirSummary = legDirs
        ? legs
              .map(
                  (l, i) =>
                      `${legDirs[i] === 'Buy' ? '買' : '賣'}${l.contract?.code ?? ''}`,
              )
              .join('／')
        : '';

    const buildOrderCombo = () => ({
        legs:
            resolution!.kind === 'fut'
                ? resolution!.combo!.legs
                : legs.map((l) => comboLegReq(l.contract!)),
        // 只在必要時明給：曖昧由使用者選；期貨用 server 驗證值；其餘讓
        // server 以 Contract V2 推導（含 WeeklyTimeSpread 變體）
        combo_type:
            resolution!.kind === 'fut'
                ? resolution!.combo!.combo_type
                : resolution!.ambiguous
                  ? pickType
                  : null,
    });

    const content: OrderContent = {
        // 組合還沒判定完（或還是前一組的）就不算數，和任何一份都不相同
        legs: settled ? legKey : '',
        comboType: effectiveType,
        action,
        quantity: qty,
        target: watchPrice,
        orderType,
        price: priceTouched ? price : null,
    };
    const contentRef = useRef(content);
    contentRef.current = content;
    // 能不能送的唯一判斷：手動第二下、監控首次觸發與重試、兩邊送出前的 beforeDispatch 都用它。
    // 回傳現在的內容和記下的那一份哪裡不同；已要求換腳、還沒查到也算不同
    const changedSince = (then: Partial<OrderContent>): keyof OrderContent | undefined => {
        if (!then.legs || legPending() || legKeyOf(legsRef.current) !== then.legs) return 'legs';
        const now = contentRef.current;
        return (Object.keys(then) as (keyof OrderContent)[]).find((k) => now[k] !== then[k]);
    };
    const watchChanged = (w: WatchedOrder) => {
        const field = changedSince(w.content) as keyof typeof WATCH_FIELD_LABEL | undefined;
        return field && WATCH_FIELD_LABEL[field];
    };

    // watcher: buy when the ASK drops to target; sell when the BID rises.
    // 只認即時資料（原生簿或合成）— 快照殘值絕不當觸發依據
    useEffect(() => {
        const watched = watchedRef.current;
        if (!watchOn || !watched) return;
        const mode = watchModeRef.current;
        if (!mode || mode.state() === 'changed' || strategyPending.current) return;
        // 一定要在判斷到價之前
        const changed = watchChanged(watched);
        if (changed) {
            stopWatch(watchChangedMessage(changed));
            return;
        }
        if (!watchQuote || !ready) return;
        const { target } = watched;
        const hit =
            watched.action === 'Buy'
                ? watchQuote.ask <= target
                : watchQuote.bid >= target;
        if (mode.state() === 'unknown') {
            // 不算一次嘗試；問一次 /info，確認後再判斷
            watchHeldRef.current = hit;
            if (hit) mode.ask();
            return;
        }
        watchHeldRef.current = false;
        if (!hit) return;
        const w = watchRef.current;
        if (w.firing || Date.now() - w.lastFire < COOLDOWN_MS) return;
        if (attempts >= MAX_ATTEMPTS) {
            stopWatch({ body: `已達 ${MAX_ATTEMPTS} 次嘗試上限。請${CHECK_POSITIONS}`, kind: 'info' });
            return;
        }
        if (!usableCapturedAccount(watched.account)) {
            stopWatch({ body: '監控啟動時的帳戶已不可用，未送單' });
            return;
        }
        // 共用風控（#150）：Kill Switch／單筆上限／當日虧損上限，被擋就停監控
        const blocked = checkOrderAllowed(watched.quantity);
        if (blocked) {
            stopWatch({ body: `風控阻擋：${blocked}，未送單` });
            return;
        }
        w.firing = true;
        w.lastFire = Date.now();
        setAttempts((a) => a + 1);
        (async () => {
            let stopped = false;
            let undecided = false;
            try {
                const trade = await placeComboOrder(watched.combo, {
                    action: watched.action,
                    price: target,
                    quantity: watched.quantity,
                    price_type: 'LMT',
                    order_type: 'IOC',
                    octype: 'Auto',
                }, watched.account, { beforeDispatch: () => {
                    if (mode.state() !== 'same') throw Object.assign(new Error(SERVER_MODE_CHANGED_MESSAGE), { mutationNotStarted: true as const, tradingGateRejected: true as const });
                    // 快建剛按下，還不知道會不會換腳：這次不送，也還不能說內容已變更
                    undecided = strategyPending.current;
                    if (undecided) throw notSent(ORDER_INPUT_CHANGED_MESSAGE);
                    // 送出前最後一次比對：監控已停止或內容不同就不送
                    const changedNow = watchedRef.current === watched ? watchChanged(watched) : undefined;
                    if (changedNow) stopWatch(watchChangedMessage(changedNow));
                    stopped = watchedRef.current !== watched;
                    if (stopped) throw notSent(ORDER_INPUT_CHANGED_MESSAGE);
                    w.dispatched = true;
                } });
                notify({
                    kind: 'ok',
                    title: `🎯 到價觸發第 ${attempts + 1} 次`,
                    body: `${watched.action === 'Buy' ? '買進' : '賣出'}組合（${watched.dirSummary}）${watched.quantity} @ ${target}（${orderStatusWithNumber(trade)}）。請${CHECK_POSITIONS}`,
                });
                // Active reports update normal orders; combo state can be reconciled manually.
            } catch (e) {
                // 監控已停止，這筆沒有送出（原因已通知）
                if (stopped) return;
                // 沒有送出，不算一次嘗試；確定沒換腳就馬上重新判斷，換了的話監控已經停止
                if (undecided) {
                    if (watchedRef.current !== watched) return;
                    w.lastFire = 0;
                    setAttempts((a) => Math.max(0, a - 1));
                    setWatchResumed((n) => n + 1);
                    return;
                }
                // 送出前模式變成未知或換了：沒有送出，不算一次嘗試（原因已顯示在面板或停止通知）
                if (mode.state() !== 'same' && (e as { mutationNotStarted?: unknown } | null)?.mutationNotStarted === true) {
                    watchRef.current.lastFire = 0;
                    watchHeldRef.current = true;
                    setAttempts((a) => Math.max(0, a - 1));
                    return;
                }
                // 結果不確定：停止到價監看，避免下一個報價再觸發一次（可能重複下單）；
                // 金鑰沒有交易權限（403）也停止：之後每次觸發都會被擋
                if (reportComboError('組合單到價下單', e, watchedRef.current !== null) === 'unknown' || isNoTradePermissionError(e)) endWatch();
            } finally {
                w.firing = false;
                w.dispatched = false;
            }
        })();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [watchQuote?.bid, watchQuote?.ask, watchOn, legKey, effectiveType, action, qty, watchPrice, ready, attempts, watchResumed]);

    // 畫面上的帳戶與環境；環境未知時用最後確認過的，和送出前詢問環境的規則相同
    const shownPlace: OrderPlace = { account: selectedFuturesKey, base: getApiBase(), simulation: simulation ?? lastConfirmedMode() };
    const execute = async () => {
        if (!armed) {
            confirmedPlaceRef.current = shownPlace;
            confirmedRef.current = pickFields(content, MANUAL_FIELDS);
            setArmed(true);
            return;
        }
        setArmed(false);
        const confirmed = confirmedRef.current;
        // 第二下和送出前都要還是按第一下時的那一份。自動帶入的淨價跟著報價更新不算改，
        // 第二下照按鈕寫的送，但要是為這兩腳、這個型別算的
        const inputChanged = () => !confirmed || confirmedRef.current !== confirmed || strategyPending.current || !!changedSince(confirmed);
        const priceFits = priceFor.legs === legKey &&
            (priceFor.type === effectiveType || (priceTouched && priceFor.type === null));
        if (inputChanged() || !isSamePlace(confirmedPlaceRef.current) || (price && !priceFits)) {
            reportComboError('組合單', notSent(legPending() ? LEGS_PENDING_MESSAGE : ORDER_INPUT_CHANGED_MESSAGE));
            return;
        }
        if (!ready) return;
        // 淨價可為 0 或負，但空白/非數字不可默默變 0 — LMT 0 在多數
        // 組合是會成交的價位
        const p = parseNetPrice(price);
        if (p === null) {
            notify({
                kind: 'err',
                title: '組合單未送出',
                body: '請輸入有效淨價（可為 0 或負值）',
            });
            return;
        }
        // 共用風控（#150）：與下單面板、閃電下單、網格同一套檢查
        const blocked = checkOrderAllowed(qty);
        if (blocked) {
            notify({ kind: 'err', title: '風控阻擋', body: blocked });
            return;
        }
        setBusy(true);
        try {
            const sameServerMode = captureServerMode();
            assertTradingLive();
            // 帳戶在按下這一刻固定並明確傳入（#139）
            const comboAccountOf = pressedAccount('F');
            await ensureServerMode(sameServerMode);
            const comboAccount = comboAccountOf();
            if (inputChanged()) throw notSent(ORDER_INPUT_CHANGED_MESSAGE);
            if (!comboAccount) throw new Error('缺少有效的期貨下單帳戶');
            const trade = await placeComboOrder(buildOrderCombo(), {
                action,
                price: p,
                quantity: qty,
                price_type: 'LMT',
                order_type: orderType,
                octype: 'Auto',
            }, comboAccount, { beforeDispatch: () => {
                if (!sameServerMode()) throw Object.assign(new Error(SERVER_MODE_CHANGED_MESSAGE), { mutationNotStarted: true as const, tradingGateRejected: true as const });
                if (inputChanged()) throw notSent(ORDER_INPUT_CHANGED_MESSAGE);
            } });
            notify({
                kind: 'ok',
                title: '🧩 組合單已送出',
                body: orderStatusWithNumber(trade),
            });
            // Active reports update normal orders; combo state can be reconciled manually.
        } catch (e) {
            reportComboError('組合單', e);
        } finally {
            setBusy(false);
        }
    };

    const doCancel = async (t: ComboTrade) => {
        try {
            await cancelComboOrder({ ...t.order, account: t.account ?? t.order.account ?? selectedFutures ?? undefined });
            notify({ kind: 'ok', title: '組合刪單已送出', body: t.order.id });
        } catch (e) {
            notify(isNoTradePermissionError(e) ? noTradePermissionNotice('組合刪單') : {
                kind: 'err',
                title: classifyOrderError(e) === 'unknown' ? '組合刪單結果不確定' : '組合刪單失敗',
                body: e instanceof Error ? e.message : String(e),
            });
        }
        // Active reports update normal orders; combo state can be reconciled manually.
    };

    const working = (tradesQuery.data ?? []).filter((t) =>
        ACTIVE_COMBO.has(t.status.status),
    );

    return (
        <div className={styles.body}>
            <div className={panel.refreshToolbar}>
                {selectedFutures ? (
                    <>
                        <span role="status">{tradesQuery.error || '組合委託為查詢快照，成交／取消後請手動更新'}</span>
                        <RefreshButton label="更新組合委託" loading={tradesQuery.loading} onClick={() => void tradesQuery.refresh()} />
                    </>
                ) : <AsyncStatus phase={waitingForMode ? 'loading' : 'idle'} text={accountPrompt} />}
            </div>
            <div className={styles.fieldRow}>
                <button
                    className={styles.iconToggle[sbOpen ? 'on' : 'off']}
                    title='選擇權策略快建：選策略與履約價，兩腳自動帶入'
                    onClick={() => {
                        setSbOpen((v) => !v);
                        setStrategy('vertical');
                        // 還有代碼在查（例如 T 字剛點的）：只是打開快建，不拿預設的兩腳蓋掉它
                        if (!lookups.current.some(Boolean)) strategyOwnsLegs.current = true;
                        strategyPending.current = false;
                    }}
                    style={{ width: 'auto', padding: '2px 8px', gap: '4px' }}
                >
                    <Zap size={11} /> 策略快建
                </button>
                <button
                    className={styles.iconToggle[linkChain ? 'on' : 'off']}
                    title='連動選擇權 T 字：點 T 字報價自動填入未鎖定的腳'
                    onClick={() => {
                        linkChainRef.current = !linkChain;
                        setLinkChain(!linkChain);
                        takenPick.current = 0; // 打開時帶入最近點的那一個
                        takeOptPick(optPick);
                    }}
                    style={{ width: 'auto', padding: '2px 8px', gap: '4px' }}
                >
                    <Link2 size={11} /> 連動 T 字
                </button>
                {linkChain && (
                    <span className={styles.costRow} style={{ margin: 0 }}>
                        點 T 字填入未鎖定的腳，交替填兩腳
                    </span>
                )}
            </div>
            {sbOpen && (
                <OptionStrategyBuilder
                    strategy={strategy}
                    onStrategy={setStrategy}
                    ticketKey={ticketKey}
                    onChoose={() => { strategyPending.current = true; }}
                    onBuild={applyStrategy}
                />
            )}
            <div className={css.section}>
                {legs.map((leg, i) => (
                    <div key={i}>
                        <div className={css.legRow}>
                            <span
                                className={
                                    css.dirChip[
                                        legDirs && leg.contract
                                            ? legDirs[i] === 'Buy'
                                                ? 'buy'
                                                : 'sell'
                                            : 'none'
                                    ]
                                }
                                title={
                                    legDirs && leg.contract
                                        ? `此腳將${legDirs[i] === 'Buy' ? '買進' : '賣出'}`
                                        : `腳 ${i + 1}`
                                }
                            >
                                {legDirs && leg.contract
                                    ? legDirs[i] === 'Buy'
                                        ? '買'
                                        : '賣'
                                    : i + 1}
                            </span>
                            <input
                                className={styles.numInput}
                                placeholder='代碼 如 TXFF6 / TX417000C6'
                                value={leg.input}
                                aria-invalid={leg.error}
                                style={leg.error ? { borderColor: vars.color.danger } : undefined}
                                onChange={(e) => {
                                    lookups.current[i] = null; // 還在查的是改之前的內容
                                    strategyOwnsLegs.current = false;
                                    requestChange('legs');
                                    setLeg(i, { input: e.target.value, contract: null, error: false });
                                }}
                                onKeyDown={(e) => e.key === 'Enter' && lookUpLeg(i)}
                                onBlur={() => lookUpLeg(i)}
                            />
                            {linkChain && (
                                <button
                                    className={styles.iconToggle[leg.locked ? 'on' : 'off']}
                                    title={leg.locked ? '已鎖定（T 字點擊不覆寫）' : '鎖定此腳'}
                                    onClick={() => setLeg(i, { locked: !leg.locked })}
                                >
                                    {leg.locked ? (
                                        <Lock size={11} />
                                    ) : (
                                        <Unlock size={11} />
                                    )}
                                </button>
                            )}
                        </div>
                        {leg.contract && (
                            <LegQuoteRow contract={leg.contract} />
                        )}
                    </div>
                ))}
            </div>

            {comboError && (
                <span className={styles.costRow}>
                    <span className={panel.statusText.err}>⚠ {comboError}</span>
                </span>
            )}

            {resolution?.ambiguous && (
                <div className={styles.fieldRow}>
                    <span className={styles.fieldLabel}>型別</span>
                    <div className={styles.segGroup}>
                        {resolution.ambiguous.map((t) => (
                            <button
                                key={t}
                                className={styles.seg[pickType === t ? 'on' : 'off']}
                                aria-pressed={pickType === t}
                                onClick={() => {
                                    changeType(legPair, t);
                                    setArmed(false);
                                    // 策略按鈕跟著改，之後換履約價才不會又變回原本的型別
                                    if (strategyOwnsLegs.current && (strategy === 'straddle' || strategy === 'convrev')) {
                                        setStrategy(t === 'Straddle' ? 'straddle' : 'convrev');
                                    }
                                }}
                            >
                                {COMBO_TYPE_LABEL[t]}
                            </button>
                        ))}
                    </div>
                </div>
            )}
            {effectiveType && !resolution?.ambiguous && (
                <div className={css.infoRow}>
                    <span className={css.typeBadge}>
                        {COMBO_TYPE_LABEL[effectiveType]}
                    </span>
                    {resolution?.combo && (
                        <>
                            <span>
                                {comboMonthsLabel(resolution.combo.code)}
                            </span>
                            <span className={css.infoCode}>
                                {resolution.combo.code}
                            </span>
                        </>
                    )}
                </div>
            )}

            {resolution?.combo && (
                <ComboBook
                    combo={resolution.combo}
                    snapshot={comboSnapshot}
                />
            )}
            {/* 合成參考只在沒有原生組合簿時顯示（選擇權組合、或期貨簿
                尚無行情）— 原生簿在場時它只是雜訊 */}
            {synth && !nativeQuote?.bidask && (
                <div className={css.synthRow}>
                    <span>合成參考</span>
                    <span className={`${css.synthCell} ${panel.dirText.up}`}>
                        買 {fmtPrice(synth.bid)}
                    </span>
                    <span className={css.synthCell}>
                        中 {fmtPrice((synth.bid + synth.ask) / 2)}
                    </span>
                    <span className={`${css.synthCell} ${panel.dirText.down}`}>
                        賣 {fmtPrice(synth.ask)}
                    </span>
                </div>
            )}

            <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>組合</span>
                <div className={styles.segGroup}>
                    {(['Buy', 'Sell'] as const).map((a) => (
                        <button
                            key={a}
                            className={styles.seg[action === a ? 'on' : 'off']}
                            onClick={() => {
                                if (a !== action) requestChange('action');
                                setAction(a);
                                setArmed(false);
                            }}
                        >
                            {a === 'Buy' ? '買進組合' : '賣出組合'}
                        </button>
                    ))}
                </div>
            </div>
            {legDirs && (
                <span className={css.dirSummaryRow}>
                    {action === 'Buy' ? '買進' : '賣出'}組合 ＝{' '}
                    {legs.map((l, i) => (
                        <span key={i}>
                            {i > 0 && '＋'}
                            <span
                                className={
                                    panel.dirText[
                                        legDirs[i] === 'Buy' ? 'up' : 'down'
                                    ]
                                }
                            >
                                {legDirs[i] === 'Buy' ? '買' : '賣'}
                            </span>
                            {l.contract?.code}
                        </span>
                    ))}
                </span>
            )}
            <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>淨價</span>
                <input
                    className={styles.numInput}
                    value={price}
                    inputMode='decimal'
                    onChange={(e) => {
                        requestChange('price');
                        setPriceTouched(true);
                        setPrice(e.target.value);
                        setPriceFor({ legs: legKey, type: effectiveType });
                    }}
                />
                <span className={styles.fieldLabel}>量</span>
                <input
                    className={styles.numInput}
                    value={qty}
                    inputMode='numeric'
                    onChange={(e) => {
                        const v = Number(e.target.value);
                        if (!Number.isInteger(v) || v < 1) return;
                        if (v !== qty) requestChange('quantity');
                        setQty(v);
                    }}
                />
            </div>

            <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>條件</span>
                <div className={styles.segGroup}>
                    {orderTypes.map((ot) => (
                        <button
                            key={ot}
                            className={styles.seg[orderType === ot ? 'on' : 'off']}
                            onClick={() => {
                                if (ot !== orderType) requestChange('orderType');
                                setOrderType(ot);
                                setArmed(false);
                            }}
                            title={
                                ot === 'IOC'
                                    ? '立即成交否則取消'
                                    : ot === 'FOK'
                                      ? '全部成交否則取消'
                                      : '掛單等候（可掛芭樂價）'
                            }
                        >
                            {ot}
                        </button>
                    ))}
                </div>
            </div>

            <button
                className={styles.execBtn[armed ? 'armed' : action === 'Buy' ? 'buy' : 'sell']}
                disabled={busy || !ready || !live || !selectedFutures}
                onClick={execute}
            >
                {!live
                    ? '⚠ 行情或交易狀態未連線，暫停下單'
                    : !selectedFutures ? accountPrompt
                    : busy
                      ? '傳送中…'
                      : armed
                        ? `確認${action === 'Buy' ? '買進' : '賣出'}組合 ${qty} @ ${price}（${dirSummary}）`
                        : ready
                          ? `${action === 'Buy' ? '買進' : '賣出'}組合下單`
                          : resolution?.ambiguous && !pickType
                            ? '先選擇組合型別'
                            : '先輸入兩腳合約代碼'}
            </button>

            <div className={styles.fieldRow}>
                <span className={styles.fieldLabel}>到價</span>
                <input
                    className={styles.numInput}
                    placeholder='目標淨價'
                    value={watchPrice}
                    inputMode='decimal'
                    disabled={watchOn}
                    onChange={(e) => setWatchPrice(e.target.value)}
                />
                <button
                    className={styles.seg[watchOn ? 'on' : 'off']}
                    disabled={!ready || !watchPrice || (!watchOn && !selectedFutures)}
                    title={`組合${action === 'Buy' ? '賣價跌至' : '買價漲至'}目標時自動送 IOC（最多 ${MAX_ATTEMPTS} 次，間隔 ${COOLDOWN_MS / 1000}s）`}
                    onClick={() => {
                        setAttempts(0);
                        if (watchOn) {
                            // 使用者自己停的不用說明，除非前一筆可能已送出
                            if (watchRef.current.dispatched) stopWatch({ body: `已停止監控；前一筆可能已送出。請${CHECK_POSITIONS}`, kind: 'info' });
                            else endWatch();
                            return;
                        }
                        const target = parseNetPrice(watchPrice);
                        if (target === null) {
                            notify({ kind: 'err', title: '到價監控未啟動', body: '請輸入有效的目標淨價（可為 0 或負值）' });
                            return;
                        }
                        if (strategyPending.current || changedSince(content)) {
                            notify({ kind: 'err', title: '到價監控未啟動', body: '兩腳合約還在查詢；查到後請再啟動' });
                            return;
                        }
                        const account = captureSelectedAccount('F');
                        if (!account) {
                            notify({ kind: 'err', title: '到價監控未啟動', body: '缺少有效的期貨下單帳戶' });
                            return;
                        }
                        const blocked = checkOrderAllowed(qty);
                        if (blocked) {
                            notify({ kind: 'err', title: '到價監控未啟動', body: `風控阻擋：${blocked}` });
                            return;
                        }
                        watchedRef.current = {
                            content: pickFields(content, WATCH_FIELDS),
                            combo: buildOrderCombo(),
                            action,
                            quantity: qty,
                            target,
                            account,
                            dirSummary,
                        };
                        setWatchAccount(account);
                        setWatchOn(true);
                    }}
                >
                    {watchOn ? (
                        <>
                            <Crosshair size={10} style={{ verticalAlign: '-1px' }} />{' '}
                            {watchPaused ? '監控暫停中' : '監控中'} {attempts}/{MAX_ATTEMPTS}
                        </>
                    ) : (
                        '啟動監控'
                    )}
                </button>
                {watchOn && watchAccount && (
                    <span className={styles.costRow} title='監控啟動時固定的下單帳戶'>
                        帳戶 {watchAccount.broker_id}-{maskAccountId(watchAccount.account_id, priv)}
                    </span>
                )}
            </div>
            {watchOn && watchPaused && (
                <span className={styles.costRow} role='status'>
                    <span className={panel.statusText.err}>
                        還無法確認伺服器是模擬還是正式環境，到價也不送單；確認和啟動時相同後會自動繼續
                    </span>
                </span>
            )}
            {watchOn && (
                <span className={styles.costRow}>
                    <span className={panel.statusText.err}>
                        ⚠ 到價會自動送單：IOC 可能部分成交後再次觸發，請盯緊成交回報避免重複部位
                    </span>
                </span>
            )}

            {working.length > 0 && (
                <>
                    <span className={styles.fieldLabel}>在途組合單</span>
                    {working.map((t, i) => (
                        <span key={`${t.order.id}:${i}`} className={styles.costRow}>
                            {t.order.action === 'Buy' ? '買' : '賣'}{' '}
                            {t.contract.legs
                                .map((l) =>
                                    l.action
                                        ? `${l.action === 'Buy' ? '+' : '−'}${l.code}`
                                        : l.code,
                                )
                                .join(' ')}{' '}
                            {t.order.quantity} @ {fmtPrice(t.order.price)}（
                            {orderStatusLabel(t.status.status)}）{' '}
                            {isSharedOrder({ order: t.order, account: { account_type: 'F' } }) ? <SharedOrderLock /> : <button
                                className={dock.cancelBtn}
                                onClick={() => void doCancel(t)}
                            >
                                刪單
                            </button>}
                        </span>
                    ))}
                </>
            )}
        </div>
    );
}
