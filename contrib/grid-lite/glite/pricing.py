"""送單價格與追價（DESIGN §5）：價格參照、各時段能送的單別、每筆上限拆筆、一定成交的送法、追價狀態、退單分類。

純函式：不碰網路、檔案、執行緒、券商。時間一律台北時間 naive datetime。

API 一覽（引擎照這個用）：
- Book：五檔（bids、asks 由好到差；ts；simtrade；source＝stream／snapshot）。make_book(bids=(), asks=(), ts=None,
  simtrade=False, source="stream") -> Book（濾掉 0、None、看不懂的價）。
- book_fresh(book, now, max_age=5) -> bool：5 秒內、不是試撮。
- choose_book(stream, snap, now, max_age=5) -> (Book|None, 說明)：五檔新就用五檔；不新用快照的委買1／委賣1
  （只有一檔，第 2～5 檔也用它）；快照也沒有 → None（這一輪不送）。
- Px：送單參數（ok、price_type LMT／MKT／MKP、order_type ROD／IOC、price、reason（不能送的原因）、note（改了送法的說明）、
  chunk（這種送法每筆最多幾口，0＝照 split_qty））。
- price_for(ref, side, book, rule, up, down, ticks=0, kind="future", *, phase=None, no_market=False) -> Px：
  §5.1 的價格參照（委買1～5、委賣1～5、市價、範圍市價、漲跌停）＋再讓 N 檔（跨級距一檔一檔走）＋夾在漲跌停內。
  深度不夠用最深那一檔；那一邊整個沒掛單（鎖漲跌停）→ 買用漲停、賣用跌停。股票不能 mkp；股票市價在收盤集合競價或
  不能用市價的股票（no_market）改漲跌停價限價 ROD。
- allowed(ph, price_type, order_type, kind=None) -> str：這個時段能不能送這種單（""＝可以，不然是原因）。ph＝sessions.phase()。
- can_cancel(ph) -> bool：能不能刪單、追價（不能刪改單的兩分鐘、休息中都不行）。
- per_order_max(kind, price_type, night=False) -> int：股票 499；期貨市價日盤 10、夜盤 5；限價、範圍市價 100。
- split_qty(qty, kind, price_type, night=False, chunk=0) -> list[int]：超過上限自動拆筆。
- sure_step(kind, side, up, down, *, rounds=0, mkp_bad=False, lmt_bad=False, continuous=True) -> Px：
  §5.4 一定成交的送法這一輪用哪種（股票跌停價 ROD；期貨範圍市價 IOC 每筆 ≤10 → 被退改漲跌停價 IOC →
  連續 3 輪沒做完改漲跌停價 ROD；限價因價格被退之後只用範圍市價；試撮等連續交易）。
- sure_steps(kind, side, up, down) -> list[Px]：上面那套的順序（畫面說明、測試用）。
- 追價（§5.3）：ChaseCfg、ChaseState、ChaseStep；chase_cfg(spec, roll=False)、chase_start(locked)、
  chase_next(st, orders, now, cfg, *, ioc=False, can_cancel=True, kind="future", price_type="LMT", night=False) -> ChaseStep
  （action＝send／wait／cancel／alert／stop／done／rejected）、chase_sent(st, qty, now)、chase_unsent(st, qty)。
- classify_reject(msg) -> "temporary"／"funds"／"price"／"other"（§5.5）；retry_after(n) -> int|None（暫時性退單第 n 次後等幾秒，
  第 6 次回 None＝不再自動重送）。
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, replace
from decimal import Decimal, InvalidOperation
from typing import Any, Iterable

from .spec import (BUY, KIND_STOCK, OT_IOC, OT_ROD, PT_LMT, PT_MKP, PT_MKT, PX_ALL, GridSpec)
from .ticks import TickError, TickRule

BOOK_FRESH_S = 5.0
SURE_MKP_CHUNK = 10          # 一定成交的範圍市價每筆最多幾口
SURE_IOC_ROUNDS = 3          # 連續幾輪沒做完改漲跌停價 ROD 排隊
RETRY_BACKOFF_S = (3, 6, 12, 24, 48)
TEMPORARY_WORDS = ("請稍後", "稍後再試", "稍後再委託", "扣款未完成", "MMA", "系統忙碌", "逾時")
TEMPORARY_WORDS_EN = ("timeout", "busy", "try again")
FUNDS_WORDS = ("保證金", "額度不足", "可賣不足", "可賣數量不足", "餘額不足", "庫存不足", "資金不足", "金額不足",
               "超過可用")
PRICE_WORDS = ("漲跌", "價格超過", "價格不合理", "價格範圍", "價格帶", "價格穩定")
LIVE_STATES = frozenset({"sending", "working", "cancelling", "unknown"})


def _num(v: Any) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    try:
        return Decimal(repr(v)) if isinstance(v, float) else Decimal(str(v).strip())
    except (InvalidOperation, ValueError):
        return None


def _fmt(d: Decimal | None) -> str:
    if d is None:
        return ""
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


# ── 五檔 ──────────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Book:
    bids: tuple = ()            # 委買價，由好到差（第 1 檔在前）
    asks: tuple = ()            # 委賣價，由好到差
    ts: dt.datetime | None = None
    simtrade: bool = False      # 試撮的資料
    source: str = "stream"      # stream＝即時五檔；snapshot＝快照（只有一檔）

    @property
    def bid1(self) -> Decimal | None:
        return self.bids[0] if self.bids else None

    @property
    def ask1(self) -> Decimal | None:
        return self.asks[0] if self.asks else None

    @property
    def mid(self) -> Decimal | None:
        if self.bids and self.asks:
            return (self.bids[0] + self.asks[0]) / 2
        return None


def _prices(vals: Iterable[Any]) -> tuple:
    out = []
    for v in vals or ():
        d = _num(v)
        if d is not None and d > 0:
            out.append(d)
    return tuple(out)


def make_book(bids: Iterable[Any] = (), asks: Iterable[Any] = (), ts: dt.datetime | None = None,
              simtrade: bool = False, source: str = "stream") -> Book:
    return Book(_prices(bids), _prices(asks), ts, bool(simtrade), source)


def book_fresh(book: Book | None, now: dt.datetime, max_age: float = BOOK_FRESH_S) -> bool:
    """五檔「新」：有時間、跟現在差 max_age 秒以內、不是試撮。"""
    if book is None or book.ts is None or book.simtrade:
        return False
    return abs((now - book.ts).total_seconds()) <= max_age


def choose_book(stream: Book | None, snap: Book | None, now: dt.datetime,
                max_age: float = BOOK_FRESH_S) -> tuple[Book | None, str]:
    """§5.1：五檔新 → 五檔；不新 → 快照的委買1／委賣1（只有一檔）；都沒有 → (None, 原因)。"""
    if stream is not None and book_fresh(stream, now, max_age):
        return stream, ""
    if snap is not None and (snap.bids or snap.asks):
        return Book(snap.bids[:1], snap.asks[:1], snap.ts, False, "snapshot"), "五檔不新，用快照的委買1／委賣1"
    return None, "五檔不新、也沒有快照，這一輪不送"


# ── 價格參照 ──────────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Px:
    ok: bool
    price_type: str = ""        # LMT／MKT／MKP
    order_type: str = ""        # ROD／IOC
    price: Decimal | None = None   # 限價才有；市價、範圍市價 None
    reason: str = ""            # ok=False 時：這一輪不能送的原因
    note: str = ""              # 改了送法時的說明（例：市價改用漲停價限價）
    chunk: int = 0              # 這種送法每筆最多幾口（0＝照 split_qty）


def _walk(base: Decimal, ticks: int, buy: bool, rule: TickRule) -> Decimal:
    """從 base 往買進方向（上）或賣出方向（下）走 ticks 檔；base 不是合法價時先往保守那邊對齊。"""
    p = base
    try:
        if not rule.is_valid(p):
            p = rule.round_down(p) if buy else rule.round_up(p)
        if ticks > 0:
            p = rule.step(p, ticks if buy else -ticks)
    except TickError:
        return p
    return p


def _limit_side(buy: bool, up: Decimal | None, down: Decimal | None) -> Decimal | None:
    return up if buy else down


def price_for(ref: str, side: str, book: Book | None, rule: TickRule, up: Any, down: Any, ticks: int = 0,
              kind: str = "future", *, phase: Any = None, no_market: bool = False) -> Px:
    """§5.1：照使用者設定的價格參照算這一筆怎麼送。ticks＝再讓幾檔（買往上、賣往下）。
    phase＝sessions.phase()（股票市價在連續交易以外改漲跌停價限價）；no_market＝分盤交易、全額交割、暫停交易、
    沒有漲跌幅的股票（不送市價，改漲跌停價限價並在 note 寫原因）。"""
    hi, lo = _num(up), _num(down)
    buy = side == BUY
    lim_word = "漲停" if buy else "跌停"
    if ref not in PX_ALL:
        return Px(False, reason="送單價格的設定不對")
    if ref == "mkp":
        if kind == KIND_STOCK:
            return Px(False, reason="股票不能用範圍市價")
        return Px(True, PT_MKP, OT_IOC)
    if ref == "mkt":
        if kind == KIND_STOCK:
            why = ""
            if no_market:
                why = "這檔不能用市價（分盤交易、全額交割、暫停交易或沒有漲跌幅）"
            elif phase is not None and getattr(phase, "state", "") != "continuous":
                why = "這個時段股票不收市價"
            if why:
                lim = _limit_side(buy, hi, lo)
                if lim is None:
                    return Px(False, reason=f"{why}，也沒有今天的漲跌停價")
                return Px(True, PT_LMT, OT_ROD, lim, note=f"{why}，改用{lim_word}價限價")
        return Px(True, PT_MKT, OT_IOC)
    if ref == "limit":
        lim = _limit_side(buy, hi, lo)
        if lim is None:
            return Px(False, reason="沒有今天的漲跌停價，這一輪不送")
        return Px(True, PT_LMT, OT_ROD, lim)
    if book is None:
        return Px(False, reason="沒有五檔也沒有快照，這一輪不送")
    n = int(ref[3:])
    is_bid = ref.startswith("bid")
    levels = book.bids if is_bid else book.asks
    if not levels:
        lim = _limit_side(buy, hi, lo)
        side_word = "委買" if is_bid else "委賣"
        if lim is None:
            return Px(False, reason=f"{side_word}沒有掛單，也沒有今天的漲跌停價，這一輪不送")
        return Px(True, PT_LMT, OT_ROD, lim, note=f"{side_word}沒有掛單（可能鎖漲跌停），改用{lim_word}價")
    depth = len(levels)
    base = levels[min(n, depth) - 1]
    note = f"五檔只有 {depth} 檔，用第 {depth} 檔" if n > depth else ""
    price = _walk(base, max(0, int(ticks or 0)), buy, rule)
    if hi is not None and price > hi:
        price = hi
    if lo is not None and price < lo:
        price = lo
    return Px(True, PT_LMT, OT_ROD, price, note=note)


# ── 各時段能送的單、口數上限 ──────────────────────────────────────────────

def allowed(ph: Any, price_type: str, order_type: str, kind: str | None = None) -> str:
    """§5.2：""＝可以送；不然回原因。ph 是 None 時只檢查單別組合。"""
    kind = kind or (getattr(ph, "kind", "") if ph is not None else "")
    if price_type == PT_MKP and kind == KIND_STOCK:
        return "股票不能用範圍市價"
    if price_type in (PT_MKT, PT_MKP) and order_type != OT_IOC:
        return "市價、範圍市價只能用 IOC"
    if ph is None:
        return ""
    st = getattr(ph, "state", "closed")
    if st == "closed":
        return "現在不是交易時段"
    if st == "trial":
        return "試撮時段不送單"
    if st == "auction" and not (price_type == PT_LMT and order_type == OT_ROD):
        return "收盤集合競價只收限價 ROD"
    if getattr(ph, "opening", False) and not (price_type == PT_LMT and order_type == OT_ROD):
        return "剛開盤，交易所還在撮合開盤價：市價、範圍市價、IOC 晚幾秒再送"
    if price_type == PT_MKT and not getattr(ph, "can_market", False):
        return "這個時段不收市價"
    if price_type == PT_MKP and not getattr(ph, "can_mkp", False):
        return "這個時段不收範圍市價"
    if price_type == PT_LMT and order_type == OT_IOC and not getattr(ph, "can_ioc", False):
        return "這個時段不收限價 IOC"
    if price_type == PT_LMT and order_type == OT_ROD and not getattr(ph, "can_limit", False):
        return "這個時段不收限價"
    return ""


def can_cancel(ph: Any) -> bool:
    """不能刪改單的兩分鐘（08:43～08:45、14:58～15:00、17:23～17:25）與休息中不刪單、不追價。"""
    return bool(ph is not None and getattr(ph, "can_cancel", False))


def per_order_max(kind: str, price_type: str, night: bool = False) -> int:
    if kind == KIND_STOCK:
        return 499
    if price_type == PT_MKT:
        return 5 if night else 10
    return 100


def split_qty(qty: int, kind: str, price_type: str, night: bool = False, chunk: int = 0) -> list[int]:
    """把 qty 拆成每筆不超過上限的幾筆（chunk＞0 時再取兩者小的）。"""
    cap = per_order_max(kind, price_type, night)
    if chunk and chunk > 0:
        cap = min(cap, int(chunk))
    out: list[int] = []
    n = max(0, int(qty))
    while n > 0:
        c = min(n, cap)
        out.append(c)
        n -= c
    return out


# ── 一定成交的送法（§5.4） ────────────────────────────────────────────────

def sure_step(kind: str, side: str, up: Any, down: Any, *, rounds: int = 0, mkp_bad: bool = False,
              lmt_bad: bool = False, continuous: bool = True) -> Px:
    """一定成交的送法這一輪用哪種：
    - 股票（只有做多的賣出會用到）：跌停價限價 ROD（買進鏡像用漲停價）。
    - 期貨：試撮或休息中 → 等連續交易；限價因價格被退過（lmt_bad）→ 之後只用範圍市價；
      rounds≥3 輪沒做完 → 漲跌停價 ROD 排隊；範圍市價被退過（mkp_bad）→ 漲跌停價 IOC；其他 → 範圍市價 IOC（每筆 ≤10）。
      兩種都被退 → 不能送（請使用者處理）。
    rounds＝這個動作已經送了幾輪還沒做完；轉倉要傳「連續沒成交」的輪數（有成交就歸 0），停損傳總輪數。"""
    hi, lo = _num(up), _num(down)
    buy = side == BUY
    lim = hi if buy else lo
    word = "漲停" if buy else "跌停"
    if not continuous:
        return Px(False, reason="等連續交易時段")
    if kind == KIND_STOCK:
        if lim is None:
            return Px(False, reason="沒有今天的漲跌停價")
        return Px(True, PT_LMT, OT_ROD, lim, note=f"{word}價限價")
    if mkp_bad and lmt_bad:
        return Px(False, reason="範圍市價和限價都被退單，請自行處理")
    mkp = Px(True, PT_MKP, OT_IOC, None, note="範圍市價", chunk=SURE_MKP_CHUNK)
    if lmt_bad:
        return mkp
    if lim is None:
        return mkp if not mkp_bad else Px(False, reason="範圍市價被退單，也沒有今天的漲跌停價")
    if rounds >= SURE_IOC_ROUNDS:
        return Px(True, PT_LMT, OT_ROD, lim, note=f"{word}價排隊")
    if mkp_bad:
        return Px(True, PT_LMT, OT_IOC, lim, note=f"{word}價 IOC")
    return mkp


def sure_steps(kind: str, side: str, up: Any, down: Any) -> list[Px]:
    """一定成交的送法的順序：股票一步；期貨 範圍市價 IOC → 被退改漲跌停價 IOC → 3 輪還沒做完改漲跌停價 ROD。"""
    if kind == KIND_STOCK:
        return [sure_step(kind, side, up, down)]
    return [sure_step(kind, side, up, down),
            sure_step(kind, side, up, down, mkp_bad=True),
            sure_step(kind, side, up, down, rounds=SURE_IOC_ROUNDS)]


# ── 追價（§5.3） ──────────────────────────────────────────────────────────

@dataclass(frozen=True)
class ChaseCfg:
    mode: str = "chase"         # chase＝追價；wait＝不追
    secs: int = 5               # 每幾秒重掛
    max_tries: int = 5          # 最多追幾次（重掛幾次）
    wait_alert_min: int = 5     # 不追時：掛著幾分鐘沒成交就提醒


def chase_cfg(spec: GridSpec, roll: bool = False) -> ChaseCfg:
    """網格的追價設定（roll=True：轉倉的 roll_chase*；不追的提醒分鐘共用 wait_alert_min）。"""
    if roll:
        return ChaseCfg(spec.roll_chase, spec.roll_chase_secs, spec.roll_chase_max, spec.wait_alert_min)
    return ChaseCfg(spec.chase, spec.chase_secs, spec.chase_max, spec.wait_alert_min)


@dataclass(frozen=True)
class ChaseState:
    """一個「要馬上成交」的動作（補部位、出清、換月補回、停損照送單價格）的追價狀態。存進 ledger。"""
    locked: int                 # 鎖定量：送出後不改（現價在格線兩側來回也不改）
    filled: int = 0             # 已成交（各次合計；呼叫端照 journal 更新，只增不減）
    tries: int = 0              # 已重掛幾次（第一次送不算）
    attempt_qty: int = 0        # 這一次要送的量（＝鎖定量 − 已成交，在這一次開始時定）
    attempt_sent: int = 0       # 這一次已經送出的量（拆筆時一筆一筆加）
    sent_at: dt.datetime | None = None   # 這一次第一筆送出的時間
    alerted: bool = False
    stopped: bool = False       # 追價用完或不追的單結束了：停下來提醒（還掛著的照舊掛著）

    @property
    def left(self) -> int:
        return max(0, self.locked - self.filled)


@dataclass(frozen=True)
class ChaseStep:
    action: str                 # send／wait／cancel／alert／stop／done／rejected
    qtys: tuple = ()            # send：要送的各筆量（已拆筆）
    cids: tuple = ()            # cancel：要刪的委託；rejected：被退的委託
    reason: str = ""
    state: ChaseState | None = None   # 這一步之後的狀態（呼叫端存回去；None＝沒變）


def chase_start(locked: int) -> ChaseState:
    n = max(0, int(locked))
    return ChaseState(locked=n, attempt_qty=n)


def chase_sent(st: ChaseState, qty: int, now: dt.datetime) -> ChaseState:
    """送出一筆之後呼叫（先寫 journal 再送；結果不明也算送出，絕不重送）。"""
    return replace(st, attempt_sent=st.attempt_sent + max(0, int(qty)), sent_at=st.sent_at or now)


def chase_unsent(st: ChaseState, qty: int) -> ChaseState:
    """被退單、確定沒送進交易所的量放回去（暫時性退單退避後要重送時用）。"""
    return replace(st, attempt_sent=max(0, st.attempt_sent - max(0, int(qty))))


def _o(o: Any, name: str, default: Any = None) -> Any:
    return o.get(name, default) if isinstance(o, dict) else getattr(o, name, default)


def _rem(o: Any) -> int:
    return max(0, int(_o(o, "qty", 0) or 0) - int(_o(o, "filled", 0) or 0) - int(_o(o, "cancelled", 0) or 0))


def chase_next(st: ChaseState, orders: Iterable[Any], now: dt.datetime, cfg: ChaseCfg, *, ioc: bool = False,
               can_cancel: bool = True, kind: str = "future", price_type: str = PT_LMT,
               night: bool = False) -> ChaseStep:
    """追價的下一步（純函式）。orders＝這一次送出的委託（cid、state、qty、filled、cancelled），st.filled 由呼叫端照 journal 算。
    - 限價：送出 → 過 secs 秒沒全部成交 → 刪單 → 等刪單量＋成交量＝委託量 → 用「鎖定量 − 已成交」重掛，次數 +1；
      到 max_tries 次：不再刪，最後一筆照舊掛著，提醒一次（stop）。
    - IOC（市價、範圍市價）：沒成交的部分過 secs 秒再送一次，算一次；到 max_tries 次停下來提醒。
    - 不追：送一次，不刪；過 wait_alert_min 分鐘沒全部成交提醒一次（alert）；委託結束還沒成交完 → stop。
    - 送單中、結果不明、刪單中 → 等（結果不明絕不重送）；不能刪單的兩分鐘 → 等。拆筆還沒送完的照常續送。
    - 有委託被退 → rejected（呼叫端照 classify_reject 處理；要重送就 chase_unsent 放回去，並且之後不要再傳那幾筆）。"""
    orders = list(orders or [])
    left = st.left
    states = [_o(o, "state") for o in orders]
    failed = tuple(str(_o(o, "cid", "")) for o in orders if _o(o, "state") == "failed")
    if failed:
        return ChaseStep("rejected", cids=failed, reason="有委託被退單")
    live = [o for o in orders if _o(o, "state") in LIVE_STATES]
    if any(s in ("sending", "unknown", "cancelling") for s in states):
        return ChaseStep("wait", reason="等上一筆有結果")
    if st.stopped:
        if left <= 0 and not live:
            return ChaseStep("done")
        return ChaseStep("wait", reason="已經停下來，等你處理")
    if left <= 0 and not live:
        return ChaseStep("done")
    if st.attempt_sent < st.attempt_qty and left > 0:
        rest = min(st.attempt_qty - st.attempt_sent, left)
        return ChaseStep("send", qtys=tuple(split_qty(rest, kind, price_type, night)))
    working = [o for o in live if _o(o, "state") == "working" and _rem(o) > 0]
    age = (now - st.sent_at).total_seconds() if st.sent_at is not None else 0.0
    if working:
        if cfg.mode == "wait":
            if not st.alerted and st.sent_at is not None and age >= cfg.wait_alert_min * 60:
                return ChaseStep("alert", reason=f"掛著 {cfg.wait_alert_min} 分鐘還沒全部成交（還差 {left}）",
                                 state=replace(st, alerted=True))
            return ChaseStep("wait")
        if age < cfg.secs:
            return ChaseStep("wait")
        if st.tries >= cfg.max_tries:
            if not st.alerted:
                return ChaseStep("stop", reason=f"追價 {cfg.max_tries} 次還沒成交完（還差 {left}），最後一筆照舊掛著",
                                 state=replace(st, alerted=True, stopped=True))
            return ChaseStep("wait")
        if not can_cancel:
            return ChaseStep("wait", reason="這兩分鐘不能刪單，等一下再追")
        return ChaseStep("cancel", cids=tuple(str(_o(o, "cid", "")) for o in working))
    # 這一次的委託都結束了：成交與刪單回報都要對完才算（IOC 刪單回報先到時不多補）
    for o in orders:
        if int(_o(o, "filled", 0) or 0) + int(_o(o, "cancelled", 0) or 0) < int(_o(o, "qty", 0) or 0):
            return ChaseStep("wait", reason="等成交與刪單回報都對完")
    if left <= 0:
        return ChaseStep("done")
    if cfg.mode == "wait":
        return ChaseStep("stop", reason=f"委託已經結束，還差 {left} 沒成交",
                         state=replace(st, alerted=True, stopped=True))
    if st.tries >= cfg.max_tries:
        return ChaseStep("stop", reason=f"追價 {cfg.max_tries} 次還沒成交完（還差 {left}）",
                         state=replace(st, alerted=True, stopped=True))
    if ioc and age < cfg.secs:
        return ChaseStep("wait", reason=f"沒成交的部分過 {cfg.secs} 秒再送")
    nst = replace(st, tries=st.tries + 1, attempt_qty=left, attempt_sent=0, sent_at=None)
    return ChaseStep("send", qtys=tuple(split_qty(left, kind, price_type, night)), state=nst)


# ── 退單分類（§5.5） ──────────────────────────────────────────────────────

def classify_reject(msg: Any) -> str:
    """temporary（請稍後、扣款未完成、MMA、系統忙碌、逾時…）→ funds（保證金、額度、可賣不足…）→
    price（漲跌、價格超過、價格不合理、價格範圍、價格帶、價格穩定）→ other。暫時性優先判斷。"""
    s = str(msg or "")
    low = s.lower()
    if any(w in s for w in TEMPORARY_WORDS) or any(w in low for w in TEMPORARY_WORDS_EN):
        return "temporary"
    if any(w in s for w in FUNDS_WORDS):
        return "funds"
    if any(w in s for w in PRICE_WORDS):
        return "price"
    return "other"


def retry_after(n: int) -> int | None:
    """暫時性退單：同一筆第 n 次被退之後等幾秒再送（3、6、12、24、48）；第 6 次以後回 None（改走原本的處理）。"""
    if 1 <= int(n) <= len(RETRY_BACKOFF_S):
        return RETRY_BACKOFF_S[int(n) - 1]
    return None
