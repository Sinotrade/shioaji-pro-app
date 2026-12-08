"""路徑：工具資料夾、資料夾（data\\）、Shioaji 自己的 log 與合約快取位置。

- tool_root()：打包成 exe 時＝exe 所在資料夾；開發時＝專案根目錄（vws 的上一層）。
- data_dir()：資料夾優先順序（一旦用了某一個就固定用它，避免狀態檔分家）：
    1. 呼叫端指定的 override（相對路徑以 tool_root() 為基準）
    2. tool_root()\\data 已存在 → 用它（就算暫時寫不進去也不換地方：寫檔失敗會 fail closed）
    3. %LOCALAPPDATA%\\<APP_NAME>\\data 已存在 → 用它（以前因為 exe 資料夾不能寫而退到這裡）
    4. 都不存在：tool_root()\\data 建得起來又寫得進去 → 用它；否則用 %LOCALAPPDATA% 那個
  並建立子資料夾 state\\sim、state\\prod、state\\paper、logs、shioaji、calendar。
- prepare_shioaji_env()：一定要在 `import shioaji` 之前呼叫（Shioaji 匯入時就決定 log 位置）。

本模組不 import shioaji，也不寫日誌（log 模組可能還沒設定好）。
"""
from __future__ import annotations

import os
import re
import sys
import tempfile
from pathlib import Path

from . import APP_NAME

SUBDIRS: tuple[str, ...] = ("state/sim", "state/prod", "state/paper", "logs", "shioaji", "calendar")
ENVS: tuple[str, ...] = ("sim", "prod", "paper")


def tool_root() -> Path:
    """工具資料夾：exe（PyInstaller onedir）所在資料夾；開發時是專案根目錄。"""
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def local_appdata_dir() -> Path:
    """%LOCALAPPDATA%\\<APP_NAME>\\data（沒有 LOCALAPPDATA 時用 使用者資料夾\\AppData\\Local）。"""
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(base) / APP_NAME / "data"


def _is_writable(d: Path) -> bool:
    """資料夾建得起來、而且真的寫得進一個檔（唯讀媒體、Program Files 會是 False）。"""
    try:
        d.mkdir(parents=True, exist_ok=True)
        fd, probe = tempfile.mkstemp(prefix=".write_test_", dir=str(d))
        os.close(fd)
        os.remove(probe)
        return True
    except OSError:
        return False


def _make_subdirs(d: Path) -> None:
    for sub in SUBDIRS:
        try:
            (d / sub).mkdir(parents=True, exist_ok=True)
        except OSError:
            pass   # 建不起來就算了：之後寫檔會失敗並 fail closed（不送單）


def data_dir(override: str | os.PathLike | None = None) -> Path:
    """回傳資料夾（並建好子資料夾）。找不到任何可用的資料夾才丟 OSError（訊息是中文）。"""
    if override:
        d = Path(override).expanduser()
        if not d.is_absolute():
            d = tool_root() / d
        try:
            d.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            raise OSError(f"指定的資料夾無法建立：{d}（{e}）") from e
        _make_subdirs(d)
        return d

    beside = tool_root() / "data"
    fallback = local_appdata_dir()
    if beside.is_dir():
        chosen = beside
    elif fallback.is_dir():
        chosen = fallback
    elif _is_writable(beside):
        chosen = beside
    elif _is_writable(fallback):
        chosen = fallback
    else:
        raise OSError(f"找不到可以寫入的資料夾（試過 {beside} 與 {fallback}）")
    _make_subdirs(chosen)
    return chosen


ACCT_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


def state_dir(data: Path, env: str, acct: str | None = None) -> Path:
    """data/state/<env>[/<acct>]（env 只能是 sim／prod／paper；acct＝登入帳號的代碼：網格部位與委託紀錄跟著帳號走）。"""
    if env not in ENVS:
        raise ValueError(f"環境只能是 {'／'.join(ENVS)}：{env!r}")
    d = Path(data) / "state" / env
    if acct:
        if not ACCT_RE.match(acct):
            raise ValueError(f"帳號代碼格式不對：{acct!r}")
        d = d / acct
    return d


def prepare_shioaji_env(data: Path) -> None:
    """把 Shioaji 的 log 與合約快取指到 data\\shioaji\\（環境變數已設定就不動）。

    SJ_LOG_PATH 是「檔案」路徑（1.7.7 實測：設成 …\\shioaji\\shioaji.log 就寫在那裡、不再丟到目前資料夾）；
    SJ_CONTRACTS_PATH 是資料夾。必須在 `import shioaji` 之前呼叫，之後才設不會生效。
    """
    sj = Path(data) / "shioaji"
    try:
        (sj / "contracts").mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    if not os.environ.get("SJ_LOG_PATH"):
        os.environ["SJ_LOG_PATH"] = str(sj / "shioaji.log")
    if not os.environ.get("SJ_CONTRACTS_PATH"):
        os.environ["SJ_CONTRACTS_PATH"] = str(sj / "contracts")


def shioaji_already_imported() -> bool:
    """shioaji 是否已經被 import（那時才設環境變數就太晚了；給一鍵檢查用）。"""
    return "shioaji" in sys.modules
