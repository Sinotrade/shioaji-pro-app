import { BriefcaseBusiness, ChevronDown, Wallet } from 'lucide-react';
import { brokerLabel, useBranchNames } from '../lib/broker-branch';
import { maskAccountId, usePrivacyMode } from '../lib/privacy';
import { HOLDINGS_ID, type WatchlistHoldings } from '../lib/watchlist-holdings';
import { Menu } from '../ui';
import { AsyncStatus } from './async-status';
import { button, icon, tag } from './controls.css';
import * as css from './watchlist.css';

export const holdingsChoice = {
    value: HOLDINGS_ID, label: '庫存', description: '依持倉自動更新，唯讀',
    icon: <BriefcaseBusiness className={icon.sm} aria-hidden />,
};

export const serverListLabel = (name: string) => name === '庫存' ? '庫存（自選）' : name;

export function HoldingsAccounts({ holdings }: { holdings: WatchlistHoldings }) {
    const privacy = usePrivacyMode();
    const branchNames = useBranchNames();
    const radios = [
        { value: '', label: '全部帳號' },
        ...holdings.options.map(({ account, value }) => {
            const market = account.account_type === 'H' ? '美股' : account.account_type === 'F' ? '期貨' : '證券';
            return { value, label: `${market} ${brokerLabel(account.broker_id, branchNames)}-${maskAccountId(account.account_id, privacy)}` };
        }),
    ];
    if (!holdings.options.length) return null;
    return <div className={css.addRow}>
        <Menu label="庫存帳號" triggerClassName={button({ tone: 'outline', size: 'sm' })}
            trigger={<><Wallet className={icon.sm} aria-hidden />
                <span className={css.name}>{radios.find(o => o.value === holdings.selected)?.label}</span>
                <ChevronDown className={icon.sm} aria-hidden /></>}
            groups={[{ value: holdings.selected, onChange: holdings.select, radios }]} />
        <span className={tag({ tone: 'outline' })}>唯讀</span>
    </div>;
}

/** 狀態列在清單上方；有列時的背景更新由 watchlist.tsx 放在列的後面，列不會跟著上下移動 */
export function HoldingsStatus({ phase, loading, error, hasRows, retained, reconcile, retry }: {
    phase: WatchlistHoldings['phase']; loading: boolean; error: boolean; hasRows: boolean; retained: boolean; reconcile: boolean; retry(): void;
}) {
    if (phase === 'signedOut') return <AsyncStatus phase="idle" text="未登入，請先登入查看庫存" className={css.loadingHint} />;
    if (error) {
        const problem = reconcile ? '待對帳' : '查詢失敗';
        const message = phase === 'partial' ? `部分帳號庫存${problem}` : phase === 'error' ? `庫存${problem}` : '庫存商品資料讀取失敗';
        return <AsyncStatus phase="error" className={css.loadingHint}
            text={hasRows && retained ? `${message}，保留上次取得的資料` : message}
            action={<button className={button({ size: 'sm' })} onClick={retry}>重試</button>} />;
    }
    if (loading) return hasRows ? null : <AsyncStatus phase="loading" text="載入庫存…" className={css.loadingHint} />;
    if (phase === 'empty') return <AsyncStatus phase="empty" text="目前沒有持倉" className={css.loadingHint} />;
    return null;
}
