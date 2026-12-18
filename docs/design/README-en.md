# Shioaji Pro design system: English summary

Last updated: 2026-12-10. This page summarizes the UI rules for contributors who do not read Chinese.
The Chinese documents are authoritative: [README.md](README.md) (rules), [ui-design-system.md](ui-design-system.md)
(components and tokens), [ux-guidelines.md](ux-guidelines.md) (trading safety, Esc, shortcuts),
[terminology.md](terminology.md) (UI wording), [known-exceptions.md](known-exceptions.md) (existing violations).
If this summary and the Chinese documents disagree, follow the Chinese documents and say so in your PR.

The app is not internationalized: **all UI text is Traditional Chinese**. Use the wording in
[terminology.md](terminology.md) (for example buttons say 買進／賣出, table columns say 買／賣).

## The 8 rules

PRs that break a rule are not merged unless a maintainer approves an exception (README.md, "例外").

| ID | Rule in one line |
| --- | --- |
| UX-TRADE-3 | Place, cancel and modify orders only through the existing functions; new manual entry points go through `requestOrderConfirm`, never `bypassRisk` or `source: 'auto'`/`'agent'`. |
| UX-TRADE-8 | An order is sent once: disable while sending, no double submit, never auto-resend when the outcome is unknown. |
| UX-TRADE-6 | What is sent is what the user saw and confirmed: environment, account, symbol, side, price and quantity are visible; never change order fields or move focus on your own. |
| UX-TRADE-10 | Prevent accidents: new dangerous actions need two steps; overlays on trading screens block the click-through; no waiting animations on the order path. |
| UX-KEY-1 | Existing shortcuts and Esc behavior do not change; no single-key shortcut that places or cancels orders. |
| UX-PERF-1 | Runs all day: update only what changed, subscribe through `subscribeQuoteStore`, pause non-trading timers when hidden, clean up effects, cap growing lists. |
| UX-DATA-4 | Mask account ids, names, positions and money with `src/lib/privacy.ts`. |
| UI-KIT-1 | Build UI with the framework: the components and tokens below, no hard-coded colors/sizes, accessible names and ARIA state, keyboard support, reduced motion. |

`pnpm test` runs `src/design-rules.test.ts`, which enforces part of these rules. For example, new checkboxes without `controls.css.ts`'s `checkbox` class and new elements with a hand-written `role="switch"` (use `Switch` from `src/ui`) and native `<input type="range">` sliders (use `Slider` from `src/ui`) fail CI. Passing tests does not mean the PR complies.

## Component chooser

| You need | Use | Do not use |
| --- | --- | --- |
| An action with text | `button({ tone })` from `controls.css.ts`: `primary` (one per screen), `neutral`, `outline`, `ghost` (toolbars), `danger`, `up`/`down` (buy/sell) | link styling for actions |
| An icon-only action | `iconButton()` + `aria-label` + `Tooltip` with the same text | unnamed icons |
| On/off setting | `Switch` (applies immediately); a native checkbox + `checkbox` inside forms | a two-option `Segmented` |
| A value in a continuous range (speech rate, seconds) | `Slider` from `src/ui`; show the current value next to it | native `<input type="range">` |
| 3–4 short exclusive options | `Segmented`; `Tabs` when switching whole content | a dropdown |
| Tabs the user opens and closes (conversations, documents) | `EditorTabs` | `Tabs` with a hand-made close button |
| 5+ options | native `<select>` + `select` (text only); `src/ui` `Select` (rich items); `RadioGroup` (each with a description) | a long `Segmented` |
| Actions on a thing (more, right-click) | `Menu` (`ContextMenu` to be added to `src/ui`) | hand-written `role="menu"` |
| One-line hint on hover | `Tooltip` (to be added); native `title` only for the full text of truncated labels | native `title` for hints |
| Rich content on hover, click to pin | `HoverPopover` | `Tooltip` |
| A decision or input before continuing | `Dialog` (widths `sm` 24rem, `md` 28rem default, `lg` 40rem) | a popover |
| Result of an action | `notify()` (`kind`: `ok`/`err`/`info`); no emoji in titles | a dialog |
| Dangerous action inside a panel, target visible | two-step button: first click turns `danger` and says what will happen ("確認刪除 3 筆") with 取消; reverts after 5 s | `window.confirm()` |
| Dangerous action across panels or irreversible | confirmation dialog (AlertDialog): focus on 取消, clicking outside does not close | a single click |
| Status or category label | `tag({ tone })`, radius `sm` | button styles, pills |
| Loading / empty / error | `AsyncStatus` | showing 0 or an empty table before data arrives |
| Numbers with −/+ steppers | shared NumberField (to be added); never `type="number"` | hand-written steppers |

## Tokens

All sizes are rem and scale with the font-size setting (100%, **115% default**, 130%, 150% "特大"). Pixel values below are at 115%.
Never hard-code px sizes in new code; at 150% the layout must not break.

| Token | Values (px at 115%) | Use |
| --- | --- | --- |
| `vars.fontSize[1]`–`[8]` | 11, 12, 13, 14, 16, 18, 20, 24 | 1 badges, 2 tables/help text/tooltips, 3 default controls and body, 4 emphasized numbers and `lg` controls, 5 dialog titles, 6 section titles, 7 card numbers, 8 page titles. The main quote scales with the panel width (24–40px) and is not on the scale |
| `vars.font.body` / `vars.font.mono` | Inter / JetBrains Mono | text / prices, quantities, amounts, times, percentages (always with `tabular-nums`) |
| Font weight | 400, 500, 600 (700 only for the main quote) | no letter-spacing, no uppercase (panel title bar excepted) |
| `vars.space[1]`–`[8]` | 2, 4, 6, 8, 12, 16, 24, 32 | panel padding: data `[3]`, forms `[5]`, dialogs `[6]`. `xs`–`xl` are legacy |
| `vars.controlHeight.sm/md/lg` | 24, 28, 32 | toolbars and tables / default / order ticket. Touch: at least 44 |
| `vars.rowHeight.base/dense` | 24, 22 | tables and lists / depth ladder, flash ladder, time and sales |
| `vars.radius.sm/md/lg` | 4.6, 6.9, 9.2 | controls, tags, tooltips / panels / dialogs. `pill` only for switch tracks. No radius setting |
| `vars.iconSize.sm/md` via `icon.sm`/`icon.md`/`icon.inline` | 14, 16, 1em | icons in `sm` controls / `md`–`lg` controls / inline. lucide only, stroke width 2, never `size={12}` |
| `vars.z.*` | `panelOverlay` 40, `header` 100, `dialog` 200, `popover` 300, `toast` 400, `confirm` 500 | 1–9 may be written directly for stacking inside a panel |
| `vars.shadow.xs/sm/popover/dialog` | per theme | inputs and outline buttons / — / popovers / dialogs. New panels use a 1px border, no shadow |
| `vars.duration.fast/base/slow` | 120, 180, 300 ms | colors and borders / popovers / expand, sliding indicators. Nothing over 400 ms except loading and the price flash. Curves: `ease.out`, `ease.spring` or CSS keywords |
| `vars.color.*` | see ui-design-system.md "色彩" | never `color-mix()` or raw colors; translucent tints with `tint()` |
| `vars.color.ok` (+ `okBg`, `okForeground`, `okRgb`) | dark green-400 `#4ade80`, light green-700 `#15803d` | connection / running-healthy state only (只用於連線／運作正常狀態，不用於行情漲跌與損益): the dot on the header 伺服器 button and the two status rows in its popover. Never for prices, P&L, buy/sell or generic success toasts; kept apart from the `down` green (`#16b389` / `#0a8a66`) |

## Trading display

- Numbers: shared `src/lib/utils/format.ts` (the only reader of the setting; never call `toLocaleString` / `new Intl.NumberFormat` directly). Prices use the instrument's tick decimals; thousands separators **follow the 數字千分位 setting (default on)** for prices from 1,000, quantities and amounts; never in inputs, the chart price axis, or voice; abbreviations (萬／億, K/M/B) only on cards; ASCII `-`; `—` for no data; percentages with 2 decimals.
- Up/down: always signed (`+1.25`, `-0.80%`); flat has no sign and uses `flat`. ▲▼ only next to the main quote. Sort arrows use lucide `ArrowUp`/`ArrowDown`.
- Price flash: quote tables and the option chain flash only the changed last-price cell. The watchlist follows the setting 「自選清單閃動」: whole row (default), price cell only, or off. Depth and flash ladders never flash. At most once per 0.5 s per row/cell; no flash under reduced motion (text color only).
- Buy on the left, sell on the right.
- Link groups A/B/C use `chart4`, `chart5`, `chart3`.

## Icons and emoji

lucide icons only. No emoji and no symbol characters used as icons (✓ ✕ ✗ ⚠ ↺ …); the only exception is ▲▼ next to the main quote.

## Screenshots for UI pull requests

For every panel you change, attach 4 screenshots: dark, light, the narrowest width, and font scale 150%.
Restart the Vite dev server first, turn on privacy mode, and never show real account numbers or money.
Until the 150% option exists in Settings, set `html { font-size: 24px }` in DevTools (or use `/design.html?scale=1.5`).
See [CONTRIBUTING.md](../../CONTRIBUTING.md) for the checklist.
