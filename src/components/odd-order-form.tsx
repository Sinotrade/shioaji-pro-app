// src/components/odd-order-form.tsx — 零股撿便宜排行榜右邊的盤中零股下單區
//
// 排行每一列的「下單」按下去，這裡就換成那一檔：買進、價格帶零股委賣一、股數帶預設（可設不超過委賣量）。
// 送單走 placeQuickOrder（跟官方閃電下單同一條路：帳戶檢查、風控鎖、單筆上限、下單確認視窗都照官方設定），
// 盤中零股＝IntradayOdd、限價、ROD；按鈕要按兩次才送（跟官方下單面板一樣，第一次只是待確認，5 秒沒按就取消）。

import { Check, Minus, Plus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useQuote, useTradingLive } from '../hooks/use-stream';
import { selectAccount, useAccounts } from '../lib/account-store';
import { canTrade } from '../lib/account-tradable';
import { ensureContract } from '../lib/contracts-cache';
import { ODD_QTY_MAX, QTY_DEFAULT, contractOf, normQty, quickQty } from '../lib/odd-rank';
import { maskAccountId, maskName, usePrivacyMode } from '../lib/privacy';
import { fetchInfo } from '../lib/shioaji';
import { placeQuickOrder } from '../lib/trade';
import type { ContractInfo } from '../lib/types/contract';
import type { Action } from '../lib/types/order';
import type { Account } from '../lib/types/portfolio';
import { fmtInt } from '../lib/utils/format';
import { formatToTick, roundToTick, stepPrice } from '../lib/utils/ticksize';
import * as s from './odd-order-form.css';

/** 排行按「下單」帶過來的東西 */
export interface OddOrderTarget {
    code: string;
    name: string;
    exchange: 'TSE' | 'OTC';
    /** 按下去那一刻的零股委賣一（沒有就 null） */
    ask: number | null;
    askVolume: number | null;
    /** 每按一次「下單」加一：同一檔再按也會重新帶入 */
    nonce: number;
}

const PREF = 'sj-oddrank-';
function readPref(key: string): string | null {
    try {
        return localStorage.getItem(PREF + key);
    } catch {
        return null;
    }
}
function writePref(key: string, value: string) {
    try {
        localStorage.setItem(PREF + key, value);
    } catch {
        /* 記不住也沒關係 */
    }
}

const ARM_MS = 5_000;
const acctKey = (a: Pick<Account, 'broker_id' | 'account_id'>) => `${a.broker_id}-${a.account_id}`;

function errText(e: unknown): string {
    return e instanceof Error && e.message ? e.message : '下單失敗';
}

export function OddOrderForm({ target, onClose }: { target: OddOrderTarget | null; onClose?: () => void }) {
    const { accounts, selectedStock } = useAccounts();
    const routable = accounts.filter((a) => canTrade(a) && a.account_type === 'S');
    const account = selectedStock && routable.some((a) => acctKey(a) === acctKey(selectedStock)) ? selectedStock : null;
    const live = useTradingLive();
    const priv = usePrivacyMode();
    const [simulation, setSimulation] = useState<boolean | null>(null);
    useEffect(() => {
        let alive = true;
        fetchInfo().then(
            (i) => {
                if (alive) setSimulation(i.simulation);
            },
            () => {
                if (alive) setSimulation(null);
            },
        );
        return () => {
            alive = false;
        };
    }, []);

    const [action, setAction] = useState<Action>('Buy');
    const [price, setPrice] = useState('');
    const [qty, setQty] = useState(QTY_DEFAULT);
    const [defQty, setDefQty] = useState(() => normQty(readPref('orderqty') ?? QTY_DEFAULT));
    const [capToAsk, setCapToAsk] = useState(() => readPref('ordercap') !== '0');
    const [armed, setArmed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [msg, setMsg] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);

    const code = target?.code ?? null;
    const contract = target ? contractOf(target.code, target.exchange) : null;
    const oddQ = useQuote(code, { oddLot: true });
    const regQ = useQuote(code);
    const [info, setInfo] = useState<ContractInfo | null>(null);
    useEffect(() => {
        setInfo(null);
        if (!code) return;
        let alive = true;
        ensureContract(code, 'STK').then(
            (c) => {
                if (alive) setInfo(c);
            },
            () => undefined,
        );
        return () => {
            alive = false;
        };
    }, [code]);

    // 排行按了「下單」：換成那一檔、買進、帶零股委賣一、預設股數
    useEffect(() => {
        if (!target) return;
        const c = contractOf(target.code, target.exchange);
        setAction('Buy');
        setPrice(target.ask ? String(roundToTick(c, target.ask)) : '');
        setQty(quickQty(defQty, target.askVolume, capToAsk));
        setArmed(false);
        setMsg(null);
        // 只在換標的（每按一次「下單」）時帶入，改預設不影響已經帶好的
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [target?.nonce]);

    // 待確認 5 秒沒按就取消
    useEffect(() => {
        if (!armed) return;
        const t = setTimeout(() => setArmed(false), ARM_MS);
        return () => clearTimeout(t);
    }, [armed]);

    const bid = Number(oddQ?.bidask?.bid_price?.[0]);
    const ask = Number(oddQ?.bidask?.ask_price?.[0]);
    const askVol = Number(oddQ?.bidask?.ask_volume?.[0]);
    const last = Number(regQ?.tick?.close);
    const fmt = (v: number) => (contract && v > 0 ? formatToTick(contract, v) : '—');

    const p = Number(price.replace(/,/g, ''));
    let problem: string | null = null;
    if (!target || !contract) problem = '在左邊排行按「下單」帶入股票';
    else if (!account) problem = routable.length ? '先選下單帳號' : '沒有可以下單的證券帳號（要先登入）';
    else if (!live) problem = '行情連線不是 LIVE，暫停下單';
    else if (!(p > 0)) problem = '價格要大於 0';
    else if (Math.abs(roundToTick(contract, p) - p) > 1e-9) problem = `價格不在跳動點上（例如 ${fmt(roundToTick(contract, p))}）`;
    else if (info && info.limit_up > 0 && p > info.limit_up) problem = `超過漲停 ${fmt(info.limit_up)}`;
    else if (info && info.limit_down > 0 && p < info.limit_down) problem = `低於跌停 ${fmt(info.limit_down)}`;
    else if (!(qty >= 1 && qty <= ODD_QTY_MAX)) problem = `股數 1～${ODD_QTY_MAX}`;

    const change = <T,>(set: (v: T) => void) => (v: T) => {
        set(v);
        setArmed(false);
    };
    const setPriceNum = (v: number) => {
        if (contract && v > 0) change(setPrice)(String(roundToTick(contract, v)));
    };
    const step = (n: number) => {
        if (contract && p > 0) setPriceNum(stepPrice(contract, p, n));
    };

    const submit = async () => {
        if (problem || busy || !contract || !account) return;
        if (!armed) {
            setArmed(true);
            setMsg(null);
            return;
        }
        setArmed(false);
        setBusy(true);
        const side = action === 'Buy' ? '買進' : '賣出';
        try {
            await placeQuickOrder(contract, action, p, qty, { orderLot: 'IntradayOdd', account, source: 'manual' });
            setMsg({ tone: 'ok', text: `已送出：${side} ${target?.code} ${fmtInt(qty)} 股 @ ${fmt(p)}（成交與委託看「持倉委託」）` });
        } catch (e) {
            const cancelled = e instanceof Error && e.name === 'OrderConfirmCancelled';
            setMsg(cancelled ? { tone: 'info', text: '已取消下單' } : { tone: 'err', text: `沒有送出：${errText(e)}` });
        } finally {
            setBusy(false);
        }
    };

    const amount = p > 0 && qty > 0 ? Math.round(p * qty) : 0;
    const sideText = action === 'Buy' ? '買進' : '賣出';

    return (
        <div className={s.wrap}>
            <div className={s.head}>
                <span className={s.title}>零股下單</span>
                {simulation === false && <span className={s.prodTag}>正式</span>}
                {simulation === true && <span className={s.simTag}>模擬</span>}
                <span className={s.spacer} />
                {onClose && (
                    <button type='button' className={s.closeBtn} onClick={onClose} aria-label='收起下單區' title='收起下單區'>
                        <X size={13} />
                    </button>
                )}
            </div>

            <label className={s.field}>
                <span className={s.label}>帳號</span>
                <select
                    className={s.select}
                    value={account ? acctKey(account) : ''}
                    aria-label='下單帳號'
                    onChange={(e) => {
                        const a = routable.find((x) => acctKey(x) === e.target.value);
                        if (a) {
                            selectAccount(a);
                            setArmed(false);
                        }
                    }}
                >
                    {!account && <option value=''>選帳號</option>}
                    {routable.map((a) => (
                        <option key={acctKey(a)} value={acctKey(a)}>
                            [證] {a.broker_id}-{maskAccountId(a.account_id, priv)}（{maskName(a.username, priv)}）
                        </option>
                    ))}
                </select>
            </label>

            <div className={s.target}>
                {target ? (
                    <>
                        <span className={s.code}>{target.code}</span>
                        <span className={s.name}>{target.name}</span>
                    </>
                ) : (
                    <span className={s.muted}>在左邊排行按「下單」帶入股票</span>
                )}
            </div>
            {target && (
                <div className={s.quote}>
                    <span>
                        零股 委買 <b>{fmt(bid)}</b>／委賣 <b className={s.askText}>{fmt(ask)}</b>
                        {askVol > 0 && <span className={s.muted}>（{fmtInt(askVol)} 股）</span>}
                    </span>
                    <span>
                        整股 <b>{fmt(last)}</b>
                    </span>
                </div>
            )}

            <div className={s.sides} role='group' aria-label='買賣'>
                <button type='button' className={s.side[action === 'Buy' ? 'buyOn' : 'off']} aria-pressed={action === 'Buy'} onClick={() => change(setAction)('Buy')}>
                    買進
                </button>
                <button type='button' className={s.side[action === 'Sell' ? 'sellOn' : 'off']} aria-pressed={action === 'Sell'} onClick={() => change(setAction)('Sell')}>
                    賣出
                </button>
            </div>

            <div className={s.field}>
                <span className={s.label}>價格</span>
                <div className={s.stepper}>
                    <button type='button' className={s.stepBtn} onClick={() => step(-1)} aria-label='價格減一檔' disabled={!contract}>
                        <Minus size={12} />
                    </button>
                    <input
                        className={s.input}
                        value={price}
                        inputMode='decimal'
                        aria-label='價格'
                        disabled={!contract}
                        onChange={(e) => change(setPrice)(e.target.value)}
                    />
                    <button type='button' className={s.stepBtn} onClick={() => step(1)} aria-label='價格加一檔' disabled={!contract}>
                        <Plus size={12} />
                    </button>
                </div>
            </div>
            <div className={s.chips}>
                <button type='button' className={s.chip} disabled={!(ask > 0)} onClick={() => setPriceNum(ask)}>
                    委賣價
                </button>
                <button type='button' className={s.chip} disabled={!(bid > 0)} onClick={() => setPriceNum(bid)}>
                    委買價
                </button>
                <button type='button' className={s.chip} disabled={!(last > 0)} onClick={() => setPriceNum(last)}>
                    整股價
                </button>
            </div>

            <div className={s.field}>
                <span className={s.label}>股數</span>
                <div className={s.stepper}>
                    <button type='button' className={s.stepBtn} onClick={() => change(setQty)(Math.max(1, qty - 1))} aria-label='少一股' disabled={!contract}>
                        <Minus size={12} />
                    </button>
                    <input
                        className={s.input}
                        value={qty}
                        inputMode='numeric'
                        aria-label='股數'
                        disabled={!contract}
                        onChange={(e) => change(setQty)(normQty(e.target.value.replace(/\D/g, '') || 1))}
                    />
                    <button type='button' className={s.stepBtn} onClick={() => change(setQty)(Math.min(ODD_QTY_MAX, qty + 1))} aria-label='多一股' disabled={!contract}>
                        <Plus size={12} />
                    </button>
                </div>
            </div>
            <div className={s.chips}>
                {[1, 10, 100].map((n) => (
                    <button key={n} type='button' className={s.chip} disabled={!contract} onClick={() => change(setQty)(n)}>
                        {n} 股
                    </button>
                ))}
                <button type='button' className={s.chip} disabled={!contract || !(askVol > 0)} onClick={() => change(setQty)(normQty(askVol))}>
                    委賣量
                </button>
            </div>

            <div className={s.amount}>
                {amount > 0 ? `約 ${fmtInt(amount)} 元（不含手續費）` : '　'}
                <span className={s.muted}>盤中零股・限價・ROD</span>
            </div>

            <button
                type='button'
                id='oddorder-submit'
                className={armed ? s.submit[action === 'Buy' ? 'buyArmed' : 'sellArmed'] : s.submit[action === 'Buy' ? 'buy' : 'sell']}
                disabled={!!problem || busy}
                onClick={() => void submit()}
                title={problem ?? (armed ? '再按一次就送出' : '按一次確認、再按一次送出')}
            >
                {busy ? '送出中…' : armed ? `再按一次送出：${sideText} ${fmtInt(qty)} 股 @ ${fmt(p)}` : `${sideText} ${target ? target.code : ''} ${fmtInt(qty)} 股`}
            </button>
            {problem && target && <div className={s.problem}>{problem}</div>}
            {msg && (
                <div className={s.msg[msg.tone]} role='status'>
                    {msg.tone === 'ok' && <Check size={11} />} {msg.text}
                </div>
            )}

            <div className={s.defaults}>
                <span className={s.label}>按「下單」帶入</span>
                <input
                    className={s.inputSmall}
                    value={defQty}
                    inputMode='numeric'
                    aria-label='預設股數'
                    onChange={(e) => {
                        const v = normQty(e.target.value.replace(/\D/g, '') || 1);
                        setDefQty(v);
                        writePref('orderqty', String(v));
                    }}
                />
                股
                <label className={s.check}>
                    <input
                        type='checkbox'
                        checked={capToAsk}
                        onChange={(e) => {
                            setCapToAsk(e.target.checked);
                            writePref('ordercap', e.target.checked ? '1' : '0');
                        }}
                    />
                    不超過委賣量
                </label>
            </div>
            <div className={s.note}>
                要按兩次才送出；有開「下單確認」會再跳確認視窗。盤中零股 09:00～13:30 每 5 秒撮合一次，只收限價，手續費另計（最低手續費可能比價差還多）。
            </div>
        </div>
    );
}
