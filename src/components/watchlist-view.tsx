import {
    ALargeSmall, ArrowDown, ArrowUp, ChartSpline, Grid3X3, LayoutGrid, LayoutPanelLeft, List, RotateCcw,
    Rows3, Rows4, SlidersHorizontal, Table2, type LucideIcon,
} from 'lucide-react';
import type { ComponentProps } from 'react';
import { Dialog, Menu, Segmented, Switch, Tooltip } from '../ui';
import { labels, priorities, type Priority, type RowMode } from '../lib/watchlist-layout';
import { saveView, writeWatchPrefs, type ViewMode, type WatchPrefs } from '../lib/watchlist-prefs';
import { button, checkbox, icon, iconButton } from './controls.css';
import * as css from './watchlist.css';

const modes: Record<ViewMode, [LucideIcon, string, string]> = {
    list: [Rows3, '標準條列', '名稱、走勢、價格，面板寬了自動加欄'],
    compact: [List, '緊湊條列', '一行一檔，同樣高度多看約四成'],
    expanded: [Rows4, '雙行列', '第二行放買賣、高低與量，窄面板適用'],
    table: [Table2, '欄位表', '欄位自己挑，可左右捲動'],
    big: [ALargeSmall, '大字條列', '字大、只留三欄，離螢幕遠也清楚'],
    chart: [LayoutPanelLeft, '多筆走勢格', '每檔旁邊就是今天走勢，當沖看線型'],
    grid: [LayoutGrid, '報價方格', '方格排開、價格最大，檔數不多時好掃'],
    heat: [Grid3X3, '色塊熱圖', '整份清單誰強誰弱，一眼看完'],
};
const available: RowMode[] = ['list', 'compact', 'expanded', 'big'];

export function Tool({ label, glyph: Glyph, ...props }: ComponentProps<'button'> & { label: string; glyph: LucideIcon }) {
    return <Tooltip label={label}>
        <button type="button" aria-label={label} className={iconButton()} {...props}>
            <Glyph className={icon.sm} aria-hidden />
        </button>
    </Tooltip>;
}

function Thumbnail({ mode }: { mode: RowMode }) {
    const count = mode === 'compact' ? 5 : mode === 'big' ? 2 : 3;
    return <span className={css.thumbnail} data-mode={mode}>
        {Array.from({ length: count }, (_, i) => <span key={i}>
            <i />{mode === 'list' && <ChartSpline className={icon.inline} aria-hidden />}<i /><i />
        </span>)}
    </span>;
}

export function ViewMenu({ id, prefs, settings, setSettings }: {
    id: string; prefs: WatchPrefs; settings: boolean; setSettings: (next: boolean) => void;
}) {
    const { mode, config, primary, logo } = prefs;
    const [Glyph, title] = modes[mode];
    const auto = mode === 'list' || mode === 'compact';
    const change = (patch: Partial<typeof config>) => saveView(id, mode, { ...config, ...patch });
    const columns = config.columns;
    function shift(key: Priority, delta: number) {
        const next = columns.filter(col => col !== key);
        next.splice(columns.indexOf(key) + delta, 0, key);
        change({ columns: next });
    }
    const reset = () => saveView(id, 'list', { spark: true, columns: [...priorities] });
    const applyAll = () => saveView(id, mode, config, true);
    return <>
        <Menu label="呈現方式" triggerLabel={`呈現方式：${title}`} tooltip triggerClassName={iconButton()}
            trigger={<Glyph className={icon.sm} aria-hidden />} disabled={!id} align="end"
            groups={[
                { label: '呈現方式', value: mode, onChange: value => saveView(id, value as RowMode, config),
                    radios: available.map(value => ({
                        value, label: modes[value][1], description: modes[value][2], icon: <Thumbnail mode={value} />,
                    })) },
                { items: [
                    { key: 'settings', icon: <SlidersHorizontal className={icon.sm} />, label: '呈現設定…', onSelect: () => setSettings(true) },
                    { key: 'this', label: '套用到這份清單', onSelect: () => saveView(id, mode, config) },
                    { key: 'all', label: '套用到所有清單', description: '取代各清單的呈現方式與欄位設定', onSelect: applyAll },
                    { key: 'reset', icon: <RotateCcw className={icon.sm} />, label: '恢復預設', onSelect: reset },
                ] },
            ]} />
        <Dialog title={`呈現設定 · ${title}`} open={settings} onClose={() => setSettings(false)}
            actions={<>
                <button className={button({ tone: 'ghost' })} onClick={reset}>恢復預設</button>
                <button className={button()} onClick={applyAll}>套用到所有清單</button>
                <button className={button({ tone: 'primary' })} onClick={() => setSettings(false)}>完成</button>
            </>}>
            <div className={css.setting}>第一行（所有清單）
                <Segmented label="第一行" value={primary} onChange={value => writeWatchPrefs({ primary: value })}
                    options={[{ value: 'auto', label: '自動' }, { value: 'name', label: '名稱' }, { value: 'code', label: '代碼' }]} />
            </div>
            {auto && <>
                <label className={css.setting}>公司標誌（所有清單）
                    <Switch label="公司標誌" checked={logo} onChange={v => writeWatchPrefs({ logo: v ? 'on' : 'off' })} />
                </label>
                <label className={css.setting}>走勢線
                    <Switch label="走勢線" checked={config.spark} onChange={spark => change({ spark })} />
                </label>
                <p>加欄順序（成交、漲跌幅固定）</p>
                {[...columns, ...priorities.filter(col => !columns.includes(col))].map((key, index) => {
                    const name = key === 'bidAsk' ? '買進／賣出' : labels[key];
                    const checked = columns.includes(key);
                    return <div key={key} className={css.setting}>
                        <label className={css.checkLabel}>
                            <input type="checkbox" className={checkbox} checked={checked}
                                onChange={() => change({ columns: checked ? columns.filter(c => c !== key) : [...columns, key] })} />
                            {name}
                        </label>
                        {checked && <span>
                            <Tool label={`上移${name}`} glyph={ArrowUp} disabled={index === 0} onClick={() => shift(key, -1)} />
                            <Tool label={`下移${name}`} glyph={ArrowDown} disabled={index === columns.length - 1} onClick={() => shift(key, 1)} />
                        </span>}
                    </div>;
                })}
            </>}
        </Dialog>
    </>;
}
