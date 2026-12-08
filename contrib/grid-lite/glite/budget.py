"""帳務查詢計數（DESIGN §10）：永豐的帳務查詢（部位、保證金、餘額、損益、委託狀態 refresh:true）整台電腦一天不能超過
3000 次，超過券商後台會當機。

- 本模組自己的次數：broker_http 每呼叫一次帳務類（/portfolio/*、/order/trades 沒有明寫 refresh:false 的）就 count() 一次，
  存在 <data>\\budget.json，照台北時間的日期換日（00:00 歸零）。存檔失敗只記日誌、記憶體照算（上限照擋）。
- 整台的次數：引擎每 5 分鐘用 broker.acct_total_today() 讀本機伺服器的統計，set_total(n, partial) 記下來；讀不到給 None。
  同一天只增不減：新讀數比今天已知的小（伺服器重開、統計有缺口）不蓋掉；讀不到保留上次的數字、標「上次讀到」。
  兩次讀數之間，本模組自己的查詢也先加進去（保守估）。
- 自動查詢：allow_auto() 不准就不送（broker_http 丟 AcctBudgetError）——本模組到 acct_cap（預設 300）、或整台到
  acct_total_stop（預設 2000；今天到過一次就停到換日）。使用者按的（manual）一律放行、照記。整台今天一次都還沒讀到時
  這裡不擋（只看本模組的上限），要不要查由引擎決定（只做必要的查詢）。
- 上限從模組設定（<data>\\settings.json 的 acct_cap、acct_total_stop）讀；設定改了呼叫 configure(settings)。
- 每個方法都上鎖（引擎、券商層、主機的執行緒都會碰）；都不丟例外（除了建構時參數型別錯）。
"""
from __future__ import annotations

import datetime as dt
import threading
from pathlib import Path
from typing import Any, Callable

from . import log as _log
from .store import StoreError, atomic_write_json, read_json

BUDGET_FILE = "budget.json"
SETTINGS_FILE = "settings.json"
ACCT_DAILY_LIMIT = 3000          # 整台電腦一天的帳務查詢上限（券商的硬限制）
ACCT_CAP_DEFAULT = 300           # 本模組一天最多幾次（模組設定 acct_cap）
ACCT_TOTAL_STOP_DEFAULT = 2000   # 整台到這個數就停本模組的自動查詢（模組設定 acct_total_stop）
_TPE = dt.timezone(dt.timedelta(hours=8))


def taipei_now() -> dt.datetime:
    """現在的台北時間（naive）。不看主機時區。"""
    return dt.datetime.now(_TPE).replace(tzinfo=None)


def _cap(v: Any, default: int) -> int:
    """設定值 → 1～3000 的整數；不是整數（含 bool）或超出範圍 → 預設值。"""
    if isinstance(v, bool) or not isinstance(v, int) or not 1 <= v <= ACCT_DAILY_LIMIT:
        return default
    return v


def _nonneg_int(v: Any) -> int | None:
    if isinstance(v, bool) or not isinstance(v, int) or v < 0:
        return None
    return v


class Budget:
    """帳務查詢計數。data_dir＝模組資料夾（None＝不存檔，只給測試用）；clock() → 台北時間 naive datetime。"""

    def __init__(self, data_dir: str | Path | None = None, *, settings: dict | None = None,
                 clock: Callable[[], dt.datetime] | None = None) -> None:
        self._lock = threading.RLock()
        self._dir = Path(data_dir) if data_dir else None
        self._clock = clock or taipei_now
        self._cap = ACCT_CAP_DEFAULT
        self._stop = ACCT_TOTAL_STOP_DEFAULT
        self._day = ""
        self._mine = 0
        self._manual = 0
        self._by_path: dict[str, int] = {}
        self._total: int | None = None
        self._partial = False
        self._total_at = ""
        self._stale = False              # 最近一次讀不到：顯示的是上次讀到的數字
        self._trip = 0                   # 今天整台到過停止線：當時的停止線（0＝還沒到過；換日才歸 0）
        if settings is None and self._dir is not None:
            raw = read_json(self._dir / SETTINGS_FILE, None)
            settings = raw if isinstance(raw, dict) else None
        self.configure(settings)
        self._load()

    # ── 設定 ──
    def configure(self, settings: dict | None) -> None:
        """模組設定（settings.json 的內容）裡的 acct_cap、acct_total_stop；沒有或不對的用預設值。"""
        s = settings if isinstance(settings, dict) else {}
        with self._lock:
            self._cap = _cap(s.get("acct_cap"), ACCT_CAP_DEFAULT)
            self._stop = _cap(s.get("acct_total_stop"), ACCT_TOTAL_STOP_DEFAULT)

    @property
    def path(self) -> Path | None:
        return None if self._dir is None else self._dir / BUDGET_FILE

    # ── 換日、存檔 ──
    def _today(self) -> str:
        try:
            return self._clock().date().isoformat()
        except Exception:  # noqa: BLE001  時鐘壞了：沿用目前的日期（不歸零）
            return self._day or dt.date.today().isoformat()

    def _load(self) -> None:
        p = self.path
        raw = None
        if p is not None:
            try:
                raw = read_json(p, None)
            except StoreError:
                raw = None
        today = self._today()
        with self._lock:
            self._day = today
            if not isinstance(raw, dict) or raw.get("date") != today:
                return                      # 沒有檔、壞了、或是別天的：今天從 0 起算
            self._mine = _nonneg_int(raw.get("mine")) or 0
            self._manual = min(_nonneg_int(raw.get("manual")) or 0, self._mine)
            bp = raw.get("by_path")
            if isinstance(bp, dict):
                self._by_path = {str(k): v for k, v in bp.items() if _nonneg_int(v) is not None}
            t = _nonneg_int(raw.get("total"))
            self._total = t
            self._partial = bool(raw.get("total_partial")) if t is not None else False
            self._total_at = str(raw.get("total_at") or "") if t is not None else ""
            self._stale = bool(raw.get("total_stale")) if t is not None else False
            self._trip = _nonneg_int(raw.get("total_trip")) or 0

    def _roll(self) -> None:
        """換日（台北 00:00）：本模組的次數、整台的讀數、停止線都歸零。呼叫的時候拿著 _lock。"""
        today = self._today()
        if today == self._day:
            return
        self._day = today
        self._mine = 0
        self._manual = 0
        self._by_path = {}
        self._total = None
        self._partial = False
        self._total_at = ""
        self._stale = False
        self._trip = 0
        self._save()

    def _save(self) -> None:
        """存 budget.json（呼叫的時候拿著 _lock）。失敗只記日誌：記憶體照算、上限照擋。"""
        p = self.path
        if p is None:
            return
        data = {"date": self._day, "mine": self._mine, "manual": self._manual, "by_path": dict(self._by_path),
                "total": self._total, "total_partial": self._partial, "total_at": self._total_at,
                "total_stale": self._stale, "total_trip": self._trip}
        try:
            atomic_write_json(p, data)
        except Exception as e:  # noqa: BLE001
            _log.log(f"帳務查詢次數存檔失敗（記憶體照算）：{e}", "warn")

    # ── 記錄 ──
    def count(self, path: str, manual: bool = False) -> None:
        """記一次帳務查詢（送出前記；送出去失敗也算，寧可多算）。manual＝使用者按的（一樣算進本模組的次數）。"""
        with self._lock:
            self._roll()
            self._mine += 1
            if manual:
                self._manual += 1
            key = str(path or "").split("?", 1)[0] or "?"
            self._by_path[key] = self._by_path.get(key, 0) + 1
            if self._total is not None:
                self._total += 1            # 保守估：下一次讀數比較大才換
            self._check_trip()
            self._save()

    def mine_today(self) -> int:
        with self._lock:
            self._roll()
            return self._mine

    def set_total(self, n: int | None, partial: bool = False) -> None:
        """整台的讀數（broker.acct_total_today() 的結果）：None＝讀不到（統計停錄、伺服器沒回）。
        同一天只增不減：比今天已知的小（伺服器重開後統計從頭算、有缺口）就留著已知的；讀不到保留上次的數字、標「上次讀到」。"""
        with self._lock:
            self._roll()
            v = _nonneg_int(n)
            if v is None:
                if self._total is not None and not self._stale:
                    self._stale = True
                    self._save()
                return
            if self._total is None or v >= self._total:
                self._total = v
                self._partial = bool(partial)
            self._stale = False
            try:
                self._total_at = self._clock().isoformat(timespec="seconds")
            except Exception:  # noqa: BLE001
                self._total_at = ""
            self._check_trip()
            self._save()

    def _check_trip(self) -> None:
        """整台到停止線 → 記下來：今天一直停到換日（之後的讀數變小、讀不到都不會放行）。呼叫的時候拿著 _lock。"""
        if not self._trip and self._total is not None and self._total >= self._stop:
            self._trip = self._stop

    def total_today(self) -> tuple[int | None, bool]:
        """(整台的次數（None＝今天一次都還沒讀到）, 是不是「至少」)。讀不到時是上次讀到的數字（total_stale() 為真）。"""
        with self._lock:
            self._roll()
            return self._total, self._partial

    def total_stale(self) -> bool:
        """最近一次整台讀數讀不到（顯示的是上次讀到的）。"""
        with self._lock:
            self._roll()
            return self._stale

    # ── 判斷 ──
    def allow_auto(self) -> tuple[bool, str]:
        """自動的帳務查詢可以送嗎 → (可以, 不行的原因)。整台今天還沒讀到時只看本模組的上限。"""
        with self._lock:
            self._roll()
            return self._allow()

    def _allow(self) -> tuple[bool, str]:
        if self._mine >= self._cap:
            return False, (f"今天本模組的帳務查詢已經 {self._mine} 次（本模組一天最多 {self._cap} 次），"
                           "自動查詢先停到明天；手動按的照查")
        self._check_trip()
        if self._trip:
            word = "至少" if self._partial else "已經"
            n = self._total if self._total is not None else self._trip
            return False, (f"今天整台電腦的帳務查詢{word} {n} 次（到 {self._trip} 次就停，"
                           f"一天不能超過 {ACCT_DAILY_LIMIT} 次），自動查詢先停到明天；手動按的照查")
        return True, ""

    # ── 給畫面 ──
    def text(self) -> str:
        """「今天帳務查詢：本模組 N、整台 M／3000」（讀不到寫「整台讀不到」、有缺口寫「至少」；自動查詢停了另外註明）。"""
        with self._lock:
            self._roll()
            return self._text()

    def _text(self) -> str:
        if self._total is None:
            whole = "整台讀不到"
        else:
            whole = f"整台{'至少' if self._partial else ''} {self._total}／{ACCT_DAILY_LIMIT}"
            if self._stale:
                at = self._total_at[11:16] if len(self._total_at) >= 16 else ""
                whole += f"（上次讀到{(' ' + at) if at else ''}）"
        s = f"今天帳務查詢：本模組 {self._mine}、{whole}"
        if not self._allow()[0]:
            s += "（自動查詢已停）"
        return s

    def snapshot(self) -> dict:
        """快照的 budget 欄（DESIGN §13）：{mine, mine_cap, total|None, total_partial, total_stale, total_at, total_stop,
        auto_off, text, manual, why}。total_stale＝最近一次讀不到，total 是上次讀到的（total_at 那一刻）。"""
        with self._lock:
            self._roll()
            ok, why = self._allow()
            return {"mine": self._mine, "mine_cap": self._cap, "total": self._total, "total_partial": self._partial,
                    "total_stale": self._stale, "total_at": self._total_at,
                    "total_stop": self._stop, "auto_off": not ok, "text": self._text(), "manual": self._manual,
                    "why": why, "limit": ACCT_DAILY_LIMIT}


__all__ = ["Budget", "ACCT_DAILY_LIMIT", "ACCT_CAP_DEFAULT", "ACCT_TOTAL_STOP_DEFAULT", "BUDGET_FILE", "taipei_now"]
