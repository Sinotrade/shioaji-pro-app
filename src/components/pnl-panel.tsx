import { canTrade } from '../lib/account-tradable';
import { RefreshButton } from './refresh-button';
// src/components/pnl-panel.tsx — realized P&L analytics (30 days)

import { Download } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useQuery } from '../hooks/use-query';
import { useAccounts } from '../lib/account-store';
import { apiPost } from '../lib/api';
import { createAccountQuery } from '../lib/account-query';
import type { Account } from '../lib/types/portfolio';
import { maskMoney, usePrivacyMoney } from '../lib/privacy';
import { buildRealizedCsv, lookupRealizedNames, realizedFileName, saveRealizedCsv } from '../lib/realized-export';
import { resolveRealizedName } from '../lib/realized-name';
import { notify } from '../lib/trade';
import { fmtInt, fmtMoney, fmtNum, fmtSigned } from '../lib/utils/format';
import { dateStrOffset } from '../lib/utils/kbars';
import * as dock from './bottom-dock.css';
import * as panel from './panel.css';
import * as styles from './pnl-panel.css';
import * as controlStyles from './controls.css';
import { AsyncStatus } from './async-status';
import { AccountQueryFailure } from './account-query-failure';
import { classifyAccountQueryError } from '../lib/trading-limits-error';
import { noAccountPermissionText, permissionKindOnly } from '../lib/trade-permission';
import { useServerInfo } from '../lib/server-info-store';
import { UsRealizedPnlSection } from './us-account-panels';
import type { ProfitLoss } from '../lib/shioaji';
import { twIsoDate } from '../lib/tw-account-detail';
import { profitLossCacheKey, withProfitLossCache } from '../lib/profit-loss-cache-lock';
import { TwRealizedTable, type TwRealizedRow } from './tw-account-detail';
import { futuresCostTotal, STOCK_NET_NOTE } from '../lib/realized-cost';

interface PnlRow extends TwRealizedRow {
    /** YYYY-MM-DD（期貨回 YYYYMMDD、股票回 YYYY-MM-DD，統一後才能排序） */
    date: string;
    pnl: number;
}

async function fetchPnl(accounts: Account[]): Promise<PnlRow[]> {
    const query = createAccountQuery();
    const rows: PnlRow[] = [];
    for (const account of accounts) {
        const market = account.account_type as 'S' | 'F';
        // 和沖銷明細共用 sidecar 的 profit_loss 快取：同帳戶依序執行
        const result = await query.read(market, account, current => withProfitLossCache(profitLossCacheKey(current, market), () => apiPost<ProfitLoss[]>('/api/v1/portfolio/profit_loss', {
            begin_date: dateStrOffset(30), end_date: dateStrOffset(0),
            account_type: current.account_type, broker_id: current.broker_id,
            // 股票用股數（Share）：Common 會把零股截成 0 張；損益金額不受 unit 影響
            account_id: current.account_id, ...(current.account_type === 'S' ? { unit: 'Share' } : {}),
        }, { beforeDispatch: query.assertCurrent })));
        for (const r of result) rows.push({ account, market, row: r, date: twIsoDate(r.date), pnl: Number(r.pnl) || 0 });
    }
    return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function EquityCurve({ rows }: { rows: PnlRow[] }) {
    if (rows.length < 2) return null;
    // cumulative by trade order
    const cum: number[] = [];
    let acc = 0;
    for (const r of rows) {
        acc += r.pnl;
        cum.push(acc);
    }
    const w = 100;
    const h = 36;
    const min = Math.min(0, ...cum);
    const max = Math.max(0, ...cum);
    const span = max - min || 1;
    const pts = cum
        .map(
            (v, i) =>
                `${((i / (cum.length - 1)) * w).toFixed(2)},${(h - ((v - min) / span) * h).toFixed(2)}`,
        )
        .join(' ');
    const zeroY = h - ((0 - min) / span) * h;
    const last = cum[cum.length - 1] ?? 0;
    return (
        <svg
            viewBox={`0 0 ${w} ${h}`}
            preserveAspectRatio='none'
            className={styles.curve}
        >
            <line
                x1='0'
                y1={zeroY}
                x2={w}
                y2={zeroY}
                className={styles.zeroLine}
            />
            <polyline
                points={pts}
                fill='none'
                strokeWidth='1.5'
                className={last >= 0 ? styles.curveUp : styles.curveDown}
            />
        </svg>
    );
}

export function PnlPanel() {
    const { accounts } = useAccounts();
    const privMoney = usePrivacyMoney();
    const tradable = accounts.filter(a => canTrade(a) && ['S', 'F'].includes(a.account_type));
    // 美股（H）另列 USD，不和台幣相加
    const usAccts = accounts.filter(a => canTrade(a) && a.account_type === 'H');
    const usSection = usAccts.length > 0 ? <UsRealizedPnlSection accounts={usAccts} /> : null;
    const key = tradable.map(a => `${a.account_type}:${a.broker_id}:${a.account_id}`).join(',');
    const { data, error, loading, refresh, updatedAt } = useQuery<PnlRow[]>(
        useCallback(() => fetchPnl(tradable), [key]), `pnl-30d:${key}`, tradable.length > 0, tradable,
    );
    // 已實現損益經券商 TKAP01 損益後台／r6：夜間偶發 503、6044（裸 500）、AS400 未連線
    // 是暫時性／未開放，灰字＋原始訊息放 title；其他才是查詢失敗
    // 模擬環境不走券商後台，錯誤照舊（不分類）
    const sim = useServerInfo()?.simulation === true;
    // 403（金鑰沒有權限）模擬環境也一樣要說明
    const errorKind = sim ? permissionKindOnly(error) : classifyAccountQueryError(error);
    const controls = <div className={panel.refreshToolbar}>
        {error && data && (errorKind
            ? <span role="status" className={dock.acctHint} title={error}>
                {errorKind === 'permission' ? noAccountPermissionText('損益') : errorKind === 'unavailable' ? '券商損益服務目前未開放' : '券商暫時查不到資料'}，保留上次資料
            </span>
            : <span role="status">查詢失敗，保留上次資料：{error}</span>)}
        <RefreshButton label="更新已實現損益" loading={loading} disabled={tradable.length === 0} onClick={() => void refresh()} />
    </div>;
    const rows = data ?? [];
    // 匯出已實現損益（#405）：畫面上這份 30 日明細，一列一筆。資料不完整（查詢中，或上次更新失敗、
    // 畫面是保留的舊資料）時不能匯出；期貨列缺手續費或稅仍可匯出，該欄留空
    const [exporting, setExporting] = useState(false);
    const exportRealized = async () => {
        if (exporting || loading || error || rows.length === 0) return;
        setExporting(true);
        try {
            const names = await lookupRealizedNames(rows, resolveRealizedName);
            const saved = await saveRealizedCsv(buildRealizedCsv(rows, names), realizedFileName(new Date()));
            if (saved) notify({ kind: 'ok', title: `已匯出已實現損益 ${fmtInt(rows.length)} 筆`, body: saved });
        } catch (reason) {
            notify({ kind: 'err', title: '已實現損益匯出失敗', body: reason instanceof Error ? reason.message : String(reason) });
        } finally {
            setExporting(false);
        }
    };
    const total = rows.reduce((s, r) => s + r.pnl, 0);
    // 期貨／選擇權列的手續費、期交稅（#405）；證券列 SDK 不分列
    const cost = futuresCostTotal(rows.filter(r => r.market === 'F').map(r => r.row));
    const net = total - cost.fee - cost.tax;
    const hasStock = rows.some(r => r.market === 'S');
    const wins = rows.filter((r) => r.pnl > 0);
    const losses = rows.filter((r) => r.pnl < 0);
    const winRate = rows.length
        ? (wins.length / rows.length) * 100
        : 0;
    const avgWin = wins.length
        ? wins.reduce((s, r) => s + r.pnl, 0) / wins.length
        : 0;
    const avgLoss = losses.length
        ? losses.reduce((s, r) => s + r.pnl, 0) / losses.length
        : 0;

    if (rows.length === 0) {
        return (
            <div className={panel.panelBody}>{controls}<div className={dock.emptyState}>
                {error && !data && !loading ? <AccountQueryFailure what='損益' error={error} kind={errorKind} onRetry={() => void refresh()} /> : <AsyncStatus
                    phase={loading && !data ? 'loading' : data ? 'empty' : 'idle'}
                    text={loading && !data ? '載入已實現損益…' : data ? '近 30 日無已實現損益' : '尚無帳戶資料'}
                />}
            </div>{usSection}</div>
        );
    }

    const dir = total > 0 ? 'up' : total < 0 ? 'down' : 'flat';
    return (
        <div className={panel.panelBody}>{controls}
            <div className={styles.summary}>
                <div className={styles.bigStat}>
                    <span className={styles.bigLabel}>30 日已實現損益</span>
                    <span
                        className={`${styles.bigValue} ${panel.dirText[dir]}`}
                    >
                        {maskMoney(fmtSigned(total, 0), privMoney)}
                    </span>
                </div>
                <EquityCurve rows={rows} />
            </div>
            {cost.rows + cost.missing > 0 && (
                <div className={styles.costLine}>
                    <span>
                        淨損益{' '}
                        {/* 有期貨列缺費稅時合計不完整，不顯示看似精確的淨額 */}
                        {cost.missing > 0 ? '—' : (
                            <span className={`${styles.costNet} ${panel.dirText[net > 0 ? 'up' : net < 0 ? 'down' : 'flat']}`}>
                                {maskMoney(fmtSigned(net, 0), privMoney)}
                            </span>
                        )}
                    </span>
                    <span>手續費 {cost.missing > 0 ? '—' : maskMoney(fmtNum(cost.fee, { max: 2 }), privMoney)}</span>
                    <span>期交稅 {cost.missing > 0 ? '—' : maskMoney(fmtNum(cost.tax, { max: 2 }), privMoney)}</span>
                    {hasStock && <span>{STOCK_NET_NOTE}</span>}
                </div>
            )}
            <div className={dock.accountGrid}>
                <div className={dock.statCard}>
                    <span className={dock.statCardLabel}>筆數 / 勝率</span>
                    <span className={dock.statCardValue}>
                        {rows.length} 筆 · {winRate.toFixed(0)}%
                    </span>
                </div>
                <div className={dock.statCard}>
                    <span className={dock.statCardLabel}>平均獲利</span>
                    <span
                        className={`${dock.statCardValue} ${panel.dirText.up}`}
                    >
                        {maskMoney(fmtMoney(Math.round(avgWin)), privMoney)}
                    </span>
                </div>
                <div className={dock.statCard}>
                    <span className={dock.statCardLabel}>平均虧損</span>
                    <span
                        className={`${dock.statCardValue} ${panel.dirText.down}`}
                    >
                        {maskMoney(fmtMoney(Math.round(avgLoss)), privMoney)}
                    </span>
                </div>
                <div className={dock.statCard}>
                    <span className={dock.statCardLabel}>賺賠比</span>
                    <span className={dock.statCardValue}>
                        {avgLoss !== 0
                            ? Math.abs(avgWin / avgLoss).toFixed(2)
                            : '—'}
                    </span>
                </div>
            </div>
            <section aria-label='台股已實現損益明細' className={dock.acctSection}>
                <div className={dock.usNote}>
                    <span>台股 30 日已實現損益（點列展開沖銷明細）</span>
                    <span className={dock.batchSpacer} />
                    {error && !loading && <span>更新成功後才能匯出</span>}
                    <button
                        type='button'
                        className={controlStyles.button({ tone: 'ghost', size: 'sm' })}
                        disabled={exporting || loading || !!error}
                        aria-busy={exporting}
                        onClick={() => void exportRealized()}
                    >
                        <Download className={controlStyles.icon.inline} aria-hidden /> 匯出損益
                    </button>
                </div>
                <TwRealizedTable rows={[...rows].reverse()} priv={privMoney} version={updatedAt ?? 0} />
            </section>
            {usSection}
        </div>
    );
}
