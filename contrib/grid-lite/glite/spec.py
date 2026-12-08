"""網格設定格式（GridSpec，DESIGN §3.1）與模組設定（Settings，§3.2）。純資料、預設值與驗證，不碰網路、檔案、執行緒、券商。

API 一覽（引擎、主機照這個用）：
- GridSpec：一個網格的設定（§3.1 全部欄位，含 roll_*、remind_days）。Settings：模組設定（§3.2）。
- from_dict(d) -> GridSpec：寬鬆讀入，不丟例外；看不懂的值換成預設值，欄位名記在 spec.parse_errors（validate 會列出來）。
- to_dict(spec) -> dict：存檔用（Decimal 存字串、沒填的存 None）。
- new_spec(kind, code="", direction="long", **kw) -> GridSpec：照商品帶好預設值的新網格（送單價格、停損保留、只做日盤）。
- defaults_for(kind, root="", direction="long") -> dict：新網格表單的預設值（＝to_dict(new_spec(...))）。
  送單價格：TXF、MXF、TMF 買賣都是 mkp；其他期貨與股票買 ask1、賣 bid1；px_ticks 0。
- validate(spec, info=None, price=None) -> (errors, warnings)：§3.1 的驗證；errors 不能存，warnings 只提醒。訊息都是白話。
- rule_of(spec, info=None) -> TickRule|None：這個網格的跳動單位規則（沒有合約資料時用代號推；推不出來回 None）。
- settings_from_dict(d) -> Settings、settings_to_dict(s) -> dict、validate_settings(s) -> list[str]。
- LIVE_EDITABLE、STRUCTURAL、ROLL_LOCKED：執行中可以直接改／要先停止才能改／轉倉開始後不能改的欄位。
- changed_fields(old, new) -> list[str]、diff_needs_stop(old, new) -> list[str]、diff_locked_by_roll(old, new) -> list[str]、
  edit_problems(old, new, *, running=False, rolling=False) -> list[str]（白話訊息）。
- label(spec, product_name="", month_text="") -> str：例「微台 12月 做多」。
- visible_fields(spec, info=None) -> dict：{main, roll, advanced, choices, labels}——畫面要顯示哪些欄位（依序）、
  各欄位的選項、白話欄名與選項名。停損關掉時沒有任何停損欄位與文字（只剩開關本身）。
- 小工具：d_of(direction)、open_side(direction)、close_side(direction)、cond_for(kind, oc)、unit(kind)、
  eff_day_only(spec)、eff_stop_keep(spec)、per_order_cap(kind)、lots_max(kind)、default_px(kind, root)、
  field_label(name, spec=None)、parse_hhmm(s)、parse_month(s)、parse_date(s)、dstr(d)。
- 常數：KIND_*、LONG／SHORT、BUY／SELL、OPEN／CLOSE、COND_CASH、OC_NEW、OC_COVER、PT_*、OT_*、PX_*、各選項與範圍。
"""
from __future__ import annotations

import datetime as dt
import re
from dataclasses import dataclass, fields, replace
from decimal import Decimal, InvalidOperation
from typing import Any

from . import catalog, sessions
from .ticks import ETF_RULE, INDEX_FUT_TICK, STOCK_RULE, TickError, TickRule, is_etf_code, rule_for

# ── 交易常數（其他模組都從這裡拿） ────────────────────────────────────────

KIND_STOCK = "stock"
KIND_FUTURE = "future"
KINDS = (KIND_STOCK, KIND_FUTURE)
LONG = "long"
SHORT = "short"
DIRECTIONS = (LONG, SHORT)
BUY = "Buy"
SELL = "Sell"
OPEN = "open"
CLOSE = "close"
COND_CASH = "Cash"      # 股票一律現股
OC_NEW = "New"          # 期貨 OPEN
OC_COVER = "Cover"      # 期貨 CLOSE
PT_LMT = "LMT"
PT_MKT = "MKT"
PT_MKP = "MKP"
OT_ROD = "ROD"
OT_IOC = "IOC"

PX_BOOK = tuple(f"bid{i}" for i in range(1, 6)) + tuple(f"ask{i}" for i in range(1, 6))
PX_ALL = PX_BOOK + ("mkt", "mkp", "limit")
PX_STOCK = tuple(x for x in PX_ALL if x != "mkp")
PX_LABEL = {**{f"bid{i}": f"委買{i}" for i in range(1, 6)}, **{f"ask{i}": f"委賣{i}" for i in range(1, 6)},
            "mkt": "市價", "mkp": "範圍市價", "limit": "漲跌停"}
MKP_DEFAULT_ROOTS = frozenset({"TXF", "MXF", "TMF"})

EXPIRY_CHOICES = ("settle", "roll", "remind")
STOP_KEEP_CHOICES = ("keep", "all")
STOP_HOW_CHOICES = ("sure", "price")
SOURCE_CHOICES = ("own", "account")
FILL_WHEN_CHOICES = ("now", "price")
CHASE_CHOICES = ("chase", "wait")
SHIFT_CHOICES = ("none", "spread")
EXR_CHOICES = ("auto", "keep")
ROLL_FROM_CHOICES = ("days", "date")
ROLL_COND_CHOICES = ("none", "cost", "diff", "abs")
ROLL_CHECK_CHOICES = ("once", "each")
ROLL_ORDER_CHOICES = ("close_first", "open_first")
ROLL_DEADLINE_CHOICES = ("settle", "force", "stop")

GRIDS_RANGE = (1, 200)
LOTS_MAX = {KIND_STOCK: 499, KIND_FUTURE: 100}
PER_ORDER_CAP = {KIND_STOCK: 499, KIND_FUTURE: 100}   # 限價、範圍市價每筆上限（期貨市價另有 10／5 口，見 pricing）
KEEP_RANGE = (0, 9999)
SOURCE_QTY_MAX = 99999
PX_TICKS_RANGE = (0, 10)
CHASE_SECS_RANGE = (3, 600)
CHASE_MAX_RANGE = (1, 50)
WAIT_ALERT_RANGE = (1, 240)
PER_SIDE_RANGE = (1, 50)
REMIND_DAYS_RANGE = (0, 10)
ROLL_DAYS_RANGE = (0, 10)
ROLL_N_MAX = Decimal("100000")
ROLL_LOTS_RANGE = (1, 100)
ROLL_GAP_RANGE = (1, 600)
NAME_MAX = 20
DAY_CONT = (dt.time(8, 45), dt.time(13, 45))      # 轉倉時間能選的日盤連續交易時段
EXPIRE_CLOSE = dt.time(13, 30)

_MONTH_RE = re.compile(r"^(R1|R2|\d{4}(0[1-9]|1[0-2]))$")
_HHMM_RE = re.compile(r"^([01]?\d|2[0-3]):([0-5]\d)$")


def d_of(direction: str) -> int:
    """做多 +1、做空 −1。"""
    return -1 if direction == SHORT else 1


def open_side(direction: str) -> str:
    """OPEN＝做多的買、做空的賣。"""
    return SELL if direction == SHORT else BUY


def close_side(direction: str) -> str:
    return BUY if direction == SHORT else SELL


def cond_for(kind: str, oc: str) -> str:
    """委託的 cond：股票一律 Cash；期貨 OPEN＝New、CLOSE＝Cover（不用 Auto、DayTrade）。"""
    if kind == KIND_STOCK:
        return COND_CASH
    return OC_NEW if oc == OPEN else OC_COVER


def unit(kind: str) -> str:
    return "張" if kind == KIND_STOCK else "口"


def lots_max(kind: str) -> int:
    return LOTS_MAX.get(kind, LOTS_MAX[KIND_FUTURE])


def per_order_cap(kind: str) -> int:
    return PER_ORDER_CAP.get(kind, PER_ORDER_CAP[KIND_FUTURE])


def parse_hhmm(s: Any) -> dt.time | None:
    m = _HHMM_RE.match(str(s or "").strip())
    if not m:
        return None
    return dt.time(int(m.group(1)), int(m.group(2)))


def parse_month(s: Any) -> str | None:
    """'R1'／'R2'／'YYYYMM' → 正規化字串；不對回 None。"""
    t = str(s or "").strip().upper()
    return t if _MONTH_RE.match(t) else None


def parse_date(s: Any) -> dt.date | None:
    if isinstance(s, dt.datetime):
        return s.date()
    if isinstance(s, dt.date):
        return s
    t = str(s or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", t):
        return None
    try:
        return dt.date.fromisoformat(t)
    except ValueError:
        return None


def dstr(d: Decimal | None) -> str | None:
    """Decimal → 不帶科學記號的字串（存檔用）；None 照舊。"""
    if d is None:
        return None
    return format(d, "f")


# ── 設定格式 ──────────────────────────────────────────────────────────────

@dataclass
class GridSpec:
    """一個網格的設定（DESIGN §3.1）。價格一律 Decimal；數量一律 int（股票張、期貨口）。"""
    id: str = ""
    name: str = ""
    kind: str = KIND_STOCK
    code: str = ""                  # 股票代號；期貨＝商品根（TXF…）
    month: str = "R1"               # 期貨：R1／R2／YYYYMM
    direction: str = LONG
    upper: Decimal | None = None
    lower: Decimal | None = None
    grids: int = 10
    lots: int = 1
    keep: int = 0
    stop_on: bool = False
    stop_price: Decimal | None = None
    stop_keep: str = "keep"         # 做多預設 keep、做空預設 all（from_dict／new_spec 會照方向帶）
    stop_how: str = "sure"
    expiry: str = "settle"
    day_only: bool = False
    source: str = "own"
    source_qty: int | None = None   # account 才用；None＝開始時帶入建議值
    fill_when: str = "now"
    fill_price: Decimal | None = None
    px_buy: str = "ask1"
    px_sell: str = "bid1"
    px_ticks: int = 0
    chase: str = "chase"
    chase_secs: int = 5
    chase_max: int = 5
    wait_alert_min: int = 5
    per_side: int = 5
    shift_on_roll: str = "none"
    exr_mode: str = "auto"
    roll_from: str = "days"
    roll_days: int = 2
    roll_date: str = ""
    roll_time: str = "09:00"
    roll_cond: str = "none"
    roll_n: Decimal = Decimal("20")
    roll_check: str = "once"
    roll_px_buy: str = "ask1"
    roll_px_sell: str = "bid1"
    roll_px_ticks: int = 0
    roll_chase: str = "chase"
    roll_chase_secs: int = 5
    roll_chase_max: int = 5
    roll_lots: int = 1
    roll_gap_secs: int = 5
    roll_order: str = "close_first"
    roll_deadline: str = "settle"
    roll_force_time: str = "13:20"
    remind_days: int = 1

    @property
    def root(self) -> str:
        """期貨商品根（股票回空字串）。"""
        return sessions.norm_root(self.code) if self.kind == KIND_FUTURE else ""

    @property
    def parse_errors(self) -> list[str]:
        return list(getattr(self, "_parse_errors", []) or [])


_DEC_FIELDS = ("upper", "lower", "stop_price", "fill_price", "roll_n")
_INT_FIELDS = ("grids", "lots", "keep", "px_ticks", "chase_secs", "chase_max", "wait_alert_min", "per_side",
               "roll_days", "roll_px_ticks", "roll_chase_secs", "roll_chase_max", "roll_lots", "roll_gap_secs",
               "remind_days")
_BOOL_FIELDS = ("stop_on", "day_only")
_NULLABLE = ("upper", "lower", "stop_price", "fill_price", "source_qty")
ROLL_FIELDS = tuple(f.name for f in fields(GridSpec) if f.name.startswith("roll_"))


def _to_dec(v: Any) -> tuple[Decimal | None, bool]:
    """(值, 讀得懂)。None／空字串＝沒填（讀得懂）。float 先轉字串避免二進位誤差。"""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None, True
    if isinstance(v, bool):
        return None, False
    try:
        d = Decimal(repr(v)) if isinstance(v, float) else Decimal(str(v).strip().replace(",", ""))
    except (InvalidOperation, ValueError):
        return None, False
    if not d.is_finite():
        return None, False
    return d, True


def _to_int(v: Any) -> tuple[int | None, bool]:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None, True
    if isinstance(v, bool):
        return None, False
    if isinstance(v, int):
        return v, True
    d, ok = _to_dec(v)
    if not ok or d is None or d != d.to_integral_value():
        return None, False
    return int(d), True


def _to_bool(v: Any) -> tuple[bool | None, bool]:
    if isinstance(v, bool):
        return v, True
    if v is None or v == "":
        return None, True
    if isinstance(v, (int, float)) and v in (0, 1):
        return bool(v), True
    s = str(v).strip().lower()
    if s in ("true", "1", "yes", "on"):
        return True, True
    if s in ("false", "0", "no", "off"):
        return False, True
    return None, False


def default_px(kind: str, root: str) -> tuple[str, str]:
    """送單價格預設：TXF、MXF、TMF → (mkp, mkp)；其他期貨與股票 → (ask1, bid1)。"""
    if kind == KIND_FUTURE and sessions.norm_root(root) in MKP_DEFAULT_ROOTS:
        return "mkp", "mkp"
    return "ask1", "bid1"


def from_dict(d: Any) -> GridSpec:
    """寬鬆讀入（存檔、畫面送來的 JSON）。不認得的欄位略過；讀不懂的值用預設值並記進 parse_errors。
    stop_keep 沒給時照方向帶（做多 keep、做空 all）；沒有夜盤的期貨 day_only 固定 True。"""
    d = d if isinstance(d, dict) else {}
    names = {f.name: f for f in fields(GridSpec)}
    base = GridSpec()
    kw: dict[str, Any] = {}
    bad: list[str] = []
    for k, v in d.items():
        if k not in names:
            continue
        if k in _DEC_FIELDS:
            x, ok = _to_dec(v)
            if not ok:
                bad.append(k)
                continue
            if x is None and k not in _NULLABLE:
                continue
            kw[k] = x
        elif k in _INT_FIELDS or k == "source_qty":
            x, ok = _to_int(v)
            if not ok:
                bad.append(k)
                continue
            if x is None and k not in _NULLABLE:
                continue
            kw[k] = x
        elif k in _BOOL_FIELDS:
            x, ok = _to_bool(v)
            if not ok:
                bad.append(k)
                continue
            if x is not None:
                kw[k] = x
        else:
            kw[k] = "" if v is None else str(v).strip()
    spec = replace(base, **kw)
    if spec.kind == KIND_FUTURE:
        spec.code = spec.code.upper()
        spec.month = (parse_month(spec.month) or spec.month).upper() if spec.month else "R1"
    if "stop_keep" not in kw or spec.stop_keep not in STOP_KEEP_CHOICES:
        spec.stop_keep = "all" if spec.direction == SHORT else "keep"
    if "px_buy" not in kw and "px_sell" not in kw:
        spec.px_buy, spec.px_sell = default_px(spec.kind, spec.code)
    _normalize(spec)
    spec._parse_errors = bad   # type: ignore[attr-defined]
    return spec


def _normalize(spec: GridSpec) -> None:
    """固定值：股票沒有到期、夜盤；沒有夜盤的期貨只做日盤。"""
    if spec.kind == KIND_FUTURE and not sessions.has_night(spec.code):
        spec.day_only = True


def to_dict(spec: GridSpec) -> dict:
    out: dict[str, Any] = {}
    for f in fields(GridSpec):
        v = getattr(spec, f.name)
        out[f.name] = dstr(v) if isinstance(v, Decimal) else v
    return out


def new_spec(kind: str, code: str = "", direction: str = LONG, **kw: Any) -> GridSpec:
    """新網格：照商品帶預設值（送單價格、停損保留、只做日盤）。kw 可以覆蓋任何欄位。"""
    d: dict[str, Any] = {"kind": kind, "code": code, "direction": direction}
    d.update(kw)
    return from_dict(d)


def defaults_for(kind: str, root: str = "", direction: str = LONG) -> dict:
    """新網格表單的預設值（整份設定的 dict）。"""
    return to_dict(new_spec(kind, root, direction))


def eff_day_only(spec: GridSpec) -> bool:
    """實際上是不是只做日盤：股票、沒有夜盤的期貨一律是。"""
    return spec.kind == KIND_STOCK or bool(spec.day_only) or not sessions.has_night(spec.code)


def eff_stop_keep(spec: GridSpec) -> str:
    if spec.stop_keep in STOP_KEEP_CHOICES:
        return spec.stop_keep
    return "all" if spec.direction == SHORT else "keep"


def rule_of(spec: GridSpec, info: Any = None) -> TickRule | None:
    """跳動單位規則：有合約資料用 ticks.rule_for；沒有時股票照代號（00 開頭用 ETF 表）、期貨只認台指／電子／金融。"""
    if info is not None:
        try:
            return rule_for(info)
        except (TickError, AttributeError):
            return None
    if spec.kind == KIND_STOCK:
        return ETF_RULE if is_etf_code(spec.code) else STOCK_RULE
    tick = INDEX_FUT_TICK.get(spec.root)
    return TickRule(fixed=tick, name=spec.root) if tick is not None else None


# ── 欄位名稱與顯示 ────────────────────────────────────────────────────────

_CHOICE_LABEL = {
    "direction": {LONG: "做多", SHORT: "做空"},
    "expiry": {"settle": "到期結算換月", "roll": "自動轉倉", "remind": "只提醒"},
    "stop_keep": {"keep": "保留的留著", "all": "保留的一起出場"},
    "stop_how": {"sure": "一定成交的送法", "price": "照送單價格"},
    "source": {"own": "網格自己買", "account": "帳上原有的算進來"},
    "fill_when": {"now": "啟動就補", "price": "到價才補"},
    "chase": {"chase": "追價", "wait": "不追"},
    "roll_chase": {"chase": "追價", "wait": "不追"},
    "shift_on_roll": {"none": "格價不變", "spread": "照近遠月價差平移"},
    "exr_mode": {"auto": "自動往下移、確認後才交易", "keep": "照原格價、只暫停提醒"},
    "roll_from": {"days": "結算日前幾個交易日", "date": "指定日期"},
    "roll_cond": {"none": "時間到就轉", "cost": "轉倉多付點數 ≤ N", "diff": "遠月減近月 ≤ N",
                  "abs": "兩個月份相差 ≤ N"},
    "roll_check": {"once": "到了就一口氣轉完", "each": "每一筆都重看"},
    "roll_order": {"close_first": "先平近月再建遠月", "open_first": "先建遠月再平近月"},
    "roll_deadline": {"settle": "剩下的讓它結算、換月補回", "force": "時間到改用一定成交的送法",
                      "stop": "13:25 停下來提醒"},
    "month": {"R1": "近月", "R2": "次月"},
}

_BASE_LABEL = {
    "id": "編號", "name": "名稱", "kind": "商品種類", "code": "商品", "month": "月份", "direction": "方向",
    "upper": "上界", "lower": "下界", "grids": "格數", "stop_on": "停損", "stop_price": "停損價",
    "stop_keep": "停損時保留的", "stop_how": "停損送法", "expiry": "到期", "day_only": "只做日盤",
    "source": "部位從哪來", "fill_when": "什麼時候補", "px_buy": "送單價格：買進用", "px_sell": "送單價格：賣出用",
    "px_ticks": "再讓幾檔", "chase": "沒成交", "chase_secs": "每幾秒重掛", "chase_max": "最多追幾次",
    "wait_alert_min": "掛著幾分鐘沒成交就提醒", "per_side": "每邊預掛幾格", "shift_on_roll": "換月後格價",
    "exr_mode": "除權息", "roll_from": "轉倉從哪天開始", "roll_days": "結算日前幾個交易日", "roll_date": "轉倉日期",
    "roll_time": "幾點起", "roll_cond": "轉倉條件", "roll_n": "N 點", "roll_check": "條件怎麼看",
    "roll_px_buy": "轉倉送單價格：買進用", "roll_px_sell": "轉倉送單價格：賣出用", "roll_px_ticks": "轉倉再讓幾檔",
    "roll_chase": "轉倉沒成交", "roll_chase_secs": "轉倉每幾秒重掛", "roll_chase_max": "轉倉最多追幾次",
    "roll_lots": "轉倉每筆幾口", "roll_gap_secs": "成交後隔幾秒送下一筆", "roll_order": "轉倉順序",
    "roll_deadline": "到結算日還沒轉完", "roll_force_time": "幾點起改用一定成交", "remind_days": "結算日前幾個交易日提醒",
}


def field_label(name: str, spec: GridSpec | None = None) -> str:
    """白話欄名（張／口、跌到／漲到 依商品與方向換）。"""
    kind = spec.kind if spec is not None else KIND_FUTURE
    u = unit(kind)
    short = spec is not None and spec.direction == SHORT
    if name == "lots":
        return f"每格{u}數"
    if name == "keep":
        return f"保留{u}數"
    if name == "source_qty":
        return f"帳上原有的要算幾{u}"
    if name == "fill_price":
        return "漲到多少才補" if short else "跌到多少才補"
    return _BASE_LABEL.get(name, name)


def _choice_labels(name: str, spec: GridSpec) -> dict:
    if name in ("px_buy", "px_sell", "roll_px_buy", "roll_px_sell"):
        return dict(PX_LABEL)
    lab = dict(_CHOICE_LABEL.get(name, {}))
    if name == "fill_when":
        lab["price"] = "漲到多少才補" if spec.direction == SHORT else "跌到多少才補"
    return lab


def visible_fields(spec: GridSpec, info: Any = None) -> dict:
    """畫面要顯示的欄位（DESIGN §14）：
    - main：主畫面（一屏看完）；roll：到期選「自動轉倉」才有的轉倉欄位；advanced：「進階」裡的欄位。
    - choices：各選擇欄位可以選的值（股票沒有做空、沒有範圍市價）；labels：白話欄名與選項名（只有看得到的欄位）。
    停損關掉：只有 stop_on 這個開關，沒有停損價、保留、送法，也沒有任何停損文字。"""
    fut = spec.kind == KIND_FUTURE
    root = spec.root or sessions.norm_root(getattr(info, "root", "") or getattr(info, "code", "") or "")
    night_ok = fut and sessions.has_night(root)
    main = ["name", "code"]
    if fut:
        main.append("month")
    main += ["direction", "upper", "lower", "grids", "lots", "keep", "stop_on"]
    if spec.stop_on:
        main.append("stop_price")
    if fut:
        main.append("expiry")
        if spec.expiry == "remind":
            main.append("remind_days")
        if night_ok:
            main.append("day_only")
    roll: list[str] = []
    if fut and spec.expiry == "roll":
        roll.append("roll_from")
        roll.append("roll_date" if spec.roll_from == "date" else "roll_days")
        roll += ["roll_time", "roll_cond"]
        if spec.roll_cond != "none":
            roll += ["roll_n", "roll_check"]
        roll += ["roll_px_buy", "roll_px_sell", "roll_px_ticks", "roll_chase"]
        if spec.roll_chase == "chase":
            roll += ["roll_chase_secs", "roll_chase_max"]
        roll += ["roll_lots", "roll_gap_secs", "roll_order", "roll_deadline"]
        if spec.roll_deadline == "force":
            roll.append("roll_force_time")
    adv: list[str] = []
    if spec.stop_on:
        adv += ["stop_keep", "stop_how"]
    adv.append("source")
    if spec.source == "account":
        adv.append("source_qty")
    adv.append("fill_when")
    if spec.fill_when == "price":
        adv.append("fill_price")
    adv += ["px_buy", "px_sell", "px_ticks", "chase"]
    if spec.chase == "chase":
        adv += ["chase_secs", "chase_max"]
    if spec.chase == "wait" or (fut and spec.expiry == "roll" and spec.roll_chase == "wait"):
        adv.append("wait_alert_min")
    adv.append("per_side")
    if fut and spec.expiry in ("settle", "roll"):
        adv.append("shift_on_roll")
    if not fut:
        adv.append("exr_mode")
    px = list(PX_ALL if fut else PX_STOCK)
    all_choices = {
        "direction": [LONG, SHORT] if fut else [LONG],
        "month": ["R1", "R2"],
        "expiry": list(EXPIRY_CHOICES), "stop_keep": list(STOP_KEEP_CHOICES), "stop_how": list(STOP_HOW_CHOICES),
        "source": list(SOURCE_CHOICES), "fill_when": list(FILL_WHEN_CHOICES),
        "px_buy": px, "px_sell": px, "roll_px_buy": list(PX_ALL), "roll_px_sell": list(PX_ALL),
        "chase": list(CHASE_CHOICES), "roll_chase": list(CHASE_CHOICES), "shift_on_roll": list(SHIFT_CHOICES),
        "exr_mode": list(EXR_CHOICES), "roll_from": list(ROLL_FROM_CHOICES), "roll_cond": list(ROLL_COND_CHOICES),
        "roll_check": list(ROLL_CHECK_CHOICES), "roll_order": list(ROLL_ORDER_CHOICES),
        "roll_deadline": list(ROLL_DEADLINE_CHOICES),
    }
    shown = main + roll + adv
    choices = {k: v for k, v in all_choices.items() if k in shown}
    labels: dict[str, Any] = {}
    for k in shown:
        labels[k] = field_label(k, spec)
        if k in choices:
            labels[f"{k}:choices"] = {c: _choice_labels(k, spec).get(c, c) for c in choices[k]}
    return {"main": main, "roll": roll, "advanced": adv, "choices": choices, "labels": labels}


def label(spec: GridSpec, product_name: str = "", month_text: str = "") -> str:
    """網格的一句話名稱：期貨「微台 12月 做多」（month_text 沒給時 R1＝近月、R2＝次月）；股票「2330 台積電 做多」。
    有自訂名稱就用自訂名稱取代商品名。"""
    dword = "做空" if spec.direction == SHORT else "做多"
    if spec.kind == KIND_FUTURE:
        base = spec.name or product_name or catalog.short_name(spec.root, product_name) or spec.code
        mt = month_text
        if not mt:
            m = (spec.month or "").upper()
            mt = {"R1": "近月", "R2": "次月"}.get(m) or catalog.month_label(m)
        return " ".join(x for x in (base, mt, dword) if x)
    base = spec.name or f"{spec.code} {product_name}".strip()
    return " ".join(x for x in (base, dword) if x)


# ── 執行中可以改哪些 ──────────────────────────────────────────────────────

LIVE_EDITABLE = frozenset({"name", "px_buy", "px_sell", "px_ticks", "chase", "chase_secs", "chase_max",
                           "wait_alert_min", "per_side", "stop_on", "stop_price", "stop_keep", "stop_how", "day_only",
                           "expiry", "remind_days", "exr_mode", "shift_on_roll", *ROLL_FIELDS})
STRUCTURAL = frozenset({"id", "kind", "code", "month", "direction", "upper", "lower", "grids", "lots", "keep",
                        "source", "source_qty", "fill_when", "fill_price"})
ROLL_LOCKED = frozenset({"expiry", "remind_days", *ROLL_FIELDS})


def changed_fields(old: GridSpec, new: GridSpec) -> list[str]:
    """兩份設定不一樣的欄位（照欄位順序）。Decimal 比數值（46000 與 46000.0 算一樣）。"""
    out = []
    for f in fields(GridSpec):
        a, b = getattr(old, f.name), getattr(new, f.name)
        if a != b:
            out.append(f.name)
    return out


def diff_needs_stop(old: GridSpec, new: GridSpec) -> list[str]:
    """改了哪些「要先停止才能改」的結構欄位（空的＝可以直接生效）。"""
    return [k for k in changed_fields(old, new) if k in STRUCTURAL]


def diff_locked_by_roll(old: GridSpec, new: GridSpec) -> list[str]:
    """轉倉已經開始時不能改的欄位（到期方式、roll_*、remind_days）改了哪些。"""
    return [k for k in changed_fields(old, new) if k in ROLL_LOCKED]


def edit_problems(old: GridSpec, new: GridSpec, *, running: bool = False, rolling: bool = False) -> list[str]:
    """存檔前的檢查：執行中改了結構欄位、轉倉中改了到期設定 → 白話訊息（空的＝可以存）。"""
    msgs: list[str] = []
    if running:
        ch = diff_needs_stop(old, new)
        if ch:
            msgs.append("要先停止網格才能改：" + "、".join(field_label(k, new) for k in ch))
    if rolling:
        ch = diff_locked_by_roll(old, new)
        if ch:
            msgs.append("轉倉已經開始，不能改：" + "、".join(field_label(k, new) for k in ch))
    return msgs


# ── 驗證 ──────────────────────────────────────────────────────────────────

def _fmt(d: Decimal | None) -> str:
    if d is None:
        return ""
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


def _in_range(v: Any, lo: int, hi: int) -> bool:
    return isinstance(v, int) and not isinstance(v, bool) and lo <= v <= hi


def validate(spec: GridSpec, info: Any = None, price: Any = None) -> tuple[list[str], list[str]]:
    """§3.1 的驗證。info＝持有月份（或股票）的 ContractInfo（可省略；省略時跳動單位用代號推、不檢查漲跌停）；
    price＝現價（可省略；有給才寫範圍外、停損外側的提醒）。回 (errors, warnings)。"""
    errs: list[str] = []
    warns: list[str] = []
    fut = spec.kind == KIND_FUTURE
    u = unit(spec.kind)
    short = spec.direction == SHORT
    for k in spec.parse_errors:
        errs.append(f"{field_label(k, spec)}的值看不懂")
    if spec.kind not in KINDS:
        errs.append("商品種類不對（只能是股票或期貨）")
        return errs, warns
    if not spec.code:
        errs.append("請選商品")
    if len(spec.name or "") > NAME_MAX:
        errs.append(f"名稱最多 {NAME_MAX} 個字")
    if spec.direction not in DIRECTIONS:
        errs.append("方向只能是做多或做空")
    elif not fut and short:
        errs.append("股票只能做多")
    if fut and not parse_month(spec.month):
        errs.append("月份要選近月、次月或指定月份（例 202612）")

    # 上下界與格價
    lo, hi = spec.lower, spec.upper
    if hi is None:
        errs.append("請填上界")
    elif hi <= 0:
        errs.append("上界要大於 0")
    if lo is None:
        errs.append("請填下界")
    elif lo <= 0:
        errs.append("下界要大於 0")
    range_ok = lo is not None and hi is not None and lo > 0 and hi > 0
    if range_ok and lo >= hi:
        errs.append("下界要小於上界")
        range_ok = False
    grids_ok = _in_range(spec.grids, *GRIDS_RANGE)
    if not grids_ok:
        errs.append(f"格數要是 {GRIDS_RANGE[0]}～{GRIDS_RANGE[1]} 的整數")
    if not _in_range(spec.lots, 1, lots_max(spec.kind)):
        errs.append(f"每格{u}數要是 1～{lots_max(spec.kind)} 的整數")
    if not _in_range(spec.keep, *KEEP_RANGE):
        errs.append(f"保留{u}數要是 {KEEP_RANGE[0]}～{KEEP_RANGE[1]} 的整數")
    rule = rule_of(spec, info)
    levels = None
    if range_ok and grids_ok:
        if rule is None:
            warns.append("還沒有合約資料，跳動單位沒有檢查")
        else:
            from . import core   # 延後載入（core 也用這個模組）
            try:
                levels = core.build_levels(spec, rule)
            except core.GridError as e:
                errs.append(str(e))

    # 送單價格
    px_ok = PX_ALL if fut else PX_STOCK
    for k in ("px_buy", "px_sell"):
        v = getattr(spec, k)
        if v not in PX_ALL:
            errs.append(f"{field_label(k, spec)}不對")
        elif v not in px_ok:
            errs.append("股票不能選範圍市價")
    if not _in_range(spec.px_ticks, *PX_TICKS_RANGE):
        errs.append(f"再讓幾檔要是 {PX_TICKS_RANGE[0]}～{PX_TICKS_RANGE[1]}")
    if spec.chase not in CHASE_CHOICES:
        errs.append("沒成交要選追價或不追")
    if not _in_range(spec.chase_secs, *CHASE_SECS_RANGE):
        errs.append(f"每幾秒重掛要是 {CHASE_SECS_RANGE[0]}～{CHASE_SECS_RANGE[1]} 秒")
    if not _in_range(spec.chase_max, *CHASE_MAX_RANGE):
        errs.append(f"最多追幾次要是 {CHASE_MAX_RANGE[0]}～{CHASE_MAX_RANGE[1]} 次")
    if not _in_range(spec.wait_alert_min, *WAIT_ALERT_RANGE):
        errs.append(f"掛著幾分鐘沒成交就提醒要是 {WAIT_ALERT_RANGE[0]}～{WAIT_ALERT_RANGE[1]} 分鐘")
    if not _in_range(spec.per_side, *PER_SIDE_RANGE):
        errs.append(f"每邊預掛幾格要是 {PER_SIDE_RANGE[0]}～{PER_SIDE_RANGE[1]} 格")

    # 停損
    if not isinstance(spec.stop_on, bool):
        errs.append("停損開關的值看不懂")
    if spec.stop_on:
        sp = spec.stop_price
        if sp is None:
            errs.append("停損開著，請填停損價")
        elif sp <= 0:
            errs.append("停損價要大於 0")
        elif not short and lo is not None and sp > lo:
            errs.append("做多的停損價要小於或等於下界")
        elif short and hi is not None and sp < hi:
            errs.append("做空的停損價要大於或等於上界")
        if spec.stop_keep not in STOP_KEEP_CHOICES:
            errs.append("停損時保留的要不要一起出場，設定不對")
        if spec.stop_how not in STOP_HOW_CHOICES:
            errs.append("停損送法設定不對")

    # 部位來源與補部位
    if spec.source not in SOURCE_CHOICES:
        errs.append("部位從哪來的設定不對")
    if spec.source == "account" and spec.source_qty is not None and not _in_range(spec.source_qty, 0, SOURCE_QTY_MAX):
        errs.append(f"帳上原有的要算幾{u}要是 0 以上的整數")
    fill_word = "漲到多少才補" if short else "跌到多少才補"
    if spec.fill_when not in FILL_WHEN_CHOICES:
        errs.append("什麼時候補的設定不對")
    elif spec.fill_when == "price":
        fp = spec.fill_price
        if fp is None:
            errs.append(f"請填{fill_word}")
        elif fp <= 0:
            errs.append(f"{fill_word}的價格要大於 0")
        else:
            up = getattr(info, "limit_up", None) if info is not None else None
            dn = getattr(info, "limit_down", None) if info is not None else None
            band = f"（{_fmt(dn)}～{_fmt(up)}）"
            if (dn is not None and fp < dn and not short) or (up is not None and fp > up and short):
                warns.append(f"{fill_word}的價格不在今天漲跌停能掛的範圍{band}，今天不會掛")
            elif (up is not None and fp > up and not short) or (dn is not None and fp < dn and short):
                word = "漲停" if not short else "跌停"
                warns.append(f"{fill_word}的價格超過今天的漲跌停{band}，會用{word}價掛（等於馬上補）")
            if range_ok and (fp < lo or fp > hi):
                warns.append(f"{fill_word}的價格在網格範圍外")

    # 其他
    if spec.shift_on_roll not in SHIFT_CHOICES:
        errs.append("換月後格價的設定不對")
    if spec.exr_mode not in EXR_CHOICES:
        errs.append("除權息的設定不對")
    if fut:
        if spec.expiry not in EXPIRY_CHOICES:
            errs.append("到期的設定不對")
        if not isinstance(spec.day_only, bool):
            errs.append("只做日盤的值看不懂")
        if spec.expiry == "remind" and not _in_range(spec.remind_days, *REMIND_DAYS_RANGE):
            errs.append(f"結算日前幾個交易日提醒要是 {REMIND_DAYS_RANGE[0]}～{REMIND_DAYS_RANGE[1]}")
        if spec.expiry == "roll":
            errs += _roll_errors(spec, info, warns)

    # 提醒（不擋）
    cap = per_order_cap(spec.kind)
    if grids_ok and _in_range(spec.lots, 1, lots_max(spec.kind)) and _in_range(spec.keep, *KEEP_RANGE):
        qmax = spec.grids * spec.lots + spec.keep
        if qmax > cap:
            warns.append(f"一開始要補的量可能超過每筆上限 {cap} {u}，會自動拆成多筆")
    p, ok = _to_dec(price)
    if ok and p is not None and p > 0:
        if levels and spec.fill_when == "now":
            from . import core
            k = core.cell(levels, p, spec.direction)
            q_now = core.target(spec, k)
            word = "賣出" if short else "買進"
            if p < levels[0] or p > levels[-1]:
                warns.append(f"現價 {_fmt(p)} 在網格範圍外，開始後會先{word} {q_now} {u}" if q_now > 0
                             else f"現價 {_fmt(p)} 在網格範圍外，要等價格回到範圍內才開始交易")
        if spec.stop_on and spec.stop_price is not None:
            if (not short and p <= spec.stop_price) or (short and p >= spec.stop_price):
                warns.append("現價已經在停損價外側，現在不能開始")
    return errs, warns


ROLL_DATE_EMPTY = "指定日期已經用過（或還沒填）：這個月不會自動轉倉，要轉請填新日期"


def _roll_errors(spec: GridSpec, info: Any, warns: list[str] | None = None) -> list[str]:
    """轉倉欄位的錯誤（擋存檔）；只要提醒的寫進 warns。"""
    errs: list[str] = []
    settle = getattr(info, "last_trading_date", None) if info is not None else None
    if spec.roll_from not in ROLL_FROM_CHOICES:
        errs.append("轉倉從哪天開始的設定不對")
    elif spec.roll_from == "days":
        if not _in_range(spec.roll_days, *ROLL_DAYS_RANGE):
            errs.append(f"結算日前幾個交易日要是 {ROLL_DAYS_RANGE[0]}～{ROLL_DAYS_RANGE[1]}")
    elif str(spec.roll_date or "").strip() == "":
        # 指定日期只用一次：轉完或到期引擎會清掉（DESIGN §8.2）。清掉的日期不能讓別的欄位存不了、網格開始不了，只提醒
        if warns is not None:
            warns.append(ROLL_DATE_EMPTY)
    else:
        rd = parse_date(spec.roll_date)
        if rd is None:
            errs.append("轉倉日期要寫成 YYYY-MM-DD")
        elif settle is not None and rd >= settle:
            errs.append(f"轉倉日期要早於結算日（{settle.month}/{settle.day}）")
    t = parse_hhmm(spec.roll_time)
    if t is None:
        errs.append("轉倉幾點起要寫成 HH:MM")
    else:
        night_ok = sessions.has_night(spec.code) and not eff_day_only(spec)
        night_from = (sessions.SFUT_NIGHT_CONT if spec.root in sessions.NIGHT_STOCK_FUT
                      else sessions.FUT_NIGHT_CONT)
        in_day = DAY_CONT[0] <= t < DAY_CONT[1]
        in_night = night_ok and t >= night_from
        if not (in_day or in_night):
            if night_ok:
                errs.append(f"轉倉幾點起要在日盤 08:45～13:45 或夜盤 {night_from.strftime('%H:%M')}～23:59 之內")
            else:
                errs.append("轉倉幾點起要在日盤 08:45～13:45 之內")
        elif spec.roll_from == "days" and spec.roll_days == 0 and not t < EXPIRE_CLOSE:
            errs.append("結算日當天的轉倉時間要早於 13:30")
    if spec.roll_cond not in ROLL_COND_CHOICES:
        errs.append("轉倉條件的設定不對")
    elif spec.roll_cond != "none":
        n = spec.roll_n
        if not isinstance(n, Decimal):
            errs.append("N 點要是數字")
        elif abs(n) > ROLL_N_MAX:
            errs.append("N 點太大")
        elif spec.roll_cond == "abs" and n < 0:
            errs.append("兩個月份相差的 N 點不能是負的")
        if spec.roll_check not in ROLL_CHECK_CHOICES:
            errs.append("條件怎麼看的設定不對")
    for k in ("roll_px_buy", "roll_px_sell"):
        if getattr(spec, k) not in PX_ALL:
            errs.append(f"{field_label(k, spec)}不對")
    if not _in_range(spec.roll_px_ticks, *PX_TICKS_RANGE):
        errs.append(f"轉倉再讓幾檔要是 {PX_TICKS_RANGE[0]}～{PX_TICKS_RANGE[1]}")
    if spec.roll_chase not in CHASE_CHOICES:
        errs.append("轉倉沒成交要選追價或不追")
    if not _in_range(spec.roll_chase_secs, *CHASE_SECS_RANGE):
        errs.append(f"轉倉每幾秒重掛要是 {CHASE_SECS_RANGE[0]}～{CHASE_SECS_RANGE[1]} 秒")
    if not _in_range(spec.roll_chase_max, *CHASE_MAX_RANGE):
        errs.append(f"轉倉最多追幾次要是 {CHASE_MAX_RANGE[0]}～{CHASE_MAX_RANGE[1]} 次")
    if not _in_range(spec.roll_lots, *ROLL_LOTS_RANGE):
        errs.append(f"轉倉每筆幾口要是 {ROLL_LOTS_RANGE[0]}～{ROLL_LOTS_RANGE[1]}")
    if not _in_range(spec.roll_gap_secs, *ROLL_GAP_RANGE):
        errs.append(f"成交後隔幾秒送下一筆要是 {ROLL_GAP_RANGE[0]}～{ROLL_GAP_RANGE[1]} 秒")
    if spec.roll_order not in ROLL_ORDER_CHOICES:
        errs.append("轉倉順序的設定不對")
    if spec.roll_deadline not in ROLL_DEADLINE_CHOICES:
        errs.append("到結算日還沒轉完的設定不對")
    elif spec.roll_deadline == "force":
        ft = parse_hhmm(spec.roll_force_time)
        if ft is None:
            errs.append("幾點起改用一定成交要寫成 HH:MM")
        elif not (DAY_CONT[0] <= ft < EXPIRE_CLOSE):
            errs.append("幾點起改用一定成交要在 08:45 之後、13:30 之前")
    return errs


# ── 模組設定 ──────────────────────────────────────────────────────────────

@dataclass
class Settings:
    """模組設定（DESIGN §3.2，settings.json，全機共用）。"""
    order_cap: int = 1000           # 本模組一天最多送幾筆委託（刪單不算）
    acct_cap: int = 300             # 本模組一天最多幾次帳務查詢
    acct_total_stop: int = 2000     # 整台到這個數就停本模組的自動帳務查詢
    subs_total_cap: int = 185       # 整台行情訂閱到這個數就不再加


SETTINGS_RANGE = {"order_cap": (1, 10000), "acct_cap": (10, 3000), "acct_total_stop": (100, 2900),
                  "subs_total_cap": (10, 200)}
SETTINGS_LABEL = {"order_cap": "一天最多送幾筆委託", "acct_cap": "本模組一天最多幾次帳務查詢",
                  "acct_total_stop": "整台帳務查詢到幾次就停自動查詢", "subs_total_cap": "整台行情訂閱上限"}


def settings_from_dict(d: Any) -> Settings:
    """寬鬆讀入：讀不懂的欄位用預設值。"""
    d = d if isinstance(d, dict) else {}
    s = Settings()
    for k in SETTINGS_RANGE:
        if k in d:
            v, ok = _to_int(d.get(k))
            if ok and v is not None:
                setattr(s, k, v)
    return s


def settings_to_dict(s: Settings) -> dict:
    return {f.name: getattr(s, f.name) for f in fields(Settings)}


def validate_settings(s: Settings) -> list[str]:
    errs = []
    for k, (lo, hi) in SETTINGS_RANGE.items():
        if not _in_range(getattr(s, k), lo, hi):
            errs.append(f"{SETTINGS_LABEL[k]}要是 {lo}～{hi}")
    if not errs and s.acct_cap > s.acct_total_stop:
        errs.append("本模組的帳務查詢上限不能比整台停止的數字大")
    return errs
