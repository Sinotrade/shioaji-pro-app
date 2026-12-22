# Windows .exe 安裝程式

這裡只管 `.exe`（NSIS）；`.msi` 用 Tauri 內建的，不受影響。發版時由
`release.yml` 的 Windows 工作以 `--config installer/windows/tauri.conf.json` 套用。

| 檔案 | 內容 |
| --- | --- |
| `installer.nsi` | Tauri CLI 2.11.2 的原始範本，加上用 `; >>> SJPRO` … `; <<< SJPRO` 標記的區塊 |
| `setup.nsh` | 我們的頁面與流程（範圍、資料夾、關閉 App、系統管理員權限） |
| `strings.nsh` | 繁體中文與英文文字 |
| `hooks.nsh` | 接回桌面端自己的 `src-tauri/windows/hooks.nsh` |
| `art/` | 各顯示比例的圖；`uv run installer/windows/art/build_art.py` 重新產生 |

原則：標記以外的內容與 Tauri 原檔完全相同，`scripts/windows-installer-template.test.ts`
會檢查；要停用原本的步驟時用 `!ifdef SJPRO_UPSTREAM` 包起來，不刪除。

## Tauri CLI 升級時

1. 下載新版的 `crates/tauri-bundler/src/bundle/windows/nsis/installer.nsi`（tag `@tauri-apps/cli-vX.Y.Z`）。
2. 用舊原檔、新原檔和這裡的 `installer.nsi` 做三方合併（`git merge-file`）。
3. 更新測試裡的版本與 SHA-256。
4. 看 `windows-installer` 工作的結果與截圖：它會在 GitHub 的 Windows 機器上實際安裝、更新、移除。
