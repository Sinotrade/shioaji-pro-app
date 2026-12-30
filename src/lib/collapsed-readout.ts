// src/lib/collapsed-readout.ts — 單行讀值列收起了哪些項目
//
// 當日走勢的標題列固定一行：放不下的讀值整項換到下一行、被 overflow 隱藏，
// 數字不會被切到一半（樣式在 intraday-chart.css.ts 的 stats）。這裡找出被
// 收起的項目，滑過時用原生 title 顯示 — title 只用來看被截斷文字的全文
// （docs/design/ui-design-system.md〈提示框〉）。文字直接取自畫面上的讀值，
// 格式不另外寫一份。

/** 被收起的項目的文字，依畫面順序；全部放得下時回空字串 */
export function collapsedText(row: HTMLElement): string {
    const { top, height } = row.getBoundingClientRect();
    // 換行的項目在第一行下方；同一行裡基線對齊的小字只比行頂低幾 px
    const firstLineEnd = top + height / 2;
    return Array.from(row.children)
        .filter(
            (item, i) =>
                item.getBoundingClientRect().top >= firstLineEnd ||
                // 第一項不能再收：比讀值列寬時是用省略號截斷
                (i === 0 && item.scrollWidth > item.clientWidth),
        )
        .map((item) => item.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(' ');
}

/** 把收起的項目寫進讀值列的 title；全部放得下時拿掉 title */
export function syncCollapsedTitle(row: HTMLElement): void {
    const text = collapsedText(row);
    if (!text) row.removeAttribute('title');
    else if (row.getAttribute('title') !== text) row.setAttribute('title', text);
}
