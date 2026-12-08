"""證交所休市日（抓取＋每年一檔快取＋人工指定）與每日交易時段。

休市表來源（依序）：
1. https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json
   回 {'stat':'ok','queryYear':2026,'data':[['2026-01-01','名稱','說明'], …]}（日期是西元 ISO）
2. https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule
   回 [{'Name','Date':'1150101'(民國),'Weekday','Description'}, …]
兩個端點都只給「今年」（queryYear 參數無效），清單混著「開始交易日／最後交易日」這種**交易日**列，
名稱含這兩個詞的列要跳過；其餘全部是休市（含「市場無交易，僅辦理結算交割作業」與補假列）。

判斷順序（is_trading_day）：人工指定（overrides.json）→ 週六日休市 → 該年休市表（快取或內建種子）
→ 該年沒有資料回 None（呼叫端要 fail closed：不送單）。期交所與證交所休市日相同（颱風停班另計，用人工指定）。

時段：股票、期貨日盤都在當天；期貨夜盤 D 日下午開始、隔日（D+1）05:00 結束（結束時間 ≤ 開始時間就算隔日）。
時段代號用「開始那天」的日期：'2026-10-02_S'、'_FD'、'_FN'。
"""
from __future__ import annotations

import datetime as dt
import json
import re
import threading
import time
import urllib.request
from collections import Counter
from pathlib import Path
from typing import Any, Callable

from . import log as _log
from .store import DEFAULT_CFG, MARKET_LABEL, MARKETS, atomic_write_json, parse_hhmm, read_json

TWSE_RWD_URL = "https://www.twse.com.tw/rwd/zh/holidaySchedule/holidaySchedule?response=json"
TWSE_OPENAPI_URL = "https://openapi.twse.com.tw/v1/holidaySchedule/holidaySchedule"
HTTP_TIMEOUT_S = 12.0
RETRY_AFTER_FAIL_S = 60.0           # 抓取失敗後，非強制的 refresh() 至少隔這麼久才再連網

SESSION_SUFFIX = {"stock": "S", "fut_day": "FD", "fut_night": "FN"}
_SUFFIX_MARKET = {v: k for k, v in SESSION_SUFFIX.items()}

# 內建種子：2026 年平日休市（2026-10-02 對過證交所即時資料；週末的假日不必列）
_SEED_2026 = {
    "2026-01-01": "中華民國開國紀念日",
    "2026-02-12": "市場無交易，僅辦理結算交割作業",
    "2026-02-13": "市場無交易，僅辦理結算交割作業",
    "2026-02-16": "農曆除夕及春節",
    "2026-02-17": "農曆除夕及春節",
    "2026-02-18": "農曆除夕及春節",
    "2026-02-19": "農曆除夕及春節",
    "2026-02-20": "農曆除夕及春節",
    "2026-02-27": "和平紀念日（補假）",
    "2026-04-03": "兒童節（補假）",
    "2026-04-06": "民族掃墓節（補假）",
    "2026-05-01": "勞動節",
    "2026-06-19": "端午節",
    "2026-09-25": "中秋節",
    "2026-09-28": "孔子誕辰紀念日／教師節",
    "2026-10-09": "國慶日（補假）",
    "2026-10-26": "臺灣光復暨金門古寧頭大捷紀念日（補假）",
    "2026-12-25": "行憲紀念日",
}
SEED_CLOSED: dict[int, dict[str, str]] = {2026: _SEED_2026}

_MARKER_WORDS = ("開始交易", "最後交易")
_CACHE_NAME = re.compile(r"^holidays_(\d{4})\.json$")
MIN_CLOSED_PER_YEAR = 3              # 抓回來的休市日少於這個數 → 當作資料不完整，不採用


# ── 小工具 ────────────────────────────────────────────────────────────────

def _as_date(d: Any) -> dt.date:
    if isinstance(d, dt.datetime):
        return d.date()
    if isinstance(d, dt.date):
        return d
    if isinstance(d, str):
        return dt.date.fromisoformat(d.strip()[:10])
    raise TypeError(f"不是日期：{d!r}")


def parse_day(s: Any) -> dt.date | None:
    """'2026-01-01'／'20260101'／民國 '1150101'／'115/01/01' → date；看不懂回 None。"""
    t = str(s).strip()
    try:
        m = re.fullmatch(r"(\d{4})-(\d{1,2})-(\d{1,2})", t)
        if m:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        m = re.fullmatch(r"(\d{4})(\d{2})(\d{2})", t)
        if m:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        m = re.fullmatch(r"(\d{2,3})[/\-](\d{1,2})[/\-](\d{1,2})", t)
        if m:
            return dt.date(int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3)))
        m = re.fullmatch(r"(\d{2,3})(\d{2})(\d{2})", t)
        if m:
            return dt.date(int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None
    return None


def _is_marker(name: str, joined: str) -> bool:
    """「開始交易日／最後交易日」列（是交易日，不是休市）。優先看名稱欄，名稱空白才看整列。"""
    text = name if name else joined
    return any(w in text for w in _MARKER_WORDS)


def _pick_year(closed: dict[dt.date, str], hint: Any = None) -> tuple[int | None, dict[str, str]]:
    """只留一個年份（queryYear 或日期最多的那年），避免把別年的零星日期當成整年的資料。"""
    if not closed:
        return None, {}
    year = None
    try:
        y = int(hint) if hint not in (None, "") else None
        if y is not None and y < 1000:          # 民國年
            y += 1911
        if y is not None and any(d.year == y for d in closed):
            year = y
    except (TypeError, ValueError):
        year = None
    if year is None:
        year = Counter(d.year for d in closed).most_common(1)[0][0]
    return year, {d.isoformat(): n for d, n in sorted(closed.items()) if d.year == year}


def parse_rwd(payload: Any) -> tuple[int | None, dict[str, str]]:
    """rwd 端點 → (年, {ISO 日期: 名稱})，只含休市日。格式不對回 (None, {})。"""
    if not isinstance(payload, dict):
        return None, {}
    stat = str(payload.get("stat", "ok")).strip().lower()
    if stat not in ("ok", ""):
        return None, {}
    closed: dict[dt.date, str] = {}
    for row in payload.get("data") or []:
        if not isinstance(row, (list, tuple)) or not row:
            continue
        name = str(row[1]).strip() if len(row) > 1 and row[1] is not None else ""
        joined = "　".join(str(x) for x in row)
        if _is_marker(name, joined):
            continue
        d = parse_day(row[0])
        if d is not None:
            closed[d] = name
    return _pick_year(closed, payload.get("queryYear"))


def parse_openapi(payload: Any) -> tuple[int | None, dict[str, str]]:
    """openapi 端點 → (年, {ISO 日期: 名稱})，只含休市日。"""
    if not isinstance(payload, list):
        return None, {}
    closed: dict[dt.date, str] = {}
    for row in payload:
        if not isinstance(row, dict):
            continue
        name = str(row.get("Name") or "").strip()
        joined = name + "　" + str(row.get("Description") or "")
        if _is_marker(name, joined):
            continue
        d = parse_day(row.get("Date") or "")
        if d is not None:
            closed[d] = name
    return _pick_year(closed)


def _http_get_json(url: str, timeout: float) -> Any:
    """抓 JSON（測試會把這個函式換掉，測試不連網）。"""
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
                                               "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8-sig"))


_SOURCES: tuple[tuple[str, str, Callable[[Any], tuple[int | None, dict[str, str]]]], ...] = (
    ("證交所", TWSE_RWD_URL, parse_rwd),
    ("證交所開放資料", TWSE_OPENAPI_URL, parse_openapi),
)


# ── 交易日曆 ──────────────────────────────────────────────────────────────

class TradingCalendar:
    """交易日曆。建構時只讀快取（不連網）；refresh() 才連網（會卡住最多約 25 秒，請在背景執行緒呼叫）。

    fetch=False：refresh() 一律不連網、回 False（測試、離線演練用）。
    clock：測試用假時鐘（回台北時間 naive datetime）。"""

    def __init__(self, data_dir: str | Path, *, fetch: bool = True,
                 clock: Callable[[], dt.datetime] | None = None, timeout: float = HTTP_TIMEOUT_S) -> None:
        self.dir = Path(data_dir) / "calendar"
        self.fetch_enabled = bool(fetch)
        self.timeout = float(timeout)
        self._clock = clock or dt.datetime.now
        self._lock = threading.RLock()
        self._years: dict[int, dict] = {}          # 年 → {'closed': {date: 名稱}, 'source', 'fetched'}
        self._overrides: dict[dt.date, bool] = {}
        self._last_fail: float | None = None
        self._last_ok_day: dt.date | None = None
        self.last_error = ""
        try:
            self.dir.mkdir(parents=True, exist_ok=True)
        except OSError:
            pass
        self._load()

    # ── 快取 ──
    def _cache_path(self, year: int) -> Path:
        return self.dir / f"holidays_{year}.json"

    @property
    def _overrides_path(self) -> Path:
        return self.dir / "overrides.json"

    def _load(self) -> None:
        years: dict[int, dict] = {}
        for y, closed in SEED_CLOSED.items():
            years[y] = {"closed": {dt.date.fromisoformat(k): v for k, v in closed.items()},
                        "source": "seed", "fetched": ""}
        try:
            files = sorted(self.dir.glob("holidays_*.json"))
        except OSError:
            files = []
        for p in files:
            m = _CACHE_NAME.match(p.name)
            if not m:
                continue
            raw = read_json(p, None)
            info = self._parse_cache(raw, int(m.group(1)))
            if info is not None:
                years[int(m.group(1))] = info
        ov: dict[dt.date, bool] = {}
        raw = read_json(self._overrides_path, None)
        if isinstance(raw, dict):
            for k, v in raw.items():
                d = parse_day(k)
                if d is not None and isinstance(v, bool):
                    ov[d] = v
        with self._lock:
            self._years = years
            self._overrides = ov

    @staticmethod
    def _parse_cache(raw: Any, year: int) -> dict | None:
        if not isinstance(raw, dict):
            return None
        closed: dict[dt.date, str] = {}
        src = raw.get("closed")
        if isinstance(src, dict):
            items = list(src.items())
        elif isinstance(raw.get("days"), list):          # 相容舊格式 {'year','days':[…]}
            items = [(x, "") for x in raw["days"]]
        else:
            return None
        for k, v in items:
            d = parse_day(k)
            if d is not None and d.year == year:
                closed[d] = str(v or "")
        if len(closed) < MIN_CLOSED_PER_YEAR:
            return None
        return {"closed": closed, "source": str(raw.get("source") or "cache"), "fetched": str(raw.get("fetched") or "")}

    def _store_year(self, year: int, closed: dict[str, str], source: str) -> None:
        fetched = self._clock().isoformat(timespec="seconds")
        info = {"closed": {dt.date.fromisoformat(k): v for k, v in closed.items()}, "source": source,
                "fetched": fetched}
        with self._lock:
            self._years[year] = info
        try:
            atomic_write_json(self._cache_path(year), {"year": year, "source": source, "fetched": fetched,
                                                       "closed": closed})
        except Exception as e:  # noqa: BLE001  寫不進快取：這次執行仍可用記憶體裡的資料
            _log.log(f"休市表快取存檔失敗：{e}", "warn")

    # ── 連網更新 ──
    def refresh(self, force: bool = False) -> bool:
        """向證交所抓今年休市表並更新快取。回 True＝這次（或今天稍早）有抓到有效資料。
        失敗回 False（已有的快取／種子照樣可用；要不要交易請看 is_trading_day() 是不是 None）。
        fetch=False 時一律回 False、不連網。非強制呼叫：今天成功過就不再連網；失敗後 60 秒內不重試。"""
        if not self.fetch_enabled:
            return False
        today = self._clock().date()
        with self._lock:
            if not force:
                if self._last_ok_day == today:
                    return True
                if self._last_fail is not None and time.monotonic() - self._last_fail < RETRY_AFTER_FAIL_S:
                    return False
        errors: list[str] = []
        for name, url, parser in _SOURCES:
            try:
                payload = _http_get_json(url, self.timeout)
                year, closed = parser(payload)
                if year is None or len(closed) < MIN_CLOSED_PER_YEAR:
                    errors.append(f"{name}：資料不完整")
                    continue
                self._store_year(year, closed, name)
                with self._lock:
                    self._last_ok_day = today
                    self._last_fail = None
                    self.last_error = ""
                if year != today.year:
                    _log.log(f"休市表：{name}目前提供的是 {year} 年（今年 {today.year} 年的還沒有）", "warn")
                else:
                    _log.log(f"休市表已更新（{name}，{year} 年共 {len(closed)} 個休市日）")
                return True
            except Exception as e:  # noqa: BLE001
                errors.append(f"{name}：{e}")
        with self._lock:
            self._last_fail = time.monotonic()
            self.last_error = "；".join(errors)
        _log.log(f"休市表抓取失敗（改用快取）：{self.last_error}", "warn")
        return False

    def refresh_in_background(self, force: bool = False) -> threading.Thread:
        """在背景執行緒 refresh()（給 GUI 用，不會卡畫面）。"""
        t = threading.Thread(target=self.refresh, kwargs={"force": force}, name="calendar-refresh", daemon=True)
        t.start()
        return t

    # ── 查詢 ──
    def is_trading_day(self, d: dt.date | dt.datetime | str) -> bool | None:
        """True＝交易日、False＝休市、None＝不知道（該年沒有休市表）→ 呼叫端要 fail closed。
        週六、週日一律休市（台股週末不交易，補班日也不交易；預約單審查 2026-10-04）：人工指定不能把週末變成交易日
        （舊版留在 overrides.json 的週末 True 也不算）。"""
        day = _as_date(d)
        with self._lock:
            if day.weekday() >= 5:
                return False
            if day in self._overrides:
                return self._overrides[day]
            info = self._years.get(day.year)
            if info is None:
                return None
            return day not in info["closed"]

    def next_trading_day(self, d: dt.date | dt.datetime | str) -> dt.date | None:
        """d 之後（不含 d）的第一個交易日；中間碰到不知道的日子 → None。"""
        cur = _as_date(d)
        for _ in range(60):
            cur += dt.timedelta(days=1)
            v = self.is_trading_day(cur)
            if v is None:
                return None
            if v:
                return cur
        return None

    def prev_trading_day(self, d: dt.date | dt.datetime | str) -> dt.date | None:
        """d 之前（不含 d）的最後一個交易日；中間碰到不知道的日子 → None。"""
        cur = _as_date(d)
        for _ in range(60):
            cur -= dt.timedelta(days=1)
            v = self.is_trading_day(cur)
            if v is None:
                return None
            if v:
                return cur
        return None

    def holiday_name(self, d: dt.date | dt.datetime | str) -> str:
        """休市原因（給畫面看）：假日名稱／週末／人工指定；交易日或不知道回空字串。"""
        day = _as_date(d)
        with self._lock:
            if day.weekday() >= 5:
                return "週末"                   # 人工指定不能把週末變成交易日（同 is_trading_day）
            if day in self._overrides:
                return "" if self._overrides[day] else "人工指定休市"
            info = self._years.get(day.year)
            if info is None:
                return ""
            return info["closed"].get(day, "")

    def set_override(self, d: dt.date | dt.datetime | str, value: bool | None) -> None:
        """人工指定某天照常交易（True）／休市（False）；None＝取消指定。會存到 calendar/overrides.json。
        存檔失敗只記錯誤（這次執行仍然生效），不丟例外。週六、週日不能指定照常交易（丟 ValueError、不存；預約單審查 2026-10-04）。"""
        day = _as_date(d)
        if value is not None and bool(value) and day.weekday() >= 5:
            raise ValueError("週末交易所不開盤，不能設成照常交易")
        with self._lock:
            if value is None:
                self._overrides.pop(day, None)
            else:
                self._overrides[day] = bool(value)
            snap = {k.isoformat(): v for k, v in sorted(self._overrides.items())}
        try:
            atomic_write_json(self._overrides_path, snap)
            label = "取消指定" if value is None else ("照常交易" if value else "休市")
            _log.log(f"交易日人工指定：{day.isoformat()} {label}")
        except Exception as e:  # noqa: BLE001
            _log.log(f"交易日人工指定存檔失敗（這次執行仍有效）：{e}", "error")

    def overrides(self) -> dict[str, bool]:
        with self._lock:
            return {k.isoformat(): v for k, v in sorted(self._overrides.items())}

    def known_years(self) -> list[int]:
        with self._lock:
            return sorted(self._years)

    def status(self) -> dict:
        """給一鍵檢查／畫面：各年資料來源、抓取時間、休市日數、最後錯誤、人工指定。"""
        with self._lock:
            years = {y: {"source": i["source"], "fetched": i["fetched"], "count": len(i["closed"])}
                     for y, i in sorted(self._years.items())}
            return {"years": years, "last_error": self.last_error, "fetch_enabled": self.fetch_enabled,
                    "last_ok_day": self._last_ok_day.isoformat() if self._last_ok_day else "",
                    "overrides": {k.isoformat(): v for k, v in sorted(self._overrides.items())}}


# ── 時段 ──────────────────────────────────────────────────────────────────

def _time_of(s: Any, market: str, key: str) -> dt.time:
    p = parse_hhmm(s)
    if p is None:
        raise ValueError(f"{MARKET_LABEL.get(market, market)}的{key}時間格式不對：{s!r}（要 HH:MM）")
    return dt.time(p[0], p[1])


def _sessions_of(sessions_cfg: Any) -> dict:
    """接受 settings['sessions'] 或整份 settings。"""
    if isinstance(sessions_cfg, dict) and isinstance(sessions_cfg.get("sessions"), dict) \
            and not any(m in sessions_cfg for m in MARKETS):
        return sessions_cfg["sessions"]
    return sessions_cfg if isinstance(sessions_cfg, dict) else {}


def session_windows(day: dt.date | dt.datetime | str,
                    sessions_cfg: dict) -> dict[str, tuple[dt.datetime, dt.datetime, dt.datetime]]:
    """{market: (準備, 開始, 結束)}（台北時間 naive datetime），market＝'stock'、'fut_day'、'fut_night'。
    三個時段都會回（停用的也回；要不要跑看 sessions_cfg[market]['enabled']）。
    結束時間 ≤ 開始時間 → 結束在隔天（夜盤 05:00）；準備晚於開始 → 視同開始。
    時間格式不對丟 ValueError（請先用 store.validate_settings 檢查）。"""
    d0 = _as_date(day)
    cfg = _sessions_of(sessions_cfg)
    out: dict[str, tuple[dt.datetime, dt.datetime, dt.datetime]] = {}
    for mk in MARKETS:
        raw = cfg.get(mk)
        s = {**DEFAULT_CFG["sessions"][mk], **(raw if isinstance(raw, dict) else {})}
        prep = dt.datetime.combine(d0, _time_of(s.get("prep"), mk, "準備"))
        start = dt.datetime.combine(d0, _time_of(s.get("start"), mk, "開始"))
        end = dt.datetime.combine(d0, _time_of(s.get("end"), mk, "結束"))
        if end <= start:
            end += dt.timedelta(days=1)
        if prep > start:
            prep = start
        out[mk] = (prep, start, end)
    return out


def session_phase(now: dt.datetime, window: tuple[dt.datetime, dt.datetime, dt.datetime]) -> str:
    """'waiting'（準備前）／'prep'（準備～開始）／'active'（開始～結束）／'ended'（結束後）。"""
    prep, start, end = window
    if now < prep:
        return "waiting"
    if now < start:
        return "prep"
    if now < end:
        return "active"
    return "ended"


def night_start_day(now: dt.datetime, sessions_cfg: dict) -> dt.date:
    """now 所屬（或今天稍後要開始）的夜盤是哪一天開始的：凌晨還在昨晚夜盤內 → 昨天；否則今天。"""
    today = now.date()
    yesterday = today - dt.timedelta(days=1)
    _p, _s, y_end = session_windows(yesterday, sessions_cfg)["fut_night"]
    return yesterday if now < y_end else today


def session_id(day: dt.date | dt.datetime | str, market: str) -> str:
    """'2026-10-02_S'（股票）／'_FD'（期貨日盤）／'_FN'（期貨夜盤，用開始那天的日期）。"""
    suf = SESSION_SUFFIX.get(market)
    if suf is None:
        raise ValueError(f"不認得的時段：{market!r}（只有 {'／'.join(MARKETS)}）")
    return f"{_as_date(day).isoformat()}_{suf}"


def parse_session_id(sid: str) -> tuple[dt.date, str] | None:
    """'2026-10-02_FN' → (date(2026,10,2), 'fut_night')；格式不對回 None。"""
    m = re.fullmatch(r"(\d{4}-\d{2}-\d{2})_(S|FD|FN)", str(sid).strip())
    if not m:
        return None
    try:
        return dt.date.fromisoformat(m.group(1)), _SUFFIX_MARKET[m.group(2)]
    except ValueError:
        return None
