import { RefreshButton } from './refresh-button';
// src/components/chips-card.tsx — 信用與交易資格卡: margin/short quota, room left
// for 融券, day-trade eligibility, regulatory punish flag (stocks only)

import { useCallback, useEffect, useState } from 'react';
import { useQuery } from '../hooks/use-query';
import { apiGet, apiPost } from '../lib/api';
import type { ContractInfo } from '../lib/types/contract';
import { taipeiDay, type CreditEnquire } from '../lib/credit-eligibility';
import { checkQuoteQuota, isQuotaUsedText, quotaUsedText, useReloadAfterQuotaReset } from '../lib/quote-quota';
import { getApiBase } from '../lib/runtime';
import { fmtInt } from '../lib/utils/format';
import * as dock from './bottom-dock.css';
import * as panel from './panel.css';
import { AsyncStatus } from './async-status';


interface ShortSource {
    code: string;
    /** 公司還能提供的融券數量（不是借券）；讀不到時伺服器也回 0 */
    short_stock_source: number;
    datetime: string;
}

interface ChipsData {
    credit?: CreditEnquire;
    shortSource?: ShortSource;
    punished: boolean | null;
    errors: string[];
}

const UNCONFIRMED = '無法確認';
/** 0 可能是真的 0，也可能是沒有查到：不寫成確定不能融資券 */
const MAYBE_MISSING = '（或沒有查到）';
const creditText = (ratio: number, unit: number) => `${ratio}% / ${fmtInt(unit)}${ratio === 0 || unit === 0 ? MAYBE_MISSING : ''}`;

/** 今天稍早讀到的處置名單（只放記憶體）。名單以台北日期為準，08:00 前後各算一份：
 * 電腦時鐘快一點時，午夜讀到的可能還是前一天的。 */
let lastPunish: { key: string; codes: string[] } | null = null;
const punishKey = () => `${getApiBase()}|${taipeiDay()}|${new Date().toISOString().slice(0, 10)}`;

/** 跨日或過 08:00 時重新 render，讓開著的面板換鍵重查，不留昨天的「正常」。
 * 每分鐘比一次，不用一個長的計時器：電腦睡著時計時器不走。鍵沒變就不會重新 render。 */
function usePunishKey(): string {
    const [, setSeen] = useState(punishKey);
    useEffect(() => {
        const t = setInterval(() => setSeen(punishKey()), 60_000);
        return () => clearInterval(t);
    }, []);
    return punishKey();
}

/** 空的名單不能當成「沒有處置股」：查詢流量用完或後端失敗時，伺服器也回空的名單 */
async function readPunish(code: string): Promise<{ punished: boolean | null; error: string; kept?: string }> {
    const key = punishKey();
    let error = '處置查詢失敗';
    try {
        const codes = (await apiGet<{ code: string[] }>('/api/v1/data/regulatory_punish'))?.code;
        if (Array.isArray(codes) && codes.length) {
            lastPunish = { key, codes };
            return { punished: codes.includes(code), error: '' };
        }
        if (Array.isArray(codes)) error = '沒有查到處置名單';
    } catch { /* 以下照查詢失敗處理 */ }
    if (lastPunish?.key === key) return { punished: lastPunish.codes.includes(code), error, kept: '處置狀態是今天稍早查到的' };
    return { punished: null, error };
}

export async function fetchChips(contract: ContractInfo): Promise<ChipsData> {
    const key = {
        security_type: contract.security_type,
        exchange: contract.exchange,
        code: contract.code,
    };
    const [[credit, short], { punished, error: punishError, kept = '' }] = await Promise.all([
        Promise.allSettled([
            apiPost<CreditEnquire[]>('/api/v1/data/credit_enquire', {
                contracts: [key],
            }),
            apiPost<ShortSource[]>('/api/v1/data/short_stock_sources', {
                contracts: [key],
            }),
        ]),
        readPunish(contract.code),
    ]);
    // 一檔可能有好幾列（各地區）：只用總計那一列（system＝ALL），不加總；沒有就是無法確認
    const creditRow = credit.status === 'fulfilled'
        ? credit.value?.find(r => r?.stock_id === contract.code && r.system === 'ALL') : undefined;
    const shortRow = short.status === 'fulfilled' ? short.value?.[0] : undefined;
    const errors = [
        credit.status === 'rejected' ? '融資券查詢失敗' : creditRow ? '' : '沒有查到融資券資料',
        short.status === 'rejected' ? '券源查詢失敗' : shortRow ? '' : '沒有查到券源',
        punishError,
    ].filter(Boolean);
    // 有查不到的才問流量；用完就只說這個原因，恢復後重查
    const quotaUsed = errors.length > 0 && await checkQuoteQuota() === 'used';
    return { errors: [...(quotaUsed ? [quotaUsedText()] : errors), kept].filter(Boolean), credit: creditRow, shortSource: shortRow, punished };
}

export function ChipsCard({ contract }: { contract: ContractInfo }) {
    const slot = usePunishKey();
    const { data, error, loading, refresh } = useQuery<ChipsData>(
        useCallback(() => fetchChips(contract), [contract]),
        `chips:${contract.code}:${slot}`, contract.security_type === 'STK',
    );
    useReloadAfterQuotaReset(data?.errors.find(isQuotaUsedText), () => void refresh());

    if (contract.security_type !== 'STK') {
        return (
            <div className={dock.emptyState}>信用與交易資格僅支援股票商品</div>
        );
    }
    const control = <div className={panel.refreshToolbar}>
        {(error || data?.errors.length) ? <span role="status" className={dock.acctHint}>{error || data?.errors.join("；")}</span> : null}
        <RefreshButton label="更新信用與交易資格" loading={loading} onClick={() => void refresh()} />
    </div>;
    if (!data) return <div className={panel.panelBody}>{control}<div className={dock.emptyState}>
        <AsyncStatus phase={error ? 'error' : 'loading'} text={error ? '信用與交易資格無法取得' : '載入信用與交易資格…'} />
    </div></div>;

    const items: { label: string; value: string; warn?: boolean }[] = [
        {
            label: '處置',
            value: data.punished === null ? UNCONFIRMED : data.punished ? '⚠ 處置股' : '正常',
            warn: data.punished === true,
        },
        {
            label: '當沖資格',
            value:
                contract.day_trade === 'Yes'
                    ? '可當沖'
                    : contract.day_trade === 'OnlyBuy'
                      ? '僅可先買'
                      : '不可當沖',
            warn: contract.day_trade !== 'Yes',
        },
    ];
    items.push(
        {
            label: '融資成數 / 餘額單位',
            value: data.credit ? creditText(data.credit.margin_loan_ratio, data.credit.margin_unit) : UNCONFIRMED,
        },
        {
            label: '融券成數 / 餘額單位',
            value: data.credit ? creditText(data.credit.short_margin_ratio, data.credit.short_unit) : UNCONFIRMED,
        },
    );
    items.push(
        {
            label: '融資餘額(契約)',
            value: fmtInt(contract.margin_trading_balance),
        },
        {
            label: '融券餘額(契約)',
            value: fmtInt(contract.short_selling_balance),
        },
    );
    const room = data.shortSource?.short_stock_source;
    items.push({
        label: '融券券源（公司剩餘）',
        value: typeof room !== 'number' ? UNCONFIRMED : room === 0 ? `0${MAYBE_MISSING}` : fmtInt(room),
    });

    return (
        <div className={panel.panelBody}>{control}
            <div className={dock.accountGrid}>
                {items.map((it) => (
                    <div key={it.label} className={dock.statCard}>
                        <span className={dock.statCardLabel}>{it.label}</span>
                        <span
                            className={`${dock.statCardValue} ${
                                it.warn ? panel.statusText.err : ''
                            }`}
                            style={{ fontSize: '0.85rem' }}
                        >
                            {it.value}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}
