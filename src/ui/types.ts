// src/ui/types.ts — src/ui 元件的介面。頁面只認這些介面，不直接碰 UI 套件。

import type { ReactNode, ReactElement, Ref } from 'react';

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
    /** 和分頁列同一列、排在分頁後面的內容（例：底部面板的狀態、篩選與更新鈕）；不在分頁列（tablist）裡，Tab 鍵順序在分頁之後、內容之前。
     * 給了時分頁列和它包在同一列（`headerClassName`），寬度不夠時換行 */
    actions?: ReactNode;
    /** 有 `actions` 時，包住分頁列與 `actions` 那一列的樣式（例：內距、下框線）；排列（橫排、置中、換行）由元件給 */
    headerClassName?: string;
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
    /** 高度（預設 md 28px）；工具列、面板標題列裡用 sm（24px，〈控制項高度〉） */
    size?: 'sm' | 'md';
    disabled?: boolean;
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
    /** 展開鈕和別的控制項排在同一列（外層要是會換行的 flex），展開的內容排在下面、自己占一整列 */
    inRow?: boolean;
    /** 展開後的內容 */
    children: ReactNode;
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
 * 必要資訊不得只放這裡；下單相關畫面要給 modal（UX-TRADE-10）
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
    /** 點一下固定之後，點外面只關閉，不會點到底下的內容；預設不擋 */
    modal?: boolean;
    children: ReactNode;
}

/**
 * 編輯器式的分頁列（例：Agent Station 的對話分頁）：分頁可以關閉、可以新增，太多時分頁列可以橫向捲動。
 * 外觀由元件決定（`ui.css.ts` 的 `editorTab*`）：選中＝面板底色＋主要文字＋下緣 2px 強調色。
 * 和 `Tabs` 一樣，`items` 不含內容，頁面依 `value` 決定 `children` 畫哪一頁；換頁時內容不重新掛上、不播動畫。
 * 方向鍵只移動焦點，按 Enter、空白鍵或點擊才換頁；焦點在分頁上按 Delete 關閉那一頁（`onClose`）。
 * （`closeOnDelete={false}` 可以關掉這個按鍵）。關閉後由頁面決定換到哪一頁（改 `value`）。關閉前焦點在分頁列裡時：關的是選中的分頁，焦點移到新的選中分頁；
 * 關的是別的分頁，焦點移到原位置的分頁（連按 Delete 可以一路關下去）；沒有分頁時移到新增鈕
 * @example
 * ```tsx
 * <EditorTabs
 *     label='對話'
 *     value={active}
 *     onChange={setActive}
 *     onClose={closeTab}
 *     onRename={(id, title) => (title === null ? resetTitle(id) : setTitle(id, title))}
 *     onTabContextMenu={(id, { rename }) => [{ items: [
 *         { key: 'rename', label: '改名', icon: <Pencil className={icon.sm} />, onSelect: rename },
 *     ] }]}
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
    /**
     * 焦點在分頁上按 Delete（或 Backspace）關閉分頁；預設 true。給 false 時只剩關閉鈕與中鍵，
     * 選中分頁的關閉鈕改成可以用 Tab 鍵走到（只用鍵盤也關得掉）
     */
    closeOnDelete?: boolean;
    /**
     * 給了就可以雙擊分頁就地改名：Enter 或失焦送出，Esc 取消。`label` 前後空白已去掉；清空時是 null（由頁面回到自動標題）；
     * 沒改就不呼叫。長度不限制，要限制由頁面決定
     */
    onRename?: (value: T, label: string | null) => void;
    /**
     * 給了就有分頁的右鍵選單（焦點在分頁上時也可以按 Shift+F10 或選單鍵；觸控是長按）：回傳那個分頁的項目，寫法同 `Menu` 的 `groups`；回傳空陣列就不開。
     * 開啟前會先呼叫一次（看是不是空的），選單開著時每次重畫也都會呼叫：只算項目、不要在裡面改狀態。`rename` 開始就地改名（要給 `onRename`），
     * 選單收起之後才呼叫也可以
     */
    onTabContextMenu?: (value: T, actions: { rename: () => void }) => MenuGroup[];
    /**
     * 正在就地改名的分頁；給了（含 null）就由頁面控制（例：頁面自己的快捷鍵開始改名），要一起給 `onRename`、`onRenamingChange`。
     * 不給時由元件自己記。改成別的分頁或 null 時，輸入到一半的標題照失焦送出
     */
    renaming?: T | null;
    /** 開始（雙擊、右鍵選單的 `rename`）與結束（Enter、失焦、Esc、分頁被拿掉、分頁列卸載時是 null，在 `onRename` 之後）時呼叫 */
    onRenamingChange?: (value: T | null) => void;
    /**
     * 按 Enter、Esc 結束改名後焦點去哪裡（例：對話輸入框）；不給或回傳 null 時回到那個分頁。
     * 失焦結束、或焦點已經被移到別處時不呼叫
     */
    renameFinalFocus?: () => HTMLElement | null;
    /** 分頁列最後的「+」鈕；`label` 是它的名稱（例：「新對話」） */
    add?: { label: string; onAdd: () => void };
    /** 分頁列右端的內容（例：「更多」的 `Menu`）；不跟著分頁捲動 */
    actions?: ReactNode;
    /** 最外層的樣式（例：在面板裡撐滿高度） */
    className?: string;
    /** 內容區的樣式 */
    panelClassName?: string;
    /** 目前分頁的內容；不給就只畫分頁列（在 `TabGroupPanel` 裡，內容放在 body 或 `RetainedPaneHost`） */
    children?: ReactNode;
    /**
     * 放在 `TabGroupSplitLayout` 的格子裡時給那一格的 id：分頁可以拖（排序、拖到別格、拖到邊緣開新的分割），
     * 拖曳中在插入位置畫一條線；有分割而這一格不是焦點時，分頁列變暗、選中分頁的底線改成次要色。不給時和原本一樣
     */
    groupId?: string;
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
    /** @example triggerRef={pickerRef} // 行內編輯完成後還原焦點 */
    triggerRef?: Ref<HTMLButtonElement>;
    /** @example tooltip // 顯示 triggerLabel */
    tooltip?: boolean;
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
    /** @example { key: 'group', label: '依類別分區', checked: grouped, onSelect: toggleGroup } */
    checked?: boolean;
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

/** 分割方向：`horizontal`＝左右並排，`vertical`＝上下 */
export type TabGroupSplitDirection = 'horizontal' | 'vertical';

/**
 * 分割版面樹：每一格（leaf）是一個分頁群組（group），每個分割（split）把空間分給 `first`（左或上）與 `second`（右或下）。
 * `ratio` 是 `first` 佔的比例，缺省 0.5；拖拉與鍵盤調整的範圍是 `MIN_SPLIT_RATIO`–`MAX_SPLIT_RATIO`（0.15–0.85），
 * 還原的比例在範圍外時照畫、只能往內調
 * @example
 * ```tsx
 * const layout: TabGroupLayoutNode<GroupId> = {
 *     type: 'split', direction: 'horizontal', ratio: 0.6,
 *     first: { type: 'leaf', groupId: 'g1' },
 *     second: { type: 'split', direction: 'vertical', first: { type: 'leaf', groupId: 'g2' }, second: { type: 'leaf', groupId: 'g3' } },
 * };
 * ```
 */
export type TabGroupLayoutNode<G extends string = string> =
    | { type: 'leaf'; groupId: G }
    | { type: 'split'; direction: TabGroupSplitDirection; first: TabGroupLayoutNode<G>; second: TabGroupLayoutNode<G>; ratio?: number };

/** 新分割開在來源 group 的哪一邊 */
export type TabSplitDirection = 'left' | 'right' | 'up' | 'down';

/** `TabGroupSplitLayout` 需要的 group 資料：判斷無效的拖放（例：同一個 group 只剩一個分頁）、取消拖曳時還原選中 */
export interface TabGroup<G extends string = string, T extends string = string> {
    id: G;
    activeTabId: T | null;
    /** 分頁列上的順序 */
    tabOrder: readonly T[];
}

/**
 * 分頁群組分割（照 Orca 的 tab group）：依 `layout` 畫出每一格，兩格之間是 1px 的分隔線（拖拉或鍵盤調整比例）；
 * 每一格畫什麼由 `renderGroup` 決定，通常是 `TabGroupPanel`＋`EditorTabs`（要給同一個 `groupId` 分頁才能拖）。
 * 分頁可以在分頁列裡排序、拖到別格的分頁列或 body、拖到某一格的左右 20% 或 body 上下 20% 開新的分割（藍色色塊標出新的一格）；
 * Esc 取消拖曳。版面、分頁歸屬與選中都由頁面保存：元件只呼叫回呼，頁面改完再把新的 `layout`、`groups` 傳回來。
 * 重的內容（例：對話）不要放在 `renderGroup` 裡：分割改變時會重新掛上；改用 `RetainedPaneHost` 疊上去（範例見 `RetainedPaneHostProps`）
 * @example
 * ```tsx
 * <TabGroupSplitLayout<GroupId, ConvId>
 *     layout={layout}
 *     groups={groups}
 *     focusedGroupId={focused}
 *     onFocusGroup={setFocused}
 *     onSplitRatioChange={(path, ratio) => setLayout(updateSplitRatio(layout, path ? path.split('.') : [], ratio))}
 *     onDropTab={moveTab}
 *     onReorderTabs={reorder}
 *     onPreviewDragActiveTab={({ groupId, tabId, activeGroupId }) => { selectTab(groupId, tabId); setFocused(activeGroupId); }}
 *     renderGroup={(groupId) => (
 *         <TabGroupPanel groupId={groupId} strip={
 *             <EditorTabs groupId={groupId} label='對話' value={activeOf(groupId)} onChange={(v) => selectTab(groupId, v)}
 *                 items={tabsOf(groupId)} onClose={closeTab} />
 *         } />
 *     )}
 * />
 * ```
 */
export interface TabGroupSplitLayoutProps<G extends string, T extends string> {
    layout: TabGroupLayoutNode<G>;
    groups: readonly TabGroup<G, T>[];
    /** 目前的焦點 group；有分割時其他 group 的分頁列變暗、選中分頁的底線改成次要色 */
    focusedGroupId?: G;
    /** 每一格畫什麼；通常是 `<TabGroupPanel groupId strip={<EditorTabs groupId … />}>…</TabGroupPanel>` */
    renderGroup: (groupId: G) => ReactNode;
    /** 按下或聚焦某一格（含疊在上面的 `RetainedPaneHost`，由它的 `onFocusOwningGroup` 另外接） */
    onFocusGroup: (groupId: G) => void;
    /** 分隔線放開一次、鍵盤每按一次呼叫一次。`nodePath` 是分割在樹裡的位置（例：`'first.second'`，根是 `''`） */
    onSplitRatioChange: (nodePath: string, ratio: number) => void;
    /**
     * 分頁放到別格（`index` 省略＝放最後），或拖到某一格的邊緣開新的分割（`splitDirection`：新的一格在 `groupId` 的哪一邊）。
     * 來源 group 被拖空時由頁面收起（`collapseGroupLayout`）
     */
    onDropTab: (tabId: T, target: { groupId: G; index?: number; splitDirection?: TabSplitDirection }) => void;
    /** 同一格裡重排 */
    onReorderTabs: (groupId: G, tabOrder: T[]) => void;
    /**
     * 拖曳中預覽：滑到別格的 body 時先顯示那一格的內容（`tabId` 是那一格要選的分頁，`activeGroupId` 是焦點 group）。
     * 取消拖曳時，元件用拖曳前的選中與焦點再呼叫一次還原；跨格放下時，在 `onDropTab` 之前呼叫一次，把來源格的選中還原
     */
    onPreviewDragActiveTab?: (args: { groupId: G; tabId: T | null; activeGroupId: G }) => void;
    /** 最外層的樣式（例：在面板裡撐滿） */
    className?: string;
}

/**
 * 分割版面裡的一格：上面是分頁列，下面是內容（body）。只能放在 `TabGroupSplitLayout` 的 `renderGroup` 裡。
 * 按下或聚焦這一格時呼叫版面的 `onFocusGroup`；拖曳時 body 是「放進這一格」的目標
 * @example
 * ```tsx
 * <TabGroupPanel groupId={groupId} strip={<EditorTabs groupId={groupId} … />}>
 *     {isEmpty ? <NewConversationPicker /> : null}
 * </TabGroupPanel>
 * ```
 */
export interface TabGroupPanelProps<G extends string> {
    groupId: G;
    /** 分頁列（通常是 `EditorTabs`，要給同一個 `groupId`，分頁才能拖） */
    strip: ReactNode;
    /** body 裡的內容（例：空的一格的選擇頁）；重的內容改用 `RetainedPaneHost` 疊上來 */
    children?: ReactNode;
}

/**
 * 疊在某一格 body 上的內容：放在分割樹外面（和 `TabGroupSplitLayout` 同一個 `position: relative` 的容器裡、排在它後面），
 * 分割、收起、分頁搬到別格時不重新掛上（state 與捲動位置都在）。每個分頁一個，用分頁 id 當 key，`groupId` 是它現在所在的格子；
 * 看得見時是 `tabpanel`，名稱是那一格選中的分頁
 * @example
 * ```tsx
 * <div className={css.stage}>
 *     <TabGroupSplitLayout … />
 *     {tabs.map((t) => (
 *         <RetainedPaneHost key={t.id} groupId={t.groupId} isVisible={activeOf(t.groupId) === t.id} onFocusOwningGroup={setFocused}>
 *             <Conversation id={t.id} />
 *         </RetainedPaneHost>
 *     ))}
 * </div>
 * ```
 */
export interface RetainedPaneHostProps<G extends string> {
    /** 現在所在的格子；`undefined` 時不顯示 */
    groupId: G | undefined;
    isVisible: boolean;
    /** 按下或聚焦這塊內容時（它不在格子的 DOM 裡，版面的 `onFocusGroup` 收不到） */
    onFocusOwningGroup?: (groupId: G) => void;
    /** 每次從看不見變成看得見時呼叫一次（含掛上時就看得見）；在量到位置、children 掛上之後。換成新的函式不會再呼叫 */
    onShown?: (host: HTMLElement) => void;
    children: ReactNode;
}


/** @example <Tooltip label='加入'><button aria-label='加入'>…</button></Tooltip> */
export interface TooltipProps {
    label: string;
    children: ReactElement;
}

/** @example <ContextMenu label='商品操作' groups={groups}><div tabIndex={0}>商品</div></ContextMenu> */
export interface ContextMenuProps extends Pick<MenuProps, 'groups' | 'label' | 'disabled'> {
    children: ReactElement;
}

/** @example <ConfirmDialog open={open} title='刪除清單' confirm='確認刪除' onConfirm={remove} onClose={close}>無法復原。</ConfirmDialog> */
export interface ConfirmDialogProps extends Pick<DialogProps, 'open' | 'title' | 'children' | 'onClose'> {
    title: string;
    confirm: string;
    onConfirm: () => void;
    disabled?: boolean;
}
