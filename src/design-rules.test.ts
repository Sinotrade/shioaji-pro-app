// src/design-rules.test.ts — 介面規範的自動檢查（docs/design/README.md〈自動檢查〉）。
// 文字比對的規則列出目前可以出現的檔案與次數：新的檔案出現、或清單裡的檔案次數變多就失敗，
// 訊息寫出規則編號與改法；次數變少不會失敗。這裡只比對文字，判斷不了用法對不對。
// 改大清單裡的數字或加檔案之前先問維護者（docs/design/README.md〈例外〉）。

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { stripComments } from './lib/strip-comments';

const ROOT = resolve(__dirname, '..');
// 先去掉註解：註解提到函式名稱不算用到
const sources = new Map(
    readdirSync(resolve(ROOT, 'src'), { recursive: true, encoding: 'utf8' })
        .map((p) => `src/${p.replace(/\\/g, '/')}`)
        .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p))
        .map((p): [string, string] => [p, stripComments(readFileSync(resolve(ROOT, p), 'utf8'))]),
);

// pattern 一律加 g：用 match 計次數
const TEXT_RULES: { id: string; what: string; pattern: RegExp; allowed: Record<string, number>; fix: string }[] = [
    {
        id: 'UX-TRADE-3',
        what: '送單、刪單、改單、預收券款的 API 路徑，背景執行、彈出視窗下單、Agent 下單核可、Agent 送出的 Tauri 命令與命令常數',
        // 命令常數（BRACKET_COMMAND.place 等）也算：用常數呼叫時程式裡沒有命令的字串
        pattern:
            /\/api\/v1\/order\/(?:place_order|cancel_order|update_price|update_qty|place_comboorder|cancel_comboorder|reserve_stock|reserve_earmarking)\b|['"`](?:execution_[a-z_]*|flash_popout_order_post|agent_approval_respond|agent_harness_post)\b|\b(?:BRACKET_COMMAND|PENDING_CONFIRM_COMMAND)\b/g,
        allowed: {
            // Agent 下單核可視窗回覆同意或拒絕
            'src/approval/main.tsx': 1,
            'src/lib/api.ts': 13,
            'src/lib/execution/background.ts': 26,
            'src/lib/execution/bracket-contract.ts': 10,
            'src/lib/execution/pending-confirm-contract.ts': 3,
            'src/lib/execution/pending-confirm.ts': 3,
            'src/lib/popout-order.ts': 1,
            'src/lib/shioaji.ts': 12,
            // 美股（複委託）的送單、刪單、改量
            'src/lib/us/us-api.ts': 3,
        },
        fix: '送單、刪單、改單一律走既有函式，不得自己呼叫 API 或 Tauri 命令；預收券款沒有既有函式，需要時先問維護者',
    },
    {
        id: 'UX-TRADE-3',
        what: 'bypassRisk',
        pattern: /\bbypassRisk\b/g,
        allowed: { 'src/lib/conditional/flatten.ts': 3, 'src/lib/trade.ts': 5, 'src/lib/trigger-engine.ts': 2 },
        fix: '新的手動送單入口不得傳 bypassRisk',
    },
    {
        id: 'UX-TRADE-3',
        what: '送單函式',
        pattern:
            /\b(?:placeQuickOrder|placeStockOrder|placeFuturesOrder|placeComboOrder|placeStockExitByShares|placePanelBracket|resolveBackgroundTrigger|createBackgroundBracket|placeUsOrder|placeReplacement|flashPlaceBracket|runFlatten|executeFlatten|resolvePendingTrigger|createBackgroundTrigger|replaceBackgroundBracket|rearmBackgroundBracket)\b/g,
        allowed: {
            'src/components/background-bracket-status.tsx': 5,
            'src/components/bottom-dock-positions.tsx': 4,
            'src/components/bottom-dock-us.tsx': 2,
            'src/components/candle-chart.tsx': 2,
            'src/components/combo-ticket.tsx': 3,
            'src/components/conditional-dialogs.tsx': 3,
            'src/components/conditional-form.tsx': 2,
            'src/components/conditional-panel.tsx': 9,
            'src/components/flash-order-us.tsx': 2,
            'src/components/flash-order.tsx': 8,
            'src/components/grid-ticket.tsx': 4,
            'src/components/odd-spread.tsx': 3,
            'src/components/order-ticket.tsx': 8,
            'src/components/pending-triggers.tsx': 3,
            'src/components/us-ticket-body.tsx': 2,
            'src/lib/conditional/flatten.ts': 5,
            'src/lib/conditional/panel-bracket.ts': 7,
            'src/lib/conditional/runtime.ts': 4,
            'src/lib/execution/background.ts': 5,
            'src/lib/flash-conditional.ts': 4,
            'src/lib/odd-spread-service.ts': 2,
            'src/lib/shioaji.ts': 3,
            'src/lib/trade.ts': 8,
            'src/lib/trigger-engine.ts': 12,
            'src/lib/us/us-api.ts': 1,
            'src/lib/us/us-order-actions.ts': 3,
        },
        fix: '新增了送單函式的呼叫：手動送單入口接 requestOrderConfirm（不得另做確認視窗）；一次送多筆或平倉要兩段式（UX-TRADE-10）；條件單、背景執行照 docs/design/ux-guidelines.md〈程式位置〉。不論哪一種都先問維護者',
    },
    {
        id: 'UX-TRADE-3',
        what: '刪單、改單函式',
        pattern:
            /\b(?:cancelOrder|cancelOrders|cancelAllOrders|cancelVerifiedOrder|cancelComboOrder|cancelRemainingEntry|updateOrderPrice|updateOrderQty|cancelUsOrder|reduceUsOrderQty|cancelUsTrade|reduceUsTrade)\b/g,
        allowed: {
            'src/components/bottom-dock-orders.tsx': 8,
            'src/components/bottom-dock-us.tsx': 5,
            'src/components/bracket-status.tsx': 2,
            'src/components/candle-chart.tsx': 4,
            'src/components/combo-ticket.tsx': 2,
            'src/components/flash-order-us.tsx': 2,
            'src/components/flash-order.tsx': 4,
            'src/components/grid-ticket.tsx': 4,
            'src/hooks/use-hotkeys.ts': 2,
            'src/lib/bracket.ts': 3,
            'src/lib/conditional/flatten.ts': 2,
            'src/lib/odd-spread-service.ts': 2,
            'src/lib/shioaji.ts': 7,
            'src/lib/trade.ts': 3,
            'src/lib/us/us-api.ts': 2,
            'src/lib/us/us-order-actions.ts': 6,
        },
        fix: '新的刪單、改單入口走既有函式；一次刪多筆或改多筆要兩段式（UX-TRADE-10），不得做成單鍵快捷鍵（UX-KEY-1）；寫法見 docs/design/ux-guidelines.md〈程式位置〉',
    },
    {
        id: 'UX-TRADE-3',
        what: '觸價單、括號單的建立與修改函式',
        pattern:
            /\b(?:addTrigger|addTriggerGroup|flashAddTrigger|registerBracket|modifyTrigger|modifyTriggerGroup|flashModifyTrigger|modifyBracket|replaceBackgroundTrigger)\b/g,
        allowed: {
            'src/components/candle-chart.tsx': 4,
            'src/components/conditional-form.tsx': 5,
            'src/components/conditional-panel.tsx': 7,
            'src/components/flash-order.tsx': 4,
            'src/components/order-ticket.tsx': 2,
            'src/lib/bracket.ts': 2,
            'src/lib/conditional/panel-bracket.ts': 4,
            'src/lib/execution/background.ts': 1,
            'src/lib/flash-conditional.ts': 10,
            'src/lib/trigger-engine.ts': 8,
        },
        fix: "觸價單、括號單觸發時用 source: 'auto' 送出，不跳手動下單確認：新的建立入口要在建立時讓使用者看過內容（照 docs/design/ux-guidelines.md〈程式位置〉），先問維護者",
    },
    {
        id: 'UX-TRADE-3',
        what: "source 設成 'auto' 或 'agent'（不經過手動下單確認）",
        // 型別宣告寫成 source: 'manual' | 'auto' 會算到，可選屬性 source?: … 不會；其他功能的 source 欄位也會算到
        pattern: /(?:\b|['"])source['"]?\s*(?::|=(?![=>]))[^,}\n]*['"`](?:auto|agent)['"`]/g,
        allowed: {
            'src/components/odd-spread.tsx': 1,
            'src/lib/conditional/flatten.ts': 3,
            'src/lib/odd-spread-service.ts': 1,
            'src/lib/trade.ts': 2,
            'src/lib/trigger-engine.ts': 2,
        },
        fix: "新的手動送單入口不得用 source: 'auto' 或 'agent' 略過手動下單確認",
    },
    {
        id: 'UI-KIT-1',
        what: 'type="number" 的輸入框',
        pattern: /\btype=\{?\s*['"]number['"]/g,
        allowed: {
            'src/components/custom-indicator-editor.tsx': 2,
            'src/components/indicator-dialog.tsx': 1,
            'src/components/replay-panel.tsx': 1,
        },
        fix: '數字輸入框用不寫 type 的文字框加 inputMode（numeric 或 decimal）',
    },
    {
        id: 'UI-KIT-1',
        what: '拿掉焦點外框（outline 設成 none 或 0）',
        // outline、outlineStyle、outlineWidth（鍵加不加引號都算）設成 none、0、0px，後面接 !important 也算
        pattern: /['"]?\boutline(?:Style|Width)?['"]?\s*:\s*(?:['"`]\s*(?:none|0(?:px)?)(?![\w.%])[^'"`]*['"`]|0(?![\w.%]))/g,
        // main（3ef4de0）上已有的；src/ui 的是浮出內容與對話框的外層，和用 data-highlighted 底色表示焦點的下拉選項
        allowed: {
            'src/components/assistant-fab.css.ts': 1,
            'src/components/bottom-dock-us.css.ts': 2,
            'src/components/bottom-dock.css.ts': 2,
            'src/components/candle-chart.css.ts': 1,
            'src/components/chain-map.css.ts': 1,
            'src/components/chart-drawing-tools.css.ts': 3,
            'src/components/chart-order-popover.css.ts': 2,
            'src/components/command-palette.css.ts': 1,
            'src/components/conditional-panel.css.ts': 1,
            'src/components/custom-indicator-editor.css.ts': 3,
            'src/components/derivative-explorer.css.ts': 2,
            'src/components/flash-order.css.ts': 2,
            'src/components/hud-header.css.ts': 1,
            'src/components/indicator-dialog.css.ts': 4,
            'src/components/intraday-chart.css.ts': 1,
            'src/components/layout-library.css.ts': 1,
            'src/components/market-pulse-panel.css.ts': 1,
            'src/components/odd-spread.css.ts': 1,
            'src/components/onboarding-setup.css.ts': 1,
            'src/components/opt-payoff.css.ts': 1,
            'src/components/option-expiry-picker.css.ts': 1,
            'src/components/order-ticket.css.ts': 4,
            'src/components/panel-chrome.css.ts': 1,
            'src/components/panel-library.css.ts': 1,
            'src/components/portfolio-bubbles.css.ts': 3,
            'src/components/scanner-panel.css.ts': 1,
            'src/components/server-settings-dialog.css.ts': 2,
            'src/components/watchlist.css.ts': 3,
            'src/ui/ui.css.ts': 4,
        },
        fix: "不拿掉瀏覽器的焦點外框；一定要拿掉時，同一個元件補 ':focus-visible' 的外框或底色，深淺色都看得到（docs/design/ui-design-system.md〈焦點〉）",
    },
    {
        id: 'UX-PERF-1',
        what: '容器查詢的條件用要讀字型的單位（ch、ex、cap、ic、lh 與 rch 等）',
        // 只看括號裡的 width、height 條件；欄寬等一般樣式用 ch 不算
        pattern:
            /\((?=(?:[^(){}'"`]|\$\{[^{}]*\}|\([^()]*\))*?\b(?:width|height|inline-size|block-size)\b)(?:[^){}'"`]|\$\{[^{}]*\}|\([^()]*\))*?(?<=[\d}])r?(?:ch|ex|cap|ic|lh)\b/g,
        allowed: {},
        fix: '改用 em、rem 或 px：舊版 WebView2（實測 120）會拿已經釋放的字型計算這些單位，整個 App 停掉（做法見 src/components/fit-vol.css.ts）',
    },
    {
        id: 'UI-KIT-1',
        what: 'CSS corner-shape（連續曲率）',
        pattern: /\bcornerShape\b|\bcorner-shape\b/g,
        allowed: {},
        fix: '圓角只用一般圓弧：連續曲率往內縮時兩條線在轉角處不等距，Mac 版的 WebKit 也不支援（docs/design/ui-design-system.md〈圓角〉）',
    },
    {
        id: 'UI-KIT-1',
        what: '直接呼叫 toLocaleString 或 new Intl.NumberFormat 格式化數字',
        pattern: /\.toLocaleString\(|\bIntl\.NumberFormat\b/g,
        // 唯一讀設定「數字千分位」的地方（格式器快取的型別與建立）
        allowed: { 'src/lib/utils/format.ts': 3 },
        fix: '數字一律用 src/lib/utils/format.ts 的函式（fmtPrice、fmtInt、fmtNum…），千分位跟著設定「數字千分位」；輸入框、圖表軸、語音用 fmtNum(v, { grouping: false }) 等明確不分組的寫法（docs/design/ui-design-system.md〈數字格式〉）',
    },
];

// 連線正常色 ok：只用於連線／運作正常狀態，不用於行情漲跌與損益（docs/design/ui-design-system.md〈色彩〉）。
// 列出可以用的檔案與次數；新的地方要用之前先問維護者，確認是連線或運作狀態才加進清單
const OK_COLOR = /\bcolor(?:\.ok(?:Bg|Foreground|Rgb)?\b|\[\s*['"`]ok(?:Bg|Foreground|Rgb)?['"`]\s*\])|\btint\(\s*['"`]ok['"`]/g;
const OK_COLOR_ALLOWED: Record<string, number> = {
    // 頂欄「伺服器」按鈕與浮層的連線指示點（led.live）
    'src/components/hud-header.css.ts': 1,
};

// 從 { 找到對應的 }，回傳 } 後面的位置；${…} 的大括號成對，照樣數得對
const blockEnd = (text: string, start: number) => {
    let depth = 0;
    for (let i = start; i < text.length; i++) {
        if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) return i + 1;
    }
    return text.length;
};

// ::before、::after 往外擴大可點範圍（UI-KIT-1 觸控）：擴出去的範圍會蓋到相鄰的元件。
// 算：負的 inset 或位置（字串、數字、calc(-…)），或 44px 的寬高（用 translate(-50%) 置中往外擴）。
// 選擇器寫在物件的鍵（'&::before'、'::after'、'&::before, &::after'）或 globalStyle 的第一個參數都算；
// 物件裡有 pointerEvents: 'none' 的是裝飾，不算
const outwardHitArea = (text: string) =>
    [...text.matchAll(/::(?:before|after)[^'"`\n]*['"`]\s*[:,]\s*\{/g)]
        .map((m) => text.slice(m.index, blockEnd(text, m.index + m[0].length - 1)))
        .filter(
            (o) =>
                (/\b(?:inset|left|right|top|bottom)\s*:\s*(?:['"`]\s*(?:-|calc\(\s*-)|-\s*\d)/.test(o) ||
                    /\b(?:width|height|minWidth|minHeight)\s*:\s*['"`]44px/.test(o)) &&
                !/pointerEvents\s*:\s*['"]none/.test(o),
        );
// UI-KIT-1：顏色只從 src/lib/theme-palette.ts 來（docs/design/ui-design-system.md〈色彩〉）。
// 私有模組（modules/，合成建置時才有）也檢查；只有 public repo 時略過
const moduleSources = new Map(
    existsSync(resolve(ROOT, 'modules'))
        ? readdirSync(resolve(ROOT, 'modules'), { recursive: true, encoding: 'utf8' })
              .map((p) => `modules/${p.replace(/\\/g, '/')}`)
              .filter((p) => /\.tsx?$/.test(p) && !/\.test\.tsx?$/.test(p) && !p.includes('/node_modules/'))
              .map((p): [string, string] => [p, stripComments(readFileSync(resolve(ROOT, p), 'utf8'))])
        : [],
);
const COLOR_MIX = /\bcolor-mix\(/g;
// 寫死的顏色：色碼、rgb()/rgba()/hsl()（rgba(var(--x), a) 是 tint() 的寫法，不算）、'white'、'black'、'#fff'
const RAW_COLOR = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\((?!\s*var\()|['"`](?:white|black)['"`]/g;
// 申請引導（apply-guide）有自己的色票（Shioaji logo 藏青，2026-11-25 owner 選定），見 docs/design/known-exceptions.md
const RAW_COLOR_ALLOWED: Record<string, number> = { 'src/components/apply-guide.css.ts': 40 };

// main（3ef4de0）上已有的：報價看板兩組之間的分隔線（寬 0 加 1px 左框線），不是給人點的範圍
const OUTWARD_ALLOWED: Record<string, number> = { 'src/components/quote-board.css.ts': 1 };

// 只放 lucide 圖示、沒有 aria-label／aria-labelledby 的 <button>（UI-KIT-1）。用語法樹判斷：title 不算名稱，有 {...props} 的不算
function iconOnlyButtons(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const icons = new Set<string>();
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || (st.moduleSpecifier as ts.StringLiteral).text !== 'lucide-react') continue;
        const b = st.importClause?.namedBindings;
        if (b && ts.isNamedImports(b)) b.elements.forEach((e) => icons.add(e.name.text));
    }
    if (!icons.size) return 0;
    // {a ? <X /> : <Y />} 兩邊都是圖示才算
    const isIcon = (c: ts.Node): boolean => {
        if (ts.isJsxExpression(c) && c.expression) return isIcon(c.expression);
        if (ts.isParenthesizedExpression(c)) return isIcon(c.expression);
        if (ts.isConditionalExpression(c)) return isIcon(c.whenTrue) && isIcon(c.whenFalse);
        return (ts.isJsxSelfClosingElement(c) || ts.isJsxElement(c)) && icons.has((ts.isJsxElement(c) ? c.openingElement : c).tagName.getText(sf));
    };
    let n = 0;
    const visit = (node: ts.Node) => {
        if (ts.isJsxElement(node) && node.openingElement.tagName.getText(sf) === 'button') {
            const named = node.openingElement.attributes.properties.some(
                (a) => ts.isJsxSpreadAttribute(a) || ['aria-label', 'aria-labelledby'].includes(a.name.getText(sf)),
            );
            // 空白文字與只有註解的 {/* … */} 不算內容
            const kids = node.children.filter((c) => !(ts.isJsxText(c) && !c.text.trim()) && !(ts.isJsxExpression(c) && !c.expression));
            if (!named && kids.length > 0 && kids.every(isIcon)) n++;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}

// 目前已有的，換到 src/ui 或補 aria-label 時把數字改小
const ICON_ONLY_ALLOWED: Record<string, number> = {
    'src/components/bottom-dock-shared.tsx': 1,
    'src/components/candle-chart.tsx': 5,
    'src/components/combo-ticket.tsx': 1,
    'src/components/custom-indicator-editor.tsx': 2,
    'src/components/indicator-dialog.tsx': 3,
    'src/components/intraday-chart.tsx': 1,
    'src/components/intraday-wall.tsx': 4,
    'src/components/layout-library.tsx': 3,
    'src/components/opt-payoff.tsx': 1,
    'src/components/panel-chrome.tsx': 2,
    'src/components/settings-dialog.tsx': 1,
    'src/components/tray-panel.tsx': 2,
    'src/components/watchlist.tsx': 9,
};

// motion（motion/react）的 layout 動畫沒有 layoutDependency：每次重繪都要重新量版面（UX-PERF-1）。有 {...props} 的不算
function layoutWithoutDependency(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let n = 0;
    const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && /^(?:motion|m)\.\w+$/.test(node.tagName.getText(sf))) {
            const names = node.attributes.properties.map((a) => (ts.isJsxSpreadAttribute(a) ? null : a.name.getText(sf)));
            if (names.includes('layout') && !names.includes('layoutDependency') && !names.includes(null)) n++;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}

// 目前已有的，補上 layoutDependency 時把數字改小
const LAYOUT_ALLOWED: Record<string, number> = { 'src/components/sector-heatmap.tsx': 2 };

// emoji 與當圖示用的符號字元（UI-KIT-1 圖示）：圖示只用 lucide。▲▼ 只允許放在主報價大字旁（quote-board），
// 其他地方的漲跌寫正負號、排序箭頭用 lucide 的 ArrowUp／ArrowDown（docs/design/ui-design-system.md〈圖示〉〈漲跌的寫法〉）
// ©®™ 是一般文字，不算；國旗（區域指示符號）與數字鍵帽（U+20E3）算
const EMOJI = /(?![©®™])\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}\u20E3]|[✓✕✗▲▼△▽↺]/gu;
// 主報價大字（報價板）：▲▼ 可以放在主價旁，不算
const MAIN_QUOTE_FILES = new Set(['src/components/quote-board.tsx']);
// 目前已有的（2026-12-10），換成 lucide 圖示或正負號時把數字改小
const EMOJI_ALLOWED: Record<string, number> = {
    'src/components/bottom-dock-orders.tsx': 2,
    'src/components/bottom-dock-positions.tsx': 2,
    'src/components/candle-chart.tsx': 2,
    'src/components/chain-heat.tsx': 3,
    'src/components/chips-card.tsx': 1,
    'src/components/combo-list.tsx': 1,
    'src/components/combo-ticket.tsx': 9,
    'src/components/custom-theme-editor.tsx': 2,
    'src/components/debug-panel.tsx': 1,
    'src/components/flash-order-us.tsx': 10,
    'src/components/flash-order.tsx': 36,
    'src/components/foreign-server-chip.tsx': 2,
    'src/components/grid-ticket.tsx': 4,
    'src/components/odd-spread.tsx': 5,
    'src/components/opt-payoff.tsx': 1,
    'src/components/order-ticket.tsx': 12,
    'src/components/server-manager.tsx': 19,
    'src/components/settings-dialog.tsx': 3,
    'src/components/tray-panel.tsx': 2,
    'src/design-gallery/gallery.tsx': 1,
    'src/lib/boot.ts': 7,
    'src/lib/flash-flatten-restore.ts': 8,
    'src/lib/tauri.ts': 5,
    'src/lib/trade.ts': 1,
};

// .tsx 行內樣式與 SVG 屬性寫死 px 的字級（UI-KIT-1 設計變數）：fontSize: 11、fontSize: '12px'、fontSize={10}。
// rem 寫法與 vars.fontSize[n] 不算；canvas 的 ctx.font 不在這裡查（known-exceptions.md）
// 物件的鍵（加不加引號）與 JSX 屬性（fontSize=…，等號前後沒有空白）才算；const fontSize = 12 這種變數不算
const PX_FONT_SIZE =
    /\bfontSize['"]?\s*:\s*(?:\d+(?:\.\d+)?(?![\w.%'"`])|['"`]\s*\d+(?:\.\d+)?px\b)|\bfontSize=\{?\s*(?:\d+(?:\.\d+)?(?![\w.%])|['"`]\s*\d+(?:\.\d+)?(?:px)?['"`])/g;
// 目前已有的（2026-12-10）
const PX_FONT_SIZE_ALLOWED: Record<string, number> = {
    'src/components/candle-chart.tsx': 1,
    'src/components/intraday-chart.tsx': 1,
    'src/components/intraday-wall.tsx': 1,
    'src/components/layout-library.tsx': 4,
    'src/components/replay-panel.tsx': 1,
};

// 寫死的 z-index（UI-KIT-1 層級）：10 以上用 vars.z.*；面板內的堆疊 0–9 可以直接寫
const RAW_Z_INDEX = /\bz(?:Index|-index)['"]?\s*:\s*['"`]?\s*(?:[1-9][\d_]*\d|\d+(?:\.\d+)?e\d+)\b/g;
// 目前已有的（2026-12-10），換成 vars.z.* 時把數字改小
const RAW_Z_INDEX_ALLOWED: Record<string, number> = {
    'src/components/apply-guide.css.ts': 1,
    'src/components/assistant-fab.css.ts': 3,
    'src/components/bottom-dock-us.css.ts': 2,
    'src/components/candle-chart.css.ts': 3,
    'src/components/chart-drawing-tools.css.ts': 3,
    'src/components/chart-order-popover.css.ts': 2,
    'src/components/command-palette.css.ts': 1,
    'src/components/conditional-panel.css.ts': 3,
    'src/components/custom-indicator-editor.css.ts': 1,
    'src/components/derivative-explorer.css.ts': 1,
    'src/components/event-toasts.css.ts': 1,
    'src/components/flash-order.css.ts': 3,
    'src/components/hud-header.css.ts': 4,
    'src/components/indicator-dialog.css.ts': 2,
    'src/components/intraday-chart.css.ts': 3,
    'src/components/intraday-wall.css.ts': 2,
    'src/components/layout-library.css.ts': 2,
    'src/components/market-pulse-panel.css.ts': 2,
    'src/components/onboarding-setup.css.ts': 1,
    'src/components/option-expiry-picker.css.ts': 1,
    'src/components/order-confirm-dialog.css.ts': 1,
    'src/components/order-ticket.css.ts': 1,
    'src/components/panel-chrome.css.ts': 2,
    'src/components/panel-library.css.ts': 2,
    'src/components/pending-confirm.css.ts': 2,
    'src/components/pending-triggers.css.ts': 2,
    'src/components/quote-board-settings.css.ts': 2,
    'src/components/server-settings-dialog.css.ts': 2,
    'src/components/settings-dialog.css.ts': 2,
    'src/components/watchlist.css.ts': 1,
    'src/grid.css.ts': 1,
    'src/ui/ui.css.ts': 4,
};

// lucide 圖示寫死大小或線寬（UI-KIT-1 圖示）：size 是數字（size={12}、size="12"），或 strokeWidth 不是 2。
// 用語法樹判斷，只看從 lucide-react 引入的元件；size="1em" 與 size={變數} 不算
function lucideHardCoded(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const icons = new Set<string>();
    const namespaces = new Set<string>();
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || (st.moduleSpecifier as ts.StringLiteral).text !== 'lucide-react') continue;
        const b = st.importClause?.namedBindings;
        if (b && ts.isNamedImports(b)) b.elements.forEach((e) => icons.add(e.name.text));
        // import * as L from 'lucide-react' 的 <L.X />
        if (b && ts.isNamespaceImport(b)) namespaces.add(b.name.text);
    }
    if (!icons.size && !namespaces.size) return 0;
    const isLucide = (tag: string) => icons.has(tag) || (tag.includes('.') && namespaces.has(tag.split('.')[0]!));
    const value = (a: ts.JsxAttribute): string | null => {
        const init = a.initializer;
        if (!init) return null;
        if (ts.isStringLiteral(init)) return init.text;
        if (ts.isJsxExpression(init) && init.expression) {
            const e = init.expression;
            if (ts.isNumericLiteral(e) || ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) return e.text;
        }
        return null;
    };
    let n = 0;
    const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && isLucide(node.tagName.getText(sf))) {
            for (const a of node.attributes.properties) {
                if (!ts.isJsxAttribute(a)) continue;
                const name = a.name.getText(sf);
                const v = value(a);
                if (name === 'size' && v !== null && /^\d+(?:\.\d+)?(?:px)?$/.test(v.trim())) n++;
                else if (name === 'strokeWidth' && !(v !== null && Number(v) === 2)) n++;
            }
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}
// 目前已有的（2026-12-10），換成 icon.sm／icon.md 時把數字改小
const LUCIDE_ALLOWED: Record<string, number> = {
    'src/components/account-detail.tsx': 4,
    'src/components/account-query-failure.tsx': 1,
    'src/components/app-error-boundary.tsx': 3,
    'src/components/apply-guide.tsx': 59,
    'src/components/assistant-fab.tsx': 5,
    'src/components/background-bracket-status.tsx': 5,
    'src/components/bottom-dock-account.tsx': 4,
    'src/components/bottom-dock-orders.tsx': 2,
    'src/components/bottom-dock-positions.tsx': 2,
    'src/components/bottom-dock-shared.tsx': 2,
    'src/components/bottom-dock-us.tsx': 1,
    'src/components/candle-chart.tsx': 21,
    'src/components/chain-detail.tsx': 5,
    'src/components/chain-feed.tsx': 2,
    'src/components/chain-map.tsx': 2,
    'src/components/chain-rank-card.tsx': 1,
    'src/components/chain-rank.tsx': 4,
    'src/components/chain-rotation.tsx': 1,
    'src/components/chart-drawing-tools.tsx': 29,
    'src/components/chart-order-popover.tsx': 2,
    'src/components/child-setup-notice.tsx': 4,
    'src/components/combo-ticket.tsx': 5,
    'src/components/company-panel.tsx': 21,
    'src/components/conditional-dialogs.tsx': 4,
    'src/components/conditional-form.tsx': 5,
    'src/components/conditional-panel.tsx': 26,
    'src/components/conditional-ui.tsx': 1,
    'src/components/credential-profiles.tsx': 30,
    'src/components/custom-indicator-editor.tsx': 4,
    'src/components/custom-theme-editor.tsx': 1,
    'src/components/event-toasts.tsx': 4,
    'src/components/external-link.tsx': 1,
    'src/components/feature-gate.tsx': 2,
    'src/components/flash-link-host.tsx': 15,
    'src/components/flash-order-us.tsx': 4,
    'src/components/flash-order.tsx': 12,
    'src/components/flash-protect.tsx': 1,
    'src/components/flash-quick-menu.tsx': 9,
    'src/components/flash-totals-bar.tsx': 3,
    'src/components/foreign-server-chip.tsx': 1,
    'src/components/grid-ticket.tsx': 2,
    'src/components/hud-header.tsx': 6,
    'src/components/indicator-dialog.tsx': 14,
    'src/components/intraday-chart.tsx': 1,
    'src/components/intraday-wall.tsx': 4,
    'src/components/layout-library.tsx': 5,
    'src/components/market-pulse-panel.tsx': 11,
    'src/components/notice-center.tsx': 3,
    'src/components/odd-spread.tsx': 6,
    'src/components/onboarding-setup.tsx': 1,
    'src/components/opt-payoff.tsx': 2,
    'src/components/option-chain.tsx': 1,
    'src/components/order-ticket.tsx': 5,
    'src/components/panel-chrome.tsx': 9,
    'src/components/panel-error-boundary.tsx': 2,
    'src/components/panel-library.tsx': 4,
    'src/components/pending-confirm.tsx': 13,
    'src/components/portfolio-lanes.tsx': 2,
    'src/components/portfolio-sector.tsx': 6,
    'src/components/quote-board-settings.tsx': 8,
    'src/components/quote-board.tsx': 1,
    'src/components/replay-panel.tsx': 3,
    'src/components/sector-heatmap.tsx': 3,
    'src/components/server-env-notice.tsx': 2,
    'src/components/server-manager.tsx': 16,
    'src/components/server-settings-dialog.tsx': 1,
    'src/components/server-start-error-panel.tsx': 2,
    'src/components/settings-dialog.tsx': 11,
    'src/components/stock-futures-panel.tsx': 1,
    'src/components/tick-tape.tsx': 1,
    'src/components/tray-panel.tsx': 2,
    'src/components/us-account-panels.tsx': 2,
    'src/components/us-ticket-body.tsx': 2,
    'src/components/warrant-panel.tsx': 1,
    'src/components/watchlist.tsx': 14,
    'src/design-gallery/gallery.tsx': 17,
    'src/ui/base.tsx': 4,
};

// JSX 屬性的字串值：type='checkbox'、role={'switch'}、role={`switch`}；不是字串常數時回傳 null
const jsxAttrText = (a: ts.JsxAttribute): string | null => {
    const init = a.initializer;
    if (!init) return null;
    if (ts.isStringLiteral(init)) return init.text;
    if (ts.isJsxExpression(init) && init.expression && (ts.isStringLiteral(init.expression) || ts.isNoSubstitutionTemplateLiteral(init.expression)))
        return init.expression.text;
    return null;
};

// 核取方塊沒有用 controls.css.ts 的 checkbox（UI-KIT-1 元件；docs/design/ui-design-system.md〈現在必須用什麼〉）：
// JSX 的 <input type="checkbox">，className 裡沒有引用 controls.css 的 checkbox（具名引入的 checkbox，或 import * as c 的 c.checkbox）。
// 沒有 className、className 只用自己樣式檔的類別都算（瀏覽器預設的藍色勾）；可以和其他類別一起寫（clsx(c.checkbox, x)）。有 {...props} 的不算
function checkboxWithoutKit(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const named = new Set<string>();
    const namespaces = new Set<string>();
    for (const st of sf.statements) {
        if (!ts.isImportDeclaration(st) || !/(?:^|\/)controls\.css(?:\.ts)?$/.test((st.moduleSpecifier as ts.StringLiteral).text)) continue;
        const b = st.importClause?.namedBindings;
        if (b && ts.isNamedImports(b)) b.elements.filter((e) => (e.propertyName ?? e.name).text === 'checkbox').forEach((e) => named.add(e.name.text));
        if (b && ts.isNamespaceImport(b)) namespaces.add(b.name.text);
    }
    const usesKit = (e: ts.Node): boolean => {
        if (ts.isIdentifier(e) && named.has(e.text)) return true;
        if (ts.isPropertyAccessExpression(e) && e.name.text === 'checkbox' && ts.isIdentifier(e.expression) && namespaces.has(e.expression.text)) return true;
        return ts.forEachChild(e, usesKit) ?? false;
    };
    let n = 0;
    const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === 'input') {
            const props = node.attributes.properties;
            const attr = (name: string) => props.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === name);
            const type = attr('type');
            const cls = attr('className')?.initializer;
            if (type && jsxAttrText(type) === 'checkbox' && !props.some(ts.isJsxSpreadAttribute) && !(cls && usesKit(cls))) n++;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}
// main（7d99573，2026-12-11）上已有的 28 處，改用 controls.css.ts 的 checkbox 時把數字改小（docs/design/ui-design-system.md〈現在必須用什麼〉）。
// apply-guide 的 optionBox 是申請引導自己的色票（docs/design/known-exceptions.md）
const CHECKBOX_ALLOWED: Record<string, number> = {
    'src/components/apply-guide.tsx': 3,
    'src/components/bottom-dock-orders.tsx': 3,
    'src/components/bottom-dock-positions.tsx': 3,
    'src/components/chart-drawing-tools.tsx': 9,
    'src/components/conditional-form.tsx': 1,
    'src/components/flash-protect.tsx': 1,
    'src/components/indicator-dialog.tsx': 4,
    'src/components/market-pulse-panel.tsx': 2,
    'src/components/opt-payoff.tsx': 1,
    'src/components/quote-board-settings.tsx': 1,
};

// 自己標 role="switch" 的元素（UI-KIT-1 元件：開關一律用 src/ui 的 Switch，不得自己標元件角色）。用語法樹判斷，src/ui 不看
function roleSwitch(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let n = 0;
    const visit = (node: ts.Node) => {
        if (ts.isJsxAttribute(node) && node.name.getText(sf) === 'role' && jsxAttrText(node)?.trim() === 'switch') n++;
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}
// main（7d99573，2026-12-11）上已有的 5 處，換成 src/ui 的 Switch 時把數字改小（docs/design/ui-design-system.md〈現在必須用什麼〉）
const ROLE_SWITCH_ALLOWED: Record<string, number> = {
    'src/components/conditional-dialogs.tsx': 1,
    'src/components/conditional-form.tsx': 1,
    'src/components/flash-protect.tsx': 1,
    'src/components/server-manager.tsx': 2,
};

// 原生滑桿 <input type="range">（UI-KIT-1 元件：滑桿一律用 src/ui 的 Slider，外觀照 shadcn 的 Slider、跟著設計變數）。
// 用語法樹判斷 JSX 的 input 與 type 屬性的字串值，src/ui 不看
function rangeInput(file: string, text: string): number {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    let n = 0;
    const visit = (node: ts.Node) => {
        if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText(sf) === 'input') {
            const type = node.attributes.properties.find((a): a is ts.JsxAttribute => ts.isJsxAttribute(a) && a.name.getText(sf) === 'type');
            if (type && jsxAttrText(type)?.trim() === 'range') n++;
        }
        ts.forEachChild(node, visit);
    };
    visit(sf);
    return n;
}
// main（6ce7928，2026-12-11）上已有的 6 處，換成 src/ui 的 Slider 時把數字改小（docs/design/ui-design-system.md〈現在必須用什麼〉）
const RANGE_INPUT_ALLOWED: Record<string, number> = {
    'src/components/chart-drawing-tools.tsx': 2,
    'src/components/indicator-dialog.tsx': 1,
    'src/components/intraday-chart.tsx': 1,
    'src/components/intraday-wall.tsx': 1,
    'src/components/replay-panel.tsx': 1,
};

// 引用 @base-ui（UI-KIT-1）：import ... from、import()、require() 都算
const importsBaseUi = (text: string) => /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]@base-ui\//.test(text);
// 引用 @dnd-kit（UI-KIT-1）：分頁拖曳只在 src/ui（TabGroupSplitLayout、EditorTabs）裡用
const importsDndKit = (text: string) => /(?:\bfrom\s+|\bimport\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)['"]@dnd-kit\//.test(text);

// 框架的樣式檔：動態效果的兩項檢查只看這些（UI-KIT-1 動態）
const isFrameworkStyle = (f: string) => f === 'src/components/controls.css.ts' || /^src\/ui\/(?:[^/]+\/)*[^/]+\.css\.ts$/.test(f);

// 有位移、縮放、改變大小的動畫（transition 的屬性，或任何 animation）：同一條宣告裡要有 REDUCED_MOTION。
// 以檔案最上層的每一條宣告為單位，同檔其他宣告有 REDUCED_MOTION 不算。判斷不了 REDUCED_MOTION 裡有沒有真的關掉
const MOVES = /\banimation\w*\s*:|\btransition\w*\s*:\s*[`'"][^`'"]*(?<![-\w])(?:transform|translate|scale|rotate|left|right|top|bottom|inset|width|height|max-width|max-height|min-width|min-height|all)(?![-\w])/;
function motionWithoutReduce(file: string, text: string): string[] {
    const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    return sf.statements
        .map((st) => st.getText(sf))
        .filter((t) => MOVES.test(t) && !t.includes('REDUCED_MOTION'))
        .map((t) => t.split('\n')[0]!);
}

// 寫死的顏色、字級、圓角、間距（UI-KIT-1）。只看新的 *.css.ts：既有的列在 STYLE_HARDCODED_ALLOWED，不檢查
// shortcut: 不看具名顏色（white、red 等）、陰影、負數與樣板字串組出的值、.tsx 的行內樣式；要更嚴時再加
function hardCodedStyles(text: string): string[] {
    const found: string[] = [];
    // 字串中間的色碼也算（'1px solid #444'）
    for (const m of text.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\(/g)) found.push(m[0]);
    for (const m of text.matchAll(/\b(font|fontSize|[bB]order\w*Radius|gap|rowGap|columnGap|padding\w*|margin\w*)\s*:\s*([^,}\n]+)/g)) {
        const v = m[2]!.trim();
        // 以數字開頭、而且有不是 0 的數字才算：vars.*、concentric()、'inherit'、0、'0 auto' 都不算。
        // 樣板字串裡 ${…} 的內容不看：`0 ${vars.space[5]}` 的 5 是變數的編號，不是寫死的數值
        if (!/^['"`]?\d/.test(v) || !/[1-9]/.test(v.replace(/\$\{[^}]*\}?/g, ''))) continue;
        if (/^['"`]50%['"`]$/.test(v) && /Radius$/.test(m[1]!)) continue; // 圓形的 '50%'
        found.push(`${m[1]}: ${v}`);
    }
    return found;
}

// main（3ef4de0，2026-11-27）上已經寫死數值的樣式檔；改成設計變數後可以從清單拿掉，不得再加檔案
const STYLE_HARDCODED_ALLOWED = new Set([
    'src/App.css.ts',
    'src/approval/approval.css.ts',
    'src/components/app-error-boundary.css.ts',
    'src/components/apply-guide.css.ts',
    'src/components/assistant-fab.css.ts',
    'src/components/async-status.css.ts',
    'src/components/bottom-dock-us.css.ts',
    'src/components/bottom-dock.css.ts',
    'src/components/bracket-status.css.ts',
    'src/components/candle-chart.css.ts',
    'src/components/chain-map.css.ts',
    'src/components/chart-drawing-tools.css.ts',
    'src/components/chart-order-popover.css.ts',
    'src/components/child-setup-notice.css.ts',
    'src/components/combo-ticket.css.ts',
    'src/components/command-palette.css.ts',
    'src/components/company-panel.css.ts',
    'src/components/conditional-panel.css.ts',
    'src/components/custom-indicator-editor.css.ts',
    'src/components/custom-theme-editor.css.ts',
    'src/components/debug-panel.css.ts',
    'src/components/depth-ladder.css.ts',
    'src/components/depth-map.css.ts',
    'src/components/derivative-explorer.css.ts',
    'src/components/event-toasts.css.ts',
    'src/components/flash-link-host.css.ts',
    'src/components/flash-order-us.css.ts',
    'src/components/flash-order.css.ts',
    'src/components/hud-header.css.ts',
    'src/components/indicator-dialog.css.ts',
    'src/components/intraday-chart.css.ts',
    'src/components/intraday-wall.css.ts',
    'src/components/layout-library.css.ts',
    'src/components/market-pulse-panel.css.ts',
    'src/components/notice-center.css.ts',
    'src/components/odd-spread.css.ts',
    'src/components/onboarding-setup.css.ts',
    'src/components/opt-payoff.css.ts',
    'src/components/option-chain.css.ts',
    'src/components/option-expiry-picker.css.ts',
    'src/components/order-confirm-dialog.css.ts',
    'src/components/order-ticket.css.ts',
    'src/components/panel-chrome.css.ts',
    'src/components/panel-error-boundary.css.ts',
    'src/components/panel-library.css.ts',
    'src/components/panel.css.ts',
    'src/components/pending-confirm.css.ts',
    'src/components/pending-triggers.css.ts',
    'src/components/pnl-panel.css.ts',
    'src/components/portfolio-bubbles.css.ts',
    'src/components/portfolio-lanes.css.ts',
    'src/components/portfolio-sector.css.ts',
    'src/components/product-badge.css.ts',
    'src/components/product-search-details.css.ts',
    'src/components/quote-board-settings.css.ts',
    'src/components/quote-board.css.ts',
    'src/components/replay-panel.css.ts',
    'src/components/scanner-panel.css.ts',
    'src/components/sector-heatmap.css.ts',
    'src/components/server-monitor.css.ts',
    'src/components/server-settings-dialog.css.ts',
    'src/components/server-start-error-panel.css.ts',
    'src/components/settings-dialog.css.ts',
    'src/components/tick-tape.css.ts',
    'src/components/tray-panel.css.ts',
    'src/components/us-ticket.css.ts',
    'src/components/vol-profile.css.ts',
    'src/components/watchlist.css.ts',
    'src/grid.css.ts',
]);

describe('介面規範的自動檢查（docs/design/README.md）', () => {
    it.each(TEXT_RULES)('$id：$what 只在清單裡的檔案出現，次數不超過清單', ({ id, pattern, allowed, fix }) => {
        const more = [...sources]
            .map(([file, text]): [string, number] => [file, text.match(pattern)?.length ?? 0])
            .filter(([file, n]) => n > (allowed[file] ?? 0))
            .map(([file, n]) => `${file}：清單 ${allowed[file] ?? 0} 處，現在 ${n} 處`);
        expect(
            more,
            `${id}：${fix}。確實需要時先問維護者（docs/design/README.md〈例外〉），` +
                `同意後才改 src/design-rules.test.ts 的清單：\n${more.join('\n')}`,
        ).toEqual([]);
    });

    it('UX-TRADE-3 與 type="number" 的判斷', () => {
        const count = (what: string, s: string) => s.match(TEXT_RULES.find((r) => r.what === what)!.pattern)?.length ?? 0;
        const command = '送單、刪單、改單、預收券款的 API 路徑，背景執行、彈出視窗下單、Agent 下單核可、Agent 送出的 Tauri 命令與命令常數';
        expect(count(command, "apiPost('/api/v1/order/place_order', b)")).toBe(1);
        expect(count(command, 'invoke(`execution_${op}`)')).toBe(1);
        expect(count(command, "invoke('agent_harness_post', {})")).toBe(1);
        expect(count(command, 'BRACKET_COMMAND.create')).toBe(1);
        expect(count(command, "apiGet('/api/v1/order/list_trades')")).toBe(0);
        expect(count('bypassRisk', 'place(o, { bypassRisk: true })')).toBe(1);
        expect(count('bypassRisk', 'bypassRiskCheck')).toBe(0);
        expect(count('送單函式', 'placeStockOrder(o)')).toBe(1);
        expect(count('送單函式', 'placeStockOrderLater(o)')).toBe(0);
        expect(count('刪單、改單函式', 'cancelAllOrders()')).toBe(1);
        expect(count('刪單、改單函式', 'cancelOrdersLabel')).toBe(0);
        expect(count('觸價單、括號單的建立與修改函式', 'addTrigger({})')).toBe(1);
        expect(count('觸價單、括號單的建立與修改函式', 'addTriggerGroup([])')).toBe(1);
        expect(count('觸價單、括號單的建立與修改函式', 'removeTrigger(id)')).toBe(0);
        const source = "source 設成 'auto' 或 'agent'（不經過手動下單確認）";
        expect(count(source, "{ source: x ? 'auto' : 'manual' }")).toBe(1);
        expect(count(source, "opts.source = 'agent'")).toBe(1);
        expect(count(source, 'const o = { source: `auto` }')).toBe(1);
        expect(count(source, "opts?.source === 'agent'")).toBe(0);
        expect(count(source, "{ source: 'manual' }")).toBe(0);
        expect(count('type="number" 的輸入框', '<input type="number" />')).toBe(1);
        expect(count('type="number" 的輸入框', '<input inputMode="numeric" />')).toBe(0);
        const outline = '拿掉焦點外框（outline 設成 none 或 0）';
        expect(count(outline, "outline: 'none', outline: 0, outline: '0'")).toBe(3);
        expect(count(outline, "outline: '2px solid', outlineOffset: 0, outline: `0.5px solid`")).toBe(0);
        expect(count(outline, "outline: '0px', outline: 'none !important', outlineStyle: 'none', outlineWidth: 0, 'outline': 'none'")).toBe(5);
        expect(count(outline, "outline: '2px solid Highlight', outlineWidth: '2px', outlineOffset: '-2px'")).toBe(0);
        expect(count('CSS corner-shape（連續曲率）', "cornerShape: 'squircle', 'corner-shape': 'round'")).toBe(2);
        const fontUnit = '容器查詢的條件用要讀字型的單位（ch、ex、cap、ic、lh 與 rch 等）';
        expect(count(fontUnit, "`${box} (width < ${n}ch)`, `(max-width: 20ch)`, '(8.5ex <= width <= 9rem)', '(height > calc(2lh + 1px))', '(width >= 3rcap)', '(calc(1px + 2ch) < inline-size)', '(width < max(3em, 2ic))'")).toBe(7);
        expect(count(fontUnit, "`${box} (width < ${chToEm(n)})`, '(max-width: 20rem)', style({ width: '18ch' }), 'minmax(6ch, 1fr)', `calc(${n}ch + 1px)`")).toBe(0);
        const locale = '直接呼叫 toLocaleString 或 new Intl.NumberFormat 格式化數字';
        expect(count(locale, "v.toLocaleString(), n.toLocaleString('en-US', { maximumFractionDigits: 0 })")).toBe(2);
        expect(count(locale, "new Intl.NumberFormat('en-US'), const f: Intl.NumberFormat = x")).toBe(2);
        expect(count(locale, 'd.toLocaleDateString(), d.toLocaleTimeString(), fmtNum(v)')).toBe(0);
    });

    it('UI-KIT-1 的判斷：::before、::after 用負的位置往外擴才算', () => {
        expect(outwardHitArea("'&::before': { content: \"''\", position: 'absolute', inset: '-11px' }")).toHaveLength(1);
        expect(outwardHitArea("'&::before': { content: \"''\", left: '-1px', right: '-1px', top: '50%' }")).toHaveLength(1);
        expect(outwardHitArea("'&::after': { content: \"''\", inset: 0 }")).toEqual([]);
        expect(outwardHitArea("'&::after': { content: \"''\", top: '-1px', pointerEvents: 'none' }")).toEqual([]);
        // 鍵不加 &、兩個一起寫、globalStyle、數字、calc(-…)、${…} 在負值前面、置中的 44px 都算
        expect(outwardHitArea("'::before': { inset: -11 }")).toHaveLength(1);
        expect(outwardHitArea("'&::before, &::after': { top: '-2px' }")).toHaveLength(1);
        expect(outwardHitArea('globalStyle(`${a}::after`, { left: `calc(-1 * ${b})` })')).toHaveLength(1);
        expect(outwardHitArea("'&::before': { left: `${a}`, top: '-1px' }")).toHaveLength(1);
        expect(outwardHitArea("'&::before': { top: '50%', height: '44px', transform: 'translateY(-50%)' }")).toHaveLength(1);
        expect(outwardHitArea("'::after': { top: '2px', width: '10px', height: '10px' }")).toEqual([]);
    });

    it('UI-KIT-1：觸控的可點範圍不用 ::before、::after 往外擴', () => {
        const bad = [...sources]
            .filter(([f]) => f.endsWith('.css.ts'))
            .flatMap(([f, text]) => {
                const found = outwardHitArea(text);
                return found.length > (OUTWARD_ALLOWED[f] ?? 0) ? found.map((o) => `${f}：${o.replace(/\s+/g, ' ')}`) : [];
            });
        expect(
            bad,
            '觸控時加大元件本身（minWidth、minHeight 44px），不用 ::before、::after 往外擴：擴出去的範圍會蓋到相鄰的元件，' +
                '點邊緣時點到隔壁（docs/design/ui-design-system.md〈觸控〉）。裝飾用的加 pointerEvents: \'none\'：\n' +
                bad.join('\n'),
        ).toEqual([]);
    });

    it('UI-KIT-1 的判斷：import、import()、require() 引用 @base-ui 才算', () => {
        // 私有模組（modules/）自己寫元件時常見的寫法：合成建置時要被擋下
        expect(importsBaseUi("import { Menu } from '@base-ui/react/menu';")).toBe(true);
        expect(importsBaseUi('import { Tabs as T } from "@base-ui/react/tabs";')).toBe(true);
        expect(importsBaseUi("const m = await import('@base-ui/react/popover');")).toBe(true);
        expect(importsBaseUi("const { Dialog } = require('@base-ui/react/dialog');")).toBe(true);
        expect(importsBaseUi("export { Menu } from '@base-ui/react/menu';")).toBe(true);
        expect(importsBaseUi("import '@base-ui/react/menu';")).toBe(true);
        expect(importsBaseUi("import { EditorTabs, Menu } from '../../src/ui';")).toBe(false);
        expect(importsBaseUi("const note = 'base-ui 只在 src/ui 用';")).toBe(false);
    });

    it('UI-KIT-1：只有 src/ui 可以引用 @base-ui，版本鎖定 1.9.0', () => {
        // 樣式檔不看；私有模組（modules/，合成建置時才有）也檢查，自己寫的元件（例：輸入時的候選清單）不得直接引用
        const direct = [...sources, ...moduleSources]
            .filter(([file]) => !file.startsWith('src/ui/'))
            .filter(([, text]) => importsBaseUi(text))
            .map(([file]) => file);
        expect(direct, 'UI-KIT-1：以下檔案直接引用了 @base-ui，請改從 src/ui 取用：\n' + direct.join('\n')).toEqual([]);
        const { dependencies } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
        expect(dependencies['@base-ui/react'], 'UI-KIT-1：@base-ui/react 版本鎖定 1.9.0，不加 ^ 或 ~').toBe('1.9.0');
    });

    it('UI-KIT-1 的判斷：import、import()、require() 引用 @dnd-kit 才算；框架樣式檔含 src/ui 的子目錄', () => {
        expect(importsDndKit("import { DndContext } from '@dnd-kit/core';")).toBe(true);
        expect(importsDndKit("import { useSortable } from \"@dnd-kit/sortable\";")).toBe(true);
        expect(importsDndKit("const m = await import('@dnd-kit/core');")).toBe(true);
        expect(importsDndKit("const note = 'dnd-kit 只在 src/ui 用';")).toBe(false);
        expect(isFrameworkStyle('src/ui/ui.css.ts')).toBe(true);
        expect(isFrameworkStyle('src/ui/tab-group/tab-group.css.ts')).toBe(true);
        expect(isFrameworkStyle('src/components/panel.css.ts')).toBe(false);
    });

    it('UI-KIT-1：只有 src/ui 可以引用 @dnd-kit，版本鎖定 core 6.3.1、sortable 10.0.0', () => {
        const direct = [...sources, ...moduleSources]
            .filter(([file]) => !file.startsWith('src/ui/'))
            .filter(([, text]) => importsDndKit(text))
            .map(([file]) => file);
        expect(direct, 'UI-KIT-1：以下檔案直接引用了 @dnd-kit，分頁拖曳請改用 src/ui 的 TabGroupSplitLayout：\n' + direct.join('\n')).toEqual([]);
        const { dependencies } = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
        expect(dependencies['@dnd-kit/core'], 'UI-KIT-1：@dnd-kit/core 版本鎖定 6.3.1，不加 ^ 或 ~').toBe('6.3.1');
        expect(dependencies['@dnd-kit/sortable'], 'UI-KIT-1：@dnd-kit/sortable 版本鎖定 10.0.0，不加 ^ 或 ~').toBe('10.0.0');
    });

    it('UX-PERF-1：App 的面板經過 PanelErrorBoundary', () => {
        // 主視窗的面板與彈出視窗的面板各一處
        expect(
            sources.get('src/App.tsx')!.match(/<PanelErrorBoundary\b/g)?.length ?? 0,
            'UX-PERF-1：主視窗與彈出視窗的面板都要經過 src/App.tsx 的 PanelErrorBoundary，不得移除',
        ).toBeGreaterThanOrEqual(2);
    });

    it('UI-KIT-1 的判斷：只放圖示、沒有 aria-label 的按鈕才算', () => {
        const src = (jsx: string) => `import { X } from 'lucide-react';\nexport const A = () => (${jsx});`;
        expect(iconOnlyButtons('a.tsx', src('<button><X /></button>'))).toBe(1);
        expect(iconOnlyButtons('a.tsx', src('<button title="關閉"><X size={12} /></button>'))).toBe(1);
        expect(iconOnlyButtons('a.tsx', src('<button><X />{/* 關閉 */}</button>'))).toBe(1);
        expect(iconOnlyButtons('a.tsx', src('<button aria-label="關閉"><X /></button>'))).toBe(0);
        expect(iconOnlyButtons('a.tsx', src('<button><X /> 關閉</button>'))).toBe(0);
        expect(iconOnlyButtons('a.tsx', src('<button {...p}><X /></button>'))).toBe(0);
        expect(iconOnlyButtons('a.tsx', src('<button>{a ? <X /> : <X />}</button>'))).toBe(1);
        expect(iconOnlyButtons('a.tsx', src("<button>{a ? <X /> : '關閉'}</button>"))).toBe(0);
    });

    it('UI-KIT-1：只有圖示的按鈕要有 aria-label', () => {
        const more = [...sources.keys()]
            .filter((f) => f.endsWith('.tsx') && !f.startsWith('src/ui/'))
            .map((f): [string, number] => [f, iconOnlyButtons(f, readFileSync(resolve(ROOT, f), 'utf8'))])
            .filter(([f, n]) => n > (ICON_ONLY_ALLOWED[f] ?? 0))
            .map(([f, n]) => `${f}：清單 ${ICON_ONLY_ALLOWED[f] ?? 0} 處，現在 ${n} 處`);
        expect(more, `UI-KIT-1：只放圖示的 <button> 要加 aria-label（title 不算）：\n${more.join('\n')}`).toEqual([]);
    });

    it('UI-KIT-1 的判斷：核取方塊沒有用 controls.css.ts 的 checkbox 才算', () => {
        const ns = (jsx: string) => `import * as c from './controls.css';\nimport * as s from './x.css';\nexport const A = () => (${jsx});`;
        const named = (jsx: string) => `import { checkbox as cb } from '../components/controls.css';\nexport const A = () => (${jsx});`;
        expect(checkboxWithoutKit('a.tsx', ns("<input type='checkbox' checked={on} />"))).toBe(1);
        expect(checkboxWithoutKit('a.tsx', ns('<input type="checkbox" className={s.box} />'))).toBe(1);
        expect(checkboxWithoutKit('a.tsx', ns("<input type={'checkbox'} className={s.checkbox} />"))).toBe(1);
        expect(checkboxWithoutKit('a.tsx', ns("<label><input type='checkbox' />顯示零股</label>"))).toBe(1);
        expect(checkboxWithoutKit('a.tsx', ns("<input type='checkbox' className={c.checkbox} />"))).toBe(0);
        expect(checkboxWithoutKit('a.tsx', ns("<input type='checkbox' className={clsx(c.checkbox, s.box)} />"))).toBe(0);
        expect(checkboxWithoutKit('a.tsx', named("<input type='checkbox' className={cb} />"))).toBe(0);
        expect(checkboxWithoutKit('a.tsx', ns("<input type='radio' />"))).toBe(0);
        expect(checkboxWithoutKit('a.tsx', ns('<input inputMode="numeric" />'))).toBe(0);
        expect(checkboxWithoutKit('a.tsx', ns("<input type='checkbox' {...p} />"))).toBe(0);
        // 沒有從 controls.css 引入時，名字叫 checkbox 也不算
        expect(checkboxWithoutKit('a.tsx', "import { checkbox } from './x.css';\nexport const A = () => <input type='checkbox' className={checkbox} />;")).toBe(1);
    });

    it('UI-KIT-1 的判斷：自己標 role="switch" 才算', () => {
        const src = (jsx: string) => `export const A = () => (${jsx});`;
        expect(roleSwitch('a.tsx', src("<button type='button' role='switch' aria-checked={on} />"))).toBe(1);
        expect(roleSwitch('a.tsx', src('<div role="switch" />'))).toBe(1);
        expect(roleSwitch('a.tsx', src("<span role={'switch'}>x</span>"))).toBe(1);
        expect(roleSwitch('a.tsx', src('<button role={`switch`} />'))).toBe(1);
        expect(roleSwitch('a.tsx', src("<Switch checked={on} onCheckedChange={set} label='顯示' />"))).toBe(0);
        expect(roleSwitch('a.tsx', src("<button role='tab' />"))).toBe(0);
        expect(roleSwitch('a.tsx', src("<div role='switcher' />"))).toBe(0);
    });

    it('UI-KIT-1 的判斷：JSX 的 <input type="range"> 才算', () => {
        const src = (jsx: string) => `export const A = () => (${jsx});`;
        expect(rangeInput('a.tsx', src("<input type='range' min={0} max={1} />"))).toBe(1);
        expect(rangeInput('a.tsx', src('<input type="range" value={v} onChange={f}></input>'))).toBe(1);
        expect(rangeInput('a.tsx', src("<input className={s.x} type={'range'} />"))).toBe(1);
        expect(rangeInput('a.tsx', src('<input type={`range`} />'))).toBe(1);
        expect(rangeInput('a.tsx', src("<Slider label='語速' value={v} min={1} max={10} onChange={f} />"))).toBe(0);
        expect(rangeInput('a.tsx', src("<input type='text' inputMode='numeric' />"))).toBe(0);
        expect(rangeInput('a.tsx', src("<input type='checkbox' />"))).toBe(0);
        expect(rangeInput('a.tsx', src("<div data-type='range' />"))).toBe(0);
        // 不是 JSX 的字串（例：說明文字、測試替身的 createElement）不算
        expect(rangeInput('a.tsx', "const hint = '<input type=\"range\">';")).toBe(0);
    });

    it.each([
        {
            what: '原生滑桿 <input type="range">',
            count: rangeInput,
            allowed: RANGE_INPUT_ALLOWED,
            fix: '滑桿一律用 src/ui 的 Slider（外觀照 shadcn 的 Slider：細軌道、強調色的已選範圍、圓形把手、焦點 ring），不得用瀏覽器原生的 <input type="range"> 與自己的樣式（docs/design/ui-design-system.md〈現在必須用什麼〉）',
        },
        {
            what: '核取方塊沒有用 controls.css.ts 的 checkbox',
            count: checkboxWithoutKit,
            allowed: CHECKBOX_ALLOWED,
            fix: '核取方塊用原生 <input type="checkbox"> 加 controls.css.ts 的 checkbox（className={c.checkbox}，可再加自己的類別），外層包 <label>；不得留瀏覽器預設的外觀，也不得自己寫核取方塊的樣式（docs/design/ui-design-system.md〈現在必須用什麼〉）',
        },
        {
            what: '自己標 role="switch" 的開關',
            count: roleSwitch,
            allowed: ROLE_SWITCH_ALLOWED,
            fix: '開關一律用 src/ui 的 Switch（外觀與 role、aria-checked 由元件處理），不得自己寫 <button role="switch"> 與它的樣式（docs/design/ui-design-system.md〈現在必須用什麼〉）',
        },
    ])('UI-KIT-1：$what 只在清單裡的檔案出現，次數不超過清單', ({ count, allowed, fix }) => {
        const more = [...sources.keys()]
            .filter((f) => f.endsWith('.tsx') && !f.startsWith('src/ui/'))
            .map((f): [string, number] => [f, count(f, readFileSync(resolve(ROOT, f), 'utf8'))])
            .filter(([f, n]) => n > (allowed[f] ?? 0))
            .map(([f, n]) => `${f}：清單 ${allowed[f] ?? 0} 處，現在 ${n} 處`);
        expect(
            more,
            `UI-KIT-1：${fix}。確實需要時先問維護者（docs/design/README.md〈例外〉），同意後才改 src/design-rules.test.ts 的清單：\n${more.join('\n')}`,
        ).toEqual([]);
    });

    it('UI-KIT-1 的判斷：寫死的顏色、字級、圓角、間距才算', () => {
        expect(hardCodedStyles("color: '#fff', background: 'rgba(0,0,0,.5)'")).toEqual(['#fff', 'rgba(']);
        expect(hardCodedStyles("border: '1px solid #444'")).toEqual(['#444']);
        expect(hardCodedStyles("fontSize: 12, borderRadius: '4px'")).toEqual(['fontSize: 12', "borderRadius: '4px'"]);
        expect(hardCodedStyles("gap: 6, padding: '4px 8px', marginTop: '0.5rem'")).toEqual(['gap: 6', "padding: '4px 8px'", "marginTop: '0.5rem'"]);
        expect(hardCodedStyles('fontSize: vars.fontSize[3], borderRadius: vars.radius.sm, color: vars.color.up, gap: vars.space[2]')).toEqual([]);
        expect(hardCodedStyles("borderRadius: 0, borderTopLeftRadius: '50%', fontSize: 'inherit', margin: '0 auto', padding: 0")).toEqual([]);
        expect(hardCodedStyles('padding: `0 ${vars.space[5]} ${vars.space[5]}`')).toEqual([]);
        expect(hardCodedStyles('padding: `4px ${vars.space[5]}`')).toHaveLength(1);
        expect(hardCodedStyles("font: '600 12px Inter', font: 'inherit', fontFamily: vars.font.mono, fontWeight: 600")).toEqual(["font: '600 12px Inter'"]);
    });

    it('UI-KIT-1：新的樣式檔用設計變數，不寫死顏色、字級、圓角、間距', () => {
        const bad = [...sources]
            .filter(([f]) => f.endsWith('.css.ts') && f !== 'src/theme.css.ts' && !STYLE_HARDCODED_ALLOWED.has(f))
            .map(([f, text]): [string, string[]] => [f, hardCodedStyles(text)])
            .filter(([, hits]) => hits.length > 0)
            .map(([f, hits]) => `${f}：${hits.slice(0, 5).join('、')}${hits.length > 5 ? ` 等 ${hits.length} 處` : ''}`);
        expect(
            bad,
            'UI-KIT-1：新的樣式檔用設計變數：顏色用 vars.color.*，字級用 vars.fontSize[1]–[8]，圓角用 vars.radius.* 或 concentric()，' +
                "間距用 vars.space[1]–[8]（不加圓角或間距寫 0，圓形寫 '50%'）。設計變數沒有合適的值時先問維護者，不得把檔案加進 STYLE_HARDCODED_ALLOWED：\n" +
                bad.join('\n'),
        ).toEqual([]);
    });

    it('UI-KIT-1 的判斷：寫死的顏色才算，tint() 的 rgba(var()) 不算', () => {
        const n = (s: string) => s.match(RAW_COLOR)?.length ?? 0;
        expect(n("color: '#fff', background: 'rgba(0,0,0,.5)', border: '1px solid #1a1f29'")).toBe(3);
        expect(n("color: 'white', fill: \"black\", stroke: `hsl(0 0% 50%)`")).toBe(3);
        expect(n('background: rgba(${vars.color.upRgb}, 0.12), color: rgba( var(--bar-rgb), 0.15)')).toBe(1);
        expect(n("background: tint('up', 0.12), color: vars.color.foreground, whiteSpace: 'nowrap'")).toBe(0);
        expect("background: `color-mix(in srgb, ${a} 12%, transparent)`".match(COLOR_MIX)).toHaveLength(1);
    });

    it('UI-KIT-1：不用 CSS color-mix()（Safari 13–15 的 WKWebView 不支援）', () => {
        const bad = [...sources, ...moduleSources].filter(([, text]) => (text.match(COLOR_MIX)?.length ?? 0) > 0).map(([f]) => f);
        expect(
            bad,
            'UI-KIT-1：建置目標含 Safari 13–15 的 WKWebView（舊 Intel Mac），不支援 color-mix()。' +
                "透明淡色用 src/ui/tint.ts 的 tint('up', 0.12)；不透明的混色加到 src/lib/theme-palette.ts 的 themeColors 用 JS 算：\n" +
                bad.join('\n'),
        ).toEqual([]);
    });

    it('UI-KIT-1：樣式檔不寫死顏色，顏色只從 theme-palette 來', () => {
        const more = [...sources, ...moduleSources]
            .filter(([f]) => f.endsWith('.css.ts') && f !== 'src/theme.css.ts')
            .map(([f, text]): [string, string[]] => [f, text.match(RAW_COLOR) ?? []])
            .filter(([f, hits]) => hits.length > (RAW_COLOR_ALLOWED[f] ?? 0))
            .map(([f, hits]) => `${f}：清單 ${RAW_COLOR_ALLOWED[f] ?? 0} 處，現在 ${hits.length} 處（${[...new Set(hits)].slice(0, 5).join('、')}）`);
        expect(
            more,
            '顏色用 vars.color.*（實心鈕的字 *Foreground、滑過 *Hover、淡底 *Bg）、透明淡色用 tint()、陰影用 vars.shadow.*、' +
                '遮罩用 vars.color.overlay；沒有合適的 token 時先問維護者，在 src/lib/theme-palette.ts 加 token（docs/design/ui-design-system.md〈色彩〉）：\n' +
                more.join('\n'),
        ).toEqual([]);
    });

    it('UI-KIT-1：連線正常色 ok 只用於連線／運作正常狀態，不用於行情漲跌與損益', () => {
        const more = [...sources, ...moduleSources]
            .map(([file, text]): [string, number] => [file, text.match(OK_COLOR)?.length ?? 0])
            .filter(([file, n]) => n > (OK_COLOR_ALLOWED[file] ?? 0))
            .map(([file, n]) => `${file}：清單 ${OK_COLOR_ALLOWED[file] ?? 0} 處，現在 ${n} 處`);
        expect(
            more,
            'UI-KIT-1：vars.color.ok／okBg／okForeground／tint(\'ok\') 只用於連線／運作正常狀態（伺服器、行情串流的指示點），' +
                '不用於行情漲跌、損益、買賣與一般的成功通知（成功不是顏色）。確實是連線狀態時先問維護者再加進 OK_COLOR_ALLOWED：\n' +
                more.join('\n'),
        ).toEqual([]);
        // 判斷本身：這幾種寫法都算
        expect("a: vars.color.ok, b: vars.color.okBg, c: tint('ok', 0.2), d: vars.color['okRgb']".match(OK_COLOR)).toHaveLength(4);
        expect('vars.color.okay, tone: ok'.match(OK_COLOR)).toBeNull();
    });

    it('UI-KIT-1 的判斷：emoji、寫死 px 的字級、寫死的 z-index、lucide 寫死大小', () => {
        const n = (re: RegExp, s: string) => s.match(re)?.length ?? 0;
        expect(n(EMOJI, "notify({ title: '⚡ 閃電下單' }), '⚠ 正式', '✓ 完成', '🟢'")).toBe(4);
        expect(n(EMOJI, "'▲ 1.25', '↺ 重設', '✕'")).toBe(3);
        expect(n(EMOJI, "'+1.25', '−0.80%', '—', '買進／賣出', '⌘K', '·', '© 2026'")).toBe(0);
        expect(n(EMOJI, "'🇹🇼', '1️⃣'")).toBe(3);
        expect(n(PX_FONT_SIZE, "style={{ fontSize: 11 }}, { fontSize: '12px' }, <text fontSize={10}>, <text fontSize=\"9\">, { 'fontSize': 12 }")).toBe(5);
        expect(n(PX_FONT_SIZE, 'const fontSize = 12; let x = { size: 12 }')).toBe(0);
        expect(n(PX_FONT_SIZE, "style={{ fontSize: vars.fontSize[2] }}, { fontSize: '0.66rem' }, { fontSize: `${s}rem` }, { fontSize: '1em' }")).toBe(0);
        expect(n(RAW_Z_INDEX, "zIndex: 1000, zIndex: '300', 'z-index': 50, zIndex: 1_000, zIndex: 1e3")).toBe(5);
        expect(n(RAW_Z_INDEX, 'zIndex: 1, zIndex: 9, zIndex: vars.z.dialog, zIndex: 0')).toBe(0);
        const src = (jsx: string) => `import { X } from 'lucide-react';\nexport const A = () => (${jsx});`;
        expect(lucideHardCoded('a.tsx', src('<X size={12} />'))).toBe(1);
        expect(lucideHardCoded('a.tsx', src('<X size="14" strokeWidth={1.5} />'))).toBe(2);
        expect(lucideHardCoded('a.tsx', src('<X className={icon.sm} />'))).toBe(0);
        expect(lucideHardCoded('a.tsx', src('<X size="1em" strokeWidth={2} />'))).toBe(0);
        expect(lucideHardCoded('a.tsx', src('<X size={s} />'))).toBe(0);
        expect(lucideHardCoded('a.tsx', `export const A = () => <Y size={12} />;`)).toBe(0);
        expect(lucideHardCoded('a.tsx', "import * as L from 'lucide-react';\nexport const A = () => <L.X size={12} strokeWidth={1.5} />;")).toBe(2);
    });

    it.each([
        {
            what: 'emoji 與當圖示用的符號字元（✓✕✗⚠↺ 等；▲▼ 只放主報價大字旁）',
            files: (f: string) => /\.tsx?$/.test(f),
            count: (f: string, t: string) => (MAIN_QUOTE_FILES.has(f) ? t.replace(/[▲▼]/g, '') : t).match(EMOJI)?.length ?? 0,
            allowed: EMOJI_ALLOWED,
            fix: '圖示只用 lucide（警示 TriangleAlert、勾 Check、叉 X、重設 RotateCcw），通知的圖示由 notify() 的 kind 決定；漲跌寫正負號，排序箭頭用 ArrowUp／ArrowDown（docs/design/ui-design-system.md〈圖示〉）',
        },
        {
            what: '.tsx 寫死 px 的字級',
            files: (f: string) => f.endsWith('.tsx'),
            count: (_f: string, t: string) => t.match(PX_FONT_SIZE)?.length ?? 0,
            allowed: PX_FONT_SIZE_ALLOWED,
            fix: '字級用 vars.fontSize[1]–[8]（rem，跟著字級設定縮放；字級 150% 時版面不能破），寫在 *.css.ts（docs/design/ui-design-system.md〈字級〉）',
        },
        {
            what: '寫死 10 以上的 z-index',
            files: (f: string) => /\.tsx?$/.test(f),
            count: (_f: string, t: string) => t.match(RAW_Z_INDEX)?.length ?? 0,
            allowed: RAW_Z_INDEX_ALLOWED,
            fix: '層級用 vars.z.*（panelOverlay、header、dialog、popover、toast、confirm）；面板內的堆疊寫 1–9（docs/design/ui-design-system.md〈層級〉）',
        },
        {
            what: 'lucide 圖示寫死 size 數字或改 strokeWidth',
            files: (f: string) => f.endsWith('.tsx'),
            count: (f: string) => lucideHardCoded(f, readFileSync(resolve(ROOT, f), 'utf8')),
            allowed: LUCIDE_ALLOWED,
            fix: '圖示大小用 controls.css.ts 的 icon.sm（14px，sm 控制項裡）、icon.md（16px，md／lg 控制項裡）或 icon.inline（1em，夾在文字裡），寫成 className；線寬用 lucide 預設的 2（docs/design/ui-design-system.md〈圖示〉）',
        },
    ])('UI-KIT-1：$what 只在清單裡的檔案出現，次數不超過清單', ({ files, count, allowed, fix }) => {
        const more = [...sources]
            .filter(([f]) => files(f))
            .map(([f, t]): [string, number] => [f, count(f, t)])
            .filter(([f, n]) => n > (allowed[f] ?? 0))
            .map(([f, n]) => `${f}：清單 ${allowed[f] ?? 0} 處，現在 ${n} 處`);
        expect(
            more,
            `UI-KIT-1：${fix}。確實需要時先問維護者（docs/design/README.md〈例外〉），同意後才改 src/design-rules.test.ts 的清單：\n${more.join('\n')}`,
        ).toEqual([]);
    });

    it('UX-PERF-1 的判斷：motion 的 layout 沒有 layoutDependency 才算', () => {
        const src = (jsx: string) => `export const A = () => (${jsx});`;
        expect(layoutWithoutDependency('a.tsx', src('<motion.div layout />'))).toBe(1);
        expect(layoutWithoutDependency('a.tsx', src('<motion.div layout layoutDependency={k}>x</motion.div>'))).toBe(0);
        expect(layoutWithoutDependency('a.tsx', src('<m.li layout="position" layoutDependency={k} />'))).toBe(0);
        expect(layoutWithoutDependency('a.tsx', src('<GridLayout layout={x} />'))).toBe(0);
        expect(layoutWithoutDependency('a.tsx', src('<motion.div {...p} layout />'))).toBe(0);
    });

    it('UX-PERF-1：motion 的 layout 動畫要有 layoutDependency', () => {
        const more = [...sources.keys()]
            .filter((f) => f.endsWith('.tsx'))
            .map((f): [string, number] => [f, layoutWithoutDependency(f, readFileSync(resolve(ROOT, f), 'utf8'))])
            .filter(([f, n]) => n > (LAYOUT_ALLOWED[f] ?? 0))
            .map(([f, n]) => `${f}：清單 ${LAYOUT_ALLOWED[f] ?? 0} 處，現在 ${n} 處`);
        expect(
            more,
            'UX-PERF-1：motion.* 的 layout 動畫要加 layoutDependency（只在順序真的改變時才變的值），' +
                `不然每次重繪都會重新量版面（docs/design/ui-design-system.md〈動態〉）：\n${more.join('\n')}`,
        ).toEqual([]);
    });

    it('UI-KIT-1 的判斷：有位移的動畫，同一條宣告裡沒有 REDUCED_MOTION 才算', () => {
        expect(motionWithoutReduce('a.css.ts', "export const a = style({ transition: 'border-top-color 0.12s, color 0.12s' });")).toEqual([]);
        expect(
            motionWithoutReduce(
                'a.css.ts',
                "export const a = style({ transition: 'transform 0.2s' });\nexport const b = style({ '@media': { [REDUCED_MOTION]: { transition: 'none' } } });",
            ),
        ).toHaveLength(1);
        expect(motionWithoutReduce('a.css.ts', "export const a = style({ animation: 'spin 1s linear infinite' });")).toHaveLength(1);
        expect(motionWithoutReduce('a.css.ts', 'export const a = style({ transition: `opacity 0.2s, bottom 0.3s ${ease.out}` });')).toHaveLength(1);
        expect(motionWithoutReduce('a.css.ts', "export const a = style({ transition: 'max-height 0.3s' });")).toHaveLength(1);
        expect(
            motionWithoutReduce('a.css.ts', "export const a = style({ transition: 'opacity 0.2s, height 0.3s', '@media': { [REDUCED_MOTION]: { transition: 'opacity 0.2s' } } });"),
        ).toEqual([]);
    });

    it('UI-KIT-1：框架的樣式檔裡，有位移的動畫在減少動態效果時要處理', () => {
        const bad = [...sources]
            .filter(([f]) => isFrameworkStyle(f))
            .flatMap(([f, text]) => motionWithoutReduce(f, text).map((line) => `${f}：${line}`));
        expect(
            bad,
            "UI-KIT-1：有位移、縮放、改變大小的動畫，同一條 style() 裡加 '@media': { [REDUCED_MOTION]: … }，" +
                '關掉位移、縮放與改變大小，淡入淡出與顏色變化可以留著（docs/design/ui-design-system.md〈動態〉）：\n' +
                bad.join('\n'),
        ).toEqual([]);
    });

    it('UI-KIT-1：框架的樣式檔不寫死動畫曲線', () => {
        const bad = [...sources]
            .filter(([f, text]) => isFrameworkStyle(f) && /cubic-bezier\(|\blinear\(/.test(text))
            .map(([f]) => f);
        expect(
            bad,
            'UI-KIT-1：CSS 不寫死 cubic-bezier()、linear()：曲線用 src/theme.css.ts 的 ease.out、ease.spring，' +
                '或 CSS 的關鍵字（ease-out、ease-in、linear 等）：\n' +
                bad.join('\n'),
        ).toEqual([]);
    });
});
