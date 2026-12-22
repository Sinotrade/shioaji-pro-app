// src/components/bottom-dock-shared.tsx — dock 三 tab 共用：偏好持久化、
// 面板量寬、帳戶歸屬推斷、arm-lock 與兩段式確認按鈕

import { Lock, Unlock } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { maskAccountId } from '../lib/privacy';
import type { AccountedTrade, Trade } from '../lib/types/order';
import type {
    Account,
    AccountedPosition,
    Position,
    StockPosition,
} from '../lib/types/portfolio';
import { vars } from '../theme.css';
import { contractMarket } from '../lib/contract-market';
import type { IntlPosition, UsAmount } from '../lib/types/us';
import { decIsPositive, fmtDec } from '../lib/us/decimal';
import { StableLabel, usePressGuard } from './confirm-press';
import * as styles from './bottom-dock.css';

export const ACTIVE_STATUSES: ReadonlySet<string> = new Set([
    'PendingSubmit',
    'PreSubmitted',
    'Submitted',
    'PartFilled',
]);

export function statusKind(status: string): 'ok' | 'pending' | 'bad' {
    if (status === 'Filled') return 'ok';
    if (ACTIVE_STATUSES.has(status)) return 'pending';
    return 'bad';
}

// stock positions carry yd_quantity; futures ones don't
export function isStockPosition(p: Position): p is StockPosition {
    return 'yd_quantity' in p;
}

/** 市場篩選：H＝美股（複委託）；台股列（S/F）在 H 篩選下一律不顯示 */
export type MarketFilter = 'all' | 'S' | 'F' | 'H';
export const MARKET_FILTERS: readonly MarketFilter[] = ['all', 'S', 'F', 'H'];
export type ViewMode = 'merged' | 'grouped';
export type SizeClass = 'narrow' | 'mid' | 'wide';

// ---- 偏好（模式/篩選）持久化，key 前綴 sj-pro-dock- ----

const PREF_PREFIX = 'sj-pro-dock-';

export function useDockPref<T extends string>(
    key: string,
    allowed: readonly T[],
    fallback: T,
): [T, (v: T) => void] {
    const [value, setValue] = useState<T>(() => {
        try {
            const raw = localStorage.getItem(PREF_PREFIX + key);
            return allowed.includes(raw as T) ? (raw as T) : fallback;
        } catch {
            return fallback;
        }
    });
    const set = useCallback(
        (v: T) => {
            setValue(v);
            try {
                localStorage.setItem(PREF_PREFIX + key, v);
            } catch {
                // session-only
            }
        },
        [key],
    );
    return [value, set];
}

// ---- 量寬：面板在 react-grid-layout 裡尺寸任意，欄位佈局跟著實寬走 ----

const NARROW_MAX = 480;
const WIDE_MIN = 760;

export function sizeClassOf(width: number): SizeClass {
    if (width <= 0) return 'wide'; // 未量到前先給全欄，避免首繪抖動
    if (width < NARROW_MAX) return 'narrow';
    if (width < WIDE_MIN) return 'mid';
    return 'wide';
}

export function useMeasuredWidth(): {
    ref: (el: HTMLElement | null) => void;
    width: number;
} {
    const [width, setWidth] = useState(0);
    const roRef = useRef<ResizeObserver | null>(null);
    const ref = useCallback((el: HTMLElement | null) => {
        roRef.current?.disconnect();
        roRef.current = null;
        if (!el) return;
        const ro = new ResizeObserver((entries) => {
            for (const entry of entries) {
                setWidth(entry.contentRect.width);
            }
        });
        ro.observe(el);
        roRef.current = ro;
        setWidth(el.clientWidth);
    }, []);
    useEffect(() => () => roRef.current?.disconnect(), []);
    return { ref, width };
}

// ---- 帳戶歸屬：position/trade → 所屬帳戶（缺欄位時以市場別回推） ----

export interface AccountRef {
    type: 'S' | 'F';
    broker_id: string;
    account_id: string;
}

export function refKey(r: AccountRef | null): string {
    return r ? `${r.broker_id}-${r.account_id}` : '';
}

export function accountToRef(a: Account): AccountRef {
    return {
        type: a.account_type === 'S' ? 'S' : 'F',
        broker_id: a.broker_id,
        account_id: a.account_id,
    };
}

export interface AccountFallback {
    stock: Account | null;
    futures: Account | null;
}

export function positionMarket(p: Position): 'S' | 'F' {
    return isStockPosition(p) ? 'S' : 'F';
}

export function positionAccountRef(
    p: AccountedPosition,
    fallback: AccountFallback,
): AccountRef | null {
    if (p.account) return accountToRef(p.account);
    const acc = isStockPosition(p) ? fallback.stock : fallback.futures;
    return acc ? accountToRef(acc) : null;
}

export function tradeMarket(t: Trade): 'S' | 'F' {
    const at = t.order.account?.account_type;
    if (at === 'S' || at === 'F') return at;
    return contractMarket(t.contract.security_type) === 'F' ? 'F' : 'S';
}

export function tradeAccountRef(
    t: Trade,
    fallback: AccountFallback,
): AccountRef | null {
    const type = tradeMarket(t);
    // fan-out 標籤優先 — 帳號格式與 /auth/accounts 清單一致，scope
    // 篩選的 refKey 比對不會因 order.account 的格式差異落空（issue #19）
    const tagged = (t as AccountedTrade).account;
    if (tagged?.broker_id && tagged.account_id) {
        return {
            type,
            broker_id: tagged.broker_id,
            account_id: tagged.account_id,
        };
    }
    const oa = t.order.account;
    if (oa?.broker_id && oa.account_id) {
        return { type, broker_id: oa.broker_id, account_id: oa.account_id };
    }
    const acc = type === 'S' ? fallback.stock : fallback.futures;
    return acc ? accountToRef(acc) : null;
}

// [證] 9A95-9816502（隱私模式遮帳號尾碼以外的字元）
export function accountRefLabel(r: AccountRef | null, priv: boolean): string {
    if (!r) return '未知帳戶';
    const tag = r.type === 'S' ? '[證]' : '[期]';
    return `${tag} ${r.broker_id}-${maskAccountId(r.account_id, priv)}`;
}

// ---- arm-lock：批次平倉/刪單與單筆平/反共用的防誤觸鎖 ----

export function ArmLockButton({
    armed,
    onToggle,
    hint,
}: {
    armed: boolean;
    onToggle: () => void;
    hint: string;
}) {
    return (
        <button
            className={styles.cancelBtn}
            title={armed ? `鎖定${hint}（防誤觸）` : `${hint}預設鎖定 — 點此解鎖`}
            style={
                armed
                    ? {
                          color: vars.color.danger,
                          borderColor: vars.color.danger,
                      }
                    : undefined
            }
            onClick={onToggle}
        >
            {armed ? <Unlock size={10} /> : <Lock size={10} />}
        </button>
    );
}

// 兩段式確認：第一擊變成「確認 …？」並於 3 秒後自動復原，第二擊才執行
export function ConfirmButton({
    label,
    confirmLabel,
    disabled,
    title,
    onConfirm,
}: {
    label: string;
    confirmLabel: string;
    disabled?: boolean;
    title?: string;
    onConfirm: () => void;
}) {
    const [confirming, setConfirming] = useState(false);
    const settled = usePressGuard(String(confirming));
    useEffect(() => {
        if (!confirming) return;
        const t = setTimeout(() => setConfirming(false), 3000);
        return () => clearTimeout(t);
    }, [confirming]);
    useEffect(() => {
        if (disabled) setConfirming(false);
    }, [disabled]);
    return (
        <button
            className={styles.batchExec[confirming ? 'confirm' : 'idle']}
            disabled={disabled}
            title={title}
            onClick={() => {
                if (!settled()) return;
                if (confirming) {
                    setConfirming(false);
                    onConfirm();
                } else {
                    setConfirming(true);
                }
            }}
        >
            <StableLabel label={confirming ? confirmLabel : label} all={[label, confirmLabel]} />
        </button>
    );
}

// ---- 美股（H 帳戶）列共用：key、損益文字、代碼格標記（不引入下單模組） ----

export type UsPositionRow = IntlPosition & { account: Account };

/** React key：帶 us 前綴與帳戶，不和台股裸代碼共用命名空間 */
export const usPositionRowKey = (p: UsPositionRow) => `us:${p.account.broker_id}:${p.account.account_id}:${p.code}:${p.direction}:${p.id}`;
/** 分帳戶檢視的群組 key（H 帳戶的 broker/account 可能和 S 相同，要帶類別） */
export const usAccountGroupKey = (a: Account) => `H:${a.broker_id}-${a.account_id}`;

/**
 * 帳戶範圍選單的 key：S/F 沿用 refKey（broker-account），H 帶 `H:` 前綴
 * （H 和 S 可能共用 broker／account id，不能撞名；台股列的 refKey 永遠比不到 H）
 */
export function dockScopeKey(a: Account): string {
    return a.account_type === 'H' ? usAccountGroupKey(a) : refKey(accountToRef(a));
}

/** 美股（H 帳戶）列在目前市場篩選與帳戶範圍下是否顯示：全部／美股 chip，且範圍是全部或該 H 帳戶 */
export function usInScope(account: Account, market: MarketFilter, scopeKey: string): boolean {
    if (market !== 'all' && market !== 'H') return false;
    return !scopeKey || scopeKey === usAccountGroupKey(account);
}

/** 目前篩選會顯示美股列：全部／美股 chip，且範圍是全部帳戶或某個 H 帳戶 */
export const usScopeVisible = (market: MarketFilter, scopeKey: string) =>
    (market === 'all' || market === 'H') && (!scopeKey || scopeKey.startsWith('H:'));

/** 範圍或市場篩選只看美股：台股的摘要、帳務區塊不顯示 */
export const usOnlyScope = (market: MarketFilter, scopeKey: string) =>
    market === 'H' || scopeKey.startsWith('H:');

export function usAmountDir(v: UsAmount | null | undefined): 'up' | 'down' | 'flat' {
    if (v === null || v === undefined) return 'flat';
    if (String(v).trim().startsWith('-')) return 'down';
    return decIsPositive(v) ? 'up' : 'flat';
}

/** 美股損益（USD，兩位小數，正值帶 +） */
export function fmtUsPnl(v: UsAmount | null | undefined): string {
    if (v === null || v === undefined) return '—';
    const s = fmtDec(v, { minFraction: 2, maxFraction: 2 });
    return s === '—' ? s : `${decIsPositive(v) ? '+' : ''}${s}`;
}

/** 代碼格的「美股」標記 */
export function UsTag() {
    return <span className={styles.usTag} title='美股（H 帳戶，USD）'>美股</span>;
}
