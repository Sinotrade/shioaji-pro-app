# Windows .exe 安裝程式

這裡只管 `.exe`（NSIS）；`.msi` 用 Tauri 內建的，不受影響。發版時由
`release.yml` 的 Windows 工作以 `--config installer/windows/tauri.conf.json` 套用。

| 檔案 | 內容 |
| --- | --- |
| `installer.nsi` | Tauri CLI 2.11.2 的原始範本，加上用 `; >>> SJPRO` … `; <<< SJPRO` 標記的區塊 |
| `setup.nsh` | 我們的頁面與流程（範圍、資料夾、關閉 App、系統管理員權限） |
| `look.nsh` | 外觀：視窗、顏色、按鈕、進度頁，安裝與解除安裝共用（引入兩次） |
| `uninstall.nsh` | 解除安裝程式的頁面與系統管理員權限 |
| `strings.nsh` | 繁體中文與英文文字 |
| `hooks.nsh` | 接回桌面端自己的 `src-tauri/windows/hooks.nsh` |
| `art/` | 各顯示比例的圖；標誌的原稿是同資料夾的 `.svg`，`uv run installer/windows/art/build_art.py` 重新產生 |

原則：標記以外的內容與 Tauri 原檔完全相同，`scripts/windows-installer-template.test.ts`
會檢查；要停用原本的步驟時用 `!ifdef SJPRO_UPSTREAM` 包起來，不刪除。

## 外觀

顏色取自 App 的預設深色主題（`src/lib/theme-palette.ts` 的 `STANDARD.dark`），寫在 `setup.nsh` 開頭；主題改了要一起改。
進度頁沒有按鈕：安裝途中本來就不能取消，失敗時會換到有「關閉」的最後一頁。
Windows 10 的標題列由 Windows 自己畫，使用中是黑色，切到別的視窗時的顏色無法指定。
按鈕、單選與勾選都是 Windows 原生控制項，只有外觀自己畫，鍵盤與螢幕閱讀器照常可用。
Windows 的高對比模式不套用任何自訂顏色和圖。

## 「所有人」的安裝資料夾

這裡的 App 會為每個帳號啟動，解除安裝程式也會以系統管理員身分執行，所以一般帳號不能有更改的權限：

- 預設位置在 Program Files，由 Windows 保護。
- 新的資料夾會直接以「系統管理員可改、其他人只能讀取與執行」的權限建立，建好後再檢查一次。
- 上層資料夾若能被一般帳號搬走或改權限，整個資料夾就能被換掉，所以不接受，並在選項頁說明。
- 已經有檔案、而且一般帳號可以更改的資料夾，以及連結、網路或外接磁碟，也不接受。
- 已安裝的 App 更新時沿用原本的資料夾，不改它的權限。

## Tauri CLI 升級時

1. 下載新版的 `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi`（tag `@tauri-apps/cli-vX.Y.Z`）。
2. 用舊原檔、新原檔和這裡的 `installer.nsi` 做三方合併（`git merge-file`）。
3. 更新測試裡的版本與 SHA-256。
4. 看 `windows-installer` 工作的結果與截圖：它會在 GitHub 的 Windows 機器上實際安裝、更新、移除。
