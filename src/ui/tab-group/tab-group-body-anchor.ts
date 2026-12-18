// src/ui/tab-group/tab-group-body-anchor.ts — 每個 group 的 body 一個 CSS anchor 名稱：RetainedPaneHost 疊到 body 上，
// 分割改變時重的內容不必搬家重掛。
// 改寫自 Orca（MIT，Copyright (c) 2026 Lovecast Inc.，全文見同目錄 LICENSE-ORCA；https://github.com/stablyai/orca @2db2a967）：
//   src/renderer/src/components/tab-group/retained-pane/tab-group-body-anchor.ts

const ANCHOR_PREFIX = '--sj-tab-group-body-';

/** groupId 逐字轉十六進位，任何 id 都是合法的 CSS dashed ident */
export function tabGroupBodyAnchorName(groupId: string): string {
    const encoded = Array.from(groupId, (char) => char.codePointAt(0)?.toString(16) ?? '').join('-');
    return `${ANCHOR_PREFIX}${encoded || 'empty'}`;
}
