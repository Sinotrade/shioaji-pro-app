// src/design-gallery/gallery.tsx — 元件總覽與「既有下單面板 vs 新元件重組」對照（只在開發頁用，不改既有畫面）

import {
    Bell, Check, ChevronDown, Columns2, Copy, Download, Ellipsis, Hand, Lock, Minus, Orbit, Pencil, Plus, RefreshCw, Rows2, Search, Settings,
    ShieldAlert, ShieldCheck, Sparkle, SquareTerminal, Star, Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as c from '../components/controls.css';
import * as ot from '../components/order-ticket.css';
import * as panel from '../components/panel.css';
import { Orb } from '../components/orb';
import { PanelChrome } from '../components/panel-chrome';
import {
    buildSplitNode,
    Collapsible,
    collapseGroupLayout,
    collectLayoutGroupIds,
    Dialog,
    EditorTabs,
    HoverPopover,
    Menu,
    RadioGroup,
    replaceLeaf,
    RetainedPaneHost,
    Segmented,
    Select,
    Slider,
    Switch,
    TabGroupPanel,
    TabGroupSplitLayout,
    Tabs,
    updateSplitRatio,
    type EditorTabItem,
    type TabGroupLayoutNode,
    type TabSplitDirection,
} from '../ui';
import * as ui from '../ui/ui.css';
import { vars } from '../theme.css';
import * as g from './gallery.css';

const FONT_STEPS = [
    [1, 11, '角標、徽章、圖例'],
    [2, 12, '表格、清單、說明'],
    [3, 13, '預設：控制項、內文'],
    [4, 14, '面板內的強調數字'],
    [5, 16, '對話框標題'],
    [6, 18, '區塊大標'],
    [7, 20, '卡片主要數字'],
    [8, 24, '主報價大字'],
] as const;

const COLORS = [
    'background', 'panel', 'panelRaised', 'inset', 'muted', 'border', 'input',
    'foreground', 'mutedForeground', 'accent', 'accentForeground', 'ring', 'up', 'upSolid', 'down', 'downSolid',
    'warning', 'danger', 'dangerSolid', 'info', 'chart1', 'chart2', 'chart3', 'chart4', 'chart5', 'chart6',
] as const;

const QUOTES = [
    { code: '2330', name: '台積電', price: '1,085', chg: '+15', pct: '+1.40%', vol: '28,341', dir: 'up' },
    { code: '2317', name: '鴻海', price: '212.5', chg: '−3.5', pct: '−1.62%', vol: '41,902', dir: 'down' },
    { code: '2454', name: '聯發科', price: '1,420', chg: '0', pct: '0.00%', vol: '5,118', dir: 'flat' },
    { code: 'TXFL6', name: '台指期 12', price: '23,184', chg: '+126', pct: '+0.55%', vol: '96,417', dir: 'up' },
] as const;

function Card({ title, note, className, children }: { title: string; note?: string; className?: string; children: React.ReactNode }) {
    return (
        <section className={`${g.card} ${className ?? ''}`}>
            <div>
                <h2 className={g.cardTitle}>{title}</h2>
                {note && <p className={g.cardNote}>{note}</p>}
            </div>
            {children}
        </section>
    );
}

function Overview({ mode }: { mode: string }) {
    const [seg, setSeg] = useState('LMT');
    const [tab, setTab] = useState<'quote' | 'depth' | 'ticks'>('quote');
    const [sw1, setSw1] = useState(true);
    const [sw2, setSw2] = useState(false);
    const [rate, setRate] = useState(4);
    const [radio, setRadio] = useState('cash');
    const [sel, setSel] = useState<string | null>('tw');
    const [open, setOpen] = useState(false);
    return (
        <div className={g.page}>
            <header className={g.header}>
                <h1 className={g.h1}>Shioaji Pro 元件</h1>
                <span className={g.sub}>shadcn/ui new-york 的外觀 · 交易終端密度 · {mode === 'dark' ? '深色' : '淺色'} · 台式紅漲綠跌 · 字級 115%</span>
            </header>
            <div className={g.grid}>
                <Card title='字級（8 級）' note='預設字級 115% 時的 px；跟著字級設定縮放'>
                    <div className={g.col}>
                        {FONT_STEPS.map(([step, px, use]) => (
                            <div key={step} className={g.typeRow}>
                                <span className={g.typeMeta}>fontSize[{step}] · {px}px</span>
                                <span style={{ fontSize: vars.fontSize[step] }}>{use} <span className={g.mono}>1,085.00</span></span>
                            </div>
                        ))}
                    </div>
                </Card>

                <Card title='色彩' note='依用途命名；漲跌色跟著台式／國際配色翻轉' className={g.wide}>
                    <div className={g.swatches}>
                        {COLORS.map((name) => (
                            <div key={name} className={g.swatch}>
                                <div className={g.chip} style={{ background: vars.color[name] }} />
                                <span className={g.swatchName}>{name}</span>
                            </div>
                        ))}
                    </div>
                </Card>

                <Card title='按鈕 Button' note='tone × size；高度 24／28／32px' className={g.wide}>
                    <div className={g.row}>
                        <span className={g.rowLabel}>md</span>
                        <button type='button' className={c.button({ tone: 'primary' })}>儲存設定</button>
                        <button type='button' className={c.button()}>取消</button>
                        <button type='button' className={c.button({ tone: 'outline' })}>匯出</button>
                        <button type='button' className={c.button({ tone: 'ghost' })}>重設</button>
                        <button type='button' className={c.button({ tone: 'danger' })}>全部刪單</button>
                    </div>
                    <div className={g.row}>
                        <span className={g.rowLabel}>sm</span>
                        <button type='button' className={c.button({ tone: 'primary', size: 'sm' })}><Download size={12} aria-hidden />下載</button>
                        <button type='button' className={c.button({ size: 'sm' })}><RefreshCw size={12} aria-hidden />重新整理</button>
                        <button type='button' className={c.button({ tone: 'outline', size: 'sm' })}><Copy size={12} aria-hidden />複製</button>
                        <button type='button' className={c.button({ tone: 'ghost', size: 'sm' })}>更多</button>
                        <button type='button' className={c.button({ tone: 'danger', size: 'sm' })}><Trash2 size={12} aria-hidden />刪除</button>
                    </div>
                    <div className={g.row}>
                        <span className={g.rowLabel}>lg 買賣</span>
                        <button type='button' className={c.button({ tone: 'up', size: 'lg' })}>買進 Buy</button>
                        <button type='button' className={c.button({ tone: 'down', size: 'lg' })}>賣出 Sell</button>
                        <button type='button' className={c.button({ tone: 'outline', size: 'lg' })}>賣出 Sell</button>
                    </div>
                    <div className={g.row}>
                        <span className={g.rowLabel}>狀態</span>
                        <button type='button' className={c.button({ tone: 'primary' })} disabled>停用</button>
                        <button type='button' className={c.button({ tone: 'primary' })} aria-busy='true' aria-disabled='true'>處理中…</button>
                        <button type='button' className={c.button({ tone: 'outline' })} data-done=''>
                            <Check size={14} aria-hidden className={c.drawnCheck} />已儲存
                        </button>
                    </div>
                </Card>

                <Card title='圖示按鈕 IconButton' note='一定要有 aria-label；開啟狀態用 aria-pressed'>
                    <div className={g.row}>
                        <button type='button' className={c.iconButton()} aria-label='搜尋'><Search size={14} /></button>
                        <button type='button' className={c.iconButton()} aria-label='通知'><Bell size={14} /></button>
                        <button type='button' className={c.iconButton()} aria-label='設定'><Settings size={14} /></button>
                        <button type='button' className={c.iconButton()} aria-label='加入自選' aria-pressed='true'><Star size={14} /></button>
                        <button type='button' className={c.iconButton({ size: 'md', outline: true })} aria-label='減一檔'><Minus size={14} /></button>
                        <button type='button' className={c.iconButton({ size: 'md', outline: true })} aria-label='加一檔'><Plus size={14} /></button>
                        <button type='button' className={c.iconButton()} aria-label='鎖定' disabled><Lock size={14} /></button>
                    </div>
                </Card>

                <Card title='輸入框 Input' note='數字加 numeric：等寬、靠右；錯誤寫 aria-invalid'>
                    <div className={g.field}>
                        <label className={c.fieldLabel} htmlFor='g-name'>清單名稱</label>
                        <input id='g-name' className={c.input()} placeholder='例：半導體' />
                    </div>
                    <div className={g.row}>
                        <input aria-label='價格' className={c.input({ numeric: true, size: 'lg' })} defaultValue='1,085.00' inputMode='decimal' />
                        <input aria-label='數量' className={c.input({ numeric: true })} defaultValue='12' inputMode='numeric' />
                    </div>
                    <div className={g.field}>
                        <input aria-label='觸價' className={c.input({ numeric: true })} defaultValue='0' aria-invalid='true' aria-describedby='g-err' />
                        <span id='g-err' className={c.fieldError} data-on='' aria-live='polite'>價格要大於 0</span>
                    </div>
                    <div className={g.row}>
                        <input aria-label='小輸入框' className={c.input({ size: 'sm' })} placeholder='sm 24px' />
                        <input aria-label='停用' className={c.input()} placeholder='停用' disabled />
                    </div>
                </Card>

                <Card title='下拉選單 Select' note='只有文字用原生 select；選項有色塊用 src/ui 的 Select'>
                    <select aria-label='市場' className={c.select} defaultValue='TSE'>
                        <option value='TSE'>上市 TSE</option>
                        <option value='OTC'>上櫃 OTC</option>
                        <option value='FUT'>期貨 TAIFEX</option>
                    </select>
                    <Select
                        label='漲跌配色' value={sel} onChange={setSel} placeholder='選擇配色'
                        groups={[{ label: '配色', items: [
                            { value: 'tw', content: <span>台式：<span className={g.up}>紅漲</span><span className={g.down}>綠跌</span></span> },
                            { value: 'intl', content: <span>國際：綠漲紅跌</span> },
                        ] }]}
                    />
                    <div className={`${ui.selectPopup} ${g.staticLayer}`} role='presentation'>
                        <div className={ui.selectGroupLabel}>配色（展開時的樣子）</div>
                        <div className={ui.selectItem} data-selected=''>
                            <span className={ui.selectItemText}>台式：紅漲綠跌</span>
                            <span className={ui.selectCheck}><Check size={14} aria-hidden /></span>
                        </div>
                        <div className={ui.selectItem} data-highlighted=''>
                            <span className={ui.selectItemText}>國際：綠漲紅跌</span>
                        </div>
                    </div>
                </Card>

                <Card title='分段切換 Segmented／分頁 Tabs'>
                    <Segmented label='價別' value={seg} onChange={setSeg}
                        options={[{ value: 'LMT', label: 'LMT' }, { value: 'MKT', label: 'MKT' }, { value: 'MKP', label: 'MKP' }]} />
                    <Tabs label='報價分頁' orientation='horizontal' value={tab} onChange={setTab}
                        items={[{ value: 'quote', label: '報價' }, { value: 'depth', label: '五檔' }, { value: 'ticks', label: '明細' }]}
                        className={g.tabsRoot} listClassName={c.tabList} panelClassName={g.tabPanel}
                        tabClassName={(on) => c.tab({ on })} indicatorClassName={c.tabIndicator}>
                        {tab === 'quote' ? '報價內容' : tab === 'depth' ? '五檔內容' : '成交明細內容'}
                    </Tabs>
                </Card>

                <Card title='開關、滑桿、核取、單選'>
                    <label className={g.row}><Switch label='括號單' checked={sw1} onChange={setSw1} />括號單（開）</label>
                    <label className={g.row}><Switch label='閃電下單確認' checked={sw2} onChange={setSw2} />閃電下單確認（關）</label>
                    <label className={g.row}><Switch label='停用' checked disabled onChange={() => undefined} />停用</label>
                    <div className={g.row}>
                        <span className={g.rowLabel}>滑桿</span>
                        <span className={g.sliderCell}><Slider label='語速' value={rate} min={1} max={10} onChange={setRate} /></span>
                        <span className={g.rowLabel}>{rate}</span>
                    </div>
                    <div className={g.row}>
                        <span className={g.rowLabel}>停用</span>
                        <span className={g.sliderCell}><Slider label='停用' value={3} min={1} max={10} disabled onChange={() => undefined} /></span>
                        <span className={g.rowLabel}>3</span>
                    </div>
                    <label className={g.row}><input type='checkbox' className={c.checkbox} defaultChecked />顯示零股</label>
                    <label className={g.row}><input type='checkbox' className={c.checkbox} />只看自選</label>
                    <RadioGroup label='倉別' value={radio} onChange={setRadio} itemClassName={c.radioItem} dotClassName={() => c.radio}
                        items={[{ value: 'cash', content: '現股' }, { value: 'margin', content: '融資' }, { value: 'short', content: '融券', disabled: true }]} />
                </Card>

                <Card title='標籤 Badge'>
                    <div className={g.row}>
                        <span className={c.tag()}>委託中</span>
                        <span className={c.tag({ tone: 'outline' })}>ROD</span>
                        <span className={c.tag({ tone: 'accent' })}>自選</span>
                        <span className={c.tag({ tone: 'info' })}>資訊</span>
                        <span className={c.tag({ tone: 'danger' })}>正式</span>
                        <span className={c.tag({ tone: 'warning' })}>模擬</span>
                        <span className={c.tag({ tone: 'up' })}>漲停</span>
                        <span className={c.tag({ tone: 'down' })}>跌停</span>
                    </div>
                </Card>

                <Card title='對話框 Dialog' note='靜態預覽；按鈕開真的對話框'>
                    <div className={`${ui.dialog} ${g.staticLayer}`}>
                        <div className={ui.dialogHeader}>
                            <h3 className={ui.dialogTitle}>清除通知</h3>
                            <button type='button' className={c.iconButton()} aria-label='關閉'><span aria-hidden>✕</span></button>
                        </div>
                        <div className={ui.dialogBody}>清除這個帳戶的 24 則通知，清除後無法復原。</div>
                        <div className={ui.dialogActions}>
                            <button type='button' className={c.button({ tone: 'outline' })}>取消</button>
                            <button type='button' className={c.button({ tone: 'danger' })}>清除</button>
                        </div>
                    </div>
                    <div className={g.row}>
                        <button type='button' className={c.button({ tone: 'outline', size: 'sm' })} onClick={() => setOpen(true)}>開啟對話框</button>
                    </div>
                    <Dialog open={open} onClose={() => setOpen(false)} title='清除通知' actions={<>
                        <button type='button' className={c.button({ tone: 'outline' })} onClick={() => setOpen(false)}>取消</button>
                        <button type='button' className={c.button({ tone: 'danger' })} onClick={() => setOpen(false)}>清除</button>
                    </>}>
                        清除這個帳戶的 24 則通知，清除後無法復原。
                    </Dialog>
                </Card>

                <Card title='浮出內容 Popover／展開收合'>
                    <div className={`${ui.popup} ${g.staticLayer}`}>
                        <strong>括號單</strong>
                        <div className={g.muted}>成交後自動掛出停損與停利兩張單，一張成交另一張自動刪除。</div>
                    </div>
                    <span>說明：<HoverPopover label='看圖解'>括號單的圖解</HoverPopover></span>
                    <Collapsible label='進階設定' triggerClassName={g.collapsibleTrigger} panelClassName={g.collapsiblePanel}>
                        分倉、預設數量與快捷鍵
                    </Collapsible>
                </Card>

                <Card title='表格 Table' note='列高 24px、字級 12px；數字欄等寬靠右' className={g.wide}>
                    <table className={c.table}>
                        <thead>
                            <tr>
                                <th className={c.th}>代碼</th>
                                <th className={c.th}>名稱</th>
                                <th className={`${c.th} ${c.numCell}`}>成交</th>
                                <th className={`${c.th} ${c.numCell}`}>漲跌</th>
                                <th className={`${c.th} ${c.numCell}`}>幅度</th>
                                <th className={`${c.th} ${c.numCell}`}>總量</th>
                            </tr>
                        </thead>
                        <tbody>
                            {QUOTES.map((q, i) => {
                                const dir = q.dir === 'up' ? g.up : q.dir === 'down' ? g.down : g.muted;
                                return (
                                    <tr key={q.code} className={c.tr} aria-selected={i === 0 ? 'true' : undefined}>
                                        <td className={`${c.td} ${g.mono}`}>{q.code}</td>
                                        <td className={c.td}>{q.name}</td>
                                        <td className={`${c.td} ${c.numCell} ${dir}`}>{q.price}</td>
                                        <td className={`${c.td} ${c.numCell} ${dir}`}>{q.chg}</td>
                                        <td className={`${c.td} ${c.numCell} ${dir}`}>{q.pct}</td>
                                        <td className={`${c.td} ${c.numCell}`}>{q.vol}</td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </Card>

                <AgentStationKitCard />
                <TabGroupSplitCard />
            </div>
        </div>
    );
}

// ---- 編輯器式分頁與選單（Agent Station 面板用；外觀照 Agent Station 設計稿 1a、1b） ----

type Conv = 'c1' | 'c2' | 'c3' | 'c4' | 'c5' | 'c6';
type Perm = 'manual' | 'auto' | 'yolo';

const CONVS: Record<Conv, { title: string; prov: 'claude' | 'codex' | 'agy' }> = {
    c1: { title: '2330 法說會摘要', prov: 'claude' },
    c2: { title: 'TXF 夜盤策略回測', prov: 'codex' },
    c3: { title: '半導體族群掃描', prov: 'agy' },
    c4: { title: '期權部位檢查', prov: 'claude' },
    c5: { title: '自選清單整理', prov: 'codex' },
    c6: { title: '除權息行事曆', prov: 'agy' },
};

function ProvIcon({ prov }: { prov: 'claude' | 'codex' | 'agy' }) {
    return prov === 'claude' ? <Sparkle className={`${c.icon.sm} ${g.provClaude}`} />
        : prov === 'codex' ? <SquareTerminal className={`${c.icon.sm} ${g.provCodex}`} />
            : <Orbit className={`${c.icon.sm} ${g.provAgy}`} />;
}

const STATUS: Partial<Record<Conv, EditorTabItem<Conv>['status']>> = {
    c2: { label: '執行中', indicator: <Orb /> },
    c3: { label: '等你回應', indicator: <span className={g.dotWarning} /> },
    c4: { label: '未讀', indicator: <span className={g.dotAccent} /> },
};

const PERM_ICON = { manual: Hand, auto: ShieldCheck, yolo: ShieldAlert } as const;
const PERM_NAME = { manual: 'Manual', auto: 'Auto', yolo: 'Yolo' } as const;

function PermMenu({ mode, onMode }: { mode: Perm; onMode: (m: Perm) => void }) {
    const Icon = PERM_ICON[mode];
    return (
        <Menu
            label='權限模式'
            triggerLabel={`權限：${PERM_NAME[mode]}`}
            trigger={<><Icon className={c.icon.sm} aria-hidden />{PERM_NAME[mode]}<ChevronDown className={c.icon.sm} aria-hidden /></>}
            triggerClassName={c.button({ tone: 'ghost', size: 'sm' })}
            side='top'
            groups={[{
                label: '權限模式（下一個回合生效）',
                value: mode,
                onChange: onMode,
                radios: [
                    { value: 'manual', label: 'Manual（預設）', description: '編輯檔案、執行指令前先問你', icon: <Hand className={c.icon.sm} /> },
                    { value: 'auto', label: 'Auto', description: 'Agent 自己核准例行動作，有風險的才問你', icon: <ShieldCheck className={c.icon.sm} /> },
                    { value: 'yolo', label: 'Yolo', description: '尚未確認 Agent 碰不到 Pro 資料夾與交易服務', icon: <ShieldAlert className={c.icon.sm} />, disabled: true },
                ],
            }]}
        />
    );
}

function ConvMenu({ onClose }: { onClose: () => void }) {
    return (
        <Menu
            label='分頁'
            triggerLabel='更多'
            trigger={<Ellipsis className={c.icon.sm} aria-hidden />}
            triggerClassName={c.iconButton({ size: 'sm' })}
            align='end'
            groups={[
                { items: [
                    { key: 'rename', label: '重新命名', icon: <Pencil className={c.icon.sm} />, onSelect: () => undefined },
                    { key: 'split', label: '移到右邊', icon: <Columns2 className={c.icon.sm} />, shortcut: '⌘\\', onSelect: () => undefined },
                ] },
                { items: [
                    { key: 'close', label: '關閉分頁', shortcut: 'Delete', onSelect: onClose },
                    { key: 'delete', label: '刪除對話', description: '停止、清本機紀錄、保留資料夾', tone: 'danger', icon: <Trash2 className={c.icon.sm} />, onSelect: () => undefined },
                ] },
            ]}
        />
    );
}

// 改名：清空就回到自動標題
function useConvTitles() {
    const [custom, setCustom] = useState<Partial<Record<Conv, string>>>({});
    return {
        titleOf: (v: Conv) => custom[v] ?? CONVS[v].title,
        rename: (v: Conv, label: string | null) => setCustom((p) => ({ ...p, [v]: label ?? undefined })),
    };
}

function AgentStationTabsDemo({ narrow }: { narrow?: boolean }) {
    const [open, setOpen] = useState<Conv[]>(narrow ? ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'] : ['c1', 'c2', 'c3', 'c4']);
    const [active, setActive] = useState<Conv | null>('c1');
    const [mode, setMode] = useState<Perm>('manual');
    const { titleOf, rename } = useConvTitles();
    const close = (v: Conv) => {
        const i = open.indexOf(v);
        const next = open.filter((x) => x !== v);
        setOpen(next);
        if (active === v) setActive(next[i] ?? next[i - 1] ?? null);
    };
    const add = () => {
        const free = (Object.keys(CONVS) as Conv[]).find((k) => !open.includes(k));
        if (!free) return;
        setOpen([...open, free]);
        setActive(free);
    };
    return (
        <div className={`${g.editorFrame} ${narrow ? g.editorNarrow : ''}`}>
            <EditorTabs<Conv>
                label='對話'
                value={active}
                onChange={setActive}
                onClose={close}
                onRename={rename}
                onTabContextMenu={(v, { rename: startRename }) => [{ items: [
                    { key: 'rename', label: '改名', icon: <Pencil className={c.icon.sm} />, onSelect: startRename },
                    { key: 'move', label: '移到最前面', disabled: open[0] === v, onSelect: () => setOpen((p) => [v, ...p.filter((x) => x !== v)]) },
                ] }]}
                add={{ label: '新對話', onAdd: add }}
                actions={active ? <ConvMenu onClose={() => close(active)} /> : undefined}
                items={open.map((v) => ({ value: v, label: titleOf(v), icon: <ProvIcon prov={CONVS[v].prov} />, status: STATUS[v] }))}
                className={g.editorRoot}
                panelClassName={g.editorPanel}
            >
                <span>{active ? `「${titleOf(active)}」的對話內容` : '沒有開著的對話。按 + 開新對話'}</span>
                {!narrow && (
                    <div className={g.composerRow}>
                        <PermMenu mode={mode} onMode={setMode} />
                    </div>
                )}
            </EditorTabs>
        </div>
    );
}

function AgentStationKitCard() {
    return (
        <Card title='編輯器式分頁 EditorTabs／選單 Menu' note='分頁可關閉（滑過或選中時出現關閉鈕；焦點在分頁上按 Delete）、可新增；雙擊分頁就地改名（Enter 或點別處送出、Esc 取消、清空回到原本的標題）；分頁上按右鍵或 Shift+F10 開選單；太多時分頁列橫向捲動。選單打開後方向鍵移動、Enter 選、Esc 只關選單' className={g.full}>
            <AgentStationTabsDemo />
            <div className={g.row}>
                <AgentStationTabsDemo narrow />
                <div className={`${ui.menuPopup} ${g.menuStatic}`}>
                    <div className={ui.menuGroupLabel}>權限模式（下一個回合生效）</div>
                    <div className={ui.menuItem}>
                        <span className={ui.menuItemIcon}><Hand className={c.icon.sm} aria-hidden /></span>
                        <span className={ui.menuItemText}><span>Manual（預設）</span><span className={ui.menuItemDesc}>編輯檔案、執行指令前先問你</span></span>
                    </div>
                    <div className={ui.menuItem} data-checked='' data-highlighted=''>
                        <span className={ui.menuItemIcon}><ShieldCheck className={c.icon.sm} aria-hidden /></span>
                        <span className={ui.menuItemText}><span>Auto</span><span className={ui.menuItemDesc}>Agent 自己核准例行動作，有風險的才問你</span></span>
                        <span className={ui.menuItemEnd}><Check className={c.icon.sm} aria-hidden /></span>
                    </div>
                    <div className={ui.menuItem} data-disabled=''>
                        <span className={ui.menuItemIcon}><ShieldAlert className={c.icon.sm} aria-hidden /></span>
                        <span className={ui.menuItemText}><span>Yolo</span><span className={ui.menuItemDesc}>尚未確認 Agent 碰不到 Pro 資料夾與交易服務</span></span>
                    </div>
                    <div className={ui.menuSeparator} />
                    <div className={ui.menuItem} data-tone='danger'>
                        <span className={ui.menuItemIcon}><Trash2 className={c.icon.sm} aria-hidden /></span>
                        <span className={ui.menuItemText}><span>刪除對話</span></span>
                    </div>
                    <div className={ui.menuFooter}>選單的靜態預覽：選中、滑過、停用、危險動作</div>
                </div>
            </div>
        </Card>
    );
}

// ---- 分頁群組分割（照 Orca 的 tab group）：左邊一格、右邊上下兩格；分頁可以排序、拖到別格、拖到邊緣開新的一格 ----

interface SplitDemoState {
    layout: TabGroupLayoutNode;
    groups: Record<string, { tabs: Conv[]; active: Conv | null }>;
    focused: string;
}

const SPLIT_DEMO_INITIAL: SplitDemoState = {
    layout: {
        type: 'split',
        direction: 'horizontal',
        ratio: 0.55,
        first: { type: 'leaf', groupId: 'g1' },
        second: { type: 'split', direction: 'vertical', first: { type: 'leaf', groupId: 'g2' }, second: { type: 'leaf', groupId: 'g3' } },
    },
    groups: { g1: { tabs: ['c1', 'c2'], active: 'c1' }, g2: { tabs: ['c3', 'c4'], active: 'c3' }, g3: { tabs: ['c5'], active: 'c5' } },
    focused: 'g1',
};

// 重的內容（對話）：記掛上幾次，分割、收起、搬到別格時應該一直是 1。
// 以元件實例計（StrictMode 開發時的模擬卸載、重掛沿用同一個實例，不算）
const splitDemoInstances = new Map<Conv, Set<object>>();
function SplitDemoConversation({ id }: { id: Conv }) {
    const [instance] = useState(() => ({}));
    const [count, setCount] = useState(0);
    useEffect(() => {
        const seen = splitDemoInstances.get(id) ?? new Set<object>();
        seen.add(instance);
        splitDemoInstances.set(id, seen);
        setCount(seen.size);
    }, [id, instance]);
    return (
        <div className={g.splitDemoBody}>
            <span>「{CONVS[id].title}」的對話內容</span>
            <span className={g.muted}>掛上 {count} 次（分割、收起、搬到別格時不重新掛上）</span>
        </div>
    );
}

function TabGroupSplitDemo() {
    const [s, setS] = useState(SPLIT_DEMO_INITIAL);
    const { titleOf, rename } = useConvTitles();
    const seq = useRef(3);
    const setActive = (groupId: string, tab: Conv | null) =>
        setS((p) => ({ ...p, groups: { ...p.groups, [groupId]: { ...p.groups[groupId]!, active: tab } } }));
    // 拿掉分頁；拖空的格子收起（焦點照 collapseGroupLayout）
    const removeTab = (p: SplitDemoState, tab: Conv, nextFocus: string): SplitDemoState => {
        const from = Object.keys(p.groups).find((id) => p.groups[id]!.tabs.includes(tab))!;
        const src = p.groups[from]!;
        const i = src.tabs.indexOf(tab);
        const tabs = src.tabs.filter((t) => t !== tab);
        const groups = { ...p.groups, [from]: { tabs, active: src.active === tab ? (tabs[i] ?? tabs[i - 1] ?? null) : src.active } };
        if (tabs.length > 0 || Object.keys(groups).length === 1) return { ...p, groups, focused: nextFocus };
        const collapsed = collapseGroupLayout(p.layout, nextFocus, from);
        delete groups[from];
        return { layout: collapsed.layout ?? p.layout, groups, focused: collapsed.activeGroupId };
    };
    const dropTab = (tab: Conv, target: { groupId: string; index?: number; splitDirection?: TabSplitDirection }) =>
        setS((p) => {
            // 目標格已經不在（例：拖曳中被收起）或分頁已經不在：不改
            if (!p.groups[target.groupId] || !collectLayoutGroupIds(p.layout).has(target.groupId)) return p;
            if (!Object.values(p.groups).some((grp) => grp.tabs.includes(tab))) return p;
            let layout = p.layout;
            let to = target.groupId;
            const groups = { ...p.groups };
            if (target.splitDirection) {
                to = `g${++seq.current}`;
                const horizontal = target.splitDirection === 'left' || target.splitDirection === 'right';
                const first = target.splitDirection === 'left' || target.splitDirection === 'up';
                layout = replaceLeaf(layout, target.groupId, buildSplitNode(target.groupId, to, horizontal ? 'horizontal' : 'vertical', first ? 'first' : 'second'));
                groups[to] = { tabs: [], active: null };
            }
            const removed = removeTab({ ...p, layout, groups }, tab, to);
            const dest = removed.groups[to]!;
            const tabs = [...dest.tabs];
            tabs.splice(target.index ?? tabs.length, 0, tab);
            return { ...removed, groups: { ...removed.groups, [to]: { tabs, active: tab } } };
        });
    const ownerOf = (tab: Conv) => Object.keys(s.groups).find((id) => s.groups[id]!.tabs.includes(tab));
    // 鍵盤也能做（UI-KIT-1）：每一格的分頁列右邊有自己的「移動分頁」選單，作用在那一格選中的分頁（排序、搬到下一格、
    // 開新的分割）。拖曳只是捷徑，頁面要給這條路；選單綁在格子上，用 Tab 鍵走到別格時不會換成別格的分頁
    const leaves = [...collectLayoutGroupIds(s.layout)];
    const reorder = (groupId: string, delta: -1 | 1) =>
        setS((p) => {
            const grp = p.groups[groupId];
            if (!grp?.active) return p;
            const tabs = [...grp.tabs];
            const i = tabs.indexOf(grp.active);
            const j = i + delta;
            if (i < 0 || j < 0 || j >= tabs.length) return p;
            [tabs[i], tabs[j]] = [tabs[j]!, tabs[i]!];
            return { ...p, groups: { ...p.groups, [groupId]: { ...grp, tabs } } };
        });
    const moveMenu = (groupId: string) => {
        const grp = s.groups[groupId];
        const activeTab = grp?.active ?? null;
        const activeIndex = activeTab ? (grp?.tabs.indexOf(activeTab) ?? -1) : -1;
        const nextGroup = leaves.length > 1 ? leaves[(leaves.indexOf(groupId) + 1) % leaves.length] : undefined;
        const canSplit = activeTab !== null && (grp?.tabs.length ?? 0) > 1;
        return (
            <Menu
                label='移動分頁'
                triggerLabel={activeTab ? `移動「${titleOf(activeTab)}」` : '移動分頁'}
                trigger={<Columns2 className={c.icon.sm} aria-hidden />}
                triggerClassName={c.iconButton({ size: 'sm' })}
                align='end'
                disabled={activeTab === null}
                groups={[
                    {
                        label: '排序',
                        items: [
                            { key: 'left', label: '往前移', disabled: activeIndex <= 0, onSelect: () => reorder(groupId, -1) },
                            { key: 'right', label: '往後移', disabled: activeIndex < 0 || activeIndex >= (grp?.tabs.length ?? 0) - 1, onSelect: () => reorder(groupId, 1) },
                        ],
                    },
                    {
                        label: '搬移與分割',
                        items: [
                            { key: 'next', label: '搬到下一格', disabled: nextGroup === undefined, onSelect: () => activeTab && nextGroup && dropTab(activeTab, { groupId: nextGroup }) },
                            { key: 'split-right', label: '往右開新的一格', disabled: !canSplit, onSelect: () => activeTab && dropTab(activeTab, { groupId, splitDirection: 'right' }) },
                            { key: 'split-down', label: '往下開新的一格', disabled: !canSplit, onSelect: () => activeTab && dropTab(activeTab, { groupId, splitDirection: 'down' }) },
                        ],
                    },
                ]}
            />
        );
    };
    return (
        <div className={g.splitDemoFrame}>
            <TabGroupSplitLayout<string, Conv>
                layout={s.layout}
                groups={Object.entries(s.groups).map(([id, grp]) => ({ id, activeTabId: grp.active, tabOrder: grp.tabs }))}
                focusedGroupId={s.focused}
                onFocusGroup={(focused) => setS((p) => (p.focused === focused ? p : { ...p, focused }))}
                onSplitRatioChange={(path, ratio) => setS((p) => ({ ...p, layout: updateSplitRatio(p.layout, path ? path.split('.') : [], ratio) }))}
                onDropTab={dropTab}
                onReorderTabs={(groupId, tabs) => setS((p) => ({ ...p, groups: { ...p.groups, [groupId]: { ...p.groups[groupId]!, tabs } } }))}
                onPreviewDragActiveTab={({ groupId, tabId, activeGroupId }) =>
                    setS((p) => ({ ...p, focused: activeGroupId, groups: { ...p.groups, [groupId]: { ...p.groups[groupId]!, active: tabId } } }))}
                renderGroup={(groupId) => (
                    <TabGroupPanel
                        groupId={groupId}
                        strip={
                            <EditorTabs<Conv>
                                groupId={groupId}
                                label='對話'
                                value={s.groups[groupId]?.active ?? null}
                                onChange={(v) => setActive(groupId, v)}
                                onClose={(v) => setS((p) => removeTab(p, v, p.focused))}
                                closeOnDelete={false}
                                onRename={rename}
                                onTabContextMenu={(v, { rename: startRename }) => {
                                    const alone = (s.groups[groupId]?.tabs.length ?? 0) < 2;
                                    return [
                                        { items: [{ key: 'rename', label: '改名', icon: <Pencil className={c.icon.sm} />, onSelect: startRename }] },
                                        { items: [
                                            { key: 'split-right', label: '往右開新的一格', icon: <Columns2 className={c.icon.sm} />, disabled: alone, onSelect: () => dropTab(v, { groupId, splitDirection: 'right' }) },
                                            { key: 'split-down', label: '往下開新的一格', icon: <Rows2 className={c.icon.sm} />, disabled: alone, onSelect: () => dropTab(v, { groupId, splitDirection: 'down' }) },
                                        ] },
                                    ];
                                }}
                                actions={moveMenu(groupId)}
                                items={(s.groups[groupId]?.tabs ?? []).map((v) => ({ value: v, label: titleOf(v), icon: <ProvIcon prov={CONVS[v].prov} />, status: STATUS[v] }))}
                            />
                        }
                    />
                )}
            />
            {(Object.keys(CONVS) as Conv[]).map((v) => {
                const groupId = ownerOf(v);
                return (
                    <RetainedPaneHost<string>
                        key={v}
                        groupId={groupId}
                        isVisible={groupId !== undefined && s.groups[groupId]!.active === v}
                        onFocusOwningGroup={(focused) => setS((p) => (p.focused === focused ? p : { ...p, focused }))}
                    >
                        <SplitDemoConversation id={v} />
                    </RetainedPaneHost>
                );
            })}
        </div>
    );
}

function TabGroupSplitCard() {
    return (
        <Card
            title='分頁群組分割 TabGroupSplitLayout'
            note='照 Orca 的 tab group。拖分隔線或用方向鍵（Shift 一次 10%、Home／End）調整，範圍 15–85%，拖拉中按 Esc 取消；分頁拖 12px 開始：在分頁列上排序、拖到別格、拖到某一格左右 20% 或內容上下 20% 開新的一格（藍色色塊標出新的一格），拖曳中按 Esc 取消、按鍵不會傳到下單快捷鍵。每一格分頁列右邊的「移動分頁」選單是鍵盤的替代路徑。拖空的格子收起；不是焦點的格子分頁列變暗。這裡關掉了 Delete 關分頁（closeOnDelete={false}），用關閉鈕或中鍵關；分頁可以雙擊改名、按右鍵開選單'
            className={g.full}
        >
            <TabGroupSplitDemo />
        </Card>
    );
}

// ---- 下單面板對照：左邊是既有面板的樣式（order-ticket.css.ts，同樣的結構與 class），右邊用新元件重組 ----

const PRICE_TYPES = ['LMT', 'MKT', 'MKP'] as const;
const ORDER_TYPES = ['ROD', 'IOC', 'FOK'] as const;

function PanelShell({ children }: { children: React.ReactNode }) {
    return (
        <div className={`${panel.panel} ${g.panelFrame}`}>
            <div className={panel.panelTitle}><span className={panel.panelTitleDeco} />下單 · 2330 台積電</div>
            {children}
        </div>
    );
}

function OldTicket() {
    const [side, setSide] = useState<'Buy' | 'Sell'>('Buy');
    const [pt, setPt] = useState<string>('LMT');
    const [ot2, setOt] = useState<string>('ROD');
    const [lot, setLot] = useState('整股');
    const [bracket, setBracket] = useState(false);
    return (
        <PanelShell>
            <div className={ot.body}>
                <div className={ot.chipRow}>
                    <button type='button' className={ot.acctChip.dangerMulti}>9A95-1234567（王小明）</button>
                    <span className={ot.prodTag}>正式</span>
                </div>
                <div className={ot.sideTabs}>
                    <button type='button' className={ot.buyTab[side === 'Buy' ? 'on' : 'off']} onClick={() => setSide('Buy')}>買進 Buy</button>
                    <button type='button' className={ot.sellTab[side === 'Sell' ? 'on' : 'off']} onClick={() => setSide('Sell')}>賣出 Sell</button>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>價格</span>
                    <button type='button' className={ot.stepBtn}>−</button>
                    <input aria-label='價格' className={ot.numInput} defaultValue='1085' inputMode='decimal' />
                    <button type='button' className={ot.stepBtn}>+</button>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>數量（張）</span>
                    <button type='button' className={ot.stepBtn}>−</button>
                    <input aria-label='數量' className={ot.numInput} defaultValue='1' inputMode='numeric' />
                    <button type='button' className={ot.stepBtn}>+</button>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>價別</span>
                    <div className={ot.segGroup}>
                        {PRICE_TYPES.map((p) => <button type='button' key={p} className={ot.seg[pt === p ? 'on' : 'off']} onClick={() => setPt(p)}>{p}</button>)}
                    </div>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>效期</span>
                    <div className={ot.segGroup}>
                        {ORDER_TYPES.map((o) => <button type='button' key={o} className={ot.seg[ot2 === o ? 'on' : 'off']} onClick={() => setOt(o)}>{o}</button>)}
                    </div>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>單位</span>
                    <div className={ot.segGroup}>
                        {['整股', '零股'].map((u) => <button type='button' key={u} className={ot.seg[lot === u ? 'on' : 'off']} onClick={() => setLot(u)}>{u}</button>)}
                    </div>
                </div>
                <div className={ot.fieldRow}>
                    <span className={ot.fieldLabel}>括號單</span>
                    <div className={ot.segGroup}>
                        <button type='button' className={ot.seg[bracket ? 'on' : 'off']} onClick={() => setBracket(!bracket)}>{bracket ? '開' : '關'}</button>
                    </div>
                </div>
                <span className={ot.costRow}>預估 1,085,000 · 手續費 1,546</span>
                <button type='button' className={ot.execBtn[side === 'Buy' ? 'buy' : 'sell']}>
                    {side === 'Buy' ? '買進' : '賣出'} 1 張 @ 1085
                </button>
            </div>
        </PanelShell>
    );
}

function NewTicket() {
    const [side, setSide] = useState<'Buy' | 'Sell'>('Buy');
    const [pt, setPt] = useState<string>('LMT');
    const [ot2, setOt] = useState<string>('ROD');
    const [lot, setLot] = useState('board');
    const [bracket, setBracket] = useState(false);
    const [acct, setAcct] = useState<string | null>('a1');
    return (
        <PanelShell>
            <div className={g.ticket}>
                <div className={g.acctRow}>
                    <Select label='下單帳戶' value={acct} onChange={setAcct} placeholder='選擇帳戶'
                        groups={[{ label: '證券帳戶', items: [
                            { value: 'a1', content: <span className={g.mono}>9A95-1234567 王小明</span> },
                            { value: 'a2', content: <span className={g.mono}>9A95-7654321 王小明</span> },
                        ] }]} />
                    <span className={c.tag({ tone: 'danger' })}>正式</span>
                </div>
                <div className={g.sides}>
                    <button type='button' aria-pressed={side === 'Buy'} className={c.button({ tone: side === 'Buy' ? 'up' : 'outline', size: 'lg' })} onClick={() => setSide('Buy')}>買進 Buy</button>
                    <button type='button' aria-pressed={side === 'Sell'} className={c.button({ tone: side === 'Sell' ? 'down' : 'outline', size: 'lg' })} onClick={() => setSide('Sell')}>賣出 Sell</button>
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>價格</span>
                    <div className={g.stepper}>
                        <button type='button' className={c.iconButton({ size: 'lg', outline: true })} aria-label='價格減一檔'><Minus size={14} /></button>
                        <input aria-label='價格' className={c.input({ numeric: true, size: 'lg' })} defaultValue='1085' inputMode='decimal' />
                        <button type='button' className={c.iconButton({ size: 'lg', outline: true })} aria-label='價格加一檔'><Plus size={14} /></button>
                    </div>
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>數量 張</span>
                    <div className={g.stepper}>
                        <button type='button' className={c.iconButton({ size: 'lg', outline: true })} aria-label='數量減一'><Minus size={14} /></button>
                        <input aria-label='數量（張）' className={c.input({ numeric: true, size: 'lg' })} defaultValue='1' inputMode='numeric' />
                        <button type='button' className={c.iconButton({ size: 'lg', outline: true })} aria-label='數量加一'><Plus size={14} /></button>
                    </div>
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>價別</span>
                    <Segmented label='價別' value={pt} onChange={setPt} options={PRICE_TYPES.map((p) => ({ value: p, label: p }))} />
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>效期</span>
                    <Segmented label='效期' value={ot2} onChange={setOt} options={ORDER_TYPES.map((o) => ({ value: o, label: o }))} />
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>單位</span>
                    <Segmented label='單位' value={lot} onChange={setLot} options={[{ value: 'board', label: '整股' }, { value: 'odd', label: '零股' }]} />
                </div>
                <div className={g.ticketRow}>
                    <span className={c.fieldLabel}>括號單</span>
                    <div className={g.switchRow}>
                        <Switch label='括號單' checked={bracket} onChange={setBracket} />
                        <span className={g.muted}>{bracket ? '成交後掛停損停利' : '關閉'}</span>
                    </div>
                </div>
                <div className={g.cost}><span>預估 1,085,000</span><span>手續費 1,546</span></div>
                <button type='button' className={`${c.button({ tone: side === 'Buy' ? 'up' : 'down', size: 'lg' })} ${g.execFull}`}>
                    {side === 'Buy' ? '買進' : '賣出'} 1 張 @ 1,085
                </button>
            </div>
        </PanelShell>
    );
}

function OrderCompare({ mode }: { mode: string }) {
    return (
        <div className={g.page}>
            <header className={g.header}>
                <h1 className={g.h1}>下單面板對照</h1>
                <span className={g.sub}>{mode === 'dark' ? '深色' : '淺色'} · 同樣的欄位與資料；左邊是既有樣式，右邊用新元件重組（只在展示頁，不改既有畫面）</span>
            </header>
            <div className={g.compare}>
                <div className={g.compareCol}><h2 className={g.compareHead}>既有（order-ticket.css.ts）</h2><OldTicket /></div>
                <div className={g.compareCol}><h2 className={g.compareHead}>新元件（controls.css.ts＋src/ui）</h2><NewTicket /></div>
            </div>
        </div>
    );
}

export function Gallery({ view, mode }: { view: 'all' | 'order' | 'titles'; mode: string }) {
    if (view === 'titles') return <FuturesTitles />;
    return view === 'order' ? <OrderCompare mode={mode} /> : <Overview mode={mode} />;
}

// ---- 期貨面板標題的月份／到期標籤（#423）：各面板寬度下的實際 PanelChrome ----

const TITLE_WIDTHS = [420, 320, 265, 200, 135];
const TITLE_ROWS: { label: string; props: React.ComponentProps<typeof PanelChrome> }[] = [
    { label: 'K 線（連續月）', props: { title: 'K 線', symbolCode: 'TMFR1', symbolName: '微型臺指期貨 近月', symbolTags: ['202612', '12/16 到期'], onRemove: () => undefined, onPopout: () => undefined } },
    { label: '報價（最後交易日）', props: { title: '報價', symbolCode: 'TXFR1', symbolName: '臺股期貨 近月', symbolTags: ['202611', '11/18 今日結算'], onRemove: () => undefined, onPopout: () => undefined } },
    { label: '下單（指定月）', props: { title: '下單', symbolCode: 'TXFL6', symbolName: '臺股期貨', symbolTags: ['202612', '12/16 到期'], onRemove: () => undefined, onPopout: () => undefined } },
    { label: '閃電下單（只加到期日）', props: { title: '閃電下單', symbolCode: 'TXFR1', symbolTags: ['12/16 到期'], onRemove: () => undefined, onPopout: () => undefined } },
    { label: '股票（不變）', props: { title: 'K 線', symbolCode: '2330', symbolName: '台積電', onRemove: () => undefined, onPopout: () => undefined } },
];

function FuturesTitles() {
    return (
        <div style={{ padding: 16, display: 'grid', gap: 12 }}>
            {TITLE_ROWS.map(row => (
                <div key={row.label} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'flex-start' }}>
                    <div style={{ width: '100%', fontSize: vars.fontSize[2], color: vars.color.mutedForeground }}>{row.label}</div>
                    {TITLE_WIDTHS.map(w => (
                        <div key={w} className={panel.panel} style={{ width: w, flexShrink: 0 }}>
                            <PanelChrome {...row.props} />
                            <div style={{ fontSize: vars.fontSize[1], color: vars.color.mutedForeground, padding: '2px 8px' }}>{w}px</div>
                        </div>
                    ))}
                </div>
            ))}
        </div>
    );
}
