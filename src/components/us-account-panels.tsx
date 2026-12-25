// src/components/us-account-panels.tsx — 美股（H 帳戶）帳務畫面
//
// - UsAccountSection：帳務分頁的美股區（餘額、可下單金額、圈存、未交割款）
// - UsRealizedPnlSection：損益面板的美股已實現損益（可展開沖銷明細）與現金股利
// - UsTodayPnlSection：帳務分頁的美股今日已實現損益（美東交易日；同台股今日區塊的互動）
// - UsPositionDetail：庫存列展開的取得批次明細
//
// 金額是 decimal 字串，不同幣別絕不相加、不換匯，也不和台股帳務加總。餘額與未交割款
// 依 API 的 currency 顯示（台幣交割帳戶是 TWD；餘額的 USD 與 TWD 分開查，帳戶沒有的不列），
// 損益與股利是 USD。服務未開放（503）顯示一行狀態，不跳錯誤。多帳戶批次查詢見 lib/us/us-account-batch.ts：同一批只用一種伺服器
// 模式；某帳戶失敗時保留它上次的資料並標示，合計只算這次成功的帳戶。

import { ChevronDown, ChevronRight } from 'lucide-react';
import { Fragment, useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useQuery } from '../hooks/use-query';
import { maskAccountId, maskMoney, usePrivacyMode, usePrivacyMoney } from '../lib/privacy';
import type { Account } from '../lib/types/portfolio';
import { decAdd, decCompare, decFractionDigits, decRound, fmtDec, fmtUsAvgPrice } from '../lib/us/decimal';
import {
    fetchUsBalance,
    fetchUsDividends,
    fetchUsPositionDetail,
    fetchUsProfitLoss,
    fetchUsProfitLossDetail,
    fetchUsSettlements,
    US_ACCOUNT_UNAVAILABLE,
    US_CURRENCY_UNSUPPORTED,
    usAccountErrorKind,
    usAccountErrorText,
    usBalanceCurrencies,
    usHeldAmount,
    usSettlementsErrorText,
    type IntlAccountBalance,
    type IntlDividend,
    type IntlPositionDetail,
    type IntlProfitLoss,
    type IntlProfitLossDetail,
    type IntlSettlement,
} from '../lib/us/us-account-api';
import {
    allFailed,
    allUnavailable,
    failureText,
    onUsAccountRefresh,
    onUsDealSettled,
    runUsBatch,
    US_MODE_CHANGED_ERROR,
    usDealSeq,
    someFailed,
    type PerAccount,
} from '../lib/us/us-account-batch';
import { TW_POSITION_DETAIL_MISMATCH } from '../lib/tw-account-detail';
import { fmtNum, fmtSigned } from '../lib/utils/format';
import { dateStrOffset } from '../lib/utils/kbars';
import { getServerModeVersion, knownServerInfo, subscribeServerInfo, useServerInfo } from '../lib/server-info-store';
import { msToNextUsBoundary } from '../lib/us/us-session-view';
import { nyDateTime } from '../lib/us/us-quotes';
import { DetailTable, DetailView, ExpandableRow } from './account-detail';
import { AccountQueryFailure, RetryButton } from './account-query-failure';
import { AsyncStatus } from './async-status';
import { fmtUsPnl, usAmountDir, UsTag } from './bottom-dock-shared';
import * as dock from './bottom-dock.css';
import * as panel from './panel.css';
import { RefreshButton } from './refresh-button';

const acctKey = (a: Account) => `H:${a.broker_id}:${a.account_id}`;
const usd = (v: string | null | undefined, priv: boolean) => (v === null || v === undefined || v === '' ? '—' : `${maskMoney(fmtDec(decRound(v, 2), { minFraction: 2, maxFraction: 2 }), priv)} USD`);
const signedUsd = (v: string | null | undefined, priv: boolean) => (v === null || v === undefined || v === '' ? '—' : `${maskMoney(fmtUsPnl(v), priv)} USD`);

/** 依 API 的幣別顯示。USD 固定兩位；其他幣別同台股交割款（整數、千分位跟設定），API 有小數就照原位數列出，不四捨五入 */
function moneyOf(v: string | null, currency: string, priv: boolean, signed = false): string {
    if (v === null || v === '') return '—';
    if (currency === 'USD') return signed ? signedUsd(v, priv) : usd(v, priv);
    const digits = decFractionDigits(v);
    // 解析不了（-1）和 USD 一樣顯示「—」；負的位數傳給格式函式會拋 RangeError
    const text = digits < 0 ? '—' : signed ? fmtSigned(v, digits) : fmtNum(Number(v), { max: digits });
    return `${maskMoney(text, priv)} ${currency || '幣別未知'}`;
}

/** 未交割合計：每種幣別一筆，依幣別代碼排序，幣別未知（空字串）放最後 */
function pendingByCurrency(settlements: IntlSettlement[]): [currency: string, total: string | null][] {
    const totals = new Map<string, string | null>();
    for (const { currency, net_amount } of settlements) {
        const sum = totals.get(currency) ?? null;
        totals.set(currency, decAdd(sum ?? '0', net_amount) ?? sum);
    }
    return [...totals].sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
}

export const US_PARTIAL_FAILURE = '部分帳戶查詢失敗，合計不含這些帳戶';
const STALE_MARK = '（上次查詢）';

function UsHeader({ title }: { title: string }) {
    return (
        <div className={dock.usNote}>
            <span className={dock.usTag}>美股</span>
            <span>{title}</span>
        </div>
    );
}

function FundRow({ label, value, dir }: { label: ReactNode; value: string; dir?: 'up' | 'down' | 'flat' }) {
    return (
        // 放不下時金額整個換到下一行靠右，幣別不會被切掉；比一行還長的失敗說明再折行
        <div className={dock.fundRow} style={{ flexWrap: 'wrap', rowGap: 0 }}>
            <span className={dock.fundLabel} style={{ whiteSpace: 'normal' }}>{label}</span>
            <span className={`${dock.fundValue} ${dir ? panel.dirText[dir] : ''}`} style={{ marginLeft: 'auto', whiteSpace: 'normal', textAlign: 'right' }}>{value}</span>
        </div>
    );
}

/** 有資料可顯示（這次成功或上次成功） */
const rowsOf = <T,>(r: PerAccount<T>): T | null => (r.state === 'ok' || r.state === 'stale' ? r.data : null);

/** 帳戶沒有這個幣別（查詢成功、餘額是 null） */
const isAbsent = (r: PerAccount<IntlAccountBalance | null>) => r.state === 'ok' && r.data === null;

// ---- 帳務分頁：餘額／可下單／圈存／未交割 ----

/** 一個帳戶的餘額：每種幣別各三列，不相加、不換匯 */
function BalanceRows({ balances, priv }: { balances: { currency: string; result: PerAccount<IntlAccountBalance | null> }[]; priv: boolean }) {
    const present = balances.filter(b => !isAbsent(b.result));
    const failure = (r: PerAccount<unknown>) => (r.state === 'unavailable' ? US_ACCOUNT_UNAVAILABLE : r.state === 'ok' ? '' : r.error);
    const failures = new Set(present.map(p => failure(p.result)));
    // 沒有任何餘額可列、原因也只有一種：一列就好，不用分幣別
    if (failures.size <= 1 && present.every(p => !rowsOf(p.result))) {
        return <FundRow label='帳戶餘額' value={[...failures][0] ?? US_CURRENCY_UNSUPPORTED} />;
    }
    const named = present.length > 1;
    return present.map(({ result, currency }) => {
        const balance = rowsOf(result);
        if (!balance) return <FundRow key={currency} label={`帳戶餘額（${currency}）`} value={failure(result)} />;
        return (
            <Fragment key={currency}>
                {result.state === 'stale' && <div className={dock.usNote} role='status'>{`${STALE_MARK}${named ? `${currency} ` : ''}更新失敗：${result.error}`}</div>}
                <FundRow label='帳戶餘額' value={moneyOf(balance.balance, balance.currency, priv)} />
                <FundRow label='可下單金額' value={moneyOf(balance.buying_power, balance.currency, priv)} />
                <FundRow label='委託圈存' value={moneyOf(usHeldAmount(balance), balance.currency, priv)} />
            </Fragment>
        );
    });
}

/** balances 每種查詢的幣別一組；餘額是 null＝帳戶沒有這個幣別 */
interface UsFundsData { balances: { currency: string; rows: PerAccount<IntlAccountBalance | null>[] }[]; settlements: PerAccount<IntlSettlement[]>[] }

/** 美股帳務的查詢狀態（dock 只看美股時的狀態列用） */
export interface UsAccountQueryStatus { updatedAt: number | null; error: string | null; loading: boolean }

export function UsAccountSection({ accounts, onStatus }: { accounts: Account[]; onStatus?: (status: UsAccountQueryStatus | null) => void }) {
    const privMoney = usePrivacyMoney();
    const privacy = usePrivacyMode();
    const key = accounts.map(acctKey).join(',');
    const { data, error, loading, refresh, updatedAt } = useQuery<UsFundsData>(
        useCallback(() => runUsBatch(async batch => ({
            // 每次（重）跑都看當下的模式，途中換模式時整批重查。查詢名稱帶幣別：上次成功的資料分幣別保留
            balances: await Promise.all(usBalanceCurrencies(knownServerInfo()?.simulation).map(async currency => ({
                currency, rows: await batch.each(`balance:${currency}`, accounts, a => fetchUsBalance(a, currency)),
            }))),
            settlements: await batch.each('settlements', accounts, fetchUsSettlements, usSettlementsErrorText),
        })), [key]),
        `us-funds:${key}`, accounts.length > 0,
    );
    // 模式還不知道時查了兩種，之後得知是模擬：台幣那組不列
    const currencies = usBalanceCurrencies(useServerInfo()?.simulation);
    const shown = (data?.balances ?? []).filter(b => currencies.includes(b.currency));
    // 部分帳戶失敗（保留上次資料）也算待對帳；兩種幣別都沒有也算
    const balances = shown.flatMap(b => b.rows);
    const noCurrency = !!data && accounts.some((_, i) => shown.every(b => isAbsent(b.rows[i]!)));
    const partial = data && (noCurrency || someFailed(balances) || someFailed(data.settlements))
        ? [failureText(balances), noCurrency ? US_CURRENCY_UNSUPPORTED : '', failureText(data.settlements)].filter(Boolean).join('；') : null;
    const statusError = error ?? partial;
    useEffect(() => { onStatus?.({ updatedAt, error: statusError, loading }); }, [onStatus, updatedAt, statusError, loading]);
    useEffect(() => () => onStatus?.(null), [onStatus]);
    // dock「更新帳務」與美股下單／刪單／減量後重查（502／503 之後也能再試）
    useEffect(() => onUsAccountRefresh(() => void refresh()), [refresh]);
    const unavailable = !!data && allUnavailable(balances) && allUnavailable(data.settlements);
    return (
        <section aria-label='美股帳務' className={dock.acctSection}>
            <UsHeader title='美股帳務' />
            {accounts.length === 0 ? null
                : !data ? <div className={dock.usNote} role='status'>{error ? usAccountErrorText(error) : loading ? '美股帳務查詢中…' : ' '}</div>
                : unavailable ? <div className={dock.usNote} role='status'>{US_ACCOUNT_UNAVAILABLE}</div>
                : (
                    <>
                        {error && <div className={dock.usNote} role='status'>{usAccountErrorText(error)}（顯示上次資料）</div>}
                        {accounts.map((account, i) => {
                            const st = data.settlements[i];
                            if (!st) return null;
                            const label = `[美] ${account.broker_id}-${maskAccountId(account.account_id, privacy)}`;
                            const settlements = rowsOf(st);
                            return (
                                <Fragment key={acctKey(account)}>
                                    <div className={dock.fundLabel}>{label}</div>
                                    <BalanceRows balances={shown.map(b => ({ currency: b.currency, result: b.rows[i]! }))} priv={privMoney} />
                                    {settlements ? (
                                        <>
                                            {st.state === 'stale' && <div className={dock.usNote} role='status'>{`${STALE_MARK}更新失敗：${st.error}`}</div>}
                                            {settlements.length === 0 ? <FundRow label='未交割款' value='無' /> : (
                                                <>
                                                    {pendingByCurrency(settlements).map(([currency, total]) => (currency
                                                        ? <FundRow key={currency} label='未交割合計' value={moneyOf(total, currency, privMoney, true)} dir={usAmountDir(total)} />
                                                        // 幣別未知的款項彼此也可能不同幣別，不加總
                                                        : <FundRow key='unknown' label='未交割合計' value='幣別未知，不合計' />
                                                    ))}
                                                    {settlements.map((s, row) => (
                                                        <FundRow
                                                            // 純顯示列用順序當 key：同日同額的款項可能不只一筆，也可能不同幣別
                                                            key={row}
                                                            label={<>
                                                                <span className={dock.fundLabel}>{`${s.settlement_date} 交割`}</span>
                                                                <wbr />
                                                                <span className={dock.fundLabel}>{`（${s.trade_date} 成交）`}</span>
                                                            </>}
                                                            value={moneyOf(s.net_amount, s.currency, privMoney, true)}
                                                            dir={usAmountDir(s.net_amount)}
                                                        />
                                                    ))}
                                                </>
                                            )}
                                        </>
                                    ) : <FundRow label='未交割款' value={st.state === 'unavailable' ? US_ACCOUNT_UNAVAILABLE : st.state === 'error' ? st.error : '—'} />}
                                </Fragment>
                            );
                        })}
                        <div className={dock.usNote}>未交割款只列尚未交割的部分；當日成交次一營業日才出現。正數為入帳、負數為扣款（含費用）。</div>
                    </>
                )}
        </section>
    );
}

// ---- 損益面板：已實現損益＋沖銷明細、現金股利 ----

interface UsPnlData { pnl: PerAccount<IntlProfitLoss[]>[]; dividends: PerAccount<IntlDividend[]>[] }

type Tagged<T> = T & { account: Account; stale: boolean };
function flatten<T>(rows: PerAccount<T[]>[]): Tagged<T>[] {
    return rows.flatMap(r => (r.state === 'ok' || r.state === 'stale' ? r.data.map(d => ({ ...d, account: r.account, stale: r.state === 'stale' })) : []));
}
/** 合計只算這次成功的帳戶 */
function freshTotal<T>(rows: Tagged<T>[], pick: (r: T) => string): string | null {
    let total: string | null = null;
    for (const r of rows) if (!r.stale) total = decAdd(total ?? '0', pick(r)) ?? total;
    return total;
}

export function UsRealizedPnlSection({ accounts, days = 30 }: { accounts: Account[]; days?: number }) {
    const privMoney = usePrivacyMoney();
    // 同一位址換模式（模擬↔正式）：換一份快取，和展開的沖銷明細（同樣依模式分開）一致
    const mode = useSyncExternalStore(subscribeServerInfo, getServerModeVersion);
    const key = accounts.map(acctKey).join(',');
    const begin = dateStrOffset(days);
    const end = dateStrOffset(0);
    const { data, error, loading, refresh } = useQuery<UsPnlData>(
        useCallback(() => runUsBatch(async batch => ({
            pnl: await batch.each('pnl', accounts, a => fetchUsProfitLoss(a, begin, end)),
            dividends: await batch.each('dividends', accounts, a => fetchUsDividends(a, begin, end)),
        })), [key, begin, end]),
        `us-pnl:${key}:${begin}:${end}:m${mode}`, accounts.length > 0,
    );
    if (accounts.length === 0) return null;
    const pnlRows = flatten(data?.pnl ?? []);
    const divRows = flatten(data?.dividends ?? []);
    const total = freshTotal(pnlRows, p => p.pnl);
    const divTotal = freshTotal(divRows, d => d.net_amount);
    const unavailable = !!data && allUnavailable(data.pnl) && allUnavailable(data.dividends);
    const pnlFailed = allFailed(data?.pnl);
    const divFailed = allFailed(data?.dividends);
    const partial = someFailed(data?.pnl) || someFailed(data?.dividends);

    return (
        <section aria-label='美股已實現損益' className={dock.acctSection}>
            <UsHeader title={`美股 ${days} 日已實現損益（USD）`} />
            {!data ? <div className={dock.usNote} role='status'>{error ? usAccountErrorText(error) : loading ? '美股損益查詢中…' : ' '}</div>
                : unavailable ? <div className={dock.usNote} role='status'>{US_ACCOUNT_UNAVAILABLE}</div>
                : (
                    <>
                        {error && <div className={dock.usNote} role='status'>{usAccountErrorText(error)}（顯示上次資料）</div>}
                        {partial && !(pnlFailed && divFailed) && <div className={dock.usNote} role='status'>{US_PARTIAL_FAILURE}：{failureText([...data.pnl, ...data.dividends] as PerAccount<unknown>[])}</div>}
                        {pnlFailed
                            ? <div className={dock.usNote} role='alert'>美股已實現損益查詢失敗：{failureText(data.pnl)}</div>
                            : <FundRow label='已實現損益合計' value={signedUsd(total, privMoney)} dir={usAmountDir(total)} />}
                        {pnlRows.length === 0 ? (pnlFailed ? null : <div className={dock.usNote}>近 {days} 日無美股已實現損益</div>) : (
                            <UsPnlTable rows={pnlRows} priv={privMoney} />
                        )}
                        <UsHeader title='美股現金股利（USD）' />
                        {divFailed && <div className={dock.usNote} role='alert'>美股現金股利查詢失敗：{failureText(data.dividends)}</div>}
                        {divRows.length === 0 ? (divFailed ? null : <div className={dock.usNote}>近 {days} 日無美股現金股利</div>) : (
                            <>
                                {!divFailed && <FundRow label='股利淨額合計' value={signedUsd(divTotal, privMoney)} dir={usAmountDir(divTotal)} />}
                                <table className={dock.table}>
                                    <thead>
                                        <tr>
                                            <th className={dock.th}>發放日</th>
                                            <th className={dock.th}>代碼</th>
                                            <th className={dock.th}>股數</th>
                                            <th className={dock.th}>總額</th>
                                            <th className={dock.th}>預扣稅</th>
                                            <th className={dock.th}>淨額</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {divRows.map(d => (
                                            <tr key={`${acctKey(d.account)}:${d.code}:${d.pay_date}:${d.record_date}`}>
                                                <td className={dock.td}>{d.pay_date}{d.stale ? STALE_MARK : ''}</td>
                                                <td className={dock.td}>{d.code}<UsTag /></td>
                                                <td className={dock.td}>{maskMoney(`${fmtDec(d.quantity)} 股`, privMoney)}</td>
                                                <td className={dock.td}>{usd(d.gross_amount, privMoney)}</td>
                                                <td className={dock.td}>{usd(d.withholding_tax, privMoney)}</td>
                                                <td className={dock.td}>{usd(d.net_amount, privMoney)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </>
                        )}
                    </>
                )}
            <div className={panel.refreshToolbar}><RefreshButton label='更新美股損益' loading={loading} onClick={() => void refresh()} /></div>
        </section>
    );
}

// ---- 帳務分頁：今日已實現損益 ----
//
// 「今日」＝美東日期（America/New_York）。IntlProfitLoss.date 是賣出成交的交易日
// （TSHK 損益中台 tdate；paper 用美東交易日 us_session_date），美股委託列表的換日
// 也用美東日期（dropBeforeNyDate）。gtrade 省略日期時預設台北當天，所以一定明帶
// begin_date＝end_date＝美東今天，回來的列再核對一次日期。

/** 美東今天 YYYY-MM-DD；美東午夜（與時段界線）重算 */
export function nyToday(nowMs = Date.now()): string {
    return nyDateTime(nowMs * 1000).date;
}

function useNyToday(): string {
    const [today, setToday] = useState(() => nyToday());
    useEffect(() => {
        let timer: ReturnType<typeof setTimeout>;
        const tick = () => {
            setToday(nyToday());
            timer = setTimeout(tick, msToNextUsBoundary(Date.now()));
        };
        timer = setTimeout(tick, msToNextUsBoundary(Date.now()));
        return () => clearTimeout(timer);
    }, []);
    return today;
}

/** 失敗分類：全部是暫時性／未開放才灰字，夾一筆真錯誤就紅字（同台股） */
function failureKind(errors: string[]): 'temporary' | 'unavailable' | null {
    if (errors.length === 0) return null;
    const kinds = errors.map(e => (e === US_MODE_CHANGED_ERROR ? 'temporary' : usAccountErrorKind(e)));
    if (kinds.some(k => k === null)) return null;
    return kinds.every(k => k === 'unavailable') ? 'unavailable' : 'temporary';
}

/** 每個今日損益查詢（query key）開始查詢時的成交通知序號 */
const todayPnlFetchedSeq = new Map<string, number>();
/** 查詢中或剛查完（useQuery 去重／1.5 秒節流）時到的成交：查完後補查一次的間隔 */
const DEAL_TRAILING_REFRESH_MS = 1600;

export function UsTodayPnlSection({ accounts }: { accounts: Account[] }) {
    const privMoney = usePrivacyMoney();
    const today = useNyToday();
    // 同一位址的 sidecar 換模式（模擬↔正式）：換一份快取，不沿用另一個模式的損益
    const mode = useSyncExternalStore(subscribeServerInfo, getServerModeVersion);
    const key = accounts.map(acctKey).join(',');
    const queryKey = `us-pnl-today:${key}:${today}:m${mode}`;
    const { data, error, loading, refresh } = useQuery<PerAccount<IntlProfitLoss[]>[]>(
        useCallback(() => {
            todayPnlFetchedSeq.set(queryKey, usDealSeq());
            // 失敗時沿用的「上次成功」也以日期分開：換日後不會拿昨天的列充當今天
            return runUsBatch(batch => batch.each(`pnl-today:${today}`, accounts, async a => {
                const rows = await fetchUsProfitLoss(a, today, today);
                return rows.filter(r => r.date === today);
            }));
        }, [key, today, queryKey]),
        queryKey, accounts.length > 0 && !!today,
    );
    // dock「更新帳務」、美股下單／刪單後重查
    useEffect(() => onUsAccountRefresh(() => void refresh()), [refresh]);
    // 成交回報後（延遲合併）重查。查詢中或節流中的呼叫不會真的重查：查完若這份
    // 仍早於該筆成交，再補查一次。切到別的分頁時錯過的成交，掛回來時補查
    useEffect(() => {
        // 每次 effect 自己的取消旗標與計時器：換日／換模式／換帳戶後舊的補查不再跑
        let cancelled = false;
        const timers = new Set<ReturnType<typeof setTimeout>>();
        const ensureAfter = (target: number, retry: boolean) => {
            void refresh().then(() => {
                if (cancelled || !retry || (todayPnlFetchedSeq.get(queryKey) ?? -1) >= target) return;
                const timer = setTimeout(() => {
                    timers.delete(timer);
                    if (!cancelled) ensureAfter(target, false);
                }, DEAL_TRAILING_REFRESH_MS);
                timers.add(timer);
            });
        };
        const seen = todayPnlFetchedSeq.get(queryKey);
        if (seen !== undefined && seen < usDealSeq()) ensureAfter(usDealSeq(), true);
        const off = onUsDealSettled(() => ensureAfter(usDealSeq(), true));
        return () => { cancelled = true; timers.forEach(clearTimeout); timers.clear(); off(); };
    }, [refresh, queryKey]);
    const [open, setOpen] = useState(false);
    if (accounts.length === 0) return null;

    // 同台股：依損益絕對值由大到小
    const abs = (v: string) => v.trim().replace(/^-/, '') || '0';
    const rows = flatten(data ?? []).filter(r => r.date === today).sort((a, b) => decCompare(abs(b.pnl), abs(a.pnl)) || 0);
    const total = freshTotal(rows, p => p.pnl);
    const failed = allFailed(data);
    const partial = someFailed(data) && !failed;
    const accountErrors = (data ?? []).flatMap(r => (r.state === 'stale' || r.state === 'error' ? [r.error] : []));
    const retry = () => void refresh();

    let body: ReactNode;
    if (!data) {
        body = error
            ? <AccountQueryFailure what='美股損益' error={usAccountErrorText(error)} kind={failureKind([error])} onRetry={retry} />
            : <AsyncStatus phase='loading' text={loading ? '載入美股已實現損益' : ' '} className={dock.loadingRow} />;
    } else if (allUnavailable(data)) {
        body = <span className={dock.acctHint} role='status'>{US_ACCOUNT_UNAVAILABLE}</span>;
    } else if (failed && rows.length === 0) {
        body = <AccountQueryFailure what='美股損益' error={failureText(data)} kind={failureKind(accountErrors)} onRetry={retry} />;
    } else if (rows.length === 0) {
        // 部分帳戶失敗：失敗的帳戶可能有今日損益，不能說「今日無」；只顯示下方的部分失敗提示
        body = partial ? null : <span className={dock.acctHint}>今日無美股已實現損益</span>;
    } else {
        body = (
            <>
                <button
                    type='button'
                    className={dock.pnlToggle}
                    title={open ? '收合明細' : '展開明細'}
                    aria-expanded={open}
                    onClick={() => setOpen(v => !v)}
                >
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <span className={`${dock.pnlTotal} ${panel.dirText[usAmountDir(total)]}`}>
                        {failed ? '—' : signedUsd(total, privMoney)}
                    </span>
                    <span className={dock.pnlCount}>{rows.length} 筆</span>
                </button>
                {open && <UsPnlTable rows={rows} priv={privMoney} />}
            </>
        );
    }

    return (
        <section aria-label='美股今日已實現損益' className={dock.acctSection}>
            <UsHeader title={`今日已實現損益（USD，美東 ${today.slice(5).replace('-', '/')}）`} />
            {body}
            {/* 部分帳戶失敗：合計不含它們（它們上次的列標「上次查詢」） */}
            {data && (partial || (failed && rows.length > 0)) && (
                failureKind(accountErrors) ? (
                    <span className={dock.acctHint} role='status' title={failureText(data)}>
                        {`${US_PARTIAL_FAILURE}（券商暫時查不到資料）`}
                        {' '}<RetryButton onRetry={retry} />
                    </span>
                ) : (
                    // 真錯誤：紅字＋重試（同台股），保留的列仍標「上次查詢」
                    <AccountQueryFailure what='美股損益' error={`${US_PARTIAL_FAILURE}：${failureText(data)}`} kind={null} onRetry={retry} />
                )
            )}
            {/* 保留上一份時的整批刷新失敗：標示這份不是剛更新的 */}
            {data && error && (
                <AccountQueryFailure what='美股損益' error={`${usAccountErrorText(error)}（顯示上次資料）`} kind={failureKind([error])} onRetry={retry} />
            )}
        </section>
    );
}

/** 已實現損益表（30 日損益面板與帳務分頁今日區塊共用）：每列可展開沖銷明細 */
function UsPnlTable({ rows, priv }: { rows: Tagged<IntlProfitLoss>[]; priv: boolean }) {
    return (
        <table className={dock.table} aria-label='美股已實現損益明細'>
            <thead>
                <tr>
                    <th className={dock.th} style={{ width: '1.4rem' }} />
                    <th className={dock.th}>日期</th>
                    <th className={dock.th}>代碼</th>
                    <th className={dock.th}>股數</th>
                    <th className={dock.th}>賣價</th>
                    <th className={dock.th}>損益</th>
                    <th className={dock.th}>報酬率</th>
                </tr>
            </thead>
            <tbody>
                {rows.map(p => <UsPnlRow key={`${acctKey(p.account)}:${p.detail_id}:${p.date}:${p.code}`} row={p} account={p.account} priv={priv} stale={p.stale} />)}
            </tbody>
        </table>
    );
}

function UsPnlRow({ row, account, priv, stale }: { row: IntlProfitLoss; account: Account; priv: boolean; stale: boolean }) {
    const dir = usAmountDir(row.pnl);
    return (
        <ExpandableRow
            title='展開沖銷明細'
            detailSpan={6}
            renderDetail={() => <UsPnlDetail account={account} detailId={row.detail_id} priv={priv} />}
            cells={<>
                <td className={dock.td}>{row.date}{stale ? STALE_MARK : ''}</td>
                <td className={dock.td}>{row.code}<UsTag /></td>
                <td className={dock.td}>{maskMoney(`${fmtDec(row.quantity)} 股`, priv)}</td>
                {/* 賣價隨遮金額隱藏（同沖銷明細的買價） */}
                <td className={dock.td}>{maskMoney(fmtUsAvgPrice(row.price), priv)}</td>
                <td className={`${dock.td} ${panel.dirText[dir]}`}>{signedUsd(row.pnl, priv)}</td>
                {/* pnl_pct 已是百分比 */}
                <td className={`${dock.td} ${panel.dirText[dir]}`}>{`${fmtUsPnl(row.pnl_pct)}%`}</td>
            </>}
        />
    );
}

const usDetailError = (error: string) => <span className={dock.usNote} role='status'>{usAccountErrorText(error)}</span>;

function UsPnlDetail({ account, detailId, priv }: { account: Account; detailId: string; priv: boolean }) {
    // 同一位址換模式（模擬↔正式）不沿用另一個模式的沖銷明細
    const mode = useSyncExternalStore(subscribeServerInfo, getServerModeVersion);
    const { data, error, loading } = useQuery(
        useCallback(() => fetchUsProfitLossDetail(account, detailId), [acctKey(account), detailId]),
        `us-pnl-detail:${acctKey(account)}:${detailId}:m${mode}`, true,
    );
    return (
        <DetailView data={data} error={error} loading={loading} loadingText='明細查詢中…' emptyText='沒有沖銷明細' renderError={usDetailError}>
            {rows => (
                <>
                    <DetailTable<IntlProfitLossDetail>
                        label='沖銷明細'
                        rows={rows}
                        rowKey={(d, i) => `${d.acquired_date ?? 'x'}:${i}`}
                        columns={[
                            { header: '買進日', cell: d => d.acquired_date ?? '—' },
                            { header: '股數', cell: d => maskMoney(`${fmtDec(d.quantity)} 股`, priv) },
                            { header: '買價', cell: d => maskMoney(fmtUsAvgPrice(d.price), priv) },
                            { header: '成本', cell: d => usd(d.cost, priv) },
                            { header: '原委託手續費', cell: d => usd(d.fee, priv) },
                            { header: '原委託稅', cell: d => usd(d.tax, priv) },
                            { header: '其他規費', cell: d => usd(d.other_fees, priv) },
                        ]}
                    />
                    <span className={dock.usNote}>先進先出（FIFO）沖銷；手續費與稅是整筆原始委託的金額，不按本次股數分攤。</span>
                </>
            )}
        </DetailView>
    );
}

// ---- 庫存列展開：取得批次 ----

/** 和台股庫存明細同一句（兩個市場同一種互動） */
export const US_POSITION_DETAIL_MISMATCH = TW_POSITION_DETAIL_MISMATCH;

export function UsPositionDetail({ account, detailId, code, version }: { account: Account; detailId: number; code: string; version: number }) {
    const priv = usePrivacyMoney();
    // SDK 每次庫存查詢都重新編 id：快取以帳戶＋代碼＋庫存版本為準，並核對回來的代碼
    const { data, error, loading } = useQuery(
        useCallback(async () => {
            const rows = await fetchUsPositionDetail(account, detailId);
            if (rows.some(r => r.code.toUpperCase() !== code.toUpperCase())) throw new Error(US_POSITION_DETAIL_MISMATCH);
            return rows;
        }, [acctKey(account), detailId, code]),
        `us-pos-detail:${acctKey(account)}:${code}:v${version}`, true,
    );
    return (
        <DetailView data={data} error={error} loading={loading} loadingText='庫存明細查詢中…' emptyText='沒有庫存明細' renderError={usDetailError}>
            {rows => (
                <DetailTable<IntlPositionDetail>
                    label='美股庫存明細'
                    rows={rows}
                    rowKey={(d, i) => `${d.acquired_date}:${i}`}
                    columns={[
                        { header: '取得日', cell: d => d.acquired_date },
                        { header: '方式', cell: d => (d.acquisition_type === 'NonTrade' ? '非交易' : '買進') },
                        { header: '股數（原始）', cell: d => maskMoney(`${fmtDec(d.quantity)}（${fmtDec(d.original_quantity)}）股`, priv) },
                        // 成交價即成本價：和持倉表的成本一樣隨遮金額隱藏
                        { header: '成交價', cell: d => maskMoney(fmtUsAvgPrice(d.price), priv) },
                        { header: '成本', cell: d => usd(d.cost, priv) },
                        { header: '損益', cell: d => signedUsd(d.pnl, priv), dir: d => usAmountDir(d.pnl) },
                    ]}
                />
            )}
        </DetailView>
    );
}
