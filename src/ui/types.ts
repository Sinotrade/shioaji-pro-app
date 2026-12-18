// src/ui/types.ts — src/ui 元件的介面。頁面只認這些介面，不直接碰 UI 套件。

import type { ReactNode } from 'react';

/**
 * 一般用法只給 `title`：元件畫標題列（標題與右上 ✕）、置中的預設外觀與遮罩，內容有內距、太長會自己捲。Esc 由元件處理
 *
 * 進出場動畫由元件處理：`<Dialog>` 要一直掛著、用 `open` 開關。開著才掛上的不會播進場，關閉時被卸掉的不會播退場
 * @example
 * ```tsx
 * <Dialog open={open} onClose={onClose} title='確認委託'>
 *     <OrderSummary />
 * </Dialog>
 * ```
 * 底部有按鈕時給 `actions`：
 * @example
 * ```tsx
 * <Dialog open={open} onClose={onClose} title='清除通知' actions={<>
 *     <button type='button' className={button()} onClick={onClose}>取消</button>
 *     <button type='button' className={button({ tone: 'danger' })} onClick={clear}>清除</button>
 * </>}>
 *     清除這個帳戶的 24 則通知。
 * </Dialog>
 * ```
 * 要自己排版時不給 `title`，改給 `className`、`backdropClassName`，標題與右上 ✕ 由頁面放。進出場的樣式一樣會合上，
 * 縮放以左上角為基準：`className` 要用 `left: 50%`＋`transform: translateX(-50%)`（或 `translate(-50%, -50%)`）置中，不然會從左上角縮放：
 * @example
 * ```tsx
 * <Dialog open={open} onClose={onClose} className={css.dialog} backdropClassName={css.backdrop}>
 *     <div className={css.titleBar}>
 *         <DialogTitle className={css.title}>伺服器設定</DialogTitle>
 *         <button type='button' className={css.close} aria-label='關閉' title='關閉（Esc）' onClick={onClose}>
 *             <X size={14} />
 *         </button>
 *     </div>
 *     <div className={css.body}>…</div>
 * </Dialog>
 * ```
 */
export interface DialogProps {
    open: boolean;
    onClose: () => void;
    /** 給了就由元件畫標題列（標題是對話框給螢幕閱讀器的名稱）與右上 ✕ */
    title?: string;
    /**
     * 底部的按鈕，有 `title` 時才畫：放在內容下面、不跟著內容捲；靠右排、依文字寬度（shadcn 的 DialogFooter），
     * 主要動作放最後（最右邊）。按鈕用 `button()` 的預設大小（md，28px）
     */
    actions?: ReactNode;
    /** 不給就用預設外觀（置中、最寬 28rem） */
    className?: string;
    /** 不給就用預設的遮罩 */
    backdropClassName?: string;
    children: ReactNode;
}

/** 自己排版的 `Dialog` 才需要；對話框給螢幕閱讀器的名稱取自這裡。不給 `className` 時用預設的標題樣式。範例見 `DialogProps` */
export interface DialogTitleProps {
    className?: string;
    children: ReactNode;
}

/**
 * 樣式參數都必填，外觀全由頁面給；`items` 不含內容，頁面依 `value` 決定 `children` 畫哪一頁。
 * 換頁時內容重新掛上（裡面元件的 state 會歸零），從新分頁那一邊淡入
 * @example
 * ```tsx
 * <Tabs
 *     label='設定分類' orientation='horizontal'
 *     value={tab} onChange={setTab}
 *     items={[{ value: 'appearance', label: '外觀' }, { value: 'accounts', label: '帳號' }]}
 *     className={css.tabs} listClassName={css.tabList} panelClassName={css.tabPanel}
 *     tabClassName={(on) => css.tab[on ? 'on' : 'off']}
 *     indicatorClassName={css.tabUnderline}
 * >
 *     {tab === 'appearance' ? <AppearanceSection /> : <AccountsSection />}
 * </Tabs>
 * ```
 */
export interface TabsProps<T extends string> {
    value: T;
    onChange: (value: T) => void;
    items: { value: T; label: string }[];
    /** 分頁列的名稱（給螢幕閱讀器） */
    label: string;
    className: string;
    listClassName: string;
    tabClassName: (selected: boolean) => string;
    panelClassName: string;
    /** 給了就畫滑動的指示線：顏色、粗細、貼哪一邊由這裡給（例：`bottom: 0, height: '2px'`），不得設定 `display`；
     * 位置與長度由元件給。每次 render 都會量一次分頁的位置，不要放在跟著報價重畫的元件裡（UX-PERF-1） */
    indicatorClassName?: string;
    /** 換頁時內容從新分頁那一邊移 10px 進來（預設 true）。下單相關的分頁傳 false：只淡入，內容不會在游標底下移動（UX-TRADE-10） */
    slide?: boolean;
    /** 方向鍵移到哪個分頁就直接換頁（預設關：按 Enter 才換）。只用在和下單無關的
     * 分頁（例如設定視窗）；下單相關的分頁維持預設，方向鍵按錯不會切到別的委託條件 */
    activateOnFocus?: boolean;
    /** 分頁列的排列方向，決定用上下鍵還是左右鍵換頁（預設 vertical）。版面改成橫排時要跟著改 */
    orientation?: 'horizontal' | 'vertical';
    /** 目前分頁的內容 */
    children: ReactNode;
}

/**
 * 沒有樣式參數，外觀由元件決定（`ui.css.ts` 的 `switchRoot`、`switchThumb`；頁面不得直接用 `hud.switchTrack`）
 * @example
 * ```tsx
 * <div className={css.row}>
 *     <span>手動下單確認</span>
 *     <Switch
 *         checked={confirmOrders}
 *         label='手動下單確認'
 *         onChange={setConfirmOrders}
 *     />
 * </div>
 * ```
 */
export interface SwitchProps {
    checked: boolean;
    /** 給輔助技術讀的名稱；畫面上的文字由外層另外顯示 */
    label: string;
    onChange: (next: boolean) => void;
    disabled?: boolean;
    title?: string;
}

/**
 * 滑桿（數值在一個範圍內連續調整，例：語速、冷卻秒數）。外觀由元件決定（`ui.css.ts` 的 `slider*`），
 * 寬度跟著外層（100%）；目前的值由頁面在旁邊另外顯示。`label` 只給輔助技術讀，畫面上的名稱由頁面另外寫
 * @example
 * ```tsx
 * <div className={css.row}>
 *     <label>語速</label>
 *     <Slider label='語速' value={rate} min={1} max={10} onChange={setRate} />
 *     <span>{rate}</span>
 * </div>
 * ```
 */
export interface SliderProps {
    value: number;
    /** 給輔助技術讀的名稱；畫面上的文字由外層另外顯示 */
    label: string;
    onChange: (next: number) => void;
    min: number;
    max: number;
    /** 預設 1 */
    step?: number;
    disabled?: boolean;
    /** 給輔助技術讀的值（`aria-valuetext`），例：`(v) => \`${v} 秒\`` */
    valueText?: (value: number) => string;
}

/**
 * `label` 只給螢幕閱讀器，畫面上的名稱由頁面另外寫；沒有樣式參數，外觀由元件決定
 * @example
 * ```tsx
 * <div className={css.row}>
 *     <span>K 線週期</span>
 *     <Segmented
 *         label='K 線週期'
 *         value={period}
 *         options={[{ value: '1m', label: '1 分' }, { value: '5m', label: '5 分' }, { value: '1d', label: '日' }]}
 *         onChange={setPeriod}
 *     />
 * </div>
 * ```
 */
export interface SegmentedProps<T extends string | number> {
    value: T;
    onChange: (value: T) => void;
    options: { value: T; label: string }[];
    label: string;
}

/**
 * 方向鍵只移動焦點，按空白鍵或點擊才選（和 Tabs 預設一樣，下單相關的選項按錯鍵不會被換掉）
 *
 * 選項的 `value` 會寫進隱藏欄位，不得放帳號號碼，用序號
 * @example
 * ```tsx
 * <RadioGroup
 *     label='證券下單帳號'
 *     value={String(selected)}
 *     onChange={(v) => setSelected(Number(v))}
 *     itemClassName={css.radioRow}
 *     dotClassName={(on) => css.radioDot[on ? 'on' : 'off']}
 *     items={accounts.map((a, i) => ({ value: String(i), content: <AccountLabel account={a} /> }))}
 * />
 * ```
 */
export interface RadioGroupProps {
    value: string;
    onChange: (value: string) => void;
    label: string;
    /** 整列（可點）的樣式；圓點的樣式依是否選中 */
    itemClassName: string;
    dotClassName: (checked: boolean) => string;
    items: {
        value: string;
        disabled?: boolean;
        title?: string;
        className?: string;
        content: ReactNode;
    }[];
}

/**
 * 預設收起，沒有控制開合的參數；必要資訊不得只放在收起的內容裡
 * @example
 * ```tsx
 * <Collapsible
 *     triggerClassName={css.moreTrigger}
 *     panelClassName={css.morePanel}
 *     label={<span>更多字體<span className={css.hint}>英文：{latinName}、中文：{cjkName}</span></span>}
 * >
 *     <LatinFontRow />
 *     <CjkFontRow />
 * </Collapsible>
 * ```
 */
export interface CollapsibleProps {
    /** 展開鈕的內容（名稱、目前的值）；右側箭頭由元件畫 */
    label: ReactNode;
    triggerClassName: string;
    /** 展開後內容的樣式（內距等）；高度的動畫由元件處理。外層是 overflow: hidden，要留內距，貼邊的焦點外框才不會被切掉 */
    panelClassName?: string;
    /** 展開後的內容 */
    children: ReactNode;
    /** 掛上時就展開（預設 false） */
    defaultOpen?: boolean;
}

/**
 * 點一下開、內容可放按鈕的浮層。點外面只關閉浮層，那一下不會傳到底下（UX-TRADE-10）；Esc 由元件處理
 * @example
 * ```tsx
 * <Popover label='K 線週期' trigger={<ChevronDown size={14} />} triggerClassName={css.trigger}>
 *     {(close) => <button type='button' onClick={() => { pick(); close(); }}>5 分鐘</button>}
 * </Popover>
 * ```
 */
export interface PopoverProps {
    /** 按鈕與浮層給螢幕閱讀器的名稱 */
    label: string;
    /** 按鈕上的內容 */
    trigger: ReactNode;
    triggerClassName: string;
    /** 浮層內容；要在選完後關閉時用函式取得 close */
    children: ReactNode | ((close: () => void) => ReactNode);
}

/**
 * 選項只有文字時改用原生 `<select>`；z-index 高於 300 的層裡不要用
 * @example
 * ```tsx
 * <Select
 *     label='預設組合'
 *     value={presetName}
 *     onChange={applyPreset}
 *     placeholder='目前的顏色不是預設組合'
 *     groups={presetGroups.map((g) => ({
 *         label: g.label,
 *         items: g.presets.map((p) => ({ value: p.name, content: <PresetOption preset={p} /> })),
 *     }))}
 * />
 * ```
 */
export interface SelectProps {
    /** 目前的值；不在選項裡（或 null）時按鈕上顯示 placeholder */
    value: string | null;
    onChange: (value: string) => void;
    /** 給螢幕閱讀器的名稱 */
    label: string;
    placeholder: ReactNode;
    /** 分組的選項；content 可以放色塊等圖示，按鈕上顯示選中那一項的 content */
    groups: { label: string; items: { value: string; content: ReactNode }[] }[];
}

/**
 * 必要資訊不得只放這裡；點外面不擋，下單相關畫面要用時先在 src/ui 加參數（UX-TRADE-10）
 * @example
 * ```tsx
 * <span className={css.hint}>
 *     開啟時，Agent 的單要經過 Shioaji Pro App 才會送出。{' '}
 *     <HoverPopover label='看圖解'>
 *         <AgentGuardDiagram enabled={enabled} />
 *     </HoverPopover>
 * </span>
 * ```
 */
export interface HoverPopoverProps {
    /** 觸發文字，例如「看圖解」 */
    label: string;
    children: ReactNode;
}
