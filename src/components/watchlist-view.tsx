import {
    ALargeSmall, ArrowDown, ArrowUp, ChartSpline, Grid3X3, LayoutGrid, LayoutPanelLeft, List, RotateCcw, GripVertical, Plus,
    Rows3, Rows4, SlidersHorizontal, Table2, type LucideIcon,
} from 'lucide-react';
import { useRef, useState, type ComponentProps } from 'react';
import { Collapsible, RadioGroup, Dialog, Menu, Segmented, Switch, Tooltip } from '../ui';
import { labels, optionalColumns, quoteColumns, type Column, type Priority, type RowMode } from '../lib/watchlist-layout';
import { resetView, savedConfig, saveView, type ViewMode, type WatchPrefs } from '../lib/watchlist-prefs';
import { button, icon, iconButton, input, radio, radioItem, tag } from './controls.css';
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
const available: RowMode[] = ['list', 'compact', 'expanded', 'table', 'big', 'chart', 'grid'];

export function Tool({ label, glyph: Glyph, ...props }: ComponentProps<'button'> & { label: string; glyph: LucideIcon }) {
    return <Tooltip label={label}>
        <button type="button" aria-label={label} className={iconButton()} {...props}>
            <Glyph className={icon.sm} aria-hidden />
        </button>
    </Tooltip>;
}

function Thumbnail({ mode }: { mode: RowMode }) {
    const count = mode === 'compact' ? 5 : mode === 'big' || mode === 'chart' || mode === 'grid' ? 2 : 3;
    return <span className={css.thumbnail} data-mode={mode}>
        {Array.from({ length: count }, (_, i) => <span key={i}>
            <i />{(mode === 'list' || mode === 'chart') && <ChartSpline className={icon.inline} aria-hidden />}<i /><i />{mode === 'table' && <><i /><i /></>}
        </span>)}
    </span>;
}

type Config = WatchPrefs['config'];
type Change = (patch: Partial<Config>) => void;

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
    return <label className={css.setting}>{label}<Switch label={label} checked={checked} onChange={onChange} /></label>;
}

function Columns<T extends Column | Priority>({ choices, columns, onChange, required }: {
    choices: readonly T[]; columns: T[]; onChange: (next: T[]) => void; required?: boolean;
}) {
    const dragging = useRef<T | null>(null);
    function move(key: T, index: number) {
        const next = columns.filter(col => col !== key);
        next.splice(index, 0, key);
        onChange(next);
    }
    return <div className={css.settingsBox}>
        {[...columns, ...choices.filter(col => !columns.includes(col))].map((key, index) => {
            const name = key === 'bidAsk' ? '買進／賣出' : labels[key as Column];
            const checked = index < columns.length;
            const locked = required && checked && columns.length === 1;
            const toggle = () => onChange(checked ? columns.filter(c => c !== key) : [...columns, key]);
            return <div key={key} className={css.setting} draggable={checked}
                onDragStart={e => { dragging.current = key; e.dataTransfer.setData('text/plain', key); }}
                onDragEnd={() => { dragging.current = null; }}
                onDragOver={e => { if (checked && dragging.current) e.preventDefault(); }}
                onDrop={e => {
                    e.preventDefault();
                    if (checked && dragging.current) move(dragging.current, index);
                    dragging.current = null;
                }}>
                {checked && <GripVertical className={icon.sm} aria-hidden />}
                <span className={css.columnName} onClick={() => { if (!locked) toggle(); }}>{name}</span>
                {checked && <>
                    <Tool label={`上移${name}`} glyph={ArrowUp} disabled={index === 0} onClick={() => move(key, index - 1)} />
                    <Tool label={`下移${name}`} glyph={ArrowDown} disabled={index === columns.length - 1} onClick={() => move(key, index + 1)} />
                </>}
                <Switch label={name} checked={checked} disabled={locked} onChange={toggle} />
            </div>;
        })}
    </div>;
}

function TableSettings({ config, change }: { config: Config; change: Change }) {
    const { tableGroups: groups, tableGroup: index, symbolWidth } = config;
    const current = groups[index]!;
    function update(patch: Partial<typeof current>) {
        change({ tableGroups: groups.map((g, i) => i === index ? { ...g, ...patch } : g) });
    }
    function shift(delta: number) {
        const next = groups.slice();
        next.splice(index, 1);
        next.splice(index + delta, 0, current);
        change({ tableGroups: next, tableGroup: index + delta });
    }
    return <>
        <div className={css.setting}>欄位組
            <button className={button({ tone: 'ghost', size: 'sm' })} onClick={() => change({
                tableGroups: [...groups, { name: `自訂 ${groups.length + 1}`, columns: ['price', 'chg', 'pct'] }],
                tableGroup: groups.length,
            })}><Plus className={icon.sm} aria-hidden />新增欄位組</button>
        </div>
        <div className={css.settingsBox}>
            <RadioGroup label="欄位組" value={String(index)} onChange={v => change({ tableGroup: Number(v) })}
                itemClassName={radioItem} dotClassName={() => `${radio} ${css.groupDot}`}
                items={groups.map((g, i) => ({ value: String(i), content: <span className={css.group}>
                    <span>{g.name || '未命名'} {index === i && <span className={tag({ tone: 'accent' })}>使用中</span>}</span>
                    <span className={css.chips}>{g.columns.map(c => <span className={tag()} key={c}>{labels[c]}</span>)}</span>
                </span> }))} />
        </div>
        <Collapsible label="編輯目前欄位組" triggerClassName={button({ tone: 'ghost' })}>
            <div className={css.setting}>
                <input className={`${input()} ${css.addInput}`} value={current.name} aria-label="欄位組名稱" maxLength={24}
                    onChange={e => update({ name: e.target.value })} />
                <Tool label="上移欄位組" glyph={ArrowUp} disabled={!index} onClick={() => shift(-1)} />
                <Tool label="下移欄位組" glyph={ArrowDown} disabled={index === groups.length - 1} onClick={() => shift(1)} />
            </div>
            <Columns choices={Object.keys(labels) as Column[]} columns={current.columns} required onChange={columns => update({ columns })} />
        </Collapsible>
        <div className={css.setting}>商品欄寬
            <Segmented label="商品欄寬" value={symbolWidth} onChange={symbolWidth => change({ symbolWidth })}
                options={[{ value: 'narrow', label: '窄' }, { value: 'standard', label: '標準' }, { value: 'wide', label: '寬' }]} />
        </div>
    </>;
}

function CardSettings({ config, change, chart }: { config: Config; change: Change; chart: boolean }) {
    const { session, chartType, chartColumns, gridColumns, chartVolume, gridVolume } = config;
    return <>
        {chart && <>
            <div className={css.setting}>期貨走勢時段
                <Segmented label="期貨走勢時段" value={session} onChange={session => change({ session })}
                    options={[{ value: 'day', label: '只看日盤' }, { value: 'all', label: '全盤' }]} />
            </div>
            <div className={css.setting}>走勢圖
                <Segmented label="走勢圖" value={chartType} onChange={chartType => change({ chartType })}
                    options={[{ value: 'intraday', label: '當日分時' }, { value: 'daily', label: '日 K' }]} />
            </div>
        </>}
        <Toggle label={chart ? '顯示單量、總量' : '顯示總量'} checked={chart ? chartVolume : gridVolume}
            onChange={v => change(chart ? { chartVolume: v } : { gridVolume: v })} />
        <div className={css.setting}>欄數
            <Segmented label="欄數" value={chart ? chartColumns : gridColumns}
                onChange={n => change(chart ? { chartColumns: n } : { gridColumns: n })}
                options={(chart ? [0, 1, 2, 3] : [0, 2, 3, 4, 5]).map(n => ({ value: n, label: n ? String(n) : '自動' }))} />
        </div>
        <div className={css.help}>{chart ? '自動分欄時，面板寬 600px 起排兩欄，980px 起排三欄。' : '每格至少 118px，空間不足會減少欄數。'}</div>
    </>;
}

export function ViewMenu({ id, prefs, settings, setSettings }: {
    id: string; prefs: WatchPrefs; settings: boolean; setSettings: (next: boolean) => void;
}) {
    const { mode, config, primary, logo } = prefs;
    const [Glyph, title] = modes[mode];
    const [all, setAll] = useState(false);
    const change: Change = patch => saveView(id, mode, { ...savedConfig(id, all), ...patch }, all);
    const scope = (applyAll: boolean) => {
        setAll(applyAll);
        saveView(id, mode, savedConfig(id, applyAll), applyAll);
    };
    const reset = () => resetView(id, all, prefs.defaults);
    const first = <div className={css.setting}>第一行
        <Segmented label="第一行" value={primary} onChange={primary => change({ primary })}
            options={[{ value: 'auto', label: '自動' }, { value: 'name', label: '名稱' }, { value: 'code', label: '代碼' }]} />
    </div>;
    const compact = mode === 'compact';
    const size = <div className={css.setting}>標誌大小
        <Segmented label="標誌大小" value={config.logoSize} onChange={logoSize => change({ logoSize })}
            options={[{ value: 'small', label: '小' }, { value: 'standard', label: '標準' }, { value: 'large', label: '大' }]} />
    </div>;
    return <>
        <Menu label="呈現方式" triggerLabel={`呈現方式：${title}`} tooltip triggerClassName={iconButton()}
            trigger={<Glyph className={icon.sm} aria-hidden />} disabled={!id} align="end"
            groups={[
                { label: '呈現方式', value: mode, onChange: value => saveView(id, value as RowMode, savedConfig(id, all), all),
                    radios: available.map(value => ({
                        value, label: modes[value][1], description: modes[value][2], icon: <Thumbnail mode={value} />,
                    })) },
                { items: [
                    { key: 'settings', icon: <SlidersHorizontal className={icon.sm} />, label: '呈現設定…', onSelect: () => setSettings(true) },
                    { key: 'this', label: '套用到這份清單', checked: !all, onSelect: () => scope(false) },
                    { key: 'all', label: '套用到所有清單', checked: all, description: '取代各清單的呈現方式與欄位設定', onSelect: () => scope(true) },
                    { key: 'reset', icon: <RotateCcw className={icon.sm} />, label: '恢復預設', onSelect: reset },
                ] },
            ]} />
        <Dialog title={`呈現設定 · ${title}`} open={settings} onClose={() => setSettings(false)}
            actions={<div className={css.footer}>
                套用到
                <Segmented label="套用到" value={all ? 'all' : 'list'} onChange={v => scope(v === 'all')}
                    options={[{ value: 'list', label: '這份清單' }, { value: 'all', label: '所有清單' }]} />
                <button className={button({ tone: 'ghost' })} onClick={reset}><RotateCcw className={icon.md} aria-hidden />恢復預設</button>
            </div>}>
            {mode === 'table' && <TableSettings config={config} change={change} />}
            {(mode === 'chart' || mode === 'grid') && <CardSettings config={config} change={change} chart={mode === 'chart'} />}
            {first}
            <div className={css.help}>自動時，美股先顯示代碼，其他商品先顯示名稱。</div>
            {(mode === 'list' || compact) && <>
                <Toggle label="公司標誌" checked={compact ? config.compactLogo : logo}
                    onChange={value => change(compact ? { compactLogo: value } : { logo: value })} />
                {!compact && logo && size}
                <Toggle label="走勢線" checked={compact ? config.compactSpark : config.spark}
                    onChange={value => change(compact ? { compactSpark: value } : { spark: value })} />
                <div className={css.setting}>加欄順序（成交、漲跌幅固定）</div>
                <Columns choices={optionalColumns} columns={compact ? config.compactColumns : config.columns}
                    onChange={columns => change(compact ? { compactColumns: columns } : { columns })} />
            </>}
            {mode === 'big' && <Toggle label="公司標誌" checked={logo} onChange={logo => change({ logo })} />}
            {mode === 'big' && <Toggle label="顯示漲跌金額" checked={config.bigChange} onChange={bigChange => change({ bigChange })} />}
            {mode === 'expanded' && <>
                <div className={css.setting}>第二行欄位</div>
                <Columns choices={quoteColumns.filter(col => !['chg', 'pct', 'price'].includes(col))}
                    columns={config.details} onChange={details => change({ details })} />
            </>}
        </Dialog>
    </>;
}
