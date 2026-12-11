# 貢獻指南 / Contributing

歡迎提交 issue 與 PR！提交 PR 即表示你同意以 AGPL-3.0 授權你的貢獻，
並同意維護者可將其納入雙授權（dual-licensed）發行版本（見 [README](README.md#license)）。

開發環境、commit 慣例與品質基線請見 [docs/DEV.md](docs/DEV.md)。

## 分支與同步 main / Branching and keeping up with main

`main` 會持續更新，PR 一律以**最新的 `main`** 為基礎：

1. fork 後加上 upstream：`git remote add upstream https://github.com/Sinotrade/shioaji-pro-app.git`
2. 每個 PR 從最新的 main 開新分支：`git fetch upstream && git switch -c feat/xxx upstream/main`。不要從 release tag（例如 v0.1.63）或已合併的舊分支長；PR 合併後，下一個功能重新從最新的 main 開。
3. 一張 PR 只做一件事，越小越好，越不容易跟 main 衝突。
4. 不用一直追 main。只有 PR 出現衝突，或維護者請你同步時才處理：
   - **維護者還沒在你的分支上補過 commit**：`git fetch upstream && git rebase upstream/main`，解完衝突後 `git push --force-with-lease`。
   - **維護者已經補過 commit**：改用 `git pull && git fetch upstream && git merge upstream/main` 再一般 push，不要 rebase 或 force push，否則會把維護者的修改蓋掉或要重解一次衝突。
5. 請保持勾選「Allow edits from maintainers」。維護者可能直接在你的分支上補 commit（對齊介面規範、解衝突、合併 main），你要繼續改之前先 `git pull`。

`main` moves continuously. Branch every PR from the latest `upstream/main` (not from a release tag or a merged branch)
and keep PRs small. Only sync when the PR conflicts or a maintainer asks: rebase onto `upstream/main` with
`--force-with-lease` if no maintainer has pushed to your branch yet; otherwise `git pull` and `git merge upstream/main`
(no rebase, no force push). Keep "Allow edits from maintainers" on and `git pull` before continuing work.

## 畫面變更 / UI changes

改到畫面（`*.css.ts`、`src/ui`、會改變畫面的 `.tsx`、App 使用者看得到的文字）時：

1. 先讀 [docs/design/README.md](docs/design/README.md)〈介面規範〉（英文摘要：[docs/design/README-en.md](docs/design/README-en.md)），照 [ui-design-system.md](docs/design/ui-design-system.md) 的元件與設計變數做，畫面文字照 [terminology.md](docs/design/terminology.md)。
2. 改到既有檔案時，用檔名搜尋 [known-exceptions.md](docs/design/known-exceptions.md)。
3. 不寫死顏色、字級、間距、圓角、z-index、圖示大小；不用 emoji（圖示只用 lucide）；所有尺寸用 rem，字級 150% 時版面不能破。
4. `pnpm test` 的 `src/design-rules.test.ts` 要過。清單（`*_ALLOWED`）的檔案或次數只能變少；要變多先在 PR 問維護者（〈例外〉）。
5. **截圖**：每個改到的面板 4 張：深色、淺色、最窄寬度、字級 150%（特大）。截圖前先重新啟動 Vite、開隱私模式，不露帳號與金額。設定裡還沒有 150% 時，在開發者工具把 `html` 的 `font-size` 設成 `24px`。
6. 新增元件、設計變數或例外，PR 說明寫出來。

When your PR changes the UI: read [docs/design/README-en.md](docs/design/README-en.md) (English summary of the rules,
component chooser and tokens), follow the components and tokens, keep UI text in Traditional Chinese per
[terminology.md](docs/design/terminology.md), make `src/design-rules.test.ts` pass without growing its allowlists, and attach
4 screenshots per changed panel (dark, light, narrowest width, 150% font scale) with privacy mode on.

## 外部 fork PR 的 CI 流程

本 repo 的桌面版（Tauri、AI Agent 等）需要疊入**私有模組**才能完整 build，
CI 以唯讀 deploy key 拉取。GitHub 不會把 secrets 提供給 fork PR，
而且把私有金鑰交給未經審查的程式碼並不安全，所以 fork PR 的 CI 分兩段：

| 檢查 | fork PR 何時執行 | 是否 merge 必要 |
| --- | --- | --- |
| `CI / checks`（tsc＋vitest＋vite build） | 自動（首次貢獻者需維護者按一次 Approve and run） | **是** |
| `web-build`（不含私有模組的開源 build） | 自動 | 否 |
| `desktop-agent-ci / combined-agent` | 顯示 **skipped**（不是失敗），summary 會說明原因 | 否 |
| `desktop-agent-ci-fork`＋status `desktop-agent-ci (maintainer-approved)` | 維護者 review、Approve 目前 head 後加上 `run-desktop-ci` label 才執行 | 否（維護者判斷） |

1. 你開 PR 後，公開檢查會照常跑；請先讓 `CI / checks` 綠燈。
2. 維護者**逐行 review** 你的變更、對目前 head 送出 Approve review 後，
   加上 `run-desktop-ci` label，對「加 label 當下的 commit」跑完整 desktop CI
   （Linux／Windows），結果以 commit status 出現在 PR 的 checks。
3. 之後你每 push 一次新 commit，label 都會**自動移除**，需要維護者重新
   review、Approve 新 head 再加一次。這是刻意的：避免 review 後被換成未審查
   的程式碼。已在執行中的舊 commit build 不會因新 push 取消，但它的結果只
   掛在那個舊 commit 上，不代表新 head 通過。

你不需要、也不會拿到私有模組的存取權；純前端／web 的修改在本機
`pnpm build && pnpm test` 即可完整驗證。

### 給維護者：加 label 前務必確認

`run-desktop-ci` 會讓 PR 的程式碼（`package.json` scripts、依賴、測試、
`build.rs` 等）在**私有模組已在磁碟上、deploy key 仍在 runner 記憶體中**的
環境執行。惡意 PR 有能力外流私有原始碼或 deploy key，這是「用私有模組測
外部程式碼」本質上無法消除的風險。所以：

1. 完整 review diff，特別注意 `package.json`／`pnpm-lock.yaml`、
   新依賴、`build.rs`、測試檔、任何網路存取與 `.github/` 變更。
2. 對**目前的 head commit** 送出 **Approve** review（PR 頁 Files changed →
   Review changes → Approve）。
3. 再加上 `run-desktop-ci` label。

workflow 會先檢查（不執行 PR 程式碼）：加 label 的人必須有 write／maintain／
admin 權限（Triage 或 bot 不行），且此人對「加 label 當下的 head SHA」最新
一筆有效 review 是 APPROVED。任一不符 → label 自動移除、head SHA 上出現
failure status、job summary 說明原因。這把核准綁到你實際 review 過的
commit：若你 review 完 A、對方在你加 label 前推了 B，B 沒有你的 Approve，
不會執行。

- label 只代表核准**當下那個 commit**；新 push 會自動撤銷（若撤銷 API 失敗，
  `revoke-approval` job 會紅燈並要求手動移除）。
- 若曾對可疑 PR 加過 label，請輪換 `AGENT_SSH_KEY` deploy key。

已做的防護：workflow／overlay action／私有 SHA pin 一律取自 `main`（PR 改不到）；
checkout 不保留 credentials；SSH key 只存在 overlay 那一個 step（刪檔不是
機密隔離邊界，runner 記憶體仍有 secret）；build job 的 `GITHUB_TOKEN` 只有
`contents: read`；untrusted 模式不使用 pnpm cache。依 GitHub 現行規則，
`pull_request_target` 等低信任觸發對 default branch scope 的 cache 只有唯讀，
無法寫入被 `release.yml` 讀取的 main cache（見 [Dependency caching — cache
access for low-trust workflow triggers](https://docs.github.com/en/actions/reference/workflows-and-actions/dependency-caching#cache-access-for-low-trust-workflow-triggers)）。
`actions/checkout` 在 `pull_request_target` 下預設拒絕 checkout fork 程式碼，
只有 fork 路徑在上述檢查通過後才以 `allow-unsafe-pr-checkout: true` 開啟。

---

## English summary

- Branching: branch from the latest `upstream/main`, sync only on conflict or request; never force-push over maintainer commits (see above).
- UI changes: see "畫面變更 / UI changes" above and [docs/design/README-en.md](docs/design/README-en.md).

- Fork PRs run the public checks automatically: `CI / checks` (the only required
  check) and `web-build`.
- The private desktop CI (`combined-agent`) is **skipped** on fork PRs because it
  needs a read-only deploy key for the private desktop modules. A job summary
  explains this.
- After reviewing the code, a maintainer submits an **Approve** review on the
  current head and then adds the **`run-desktop-ci`** label. A
  `pull_request_target` workflow first verifies (without running PR code) that the
  labeler has write/maintain/admin permission and an APPROVED review whose
  `commit_id` equals the head SHA at label time; otherwise it removes the label and
  posts a failure status. If the gate passes, it builds that exact SHA with the
  private overlay and reports the commit status `desktop-agent-ci (maintainer-approved)`.
- Any new push removes the label automatically; re-review, re-approve and re-label to
  run again. An already-approved build of an older SHA is not cancelled by a new
  push; its result only applies to that older SHA.
- `pull_request_target` has read-only access to default-branch caches, so the
  fork path cannot poison caches used by `release.yml`.
- Residual risk (maintainers): the PR's code runs with the private modules on disk
  and the deploy key in runner memory, so a malicious PR could exfiltrate them.
  Review before labeling; rotate the deploy key if a suspicious PR was ever labeled.
