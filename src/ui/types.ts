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

/**
 * 編輯器式的分頁列（例：Agent Station 的對話分頁）：分頁可以關閉、可以新增，太多時分頁列可以橫向捲動。
 * 外觀由元件決定（`ui.css.ts` 的 `editorTab*`）：選中＝面板底色＋主要文字＋下緣 2px 強調色。
 * 和 `Tabs` 一樣，`items` 不含內容，頁面依 `value` 決定 `children` 畫哪一頁；換頁時內容不重新掛上、不播動畫。
 * 方向鍵只移動焦點，按 Enter、空白鍵或點擊才換頁；焦點在分頁上按 Delete 關閉那一頁（`onClose`）。
 * 關閉後由頁面決定換到哪一頁（改 `value`）。關閉前焦點在分頁列裡時：關的是選中的分頁，焦點移到新的選中分頁；
 * 關的是別的分頁，焦點移到原位置的分頁（連按 Delete 可以一路關下去）；沒有分頁時移到新增鈕
 * @example
 * ```tsx
 * <EditorTabs
 *     label='對話'
 *     value={active}
 *     onChange={setActive}
 *     onClose={closeTab}
 *     add={{ label: '新對話', onAdd: openNew }}
 *     actions={<Menu label='分頁' triggerLabel='更多' trigger={<Ellipsis className={icon.sm} aria-hidden />}
 *         triggerClassName={iconButton()} groups={[{ items: moreItems }]} />}
 *     items={tabs.map((t) => ({
 *         value: t.id,
 *         label: t.title,
 *         icon: <ProviderIcon provider={t.provider} />,
 *         status: t.running ? { label: '執行中', indicator: <Orb /> } : undefined,
 *     }))}
 * >
 *     <Conversation id={active} />
 * </EditorTabs>
 * ```
 */
export interface EditorTabsProps<T extends string> {
    /** 目前的分頁；沒有分頁時給 null（`children` 照樣畫，例：空狀態） */
    value: T | null;
    onChange: (value: T) => void;
    items: EditorTabItem<T>[];
    /** 分頁列的名稱（給螢幕閱讀器） */
    label: string;
    /** 給了就每個分頁都有關閉鈕（`closable: false` 的除外），焦點在分頁上時 Delete 也會關閉 */
    onClose?: (value: T) => void;
    /** 分頁列最後的「+」鈕；`label` 是它的名稱（例：「新對話」） */
    add?: { label: string; onAdd: () => void };
    /** 分頁列右端的內容（例：「更多」的 `Menu`）；不跟著分頁捲動 */
    actions?: ReactNode;
    /** 最外層的樣式（例：在面板裡撐滿高度） */
    className?: string;
    /** 內容區的樣式 */
    panelClassName?: string;
    /** 目前分頁的內容 */
    children: ReactNode;
}

export interface EditorTabItem<T extends string> {
    value: T;
    /** 分頁標題；太長時截斷，滑過顯示全文 */
    label: string;
    /** 標題前的圖示（裝飾，元件會加 aria-hidden） */
    icon?: ReactNode;
    /**
     * 分頁的狀態（例：執行中、等你回應、未讀）：`indicator` 畫在關閉鈕的位置（滑過或焦點在分頁上時換成關閉鈕），
     * `label` 接在分頁名稱後面給螢幕閱讀器讀，不只靠顏色或圖示表示
     */
    status?: { label: string; indicator: ReactNode };
    /** 預設 true（有 `onClose` 時） */
    closable?: boolean;
}

/**
 * 選單（＝shadcn DropdownMenu）：一組動作，或一組互斥的選項（`menuitemradio`）。點按鈕打開，
 * 選了一項就關閉，焦點回到按鈕；Esc 走 `useEscClose`，第一下只關選單。外觀由元件決定（`ui.css.ts` 的 `menu*`）
 * @example
 * ```tsx
 * <Menu
 *     label='權限模式'
 *     trigger={<><Hand className={icon.sm} aria-hidden />Manual<ChevronDown className={icon.sm} aria-hidden /></>}
 *     triggerLabel='權限：Manual'
 *     triggerClassName={button({ tone: 'ghost', size: 'sm' })}
 *     side='top'
 *     groups={[{
 *         label: '權限模式（下一個回合生效）',
 *         value: mode,
 *         onChange: setMode,
 *         radios: [
 *             { value: 'manual', label: 'Manual', description: '編輯檔案、執行指令前先問你', icon: <Hand className={icon.sm} /> },
 *             { value: 'auto', label: 'Auto', description: 'Agent 自己核准例行動作，有風險的才問你', icon: <ShieldCheck className={icon.sm} /> },
 *         ],
 *     }]}
 * />
 * ```
 * 一組動作：
 * @example
 * ```tsx
 * <Menu label='對話' triggerLabel='更多' trigger={<Ellipsis className={icon.sm} aria-hidden />} triggerClassName={iconButton()}
 *     align='end'
 *     groups={[
 *         { items: [{ key: 'rename', label: '重新命名', icon: <Pencil className={icon.sm} />, onSelect: rename }] },
 *         { items: [{ key: 'delete', label: '刪除對話', tone: 'danger', icon: <Trash2 className={icon.sm} />, onSelect: askDelete }] },
 *     ]}
 * />
 * ```
 */
export interface MenuProps {
    /** 選單的名稱（給螢幕閱讀器） */
    label: string;
    /** 按鈕的內容 */
    trigger: ReactNode;
    /** 按鈕的名稱（`aria-label`）。按鈕上只有圖示，或文字不足以說明是什麼時必填 */
    triggerLabel?: string;
    /** 按鈕的樣式（例：`button({ tone: 'ghost', size: 'sm' })`、`iconButton()`） */
    triggerClassName: string;
    /** 每組之間畫分隔線；組的 `label` 是組名（標在組的上方，也是螢幕閱讀器讀的組名） */
    groups: MenuGroup[];
    /** 項目下面的說明（不能點，例：提醒）；樣式由元件給 */
    footer?: ReactNode;
    /** 選單在按鈕的哪一邊（預設 bottom；放不下時自動換邊） */
    side?: 'top' | 'bottom';
    /** 和按鈕的哪一邊對齊（預設 start） */
    align?: 'start' | 'end';
    disabled?: boolean;
}

/** 一組動作，或一組互斥的選項（有 `value` 的是選項） */
export type MenuGroup = MenuActionGroup | MenuRadioGroup;

export interface MenuActionGroup {
    label?: string;
    items: MenuItem[];
}

/** 一組互斥選項。`V` 是選項值的型別（例：`MenuRadioGroup<PermissionMode>`），宣告成常數時 onChange 拿到的就是這個型別 */
export interface MenuRadioGroup<V extends string = string> {
    label?: string;
    value: V;
    onChange(value: V): void;
    radios: MenuRadioItem<V>[];
}

export interface MenuItem {
    key: string;
    label: string;
    /** 名稱下面的一行說明 */
    description?: string;
    /** 名稱前的圖示（裝飾，元件會加 aria-hidden） */
    icon?: ReactNode;
    /** 右側顯示的快捷鍵文字（只是提示，按鍵由頁面自己處理） */
    shortcut?: string;
    disabled?: boolean;
    /** 危險動作（例：刪除）的字用 danger 色；確認照 ui-design-system.md〈危險動作的確認〉另外做 */
    tone?: 'danger';
    onSelect: () => void;
}

export interface MenuRadioItem<V extends string = string> {
    value: V;
    label: string;
    description?: string;
    icon?: ReactNode;
    /** 不能選的選項：原因寫在 `description` */
    disabled?: boolean;
}
