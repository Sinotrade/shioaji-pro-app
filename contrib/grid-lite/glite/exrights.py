"""除權息資料（證交所／櫃買中心公開資料）與網格更正公式。研究筆記：docs/research/R9_exrights.md。

- 年度表快取：data/exrights/<twse|tpex>_<YYYY>.json＝{'market','year','fetched':'YYYY-MM-DD','rows':[事件]}。
  已經過完的年份（抓的時候那年已經結束）抓一次就不再抓；今年的表每天第一次用到時重抓。
  下一個交易日的資料前一個交易日收盤後就公布，所以當天早上抓得到當天的。
- 證交所「權」「權息」的現金股利和配股要另外查詳細資料（一檔一天一次），快取在 data/exrights/twse_detail.json；
  櫃買中心的表本身就有。
- 網格更正：p' = (p − 每股現金股利) ÷ (1 + 每千股無償配股 ÷ 1000)（ExEvent.adjust）。
  公告數字查不到、或算出來對不上「減除股利參考價」→ 改用「減除股利參考價 ÷ 除權息前收盤價」等比例推算（exact=False）。
  只有現金增資（減除股利參考價＝前收盤）→ 網格不用改（needs_adjust=False）。
- 減資不在這兩張表裡：參考價變了、表上又沒有這一檔 → 呼叫端照舊暫停，請使用者自己確認。
- 連網一律經過 http 參數（測試傳假的，不連網）；沒給就用 urllib，而且同一個交易所每次間隔幾秒
  （證交所太密會被暫時封 IP）。會等待、會連網：不要在引擎的主迴圈裡直接呼叫。
"""
from __future__ import annotations

import datetime as dt
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Callable

from .store import atomic_write_json, read_json

MARKETS = ("twse", "tpex")
MARKET_LABEL = {"twse": "證交所", "tpex": "櫃買中心"}
EXCHANGE_MARKET = {"TSE": "twse", "OTC": "tpex"}       # ContractInfo.exchange → 查哪一邊
TWSE_URL = "https://www.twse.com.tw/rwd/zh/exRight/TWT49U"
TWSE_DETAIL_URL = "https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail"
TPEX_URL = "https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ"
MIN_GAP_S = {"twse": 3.0, "tpex": 1.0}                 # 同一個交易所兩次查詢至少隔幾秒
TIMEOUT_S = 40
FIRST_YEAR = 2005
DETAIL_FILE = "twse_detail.json"
_UA = "Mozilla/5.0 (SpiderGrid)"

Http = Callable[[str, str, "dict | None"], bytes]      # (method, url, form) → 回應內容（bytes）


class ExRightsError(RuntimeError):
    """抓不到或看不懂除權息資料（訊息給使用者看）。"""


# ── 事件 ──────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ExEvent:
    date: dt.date
    code: str
    name: str
    market: str                    # twse／tpex
    kind: str                      # 息／權／權息
    prev_close: Decimal            # 除權息前收盤價
    ref: Decimal                   # 除權息參考價（含現金增資）
    div_ref: Decimal               # 減除股利參考價（只扣股利；網格要對齊的是這個）
    open_ref: Decimal | None       # 開盤競價基準（證交所）／開始交易基準價（櫃買）
    cash: Decimal                  # 每股現金股利
    stock_per_k: Decimal           # 每千股無償配股（股）
    exact: bool                    # True＝現金股利、配股是交易所公告的數字；False＝按參考價比例推算

    @property
    def key(self) -> str:
        return f"{self.code}:{self.date.isoformat()}"

    @property
    def needs_adjust(self) -> bool:
        """網格要不要改：只有現金增資（減除股利參考價＝前收盤）不用。"""
        return self.div_ref != self.prev_close

    @property
    def stock_ratio(self) -> Decimal:
        return self.stock_per_k / 1000

    def adjust(self, p) -> Decimal:
        """除權息前的價格 → 除權息後（精確值，不對齊升降單位）。"""
        p = Decimal(p)
        if not self.needs_adjust:
            return p
        if self.exact:
            return (p - self.cash) / (1 + self.stock_ratio)
        return p * self.div_ref / self.prev_close

    def value_per_share(self) -> Decimal:
        """每股拿到的股利價值：公告數字＝現金股利（配股另計）；推算＝前收盤 − 減除股利參考價（當成現金）。"""
        if not self.needs_adjust:
            return Decimal(0)
        if self.exact:
            return self.cash
        return self.prev_close - self.div_ref

    def label(self) -> str:
        return {"息": "除息", "權": "除權", "權息": "除權息"}.get(self.kind, "除權息")

    def describe(self) -> str:
        """例：「除息（現金股利 3.5 元）」「除權息（現金股利 1.5 元、每千股配 30 股）」。"""
        if not self.needs_adjust:
            return f"{self.label()}（只有現金增資，網格不用改）"
        if not self.exact:
            return f"{self.label()}（沒有交易所公告的股利數字，按參考價 {_fmt(self.prev_close)}→{_fmt(self.div_ref)} 比例推算）"
        parts = []
        if self.cash > 0:
            parts.append(f"現金股利 {_fmt(self.cash)} 元")
        if self.stock_per_k > 0:
            parts.append(f"每千股配 {_fmt(self.stock_per_k)} 股")
        return f"{self.label()}（{'、'.join(parts) or '沒有股利'}）"

    def to_dict(self) -> dict:
        return {"date": self.date.isoformat(), "code": self.code, "name": self.name, "market": self.market,
                "kind": self.kind, "prev_close": str(self.prev_close), "ref": str(self.ref),
                "div_ref": str(self.div_ref), "open_ref": None if self.open_ref is None else str(self.open_ref),
                "cash": str(self.cash), "stock_per_k": str(self.stock_per_k), "exact": self.exact}

    @classmethod
    def from_dict(cls, d: dict) -> "ExEvent":
        return cls(date=dt.date.fromisoformat(str(d["date"])[:10]), code=str(d["code"]), name=str(d.get("name", "")),
                   market=str(d.get("market", "")), kind=str(d.get("kind", "")),
                   prev_close=Decimal(str(d["prev_close"])), ref=Decimal(str(d["ref"])),
                   div_ref=Decimal(str(d["div_ref"])),
                   open_ref=None if d.get("open_ref") in (None, "") else Decimal(str(d["open_ref"])),
                   cash=Decimal(str(d.get("cash", "0"))), stock_per_k=Decimal(str(d.get("stock_per_k", "0"))),
                   exact=bool(d.get("exact", False)))

    def with_detail(self, cash: Decimal, stock_per_k: Decimal) -> "ExEvent":
        return ExEvent(self.date, self.code, self.name, self.market, self.kind, self.prev_close, self.ref,
                       self.div_ref, self.open_ref, cash, stock_per_k, True)

    def as_estimate(self) -> "ExEvent":
        return ExEvent(self.date, self.code, self.name, self.market, self.kind, self.prev_close, self.ref,
                       self.div_ref, self.open_ref, Decimal(0), Decimal(0), False)


def _fmt(x: Decimal) -> str:
    s = format(Decimal(x).normalize(), "f")
    return s


def consistent(ev: ExEvent) -> bool:
    """公告的現金股利／配股算前收盤，要等於減除股利參考價（交易所捨去到小數兩位；容許一點誤差）。"""
    if not ev.exact or not ev.needs_adjust:
        return True
    calc = ev.adjust(ev.prev_close)
    tol = max(Decimal("0.02"), ev.div_ref * Decimal("0.0002"))
    return abs(calc - ev.div_ref) <= tol


# ── 解析 ──────────────────────────────────────────────────────────────────

_NUM_RE = re.compile(r"[-+]?\d+(?:\.\d+)?")


def _num(s) -> Decimal | None:
    if s is None:
        return None
    m = _NUM_RE.search(str(s).replace(",", ""))
    if not m:
        return None
    try:
        return Decimal(m.group(0))
    except InvalidOperation:
        return None


def _roc_date(s) -> dt.date | None:
    """'113年07月01日'／'113/07/01' → 2024-07-01。"""
    m = re.match(r"\s*(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})", str(s or ""))
    if not m:
        return None
    try:
        return dt.date(int(m.group(1)) + 1911, int(m.group(2)), int(m.group(3)))
    except ValueError:
        return None


def _col(fields: list, name: str, default: int) -> int:
    for i, f in enumerate(fields or []):
        if str(f).strip() == name:
            return i
    return default


def _cell(row: list, i: int) -> str:
    return str(row[i]).strip() if 0 <= i < len(row) and row[i] is not None else ""


def parse_twse(payload: dict) -> list[ExEvent]:
    """證交所 TWT49U。「息」的「權值+息值」就是每股現金股利；「權／權息」要再查詳細資料（exact=False 先放著）。"""
    stat = str(payload.get("stat", ""))
    if stat.upper() != "OK":
        if "沒有符合" in stat:
            return []
        raise ExRightsError(f"證交所除權息資料：{stat or '格式不對'}")
    fields = payload.get("fields") or []
    c_date, c_code, c_name = _col(fields, "資料日期", 0), _col(fields, "股票代號", 1), _col(fields, "股票名稱", 2)
    c_prev, c_ref = _col(fields, "除權息前收盤價", 3), _col(fields, "除權息參考價", 4)
    c_val, c_kind = _col(fields, "權值+息值", 5), _col(fields, "權/息", 6)
    c_open, c_div = _col(fields, "開盤競價基準", 9), _col(fields, "減除股利參考價", 10)
    out: list[ExEvent] = []
    for row in payload.get("data") or []:
        d = _roc_date(_cell(row, c_date))
        code = _cell(row, c_code)
        prev, ref = _num(_cell(row, c_prev)), _num(_cell(row, c_ref))
        if d is None or not code or prev is None or ref is None or prev <= 0:
            continue
        div = _num(_cell(row, c_div)) or ref
        kind = _cell(row, c_kind) or "權息"
        val = _num(_cell(row, c_val)) or Decimal(0)
        if kind == "息":
            cash, stock, exact = val, Decimal(0), True
        elif div == prev:
            cash, stock, exact = Decimal(0), Decimal(0), True       # 只有現金增資：沒有股利
        else:
            cash, stock, exact = Decimal(0), Decimal(0), False      # 要查詳細資料
        out.append(ExEvent(d, code, _cell(row, c_name), "twse", kind, prev, ref, div, _num(_cell(row, c_open)),
                           cash, stock, exact))
    return out


def parse_twse_detail(payload: dict) -> tuple[Decimal, Decimal]:
    """證交所 TWT49UDetail → (每股現金股利, 每千股無償配股)。"""
    if str(payload.get("stat", "")).lower() != "ok" or not payload.get("data"):
        raise ExRightsError(f"證交所除權息詳細資料：{payload.get('stat') or '沒有資料'}")
    fields = [str(f) for f in payload.get("fields") or []]
    row = payload["data"][0]
    i_cash = next((i for i, f in enumerate(fields) if "現金股利" in f), 2)
    i_stock = next((i for i, f in enumerate(fields) if "每千股無償配股" in f), 4)
    cash, stock = _num(_cell(row, i_cash)), _num(_cell(row, i_stock))
    if cash is None or stock is None:
        raise ExRightsError("證交所除權息詳細資料看不懂")
    return cash, stock


_TPEX_KIND = {"除息": "息", "除權": "權", "除權息": "權息"}


def parse_tpex(payload: dict) -> list[ExEvent]:
    """櫃買中心 exDailyQ：表上就有現金股利與每仟股無償配股。"""
    tables = payload.get("tables")
    if not isinstance(tables, list):
        raise ExRightsError(f"櫃買中心除權息資料：{payload.get('stat') or '格式不對'}")
    if not tables:
        return []
    t = tables[0] or {}
    fields = t.get("fields") or []
    c_date, c_code, c_name = _col(fields, "除權息日期", 0), _col(fields, "代號", 1), _col(fields, "名稱", 2)
    c_prev, c_ref = _col(fields, "除權息前收盤價", 3), _col(fields, "除權息參考價", 4)
    c_kind, c_open, c_div = _col(fields, "權/息", 8), _col(fields, "開始交易基準價", 11), _col(fields, "減除股利參考價", 12)
    c_cash, c_stock = _col(fields, "現金股利", 13), _col(fields, "每仟股無償配股", 14)
    out: list[ExEvent] = []
    for row in t.get("data") or []:
        d = _roc_date(_cell(row, c_date))
        code = _cell(row, c_code)
        prev, ref = _num(_cell(row, c_prev)), _num(_cell(row, c_ref))
        if d is None or not code or prev is None or ref is None or prev <= 0:
            continue
        div = _num(_cell(row, c_div)) or ref
        kind = _TPEX_KIND.get(_cell(row, c_kind), _cell(row, c_kind).lstrip("除") or "權息")
        cash, stock = _num(_cell(row, c_cash)), _num(_cell(row, c_stock))
        exact = cash is not None and stock is not None
        out.append(ExEvent(d, code, _cell(row, c_name), "tpex", kind, prev, ref, div, _num(_cell(row, c_open)),
                           cash or Decimal(0), stock or Decimal(0), exact))
    return out


# ── 連網 ──────────────────────────────────────────────────────────────────

_rate_lock = threading.Lock()
_last_call: dict[str, float] = {}
_file_lock = threading.Lock()


def _urllib_http(method: str, url: str, form: dict | None = None) -> bytes:
    body = urllib.parse.urlencode(form).encode("ascii") if form else None
    req = urllib.request.Request(url, data=body, method=method, headers={"User-Agent": _UA})
    with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:   # noqa: S310（固定的交易所網址）
        return r.read()


def _call(http: Http | None, market: str, method: str, url: str, form: dict | None = None) -> dict:
    try:
        if http is None:
            with _rate_lock:
                gap = MIN_GAP_S.get(market, 1.0) - (time.monotonic() - _last_call.get(market, -1e9))
                if gap > 0:
                    time.sleep(gap)
                try:
                    body = _urllib_http(method, url, form)
                finally:
                    _last_call[market] = time.monotonic()
        else:
            body = http(method, url, form)
        return json.loads(body.decode("utf-8") if isinstance(body, (bytes, bytearray)) else body)
    except ExRightsError:
        raise
    except Exception as e:  # noqa: BLE001（網路、逾時、不是 JSON）
        raise ExRightsError(f"連不上{MARKET_LABEL.get(market, market)}（{type(e).__name__}）") from e


def _fetch_year(market: str, year: int, http: Http | None) -> list[ExEvent]:
    if market == "twse":
        url = f"{TWSE_URL}?startDate={year:04d}0101&endDate={year:04d}1231&response=json"
        return parse_twse(_call(http, "twse", "GET", url))
    form = {"startDate": f"{year:04d}/01/01", "endDate": f"{year:04d}/12/31", "response": "json"}
    return parse_tpex(_call(http, "tpex", "POST", TPEX_URL, form))


# ── 快取 ──────────────────────────────────────────────────────────────────

def _dir(data: str | os.PathLike) -> Path:
    return Path(data) / "exrights"


def year_path(data: str | os.PathLike, market: str, year: int) -> Path:
    if market not in MARKETS:
        raise ValueError(f"market 只能是 {MARKETS}")
    return _dir(data) / f"{market}_{year:04d}.json"


def need_fetch(data: str | os.PathLike, market: str, year: int, today: dt.date) -> bool:
    """這一年的表要不要（重）抓：沒有檔；今年的不是今天抓的；過去的年份是在那年結束前抓的。"""
    raw = read_json(year_path(data, market, year), None)
    if not isinstance(raw, dict) or not isinstance(raw.get("rows"), list):
        return True
    fetched = str(raw.get("fetched", ""))[:10]
    if year >= today.year:
        return fetched != today.isoformat()
    return not fetched or fetched < f"{year + 1:04d}-01-01"


def load_year(data: str | os.PathLike, market: str, year: int, *, today: dt.date,
              http: Http | None = None) -> tuple[list[ExEvent], str]:
    """一年的除權息事件（全市場）。要抓就抓、抓不到用舊快取。回 (events, 警告；空字串＝沒問題)。"""
    evs, warn, _state = _load_year(data, market, year, today=today, http=http)
    return evs, warn


def _load_year(data: str | os.PathLike, market: str, year: int, *, today: dt.date,
               http: Http | None = None) -> tuple[list[ExEvent], str, str]:
    """load_year＋狀態：'ok'（快取夠新或剛抓好）、'stale'（抓不到，用之前存的舊表）、'missing'（抓不到也沒存過）。"""
    p = year_path(data, market, year)
    raw = read_json(p, None)
    cached = None
    if isinstance(raw, dict) and isinstance(raw.get("rows"), list):
        try:
            cached = [ExEvent.from_dict(r) for r in raw["rows"]]
        except (KeyError, ValueError, TypeError, InvalidOperation):
            cached = None
    if cached is not None and not need_fetch(data, market, year, today):
        return cached, "", "ok"
    try:
        evs = _fetch_year(market, year, http)
    except ExRightsError as e:
        if cached is not None:
            return cached, f"{year} 年{MARKET_LABEL[market]}除權息資料更新失敗（{e}），先用之前存的", "stale"
        return [], f"查不到 {year} 年{MARKET_LABEL[market]}除權息資料（{e}）", "missing"
    with _file_lock:
        atomic_write_json(p, {"market": market, "year": year, "fetched": today.isoformat(),
                              "rows": [ev.to_dict() for ev in evs]}, indent=None)
    return evs, "", "ok"


def _with_detail(data: str | os.PathLike, ev: ExEvent, http: Http | None) -> tuple[ExEvent, str]:
    """證交所「權／權息」查詳細資料補現金股利與配股；查不到或對不上 → 比例推算＋警告。"""
    if ev.exact or not ev.needs_adjust:
        return ev, ""
    p = _dir(data) / DETAIL_FILE
    with _file_lock:
        cache = read_json(p, {}) or {}
    hit = cache.get(ev.key) if isinstance(cache, dict) else None
    try:
        if isinstance(hit, dict):
            cash, stock = Decimal(str(hit["cash"])), Decimal(str(hit["stock_per_k"]))
        else:
            url = f"{TWSE_DETAIL_URL}?STK_NO={urllib.parse.quote(ev.code)}&T1={ev.date:%Y%m%d}&response=json"
            cash, stock = parse_twse_detail(_call(http, "twse", "GET", url))
            with _file_lock:
                cache = read_json(p, {}) or {}
                if not isinstance(cache, dict):
                    cache = {}
                cache[ev.key] = {"cash": str(cash), "stock_per_k": str(stock)}
                atomic_write_json(p, cache)
    except (ExRightsError, KeyError, ValueError, TypeError, InvalidOperation) as e:
        return ev.as_estimate(), f"{ev.code} {ev.date:%Y/%m/%d} {ev.label()}的股利明細查不到（{e}），按參考價比例推算"
    return ev.with_detail(cash, stock), ""


@dataclass
class Lookup:
    """lookup() 的結果。missing／stale＝哪些年度表（例：'證交所 2026 年'）完全查不到／只能用之前存的舊表。
    complete＝每張該查的表都是夠新的（沒有 missing、stale，也沒有取消）：這時「沒找到事件」才能當成「沒有除權息」。"""
    events: list = field(default_factory=list)
    warnings: list = field(default_factory=list)
    missing: list = field(default_factory=list)
    stale: list = field(default_factory=list)
    cancelled: bool = False

    @property
    def complete(self) -> bool:
        return not (self.missing or self.stale or self.cancelled)


def events_for(data: str | os.PathLike, code: str, start: dt.date, end: dt.date, *, today: dt.date,
               http: Http | None = None, market: str | None = None,
               progress: Callable[[int, int, str], object] | None = None) -> tuple[list[ExEvent], list[str]]:
    """這一檔在 start～end（含）之間的除權息事件（按日期排），和警告（給使用者看的中文）。
    要分辨「查不到」和「沒有除權息」請用 lookup()（有 missing／stale／complete）。"""
    r = lookup(data, code, start, end, today=today, http=http, market=market, progress=progress)
    return r.events, r.warnings


def lookup(data: str | os.PathLike, code: str, start: dt.date, end: dt.date, *, today: dt.date,
           http: Http | None = None, market: str | None = None,
           progress: Callable[[int, int, str], object] | None = None) -> Lookup:
    """這一檔在 start～end（含）之間的除權息事件（按日期排）、警告（給使用者看的中文），和每張年度表的狀態。
    market：'twse'／'tpex'（ContractInfo.exchange 的 TSE／OTC 用 EXCHANGE_MARKET 換）；None＝兩邊都查。
    progress(done, total, 說明)：每查一個年度表之前呼叫；回 False＝取消（回傳已經查到的＋警告「已取消」）。
    會連網、會等（證交所每次間隔 3 秒，第一次查一年約 5～10 秒）：只在背景執行緒呼叫。"""
    code = (code or "").strip().upper()
    res = Lookup()
    warns = res.warnings
    if not code or end < start:
        return res
    markets = (market,) if market in MARKETS else MARKETS
    last_year = min(end.year, today.year)
    years = list(range(max(start.year, FIRST_YEAR), last_year + 1))
    jobs = [(mk, y) for mk in markets for y in years]
    found: list[ExEvent] = []
    for i, (mk, y) in enumerate(jobs):
        if progress is not None:
            try:
                go = progress(i, len(jobs), f"{MARKET_LABEL[mk]} {y} 年除權息資料")
            except Exception:  # noqa: BLE001（畫面的進度回呼出錯不影響查詢）
                go = None
            if go is False:
                warns.append("除權息資料查詢已取消")
                res.cancelled = True
                break
        evs, w, state = _load_year(data, mk, y, today=today, http=http)
        if w:
            warns.append(w)
        if state == "missing":
            res.missing.append(f"{MARKET_LABEL[mk]} {y} 年")
        elif state == "stale":
            res.stale.append(f"{MARKET_LABEL[mk]} {y} 年")
        found.extend(ev for ev in evs if ev.code.upper() == code and start <= ev.date <= end)
    out: list[ExEvent] = []
    seen: set[str] = set()
    for ev in sorted(found, key=lambda e: e.date):
        if ev.key in seen:
            continue
        seen.add(ev.key)
        if ev.market == "twse":
            ev, w = _with_detail(data, ev, http)
            if w:
                warns.append(w)
        if not consistent(ev):
            warns.append(f"{ev.code} {ev.date:%Y/%m/%d} 公告的股利算出來跟減除股利參考價 {_fmt(ev.div_ref)} 對不上，"
                         "按參考價比例推算")
            ev = ev.as_estimate()
        out.append(ev)
    res.events = out
    return res


# ── 網格更正 ──────────────────────────────────────────────────────────────

PRICE_FIELDS = ("upper", "lower", "fill_price", "stop_price")
FIELD_LABEL = {"upper": "上界", "lower": "下界", "fill_price": "補部位價", "stop_price": "停損價"}


def price_fields(spec) -> tuple[str, ...]:
    """這個網格要跟著除權息改的價格欄位：上下界一定改；補部位價只在 fill_when＝price、停損價只在 stop_on 時改
    （沒開的功能不改，更正說明也不會出現它）。"""
    out = ["upper", "lower"]
    if getattr(spec, "fill_when", "") == "price":
        out.append("fill_price")
    if getattr(spec, "stop_on", False) is True:
        out.append("stop_price")
    return tuple(out)


def _copy_spec(spec, values: dict):
    """spec 的複本、換掉 values 裡的欄位（不改傳進來的）：dataclass 用 replace，其他用 to_dict／from_dict。"""
    import copy
    import dataclasses
    if dataclasses.is_dataclass(spec) and not isinstance(spec, type):
        return dataclasses.replace(spec, **values)
    if hasattr(spec, "to_dict") and hasattr(type(spec), "from_dict"):
        new = type(spec).from_dict(spec.to_dict())
    else:
        new = copy.deepcopy(spec)
    for k, v in values.items():
        setattr(new, k, v)
    return new


def correct_spec(spec, events: list[ExEvent], rule, *, fields=None, validate=None):
    """依除權息事件（按日期依序）更正網格價格（fields；None＝price_fields(spec)：上下界、補部位價、停損價）。
    先全部算完再對齊升降單位（rule.round_nearest），不會累積誤差。validate(new_spec) → 錯誤訊息清單（None＝不檢查；
    簡易蛛網傳 spec 的驗證，含格價對齊後相鄰不能相同）。
    回 (new_spec, changes, err)：changes＝{欄位: (原價, 新價)}（只列有變的）；err 非空＝不能自動更正
    （new_spec 為 None）。不改傳進來的 spec。"""
    evs = sorted([e for e in events if e.needs_adjust], key=lambda e: e.date)
    if not evs:
        return spec, {}, ""

    def adj(p) -> Decimal:
        x = Decimal(p)
        for e in evs:
            x = e.adjust(x)
        return x

    changes: dict[str, tuple[Decimal, Decimal]] = {}
    values: dict[str, Decimal] = {}
    for f in (tuple(fields) if fields is not None else price_fields(spec)):
        old = getattr(spec, f, None)
        if old is None or old == "":
            continue
        raw = adj(old)
        if raw <= 0:        # 先看沒對齊的值：對齊升降單位後最小是一個跳動單位，就看不出來了
            return None, {}, f"更正後{FIELD_LABEL.get(f, f)}變成 {_fmt(raw)}：請自己調整網格"
        v = rule.round_nearest(raw)
        if v != Decimal(old):
            changes[f] = (Decimal(old), v)
            values[f] = v
    new = _copy_spec(spec, values)
    if validate is not None:
        errs = [str(x) for x in (validate(new) or [])]
        if errs:
            return None, changes, "更正後的網格不合規則（" + "；".join(errs) + "）：請自己調整網格"
    return new, changes, ""


def changes_text(changes: dict) -> str:
    """{'upper': (1100, 1095), ...} → '上限 1100→1095、下限 900→895'。"""
    return "、".join(f"{FIELD_LABEL.get(k, k)} {_fmt(a)}→{_fmt(b)}" for k, (a, b) in changes.items())
