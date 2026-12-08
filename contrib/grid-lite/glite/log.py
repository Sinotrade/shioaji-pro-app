"""日誌：每日一檔 data\\logs\\YYYYMMDD.log＋記憶體保留最近 500 行＋GUI hook。

- setup(data_dir)：指定資料夾（寫到 data_dir\\logs\\）。還沒 setup 之前的訊息只進記憶體與 hook。
- log(msg, level)：level＝'debug'／'info'／'warn'／'error'（'warning' 視同 'warn'，其他一律 'info'）。
- add_hook(fn)：fn(line, level)，在呼叫 log() 的那條執行緒上被呼叫 → GUI 只能把行丟進佇列，不可直接碰元件。
- 這個模組的任何函式都**不會丟例外**（寫不進檔就算了，日誌不能害程式停）。
- 不要把 API Key、密碼、身分證字號寫進日誌；需要時用 mask()。log() 寫出去之前還會再用 scrub() 遮一次身分證字號與
  person_id／account_id／username 的值（Shioaji 的錯誤訊息、帳戶物件會帶這些；日誌可能要傳給別人看）。
"""
from __future__ import annotations

import datetime as dt
import os
import re
import sys
import threading
import traceback
from collections import deque
from pathlib import Path
from typing import Callable

MAX_RECENT = 500
KEEP_DAYS = 180                      # setup() 時清掉超過這麼多天的舊日誌檔
LEVELS = ("debug", "info", "warn", "error")
LEVEL_TAG = {"debug": "除錯", "info": "訊息", "warn": "警告", "error": "錯誤"}

_lock = threading.RLock()
_log_dir: Path | None = None
_recent: deque[str] = deque(maxlen=MAX_RECENT)
_hooks: list[Callable[[str, str], None]] = []
_echo = True
_clock: Callable[[], dt.datetime] = dt.datetime.now
_LOG_NAME = re.compile(r"^\d{8}\.log$")
# 身分證字號（A123456789）、居留證號（A812345678、AB12345678）：前後不能接英文或數字（TXO20260620200C 這種代號不算）
_PID_RE = re.compile(r"(?<![A-Za-z0-9])[A-Z][1289A-D]\d{8}(?![A-Za-z0-9])")
# Shioaji 帳戶物件／dict 的 person_id='…'、account_id='…'、username='…'（"account_id": "…" 也算）
_FIELD_RE = re.compile(r"""(\b(?:person_id|account_id|username)['"]?\s*[:=]\s*)(['"])([^'"\r\n]*)\2""")


def _norm_level(level: object) -> str:
    try:
        lv = str(level).strip().lower()
    except Exception:  # noqa: BLE001
        return "info"
    if lv in ("warning", "warn"):
        return "warn"
    if lv in ("err", "error", "critical", "fatal"):
        return "error"
    return lv if lv in LEVELS else "info"


def setup(data_dir: str | os.PathLike | None, *, echo: bool = True,
          clock: Callable[[], dt.datetime] | None = None) -> None:
    """指定日誌資料夾（data_dir\\logs）。data_dir=None → 停止寫檔（只留記憶體與 hook）。
    echo：開發時同時印到主控台（視窗版 exe 沒有主控台，會自動略過）。clock：測試用假時鐘。"""
    global _log_dir, _echo, _clock
    try:
        with _lock:
            _echo = bool(echo)
            _clock = clock or dt.datetime.now
            if data_dir is None:
                _log_dir = None
                return
            d = Path(data_dir) / "logs"
            try:
                d.mkdir(parents=True, exist_ok=True)
            except OSError:
                pass
            _log_dir = d
        _prune_old()
    except Exception:  # noqa: BLE001
        pass


def log_dir() -> Path | None:
    """目前的日誌資料夾（沒 setup 時 None）。"""
    return _log_dir


def current_file() -> Path | None:
    """今天的日誌檔路徑（沒 setup 時 None）。"""
    try:
        d = _log_dir
        return None if d is None else d / f"{_clock():%Y%m%d}.log"
    except Exception:  # noqa: BLE001
        return None


def log(msg: object, level: str = "info") -> None:
    """寫一行日誌。絕不丟例外。"""
    try:
        lv = _norm_level(level)
        now = _clock()
        try:
            text = str(msg)
        except Exception:  # noqa: BLE001
            text = repr(msg)
        text = scrub(text).rstrip().replace("\r\n", "\n").replace("\n", "\n    ")   # 遮個資；多行訊息：續行縮排
        line = f"{now:%H:%M:%S} {LEVEL_TAG[lv]} {text}"
        with _lock:
            _recent.append(line)
            d = _log_dir
            if d is not None:
                try:
                    with open(d / f"{now:%Y%m%d}.log", "a", encoding="utf-8", newline="\n") as f:
                        f.write(line + "\n")
                except OSError:
                    pass
            hooks = list(_hooks)
            echo = _echo
        if echo:
            try:
                out = sys.stdout
                if out is not None:
                    out.write(line + "\n")
                    out.flush()
            except Exception:  # noqa: BLE001  視窗模式沒有主控台；cp950 主控台印不出某些字
                pass
        for h in hooks:          # 鎖外呼叫：hook 再呼叫 log() 也不會卡住
            try:
                h(line, lv)
            except Exception:  # noqa: BLE001
                pass
    except Exception:  # noqa: BLE001
        pass


def debug(msg: object) -> None:
    log(msg, "debug")


def info(msg: object) -> None:
    log(msg, "info")


def warn(msg: object) -> None:
    log(msg, "warn")


def error(msg: object) -> None:
    log(msg, "error")


def exception(msg: object) -> None:
    """在 except 區塊裡用：訊息＋目前例外的 traceback（error 等級）。"""
    try:
        tb = traceback.format_exc()
        if tb and not tb.startswith("NoneType: None"):
            log(f"{msg}\n{tb.rstrip()}", "error")
        else:
            log(msg, "error")
    except Exception:  # noqa: BLE001
        pass


def add_hook(fn: Callable[[str, str], None]) -> None:
    """登記 hook：fn(line, level)。同一個函式重複登記只算一次。"""
    try:
        with _lock:
            if fn not in _hooks:
                _hooks.append(fn)
    except Exception:  # noqa: BLE001
        pass


def remove_hook(fn: Callable[[str, str], None]) -> None:
    try:
        with _lock:
            while fn in _hooks:
                _hooks.remove(fn)
    except Exception:  # noqa: BLE001
        pass


def recent(n: int | None = None) -> list[str]:
    """最近的日誌行（舊→新；最多 500 行）。"""
    try:
        with _lock:
            lines = list(_recent)
        return lines if n is None or n <= 0 else lines[-n:]
    except Exception:  # noqa: BLE001
        return []


def clear_recent() -> None:
    try:
        with _lock:
            _recent.clear()
    except Exception:  # noqa: BLE001
        pass


def mask(s: object, keep: int = 2) -> str:
    """遮蔽機密：'A123456789' → 'A1******89'。太短就全遮。"""
    try:
        t = "" if s is None else str(s)
        if len(t) <= keep * 2:
            return "*" * len(t)
        return t[:keep] + "*" * (len(t) - keep * 2) + t[-keep:]
    except Exception:  # noqa: BLE001
        return "***"


def scrub(text: str) -> str:
    """遮掉日誌裡的身分證字號（A123456789 → A1******89）與 person_id／account_id／username 的值。絕不丟例外。"""
    try:
        if not text:
            return text
        t = _FIELD_RE.sub(lambda m: m.group(1) + m.group(2) + mask(m.group(3)) + m.group(2), text)
        return _PID_RE.sub(lambda m: mask(m.group(0)), t)
    except Exception:  # noqa: BLE001
        return text


def _prune_old() -> None:
    """刪掉超過 KEEP_DAYS 天的 YYYYMMDD.log（只動符合檔名格式的檔）。"""
    try:
        d = _log_dir
        if d is None or not d.is_dir():
            return
        cutoff = (_clock() - dt.timedelta(days=KEEP_DAYS)).strftime("%Y%m%d")
        for p in d.iterdir():
            if _LOG_NAME.match(p.name) and p.name[:8] < cutoff:
                try:
                    p.unlink()
                except OSError:
                    pass
    except Exception:  # noqa: BLE001
        pass
