"""交易時段（DESIGN §11、§5.2）：股票、期貨日盤／夜盤、試撮、不能刪改單的兩分鐘、收盤集合競價、到期月份 13:30。

純函式：不碰網路、檔案、執行緒、券商。時間一律是台北時間 naive datetime。
假日表不在這裡：is_trading_day 由呼叫端傳入——可以是函式 f(date) -> bool|None，也可以是一組交易日（set／list）。
回 None（行事曆讀不到）一律當成不開盤，不送單。

API 一覽（引擎、主機照這個用）：
- has_night(root) -> bool：這個期貨商品有沒有夜盤。指數期只有 NIGHT_ROOTS（TXF、MXF、TMF、EXF、FXF）；
  個股期、ETF 期只有 NIGHT_STOCK_FUT（CDF、QFF、CCF、NYF、SRF、RZF）；其他一律當沒有。
- norm_root(root_or_code) -> str：商品根（大寫前三碼）。
- windows_on(day, kind, root, is_trading_day, last_trading_date=None, day_only=False) -> list[Window]：
  某一天「開始」的時段（股票一個；期貨日盤、夜盤）。到期月份最後交易日的日盤 13:30 收、當晚沒有夜盤。
- phase(now, kind, root, is_trading_day, last_trading_date=None, day_only=False) -> Phase：現在是哪個時段、
  是不是連續交易、能送哪些單、能不能刪單、離收盤幾秒、下一個時段的連續交易幾點開始。
- trade_date_of(now, kind, root, is_trading_day, last_trading_date=None, day_only=False) -> date|None：
  這個時間點的成交算哪一個交易日（夜盤算下一個交易日；收盤後晚到的成交算剛收的那一盤）。
- next_trading_day(d, is_trading_day) -> date|None：d 之後的下一個交易日。
- shift_trading_days(d, n, is_trading_day) -> date|None：從 d 往前（n<0）或往後（n>0）數 n 個交易日。
- session_text(ph) -> str：畫面用的一句話，例「期貨日盤 交易中 08:45～13:45」。
- 常數：NIGHT_ROOTS、NIGHT_STOCK_FUT、SETTLE_CANCEL_AT（13:25 結算日刪單）、EXPIRE_CLOSE（13:30）、
  NIGHT_CONTRACT_AT（14:45 夜盤合約資料更新）、MARKET_LABEL、各時段時間。
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from typing import Any

KIND_STOCK = "stock"
KIND_FUTURE = "future"

# 有夜盤的商品（DESIGN §11；不確定的一律不做夜盤）
NIGHT_ROOTS = frozenset({"TXF", "MXF", "TMF", "EXF", "FXF"})
NIGHT_STOCK_FUT = frozenset({"CDF", "QFF", "CCF", "NYF", "SRF", "RZF"})

MARKET_STOCK = "stock"
MARKET_DAY = "fut_day"
MARKET_NIGHT = "fut_night"
MARKET_LABEL = {MARKET_STOCK: "股票", MARKET_DAY: "期貨日盤", MARKET_NIGHT: "期貨夜盤"}
SID_SUFFIX = {MARKET_STOCK: "S", MARKET_DAY: "FD", MARKET_NIGHT: "FN"}   # 同 calendar_tw.session_id

ST_CLOSED = "closed"
ST_TRIAL = "trial"            # 試撮（股票開盤前 08:30～09:00 也算）：不送任何單
ST_CONTINUOUS = "continuous"
ST_AUCTION = "auction"        # 股票收盤集合競價 13:25～13:30：只送限價 ROD
STATE_LABEL = {ST_CLOSED: "休息中", ST_TRIAL: "試撮中", ST_CONTINUOUS: "交易中", ST_AUCTION: "收盤集合競價"}

_T = dt.time
STOCK_OPEN, STOCK_CONT, STOCK_AUCTION, STOCK_CLOSE = _T(8, 30), _T(9, 0), _T(13, 25), _T(13, 30)
FUT_DAY_OPEN, FUT_DAY_CONT, FUT_DAY_CLOSE = _T(8, 30), _T(8, 45), _T(13, 45)
EXPIRE_CLOSE = _T(13, 30)            # 到期月份最後交易日收盤
SETTLE_CANCEL_AT = _T(13, 25)        # 結算日刪近月網格單的時間（§8.1、§8.3）
FUT_DAY_NO_CANCEL = (_T(8, 43), _T(8, 45))
FUT_NIGHT_OPEN, FUT_NIGHT_CONT, FUT_NIGHT_CLOSE = _T(14, 50), _T(15, 0), _T(5, 0)
FUT_NIGHT_NO_CANCEL = (_T(14, 58), _T(15, 0))
SFUT_NIGHT_OPEN, SFUT_NIGHT_CONT = _T(17, 15), _T(17, 25)     # 有夜盤的個股期、ETF 期
SFUT_NIGHT_NO_CANCEL = (_T(17, 23), _T(17, 25))
NIGHT_CONTRACT_AT = _T(14, 45)       # 期交所 14:45 更新夜盤參考價與漲跌停：夜盤準備不能更早
PREP_LEAD = dt.timedelta(minutes=1)  # 時段準備：連續交易開始前 1 分鐘起
FUT_OPEN_IOC_WAIT = dt.timedelta(seconds=5)   # 期貨開盤後這幾秒 IOC、市價、範圍市價先不送（交易所還在撮合開盤價）
LOOK_AHEAD_DAYS = 15                 # 找下一個時段最多往後看幾天（長假）


def norm_root(root_or_code: Any) -> str:
    """商品根：大寫、取前三碼（TXFL6 → TXF；TMFR1 → TMF）。"""
    return str(root_or_code or "").strip().upper()[:3]


def has_night(root: Any) -> bool:
    """有沒有夜盤：NIGHT_ROOTS 或 NIGHT_STOCK_FUT 才有；其他商品（含不認得的）一律沒有。"""
    r = norm_root(root)
    return r in NIGHT_ROOTS or r in NIGHT_STOCK_FUT


def _trading(is_trading_day: Any, d: dt.date) -> bool | None:
    """呼叫端給的行事曆：True／False；讀不到（None、例外）回 None。"""
    if is_trading_day is None:
        return None
    try:
        r = is_trading_day(d) if callable(is_trading_day) else (d in is_trading_day)
    except Exception:  # noqa: BLE001 — 行事曆壞掉一律當讀不到（不送單）
        return None
    if r is None:
        return None
    return bool(r)


def next_trading_day(d: dt.date, is_trading_day: Any, limit: int = 30) -> dt.date | None:
    """d 之後（不含 d）的第一個交易日；中間有讀不到的日子或 limit 天內都沒有 → None。"""
    for i in range(1, limit + 1):
        x = d + dt.timedelta(days=i)
        r = _trading(is_trading_day, x)
        if r is None:
            return None
        if r:
            return x
    return None


def shift_trading_days(d: dt.date, n: int, is_trading_day: Any, limit: int = 60) -> dt.date | None:
    """從 d 數 n 個交易日：n=0 回 d 本身；n<0 往前、n>0 往後（不含 d）。中間讀不到行事曆 → None。"""
    n = int(n)
    if n == 0:
        return d
    step = 1 if n > 0 else -1
    left = abs(n)
    x = d
    for _ in range(limit):
        x = x + dt.timedelta(days=step)
        r = _trading(is_trading_day, x)
        if r is None:
            return None
        if r:
            left -= 1
            if left == 0:
                return x
    return None


@dataclass(frozen=True)
class Window:
    """一個交易時段。open＝開始收單（試撮開始）、cont＝連續交易開始、end＝收盤。"""
    market: str                     # stock／fut_day／fut_night
    day: dt.date                    # 開始那一天（日曆日）
    trade_date: dt.date | None      # 這個時段的成交算哪一個交易日（夜盤＝下一個交易日；讀不到行事曆＝None）
    open: dt.datetime
    cont: dt.datetime
    end: dt.datetime
    auction: dt.datetime | None     # 股票收盤集合競價開始（13:25）；期貨 None
    no_cancel: tuple[dt.datetime, dt.datetime] | None   # 不能刪改單的兩分鐘
    prep: dt.datetime               # 時段準備開始（連續交易前 1 分鐘；夜盤不早於 14:45）
    sid: str                        # YYYY-MM-DD_S／_FD／_FN（夜盤用開始那天的日期，同 calendar_tw）

    @property
    def night(self) -> bool:
        return self.market == MARKET_NIGHT


def _at(d: dt.date, t: dt.time) -> dt.datetime:
    return dt.datetime.combine(d, t)


def windows_on(day: dt.date, kind: str, root: Any, is_trading_day: Any,
               last_trading_date: dt.date | None = None, day_only: bool = False) -> list[Window]:
    """day 這一天開始的時段（day 不是交易日或行事曆讀不到 → 空）。
    期貨：last_trading_date（持有月份的最後交易日）之後沒有任何時段；最後交易日日盤 13:30 收、當晚沒有夜盤。
    day_only 或沒有夜盤的商品只有日盤。"""
    if isinstance(day, dt.datetime):
        day = day.date()
    if not _trading(is_trading_day, day):
        return []
    sid = day.isoformat()
    if kind == KIND_STOCK:
        return [Window(MARKET_STOCK, day, day, _at(day, STOCK_OPEN), _at(day, STOCK_CONT), _at(day, STOCK_CLOSE),
                       _at(day, STOCK_AUCTION), None, _at(day, STOCK_CONT) - PREP_LEAD, f"{sid}_S")]
    r = norm_root(root)
    out: list[Window] = []
    ltd = last_trading_date
    if ltd is None or day <= ltd:
        end = EXPIRE_CLOSE if ltd == day else FUT_DAY_CLOSE
        cont = _at(day, FUT_DAY_CONT)
        out.append(Window(MARKET_DAY, day, day, _at(day, FUT_DAY_OPEN), cont, _at(day, end), None,
                          (_at(day, FUT_DAY_NO_CANCEL[0]), _at(day, FUT_DAY_NO_CANCEL[1])),
                          cont - PREP_LEAD, f"{sid}_FD"))
    if not day_only and has_night(r) and (ltd is None or day < ltd):
        if r in NIGHT_STOCK_FUT:
            o, c, nc = SFUT_NIGHT_OPEN, SFUT_NIGHT_CONT, SFUT_NIGHT_NO_CANCEL
        else:
            o, c, nc = FUT_NIGHT_OPEN, FUT_NIGHT_CONT, FUT_NIGHT_NO_CANCEL
        cont = _at(day, c)
        prep = max(cont - PREP_LEAD, _at(day, NIGHT_CONTRACT_AT))
        out.append(Window(MARKET_NIGHT, day, next_trading_day(day, is_trading_day), _at(day, o), cont,
                          _at(day + dt.timedelta(days=1), FUT_NIGHT_CLOSE), None,
                          (_at(day, nc[0]), _at(day, nc[1])), prep, f"{sid}_FN"))
    return out


def _windows_near(now: dt.datetime, kind: str, root: Any, is_trading_day: Any,
                  last_trading_date: dt.date | None, day_only: bool) -> list[Window]:
    ws: list[Window] = []
    d0 = now.date()
    for i in range(-1, LOOK_AHEAD_DAYS + 1):
        ws.extend(windows_on(d0 + dt.timedelta(days=i), kind, root, is_trading_day, last_trading_date, day_only))
    ws.sort(key=lambda w: w.open)
    return ws


@dataclass(frozen=True)
class Phase:
    """phase() 的結果。can_* 是「這個時段交易所收不收」；試撮與休息中一律不送單。"""
    state: str                          # closed／trial／continuous／auction
    market: str = ""                    # 目前時段（closed 時是下一個時段的）
    sid: str = ""                       # 目前時段的編號；closed＝""
    trade_date: dt.date | None = None   # 目前時段算哪一個交易日
    night: bool = False
    continuous: bool = False
    trial: bool = False
    can_limit: bool = False             # 限價 ROD
    can_ioc: bool = False               # 限價 IOC
    can_market: bool = False            # 市價 IOC
    can_mkp: bool = False               # 範圍市價 IOC（只有期貨）
    can_cancel: bool = False
    secs_to_close: float | None = None  # 離目前時段收盤幾秒；closed＝None
    start: dt.datetime | None = None    # 目前時段的連續交易開始
    end: dt.datetime | None = None      # 目前時段收盤
    next_start: dt.datetime | None = None   # 下一個連續交易開始（試撮中＝這一盤的；交易中＝下一盤的）
    next_sid: str = ""
    expiring: bool = False              # 今天是這個合約的最後交易日（13:30 收、當晚沒有夜盤）
    calendar_ok: bool = True            # 今天的行事曆讀得到
    kind: str = ""
    window: Window | None = None
    next_window: Window | None = None
    opening: bool = False               # 期貨剛開盤幾秒（交易所還在撮合開盤價）：只收限價 ROD


def phase(now: dt.datetime, kind: str, root: Any, is_trading_day: Any,
          last_trading_date: dt.date | None = None, day_only: bool = False) -> Phase:
    """現在的時段狀態（DESIGN §5.2、§11）。
    - 試撮（期貨 08:30～08:45、14:50～15:00、個股期夜盤 17:15～17:25；股票 08:30～09:00）：不送任何單，
      能刪單但 08:43～08:45、14:58～15:00、17:23～17:25 不能刪改。
    - 股票 09:00～13:25 連續交易（市價只在這段）；13:25～13:30 收盤集合競價只收限價 ROD。
    - 期貨連續交易：限價 ROD／IOC、市價 IOC、範圍市價 IOC 都收。"""
    ws = _windows_near(now, kind, root, is_trading_day, last_trading_date, day_only)
    cur = next((w for w in ws if w.open <= now < w.end), None)
    nxt = next((w for w in ws if w.open > now), None)
    cal_ok = _trading(is_trading_day, now.date()) is not None
    expiring = bool(kind == KIND_FUTURE and last_trading_date is not None and now.date() == last_trading_date)
    if cur is None:
        return Phase(ST_CLOSED, market=nxt.market if nxt else "", next_start=nxt.cont if nxt else None,
                     next_sid=nxt.sid if nxt else "", expiring=expiring, calendar_ok=cal_ok, kind=kind,
                     next_window=nxt)
    base = dict(market=cur.market, sid=cur.sid, trade_date=cur.trade_date, night=cur.night,
                secs_to_close=(cur.end - now).total_seconds(), start=cur.cont, end=cur.end,
                expiring=expiring, calendar_ok=cal_ok, kind=kind, window=cur)
    if now < cur.cont:
        nc = cur.no_cancel
        can_cancel = not (nc is not None and nc[0] <= now < nc[1])
        return Phase(ST_TRIAL, trial=True, can_cancel=can_cancel, next_start=cur.cont, next_sid=cur.sid,
                     next_window=cur, **base)
    nb = dict(next_start=nxt.cont if nxt else None, next_sid=nxt.sid if nxt else "", next_window=nxt)
    if cur.auction is not None and now >= cur.auction:
        return Phase(ST_AUCTION, can_limit=True, can_cancel=True, **nb, **base)
    # 期貨開盤那一刻交易所還在撮合開盤價：IOC、市價、範圍市價會被退「集合競價時段不可輸入 FOK／一定範圍市價委託」，晚幾秒再送
    opening = kind == KIND_FUTURE and now < cur.cont + FUT_OPEN_IOC_WAIT
    return Phase(ST_CONTINUOUS, continuous=True, can_limit=True, can_ioc=not opening, can_market=not opening,
                 can_mkp=(kind == KIND_FUTURE) and not opening, can_cancel=True, opening=opening, **nb, **base)


def trade_date_of(now: dt.datetime, kind: str, root: Any, is_trading_day: Any,
                  last_trading_date: dt.date | None = None, day_only: bool = False) -> dt.date | None:
    """這個時間點的成交算哪一個交易日：在時段內＝那個時段的交易日（夜盤＝下一個交易日）；
    不在時段內（收盤後晚到的回報）＝最近一個已經開始的時段的交易日；都找不到 → None。"""
    ws = _windows_near(now, kind, root, is_trading_day, last_trading_date, day_only)
    started = [w for w in ws if w.open <= now]
    return started[-1].trade_date if started else None


def _hm(t: dt.datetime | None) -> str:
    return t.strftime("%H:%M") if t else ""


def session_text(ph: Phase) -> str:
    """畫面用的一句話：「期貨日盤 交易中 08:45～13:45」「股票 試撮中（09:00 開始）」「期貨 休息中（下一盤 M/D HH:MM）」。"""
    if ph.state == ST_CLOSED:
        who = "股票" if ph.kind == KIND_STOCK else ("期貨" if ph.kind == KIND_FUTURE else "")
        if not ph.calendar_ok:
            return f"{who} 行事曆讀不到，先不送單".strip()
        if ph.next_start is None:
            return f"{who} 休息中".strip()
        n = ph.next_start
        return f"{who} 休息中（下一盤 {n.month}/{n.day} {_hm(n)}）".strip()
    label = MARKET_LABEL.get(ph.market, ph.market)
    if ph.state == ST_TRIAL:
        return f"{label} 試撮中（{_hm(ph.start)} 開始）"
    return f"{label} {STATE_LABEL[ph.state]} {_hm(ph.start)}～{_hm(ph.end)}"
