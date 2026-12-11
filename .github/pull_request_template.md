## 變更內容 / Summary

<!-- 說明這個 PR 做了什麼、為什麼 -->

## 驗證 / Test plan

- [ ] `pnpm build`
- [ ] `pnpm test`

### 畫面變更 / UI changes（沒改畫面可刪掉這段 / delete if no UI change）

- [ ] 讀過 docs/design/README.md〈介面規範〉或 README-en.md；用的是規範裡的元件與設計變數 / followed the components and tokens
- [ ] 符合 design system（docs/design/README.md；design-rules.test.ts 會擋）
- [ ] 畫面文字照 docs/design/terminology.md；沒有 emoji，圖示只用 lucide / wording per terminology.md, lucide icons only
- [ ] 用檔名查過 docs/design/known-exceptions.md / checked known-exceptions.md for the files I changed
- [ ] `src/design-rules.test.ts` 的清單沒有變多；新增的例外已寫在下面並經維護者同意 / no allowlist grew; new exceptions listed below
- [ ] 每個改到的面板附 4 張截圖：深色、淺色、最窄寬度、字級 150%（隱私模式） / 4 screenshots per panel: dark, light, narrowest, 150% font scale (privacy mode)

新增的例外 / New exceptions:

<!--
外部 fork 貢獻者注意：
- 需要私有模組的 desktop CI（combined-agent）在 fork PR 會顯示 skipped，這是正常的。
- 維護者 review 後會加 `run-desktop-ci` label 跑完整 desktop CI；每次 push 新 commit 會自動移除 label。
- 詳見 CONTRIBUTING.md。

Fork contributors: the private desktop CI is skipped on fork PRs. A maintainer runs it
by adding the `run-desktop-ci` label after review (removed automatically on new pushes).
See CONTRIBUTING.md.
-->
