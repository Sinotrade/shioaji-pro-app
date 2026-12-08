"""期貨到期（DESIGN §8）：結算日、下個月合約、轉倉開始時間、轉倉條件與價差、平移量、結算與提醒的時間點、轉倉狀態機。

純函式：不碰網路、檔案、執行緒、券商。時間一律台北時間 naive datetime。口數一律以 journal 為準，帳上只當上限（呼叫端算好傳進來）。

API 一覽（引擎照這個用）：
- settle_day(info) -> date|None：持有月份的結算日＝合約的 last_trading_date（不寫死第三個星期三；颱風休市順延由交易所資料反映）。
- is_weekly_or_adjusted(root_or_code) -> bool：商品根第三碼是數字（MX1 週契約、DC1 調整型契約）。
- next_contract(contracts, current) -> 合約|None：同商品根，排除週契約、調整型契約、連續代號（R1／R2）、不是 6 碼月份的；
  依 delivery_month、last_trading_date 排序取 current 的下一個（不用月份字母加 1）。回傳原本那一筆（dict 或物件）。
- roll_start(spec, settle, trading_days) -> datetime|None：轉倉開始時間。days＝結算日前 roll_days 個交易日的 roll_time
  （0＝結算日當天）；date＝roll_date 的 roll_time（要早於結算日）。trading_days＝函式 f(date)->bool 或交易日集合。
- roll_force_at(spec, settle) -> datetime|None：roll_deadline=force 的開始時間。roll_stop_at(settle)：13:25。near_close_at(settle)：13:30。
- roll_value(spec, direction, near_book, far_book, near_last, far_last, now) -> (成立, 數值, 原因)：§8.2 的四種條件。
  cost：做多＝遠月委賣1 − 近月委買1、做空＝近月委賣1 − 遠月委買1；diff：遠月成交價 − 近月成交價；abs：兩者相差（不分正負）。
  資料要新：五檔 5 秒內、兩邊五檔時間差 ≤ 1 秒；成交價 60 秒內；試撮的不算。不新就回 (False, None, 原因)。
- shift_amount(near_book, far_book, rule) -> Decimal|None：結算換月的平移量＝遠月中價 − 近月中價，對齊跳動單位。
- shift_amount_fills(near_avg, far_avg, rule) -> Decimal|None：轉倉完成後照平均成交價差的平移量。
- shifted(spec, amount) -> GridSpec：上下界、停損價、X 一起平移後的新設定（amount 是 None 或 0 → 原樣複製）。
- settle_times(settle, root, day_only, is_trading_day) -> dict：{cancel_at: 13:25, close_at: 13:30, refill_at:
  下一個有參加的時段連續交易開始（指數期 15:00；有夜盤的個股期 17:25；沒有夜盤或只做日盤 → 下一個交易日 08:45）}。
- remind_start(settle, days, is_trading_day) -> date|None：從哪一個交易日起每個時段開始提醒。
- should_remind(trade_date, settle, days, is_trading_day) -> bool：這個時段（照它的交易日）要不要提醒。
- 轉倉狀態機（§8.2）：RollState（存進 ledger.roll，to_dict／from_dict）、RollCtx（引擎每一輪組好的外部狀況）、
  RollAct（這一步要引擎做什麼）；roll_next(st, spec, ctx) -> (RollState, RollAct)；roll_legs(spec) -> 兩腳的
  (哪個月份 near／far, 買賣 Buy／Sell, open／close)；roll_text(st) -> 畫面用的一句話。
  階段：idle → watch → rolling（cancel → prepare → batch）→ rolled／stuck；截止：settle（剩下的交給到期結算換月）、
  force（roll_force_time 起改用一定成交的送法）、stop（13:25 停下來提醒；做到一半的這一筆先做完才停：還在做的平近月
  那一腳刪掉、平掉的口數在遠月用一定成交的送法建回來；先建遠月的，建好的算轉完、近月剩下的讓它結算）。
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import asdict, dataclass, fields, replace
from decimal import ROUND_HALF_UP, Decimal
from typing import Any, Iterable

from . import sessions
from .pricing import Book
from .spec import CLOSE, OPEN, SHORT, GridSpec, close_side, open_side, parse_date, parse_hhmm
from .ticks import TickError, TickRule

BOOK_FRESH_S = 5.0
LAST_FRESH_S = 60.0
BOOK_SYNC_S = 1.0
ROLL_CANCEL_WAIT_S = 30
ROLL_QUIET_S = 3
STOP_AT = dt.time(13, 25)
NEAR_CLOSE = dt.time(13, 30)
_ALIAS_RE = re.compile(r"^[A-Z0-9]{3}R[12]$")


def _g(o: Any, *names: str, default: Any = None) -> Any:
    for n in names:
        v = o.get(n) if isinstance(o, dict) else getattr(o, n, None)
        if v is not None and v != "":
            return v
    return default


def _date(v: Any) -> dt.date | None:
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v).strip().replace("/", "-")[:10])
    except ValueError:
        return None


def _num(v: Any) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    return Decimal(repr(v)) if isinstance(v, float) else Decimal(str(v))


def settle_day(info: Any) -> dt.date | None:
    """持有月份合約的 last_trading_date（ContractInfo、dict 都可以；dict 也認 'ltd'）。沒有就回 None（不猜）。"""
    if info is None:
        return None
    return _date(_g(info, "last_trading_date", "ltd"))


def is_weekly_or_adjusted(root_or_code: Any) -> bool:
    r = str(root_or_code or "").strip().upper()
    return len(r) >= 3 and r[2].isdigit()


def _row(c: Any) -> tuple[str, str, str, dt.date | None]:
    code = str(_g(c, "code", default="") or "").strip().upper()
    root = str(_g(c, "root", default="") or "").strip().upper() or code[:3]
    month = str(_g(c, "delivery_month", "month", default="") or "").strip()
    return code, root, month, _date(_g(c, "last_trading_date", "ltd", "delivery_date"))


def _usable(code: str, root: str, month: str) -> bool:
    if not code or _ALIAS_RE.fullmatch(code):
        return False
    if is_weekly_or_adjusted(root) or is_weekly_or_adjusted(code):
        return False
    return bool(re.fullmatch(r"\d{6}", month))


def next_contract(contracts: Iterable[Any], current: Any) -> Any:
    """current＝目前持有的代號（字串）或那一筆合約。找不到下一個 → None。"""
    rows = [(c, *_row(c)) for c in (contracts or [])]
    if isinstance(current, str):
        cur_code = current.strip().upper()
        found = next((r for r in rows if r[1] == cur_code), None)
        if found is not None:
            _c, _code, cur_root, cur_month, cur_ltd = found
        else:
            cur_root, cur_month, cur_ltd = cur_code[:3], "", None
    else:
        cur_code, cur_root, cur_month, cur_ltd = _row(current)
    if not cur_month and cur_ltd is None:
        return None

    def key(month: str, ltd: dt.date | None) -> tuple:
        return (month or "", ltd.isoformat() if ltd else "9999-12-31")

    cur_key = key(cur_month, cur_ltd)
    cands = [r for r in rows if r[2] == cur_root and _usable(r[1], r[2], r[3]) and r[1] != cur_code
             and key(r[3], r[4]) > cur_key]
    if not cands:
        return None
    cands.sort(key=lambda r: (key(r[3], r[4]), r[1]))
    return cands[0][0]


# ── 轉倉開始時間 ──────────────────────────────────────────────────────────

def roll_start(spec: GridSpec, settle: dt.date | None, trading_days: Any) -> dt.datetime | None:
    """轉倉開始時間（算不出來回 None：沒有結算日、時間格式不對、指定日期不早於結算日、行事曆讀不到）。"""
    t = parse_hhmm(spec.roll_time)
    if settle is None or t is None:
        return None
    if spec.roll_from == "date":
        d = parse_date(spec.roll_date)
        if d is None or d >= settle:
            return None
        return dt.datetime.combine(d, t)
    d = sessions.shift_trading_days(settle, -max(0, int(spec.roll_days)), trading_days)
    return dt.datetime.combine(d, t) if d is not None else None


def roll_force_at(spec: GridSpec, settle: dt.date | None) -> dt.datetime | None:
    t = parse_hhmm(spec.roll_force_time)
    if settle is None or t is None or spec.roll_deadline != "force":
        return None
    return dt.datetime.combine(settle, t)


def roll_stop_at(settle: dt.date | None) -> dt.datetime | None:
    return dt.datetime.combine(settle, STOP_AT) if settle else None


def near_close_at(settle: dt.date | None) -> dt.datetime | None:
    return dt.datetime.combine(settle, NEAR_CLOSE) if settle else None


# ── 轉倉條件 ──────────────────────────────────────────────────────────────

def _book_ok(b: Book | None, now: dt.datetime, name: str) -> str:
    if b is None:
        return f"沒有{name}五檔，先不判斷"
    if b.simtrade:
        return f"{name}五檔是試撮的資料，先不判斷"
    if b.ts is None or abs((now - b.ts).total_seconds()) > BOOK_FRESH_S:
        return f"{name}五檔超過 {int(BOOK_FRESH_S)} 秒沒更新，先不判斷"
    return ""


def _last(v: Any) -> tuple[Decimal | None, dt.datetime | None, bool]:
    """成交價：(價, 時間) 或 (價, 時間, 是否試撮) 的 tuple、dict {price, ts, simtrade}、或 Quote（price、ts）。"""
    if v is None:
        return None, None, False
    if isinstance(v, (tuple, list)):
        p = _num(v[0]) if len(v) > 0 else None
        ts = v[1] if len(v) > 1 else None
        sim = bool(v[2]) if len(v) > 2 else False
        return p, ts, sim
    return _num(_g(v, "price")), _g(v, "ts"), bool(_g(v, "simtrade", default=False))


def _last_ok(v: Any, now: dt.datetime, name: str) -> tuple[Decimal | None, str]:
    p, ts, sim = _last(v)
    if p is None:
        return None, f"沒有{name}成交價，先不判斷"
    if sim:
        return None, f"{name}成交價是試撮的，先不判斷"
    if ts is None or abs((now - ts).total_seconds()) > LAST_FRESH_S:
        return None, f"{name}成交價超過 {int(LAST_FRESH_S)} 秒沒更新，先不判斷"
    return p, ""


def _fmt(d: Decimal | None) -> str:
    if d is None:
        return ""
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


def roll_value(spec: GridSpec, direction: str, near_book: Book | None, far_book: Book | None,
               near_last: Any, far_last: Any, now: dt.datetime) -> tuple[bool, Decimal | None, str]:
    """§8.2 轉倉條件：none 一律成立；cost／diff 數值 ≤ N 成立；abs 相差 ≤ N 成立。資料不新 → (False, None, 原因)。"""
    cond = spec.roll_cond
    n = _num(spec.roll_n) or Decimal(0)
    if cond == "none":
        return True, None, ""
    if cond == "cost":
        for b, name in ((near_book, "近月"), (far_book, "遠月")):
            why = _book_ok(b, now, name)
            if why:
                return False, None, why
        if abs((near_book.ts - far_book.ts).total_seconds()) > BOOK_SYNC_S:
            return False, None, "兩個月份的五檔時間差超過 1 秒，先不判斷"
        if direction == SHORT:
            a, b, need = near_book.ask1, far_book.bid1, "近月委賣1、遠月委買1"
        else:
            a, b, need = far_book.ask1, near_book.bid1, "遠月委賣1、近月委買1"
        if a is None or b is None:
            return False, None, f"缺{need}，先不判斷"
        v = a - b
        ok = v <= n
        return ok, v, "" if ok else f"轉倉多付 {_fmt(v)} 點，還沒到 {_fmt(n)} 點以內"
    if cond in ("diff", "abs"):
        np_, why = _last_ok(near_last, now, "近月")
        if why:
            return False, None, why
        fp, why = _last_ok(far_last, now, "遠月")
        if why:
            return False, None, why
        v = fp - np_
        if cond == "abs":
            v = abs(v)
            ok = v <= n
            return ok, v, "" if ok else f"兩個月份相差 {_fmt(v)} 點，還沒到 {_fmt(n)} 點以內"
        ok = v <= n
        return ok, v, "" if ok else f"遠月減近月 {_fmt(v)} 點，還沒到 {_fmt(n)} 點以內"
    return False, None, "轉倉條件的設定不對"


# ── 平移 ──────────────────────────────────────────────────────────────────

def _align(diff: Decimal, ref: Decimal, rule: TickRule) -> Decimal | None:
    try:
        tick = rule.tick_at(ref)
    except TickError:
        return None
    if tick <= 0:
        return None
    return (diff / tick).quantize(Decimal(1), rounding=ROUND_HALF_UP) * tick


def shift_amount(near_book: Book | None, far_book: Book | None, rule: TickRule) -> Decimal | None:
    """結算換月的平移量（13:25 那一刻）：遠月中價 − 近月中價，對齊近月價位的跳動單位（四捨五入）。缺資料回 None。"""
    if near_book is None or far_book is None:
        return None
    nm, fm = near_book.mid, far_book.mid
    if nm is None or fm is None:
        return None
    return _align(fm - nm, nm, rule)


def shift_amount_fills(near_avg: Any, far_avg: Any, rule: TickRule) -> Decimal | None:
    """轉倉完成後的平移量：遠月平均成交價 − 近月平均成交價，對齊跳動單位。"""
    na, fa = _num(near_avg), _num(far_avg)
    if na is None or fa is None or na <= 0:
        return None
    return _align(fa - na, na, rule)


def shifted(spec: GridSpec, amount: Any) -> GridSpec:
    """上下界、停損價、跌（漲）到多少才補 一起平移 amount。"""
    a = _num(amount)
    if a is None or a == 0:
        return replace(spec)

    def mv(v: Decimal | None) -> Decimal | None:
        return None if v is None else v + a

    return replace(spec, upper=mv(spec.upper), lower=mv(spec.lower), stop_price=mv(spec.stop_price),
                   fill_price=mv(spec.fill_price))


# ── 結算換月與提醒的時間點 ────────────────────────────────────────────────

def settle_times(settle: dt.date, root: str, day_only: bool, is_trading_day: Any) -> dict:
    """結算換月（§8.1）：cancel_at＝結算日 13:25 刪近月網格單；close_at＝13:30 收盤後帳本歸 0；
    refill_at＝新月份下一個有參加的時段連續交易開始（讀不到行事曆 → None）。"""
    cancel_at = dt.datetime.combine(settle, STOP_AT)
    close_at = dt.datetime.combine(settle, NEAR_CLOSE)
    refill_at = None
    for w in sessions.windows_on(settle, sessions.KIND_FUTURE, root, is_trading_day, None, day_only):
        if w.cont > close_at:
            refill_at = w.cont
            break
    if refill_at is None:
        nd = sessions.next_trading_day(settle, is_trading_day)
        if nd is not None:
            ws = sessions.windows_on(nd, sessions.KIND_FUTURE, root, is_trading_day, None, day_only)
            refill_at = ws[0].cont if ws else None
    return {"cancel_at": cancel_at, "close_at": close_at, "refill_at": refill_at}


def remind_start(settle: dt.date | None, days: int, is_trading_day: Any) -> dt.date | None:
    """結算日前 days 個交易日（0＝結算日當天）。"""
    if settle is None:
        return None
    return sessions.shift_trading_days(settle, -max(0, int(days)), is_trading_day)


def should_remind(trade_date: dt.date | None, settle: dt.date | None, days: int, is_trading_day: Any) -> bool:
    """這個時段（照它算的交易日；夜盤算下一個交易日）要不要在開始時提醒：remind_start ≤ trade_date ≤ 結算日。"""
    rs = remind_start(settle, days, is_trading_day)
    return bool(rs and trade_date and rs <= trade_date <= settle)


# ── 轉倉狀態機（§8.2） ────────────────────────────────────────────────────

ROLL_IDLE = "idle"
ROLL_WATCH = "watch"
ROLL_ROLLING = "rolling"
ROLL_ROLLED = "rolled"
ROLL_STUCK = "stuck"
ROLL_SETTLE = "settle"          # 到結算日收盤還沒轉完：剩下的交給到期結算換月（§8.1）
ROLL_STOPPED = "stopped"        # roll_deadline=stop：13:25 停下來提醒
STEP_CANCEL = "cancel"
STEP_PREPARE = "prepare"
STEP_BATCH = "batch"
ROLL_END_PHASES = frozenset({ROLL_ROLLED, ROLL_STUCK, ROLL_SETTLE, ROLL_STOPPED})


@dataclass
class RollState:
    """轉倉紀錄（存進 ledger.roll；先存檔再送單）。"""
    phase: str = ROLL_IDLE
    step: str = ""              # rolling 時：cancel／prepare／batch
    near: str = ""              # 近月代號（持有月份）
    far: str = ""               # 遠月代號
    total: int | None = None    # 要轉的總口數（prepare 定下來）
    done: int = 0               # 兩腳都成交完的口數
    batch: int = 0              # 已經開始到第幾筆
    leg: int = 0                # 0＝兩筆之間；1、2＝這一筆做到第幾腳
    leg1_qty: int = 0
    leg1_filled: int = 0
    leg1_failed: bool = False   # 第 1 腳沒成交完（被退或追價用完）：這一筆做完就停
    cancel_since: dt.datetime | None = None
    asked_pos: bool = False
    gap_until: dt.datetime | None = None
    forced: bool = False        # roll_deadline=force 時間到：之後用一定成交的送法、不再看條件
    rest: int = 0               # phase=settle 時交給到期結算換月的口數
    reason: str = ""

    def to_dict(self) -> dict:
        d = asdict(self)
        for k in ("cancel_since", "gap_until"):
            v = d.get(k)
            d[k] = v.isoformat(timespec="seconds") if isinstance(v, dt.datetime) else None
        return d

    @classmethod
    def from_dict(cls, d: Any) -> "RollState":
        d = d if isinstance(d, dict) else {}
        names = {f.name for f in fields(cls)}
        kw: dict[str, Any] = {}
        for k, v in d.items():
            if k not in names:
                continue
            if k in ("cancel_since", "gap_until"):
                try:
                    v = dt.datetime.fromisoformat(v) if v else None
                except (TypeError, ValueError):
                    v = None
            kw[k] = v
        return cls(**kw)


@dataclass
class RollCtx:
    """引擎每一輪組好傳進來的外部狀況。leg_* 是「最近一次 send 的那一腳」的結果（收到新的 send 就重新算）。"""
    now: dt.datetime
    start_at: dt.datetime | None = None   # roll_start() 的結果
    continuous: bool = False              # 近月現在在連續交易
    paused: bool = False                  # 網格暫停中
    near_closed: bool = False             # 近月已經收盤（結算日 13:30 以後）
    cond_ok: bool = False                 # roll_value() 成立（roll_cond=none 時不看）
    cond_text: str = ""                   # roll_value() 的原因（畫面用）
    cancel_done: bool = False             # 這個網格的網格單都刪完了（刪單回報都到）
    in_flight: bool = False               # 本模組在近月、遠月還有路上的單（不含正在做的那一腳）
    last_fill_at: dt.datetime | None = None   # 近月、遠月最後一筆成交的時間（任何網格）
    q: int = 0                            # 網格帳本（近月）
    acct_same_dir: int | None = None      # prepare 讀到的帳上同方向淨部位（d×帳上淨部位；None＝還沒讀到）
    others_close: int = 0                 # 別人掛著的近月 CLOSE
    leg_filled: int = 0                   # 目前這一腳已成交的量（只增不減）
    leg_final: bool = False               # 目前這一腳有最終結果（成交完、追價用完、或送不出去）
    leg_failed: bool = False              # 目前這一腳失敗（兩種單別都被退、追價用完還沒成交完）
    force_at: dt.datetime | None = None   # roll_force_at()
    stop_at: dt.datetime | None = None    # roll_deadline=stop 時的 roll_stop_at()


@dataclass(frozen=True)
class RollAct:
    kind: str = "none"          # none／wait／watch／cancel_grid／read_positions／send／stop_leg／rolled／stuck／settle／stopped
    # stop_leg：roll_deadline=stop 到了，目前這一腳停下來（刪掉還掛著的，成交多少算多少），等它有最終結果
    leg: int = 0                # send：第幾腳
    code: str = ""              # send：這一腳的代號
    side: str = ""              # send：Buy／Sell
    oc: str = ""                # send：open／close
    qty: int = 0                # send：口數；settle：交給結算換月的口數
    sure: bool = False          # send：用一定成交的送法（force 時間到之後）
    text: str = ""


def roll_legs(spec: GridSpec) -> tuple[tuple[str, str, str], tuple[str, str, str]]:
    """兩腳的 (月份 near／far, 買賣, open／close)。close_first：先平近月再建遠月；open_first：先建遠月再平近月。"""
    o, c = open_side(spec.direction), close_side(spec.direction)
    if spec.roll_order == "open_first":
        return ("far", o, OPEN), ("near", c, CLOSE)
    return ("near", c, CLOSE), ("far", o, OPEN)


def _send(s: RollState, spec: GridSpec, n: int, qty: int) -> RollAct:
    which, side, oc = roll_legs(spec)[n - 1]
    code = s.near if which == "near" else s.far
    word = "平近月" if which == "near" else "建遠月"
    return RollAct("send", leg=n, code=code, side=side, oc=oc, qty=qty, sure=s.forced,
                   text=f"轉倉第 {s.batch} 筆第 {n} 腳：{word} {qty} 口")


def _to_settle(s: RollState, ctx: RollCtx) -> tuple[RollState, RollAct]:
    base = s.total if s.total is not None else max(0, int(ctx.q))
    s.leg = 0
    s.rest = max(0, base - s.done)
    if s.rest <= 0:
        s.phase = ROLL_ROLLED
        return s, RollAct("rolled", text=f"轉倉完成：{s.done} 口換到 {s.far}")
    s.phase = ROLL_SETTLE
    s.reason = f"到結算日收盤還沒轉完：剩下 {s.rest} 口讓它結算，換月後補回"
    return s, RollAct("settle", qty=s.rest, text=s.reason)


def _after_near_close(s: RollState, spec: GridSpec, ctx: RollCtx) -> tuple[RollState, RollAct]:
    """近月收盤後：近月那一腳不能再送；遠月那一腳做完；剩下的交給到期結算換月（還沒開始轉的整個交給它）。"""
    legs = roll_legs(spec)
    if s.phase in (ROLL_IDLE, ROLL_WATCH) or s.step != STEP_BATCH or s.leg == 0:
        return _to_settle(s, ctx)
    which = legs[s.leg - 1][0]
    if s.leg == 1:
        if which == "near":                 # 先平近月：近月收了，已經平掉的照樣去建遠月
            f = max(0, int(ctx.leg_filled))
            if f <= 0:
                return _to_settle(s, ctx)
            s.leg1_filled, s.leg1_failed, s.leg = f, True, 2
            return s, _send(s, spec, 2, f)
        if not ctx.leg_final:               # 先建遠月：遠月照常做完
            return s, RollAct("wait", text="近月已收盤，等遠月這一腳做完")
        s.done += max(0, int(ctx.leg_filled))   # 已經建好的遠月口數，近月那邊讓它結算
        return _to_settle(s, ctx)
    if which == "near":                     # 先建遠月、第 2 腳平近月：近月讓它結算，這一筆算轉完
        s.done += s.leg1_filled
        return _to_settle(s, ctx)
    if not ctx.leg_final:                   # 先平近月、第 2 腳建遠月：遠月照常做完
        return s, RollAct("wait", text="近月已收盤，等遠月這一腳做完")
    g = max(0, int(ctx.leg_filled))
    s.done += min(g, s.leg1_filled)
    if g < s.leg1_filled:
        s.leg = 0
        s.phase = ROLL_STUCK
        s.reason = f"轉倉第 2 腳只成交 {g}／{s.leg1_filled} 口，兩個月份的口數對不起來，請自行處理"
        return s, RollAct("stuck", text=s.reason)
    return _to_settle(s, ctx)


def _stopped(s: RollState, ctx: RollCtx, short: int = 0) -> tuple[RollState, RollAct]:
    """roll_deadline=stop 停下來：提醒寫已轉幾口、近月剩幾口會結算（ctx.q＝網格現在在近月的口數）。"""
    s.leg = 0
    s.phase = ROLL_STOPPED
    left = max(0, int(ctx.q))
    s.reason = (f"到結算日 13:25 還沒轉完，網格已停止：已轉 {s.done} 口；"
                + (f"近月剩 {left} 口會結算" if left > 0 else "近月沒有剩下的部位"))
    if short > 0:
        s.reason += f"；遠月少建 {short} 口（平掉的近月沒有全部建回來），請自行處理"
    return s, RollAct("stopped", text=s.reason)


def _at_stop(s: RollState, spec: GridSpec, ctx: RollCtx) -> tuple[RollState, RollAct]:
    """roll_deadline=stop 到了（結算日 13:25）：還沒開始的這一筆不再開始；做到一半的這一筆先做完才停（不留一腳懸著）：
    - 先平近月：還在平的那一腳刪掉（成交多少算多少），平掉的口數在遠月建回來（一定成交的送法）；遠月那一腳在做的做完。
    - 先建遠月：還在做的那一腳刪掉；建好的遠月口數算轉完，近月剩下的讓它結算。"""
    if s.phase != ROLL_ROLLING or s.step != STEP_BATCH or s.leg == 0:
        return _stopped(s, ctx)
    which = roll_legs(spec)[s.leg - 1][0]
    if s.leg == 1:
        if not ctx.leg_final:
            return s, RollAct("stop_leg", leg=1, text="結算日 13:25 到了：這一腳先停（刪掉還掛著的），等結果")
        f = max(0, min(int(ctx.leg_filled), s.leg1_qty))
        if which == "far":
            s.done += f
            return _stopped(s, ctx)
        if f <= 0:
            return _stopped(s, ctx)
        s.forced = True
        s.leg1_filled, s.leg1_failed, s.leg = f, True, 2
        return s, _send(s, spec, 2, f)
    if which == "near":
        if not ctx.leg_final:
            return s, RollAct("stop_leg", leg=2, text="結算日 13:25 到了：平近月這一腳先停（刪掉還掛著的），等結果")
        s.done += s.leg1_filled
        return _stopped(s, ctx)
    if not ctx.leg_final:
        s.forced = True                     # 遠月這一腳改一定成交的送法，做完才停
        return s, RollAct("wait", text="結算日 13:25 到了：遠月這一腳做完才停")
    g = max(0, int(ctx.leg_filled))
    s.done += min(g, s.leg1_filled)
    return _stopped(s, ctx, short=max(0, s.leg1_filled - g))


def roll_next(st: RollState, spec: GridSpec, ctx: RollCtx) -> tuple[RollState, RollAct]:
    """轉倉狀態機的一步（純函式：回新的狀態，原本的不改）。呼叫端照 RollAct 做事，先存 ledger 再送單。
    idle →（到了開始時間、在連續交易、網格沒暫停、近月還沒收盤）watch →（條件成立）rolling：
      cancel：刪網格單（等回報，最多 30 秒）
      prepare：等沒有路上的單、最後一筆成交滿 3 秒 → 讀一次帳上部位 → total＝min(q, 帳上同方向淨部位 − 別人掛著的 CLOSE)
      batch：（each 時先看條件）腿1 roll_lots → 腿2 只做腿1 真的成交的口數 → 兩腳都對完 → 等 roll_gap_secs → 下一筆
    → rolled（held_code 換遠月）；失敗 → stuck。截止三種見模組說明。"""
    s = replace(st)
    now = ctx.now
    if s.phase in ROLL_END_PHASES:
        return s, RollAct("none")
    active = s.phase in (ROLL_WATCH, ROLL_ROLLING)
    if active and spec.roll_deadline == "force" and ctx.force_at is not None and now >= ctx.force_at:
        s.forced = True
    # 截止（還沒開始轉的 idle 也算：到結算日收盤一定收在 settle／stopped／rolled 其中一個）
    if spec.roll_deadline == "stop" and ctx.stop_at is not None and now >= ctx.stop_at:
        return _at_stop(s, spec, ctx)       # 做到一半的這一筆先做完才停
    if ctx.near_closed:
        return _after_near_close(s, spec, ctx)

    if s.phase == ROLL_IDLE:
        if ctx.start_at is not None and now >= ctx.start_at and ctx.continuous and not ctx.paused \
                and not ctx.near_closed:
            s.phase = ROLL_WATCH
            return s, RollAct("watch", text="到了轉倉開始時間，開始看條件")
        return s, RollAct("none")

    if s.phase == ROLL_WATCH:
        if ctx.paused:
            return s, RollAct("wait", text="網格暫停中，轉倉先等")
        if not ctx.continuous:
            return s, RollAct("wait", text="等連續交易時段")
        if spec.roll_cond == "none" or ctx.cond_ok or s.forced:
            s.phase, s.step, s.cancel_since = ROLL_ROLLING, STEP_CANCEL, now
            return s, RollAct("cancel_grid", text="轉倉開始：先刪網格單")
        return s, RollAct("wait", text=ctx.cond_text or "轉倉條件還沒成立")

    # rolling
    if s.step == STEP_CANCEL:
        waited = (now - s.cancel_since).total_seconds() if s.cancel_since else ROLL_CANCEL_WAIT_S
        if not ctx.cancel_done and waited < ROLL_CANCEL_WAIT_S:
            return s, RollAct("cancel_grid", text="等網格單刪完")
        s.step = STEP_PREPARE
    if s.step == STEP_PREPARE:
        quiet = ctx.last_fill_at is None or (now - ctx.last_fill_at).total_seconds() >= ROLL_QUIET_S
        if ctx.in_flight or not quiet:
            return s, RollAct("wait", text="等路上的單有結果、最後一筆成交滿 3 秒")
        if ctx.acct_same_dir is None:
            if not s.asked_pos:
                s.asked_pos = True
                return s, RollAct("read_positions", text="轉倉前讀一次帳上部位")
            return s, RollAct("wait", text="等帳上部位")
        total = max(0, min(int(ctx.q), int(ctx.acct_same_dir) - max(0, int(ctx.others_close))))
        s.total = total
        if total <= 0:
            if int(ctx.q) <= 0:
                s.phase = ROLL_ROLLED
                return s, RollAct("rolled", text=f"網格沒有部位，直接換到 {s.far}")
            s.phase = ROLL_STUCK
            s.reason = f"帳上沒有可以轉的部位（網格記 {int(ctx.q)} 口），請先核對部位"
            return s, RollAct("stuck", text=s.reason)
        s.step, s.leg = STEP_BATCH, 0
    if s.step != STEP_BATCH:
        return s, RollAct("none")

    if s.leg == 0:
        if s.total is not None and s.done >= s.total:
            s.phase = ROLL_ROLLED
            return s, RollAct("rolled", text=f"轉倉完成：{s.done} 口換到 {s.far}")
        if s.gap_until is not None and now < s.gap_until:
            return s, RollAct("wait", text="等下一筆")
        if not ctx.continuous:
            return s, RollAct("wait", text="等連續交易時段")
        if ctx.paused:
            return s, RollAct("wait", text="網格暫停中，轉倉先等")
        if spec.roll_check == "each" and spec.roll_cond != "none" and not s.forced and not ctx.cond_ok:
            return s, RollAct("wait", text=ctx.cond_text or "轉倉條件不成立，等")
        qty = min(max(1, int(spec.roll_lots)), int(s.total or 0) - s.done)
        s.leg, s.batch, s.leg1_qty, s.leg1_filled, s.leg1_failed = 1, s.batch + 1, qty, 0, False
        return s, _send(s, spec, 1, qty)
    if s.leg == 1:
        if not ctx.leg_final:
            return s, RollAct("wait", text="第 1 腳送單中")
        f = max(0, min(int(ctx.leg_filled), s.leg1_qty))
        s.leg1_filled = f
        s.leg1_failed = bool(ctx.leg_failed) or f < s.leg1_qty
        if f == 0:
            s.leg = 0
            s.phase = ROLL_STUCK
            s.reason = f"轉倉第 1 腳沒有成交（被退單或追價用完），已轉 {s.done} 口，請自行處理"
            return s, RollAct("stuck", text=s.reason)
        s.leg = 2
        return s, _send(s, spec, 2, f)
    # leg 2
    if not ctx.leg_final:
        return s, RollAct("wait", text="第 2 腳送單中")
    g = max(0, int(ctx.leg_filled))
    s.done += min(g, s.leg1_filled)
    s.leg = 0
    if g < s.leg1_filled:
        s.phase = ROLL_STUCK
        s.reason = f"轉倉第 2 腳只成交 {g}／{s.leg1_filled} 口，兩個月份的口數對不起來，請自行處理"
        return s, RollAct("stuck", text=s.reason)
    if s.leg1_failed:
        s.phase = ROLL_STUCK
        s.reason = f"轉倉第 1 腳只成交 {s.leg1_filled}／{s.leg1_qty} 口，已轉 {s.done} 口，請自行處理剩下的"
        return s, RollAct("stuck", text=s.reason)
    if s.total is not None and s.done >= s.total:
        s.phase = ROLL_ROLLED
        return s, RollAct("rolled", text=f"轉倉完成：{s.done} 口換到 {s.far}")
    s.gap_until = now + dt.timedelta(seconds=max(1, int(spec.roll_gap_secs)))
    return s, RollAct("wait", text=f"已轉 {s.done}／{s.total} 口，{spec.roll_gap_secs} 秒後送下一筆")


def roll_text(st: RollState) -> str:
    """畫面用的一句話。"""
    if st.phase == ROLL_IDLE:
        return ""
    if st.phase == ROLL_WATCH:
        return "等轉倉條件"
    if st.phase == ROLL_ROLLING:
        if st.step == STEP_BATCH and st.total:
            return f"轉倉中（已轉 {st.done}／{st.total} 口）"
        return "轉倉準備中"
    if st.phase == ROLL_ROLLED:
        return f"已轉倉到 {st.far}" if st.far else "已轉倉"
    if st.phase == ROLL_SETTLE:
        return f"轉倉沒轉完，剩下 {st.rest} 口結算後補回"
    if st.phase == ROLL_STOPPED:
        return "到期停止（轉倉沒轉完）"
    return f"轉倉未完成：{st.reason}" if st.reason else "轉倉未完成"
