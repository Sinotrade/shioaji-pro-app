// src/ui/tint.ts — 透明淡色（docs/design/ui-design-system.md〈色彩〉）。
// 建置目標含 Safari 13–15 的 WKWebView（舊 Intel Mac），不支援 CSS color-mix()。
// 每個可淡化的 token 另有一個 'r, g, b' 變數（src/lib/theme-palette.ts 用 JS 算好），
// 這裡組成 rgba(var(--x), a)：跟著四個標準主題與自訂主題變，舊版 WebView 也看得懂。
//
// 用法：background: tint('up', 0.12)；透明度可以是數字或 CSS 變數（tint('up', 'var(--heat)')）。
// 要「疊在面板上的不透明色」時用 theme-palette 的 upBg、downBg 等 token，不要自己混。

import { vars } from '../theme.css';
import type { Tintable } from '../lib/theme-palette';

export function tint(token: Tintable, a: number | string): string {
    return `rgba(${vars.color[`${token}Rgb`]}, ${a})`;
}
