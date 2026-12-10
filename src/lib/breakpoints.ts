// src/lib/breakpoints.ts — 共用的 media query（觸控、減少動態效果）。
// 新的 media query 建議從這裡取用（docs/design/ui-design-system.md〈斷點〉）。

// 主要輸入是觸控
export const TOUCH = '(pointer: coarse)';
// 系統設定減少動態效果
export const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
