"""紙上撮合（env='paper'）：記憶體裡的「交易所＋券商」模擬器。

兩種用途：
1. 引擎測試（假時鐘）：可控制價格、成交、券商拒絕、逾時、回報延遲／遺失／重複、手動刪改單、收盤失效、換日。
2. 視窗的「離線演練」：不登入永豐，價格由 RandomWalkFeeder 隨機漫步產生（見 make_demo_broker()）。

撮合（簡化：不模擬委託簿，只看最新成交價）
- feed_price(code, price) 設定最新成交價並撮合掛著的限價單：買單「成交價 ≤ 限價」、賣單「成交價 ≥ 限價」就成交
  （rules['fill_on_touch']=False 時要穿價才成交）。成交價＝委託價；rules['gap_improve']=True 時改用這次的
  成交價（模擬開盤集合競價、跳空時的價格改善）。
- 下單當下就可成交（買：限價 ≥ 現價；賣：限價 ≤ 現價）→ 立刻以「現價」成交（價格改善）。
  還沒有現價（盤前、roll_day() 換日後第一次 feed_price 之前）就先掛著。
- rules['liquidity']＝每次撮合、每筆委託最多成交幾張（口），測部分成交用（None＝不限）。
- IOC：下單當下能成交的先成交，剩下的刪除（送 Cancel 事件）；FOK：能全部成交才成交，否則全部刪除；
  市價（MKT／MKP）：以現價成交，其餘刪除（IOC 語意；order_type=FOK 時為 FOK 語意）。

拒絕（仿真實券商）：PlaceResult(ok=False, msg=原因)＋OrderEvent(op='New', ok=False)，sync_orders 裡是 status='Failed'。
原因字串見 MSG_* 常數與 _validate*()。

事件（經 Broker.emit 送給引擎；送出順序＝產生順序）
- 接受委託 OrderEvent(op='New', ok=True)；每次成交 DealEvent（exchange_seq 唯一、event_id='paper:<n>'）；
  刪單（本程式、手動、IOC/FOK/市價剩餘）OrderEvent(op='Cancel')；手動改價／減量 op='UpdatePrice'／'UpdateQty'。
- rules['defer_events']=True：委託／成交事件先暫存，flush() 才送（可指定成交先於委託、倒序、只送前 n 筆）。
- rules['drop_deals']=n：接下來 n 筆成交回報不送（成交照算，sync_orders 看得到）→ 測同步補救。
- rules['dup_deals']=n：接下來 n 筆成交回報送兩次（同一個 event_id）→ 測去重。
- disconnect() 斷線期間的委託／成交／行情事件預設遺失（rules['lose_events_when_down']），跟真的一樣不補送。
- 時段結束 end_session()：還掛著的 ROD 單失效，**不送任何事件**（跟真的交易所一樣），sync_orders 才看得到。
- rules['exchange_limits']＝{代號: (跌停, 漲停)}：交易所**真正**的漲跌幅（例：夜盤用日盤結算價算的），限價超出就退
  「價格超過漲跌幅範圍」，合約資料（limit_up／limit_down）不變——模擬「合約資料的漲停價還是日盤的」（期貨補初始部位 2026-10-05）；
  範圍市價不看價格，照常以現價成交。refresh_contracts(kind) 只記次數（stats['contract_reloads']），rules['refresh_fail'] 時回 False。
- rules['async_reject']=True：被拒絕的委託像真的券商（模擬環境實測 2026-10-02：退單是非同步回報）——place() 回
  PlaceResult(ok=True, status='PendingSubmit')，失敗只在 OrderEvent(op='New', ok=False) 與 sync_orders 的 status='Failed'
  （期貨補初始部位 2026-10-05 審查：同一輪拆成幾筆全部送出後才一起被退）。預設 False＝下單當下就回 ok=False（照舊）。
- rules['market_fill']＝{代號: n 或 [n1, n2, …]}：範圍市價／市價（MKP／MKT）每一筆最多成交幾口——n＝每一筆都最多 n；
  list＝照送單順序每一筆各自的上限（0＝這一筆完全不成交），用完就不限（照 liquidity）；換一個新的 list 從頭算。
  限價單不受影響。轉倉限價 2026-10-21：重現模擬環境「IOC 範圍市價成交回報一筆一筆來（1、1、1、1、2、2、6…口）」。

執行緒：所有狀態由一把鎖保護；事件一律在放開狀態鎖之後、依產生順序送出。feed_price 可在餵價執行緒呼叫，
同時引擎執行緒呼叫 place／cancel。
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import math
import random
import re
import threading
import zlib
from collections import deque
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Callable, Iterable

from .broker_base import Broker, BrokerError, LoginError
from .models import (BUY, COND_CASH, COND_MARGIN, COND_SHORT, KIND_FUTURE, KIND_STOCK, OC_COVER, OC_NEW, SELL,
                     ContractInfo, D, DealEvent, LiveOrder, OrderEvent, OrderSnapshot, PlaceResult, PositionRow,
                     Quote, SessionEvent, TickEvent, order_tag)
from .ticks import ETF_RULE, STOCK_RULE, TickError, TickRule, is_etf_code, rule_for

__all__ = ["BrokerPaper", "RandomWalkFeeder", "make_demo_broker", "paper_selftest", "DEFAULT_RULES",
           "MSG_TICK", "MSG_LIMIT", "MSG_CASH_SELL", "MSG_MARGIN_SELL", "MSG_NOT_DAYTRADE", "MSG_NO_SHORT",
           "MSG_COVER", "MSG_NO_MARGIN", "MSG_SHORT_COVER", "MSG_BELOW_REF", "MSG_QTY", "MSG_QTY_MAX",
           "MSG_SIDE", "MSG_COND", "MSG_TYPE", "MSG_NO_CONTRACT", "MSG_SUSPENDED", "MSG_NOT_CONNECTED", "MSG_TIMEOUT",
           "MSG_CANNOT_CANCEL", "MSG_NO_ORDER", "MSG_REJECT_DEFAULT", "MSG_IOC_CANCEL", "MSG_FOK_CANCEL",
           "MSG_MKT_CANCEL", "MSG_NO_PRICE", "MSG_EXPIRED"]

# ── Shioaji 的委託狀態字串（OrderSnapshot.status） ─────────────────────────
SJ_SUBMITTED = "Submitted"
SJ_PARTFILLED = "PartFilled"
SJ_FILLED = "Filled"
SJ_CANCELLED = "Cancelled"
SJ_FAILED = "Failed"

# ── 拒絕／訊息（前七個是規格指定的字串，引擎測試會直接比對） ──────────────
MSG_TICK = "價格檔數錯誤"
MSG_LIMIT = "價格超過漲跌幅範圍"
MSG_CASH_SELL = "集保賣出餘股數不足"
MSG_MARGIN_SELL = "融資賣出數量超過可賣"
MSG_NOT_DAYTRADE = "該商品非當沖"
MSG_NO_SHORT = "暫停融券"
MSG_COVER = "平倉口數超過"
# 以下是額外的檢查（真實券商也會擋；文字為演練自訂）
MSG_NO_MARGIN = "暫停融資"
MSG_SHORT_COVER = "融券回補數量超過"
MSG_BELOW_REF = "平盤下不得融券賣出"
MSG_QTY = "委託數量錯誤"
MSG_QTY_MAX = "委託數量超過單筆上限"
MSG_SIDE = "買賣值有錯"
MSG_COND = "交易條件值有錯"
MSG_TYPE = "委託類別值有錯"
MSG_NO_CONTRACT = "查無此商品"
MSG_SUSPENDED = "該商品暫停交易"
MSG_NOT_CONNECTED = "尚未登入（紙上撮合）"
MSG_TIMEOUT = "連線逾時，請再確認委託狀態（演練）"
MSG_CANNOT_CANCEL = "無法刪單：委託已成交或已刪除"
MSG_NO_ORDER = "無原委託內容"
MSG_REJECT_DEFAULT = "委託失敗（演練）"
MSG_IOC_CANCEL = "IOC 未成交部分已刪除"
MSG_FOK_CANCEL = "FOK 無法全部成交，已刪除"
MSG_MKT_CANCEL = "市價委託未成交部分已刪除"
MSG_NO_PRICE = "尚無成交價，市價委託已刪除"
MSG_EXPIRED = "時段結束，委託失效"

PT_MARKET = ("MKT", "MKP")
PRICE_TYPES = ("LMT", "MKT", "MKP")
ORDER_TYPES = ("ROD", "IOC", "FOK")
FUT_CONDS = (OC_NEW, OC_COVER, "Auto", "DayTrade")
STOCK_CONDS = (COND_CASH, COND_MARGIN, COND_SHORT)

DEFAULT_RULES: dict[str, Any] = {
    "aliases": {},                 # 期貨近月代號 → 實際月份，例 {'TXFR1': 'TXFJ6'}
    "auto_contracts": False,       # 查不到的代號自動合成（股票／ETF；期貨 TXF/MXF/TMF 的 R1/R2 或月份代號）
    "auto_ref": {},                # 自動合成時的參考價 {代號: 價}（期貨可用 R1 代號或月份代號當鍵）
    "auto_default_ref": "100",     # 自動合成股票沒有 auto_ref 時的參考價
    "auto_future_ref": "46000",    # 自動合成期貨沒有 auto_ref 時的參考價
    "update_date": None,           # 合約 update_date 固定成這天（date 或 'YYYY-MM-DD'）；None＝時鐘的今天
    "liquidity": None,             # 每次撮合每筆委託最多成交量（None＝不限）
    "fill_on_touch": True,         # 價格碰到限價就成交；False＝要穿價才成交
    "gap_improve": False,          # 掛著的單被穿價時以成交價成交（True）或委託價成交（False）
    "daytrade_ok": False,          # 已簽現股當沖：今日現買成交可當天現賣（同 DEFAULT_CFG account.can_daytrade）
    "daytrade_short_ok": True,     # 帳戶可現股當沖先賣（daytrade_short）
    "defer_events": False,         # 委託／成交事件先暫存，flush() 才送
    "drop_deals": 0,               # 接下來 n 筆成交回報不送
    "dup_deals": 0,                # 接下來 n 筆成交回報送兩次
    "lose_events_when_down": True,  # 斷線期間的事件遺失（不補送）
    "stock_account": True,         # connect() 回傳有證券帳號
    "future_account": True,        # connect() 回傳有期貨帳號
    "max_qty_stock": 499,          # 股票每筆上限（張）
    "max_qty_future": 100,         # 指數期貨每筆上限（口）；個股／ETF 期貨固定 499
    "roll_reference": True,        # roll_day() 時以最後成交價當新參考價並重算漲跌停
    "auto_roll": False,            # 時鐘過了 roll_time 換到新的一天就自動 roll_day()（演練程式整夜開著用）
    "roll_time": "06:00",          # 自動換日時間（夜盤 05:00 結束之後、日盤準備之前）
    "demo_feed": None,             # dict（interval_s／seed／step_ticks／revert）或 True：connect() 時啟動隨機漫步餵價
    # 期貨補初始部位 2026-10-05：交易所真正的漲跌幅 {代號: (跌停, 漲停)}（合約資料不變；限價超出退「價格超過漲跌幅範圍」）、
    # refresh_contracts() 要不要失敗
    "exchange_limits": {},
    "refresh_fail": False,
    # 期貨補初始部位 2026-10-05 審查：退單改成非同步回報（place 回 ok=True、PendingSubmit，失敗只在委託回報；同真實券商）
    "async_reject": False,
    # 轉倉限價 2026-10-21：範圍市價／市價每一筆最多成交幾口 {代號: n 或 [n1, n2, …]}（見檔頭；限價單不受影響）
    "market_fill": {},
}

_FUT_SPECS: dict[str, tuple[str, Decimal]] = {
    "TXF": ("臺股期貨", Decimal("200")),
    "MXF": ("小型臺指", Decimal("50")),
    "TMF": ("微型臺指", Decimal("10")),
}
_MONTH_LETTERS = "ABCDEFGHIJKL"
_RE_FUT_R = re.compile(r"^([A-Z]{3})R([12])$")
_RE_FUT_M = re.compile(r"^([A-Z]{3})([A-L])(\d)$")
_RE_STOCK = re.compile(r"^\d[0-9A-Z]{3,5}$")
_B36 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"
_Q4 = Decimal("0.0001")


def _norm(code: Any) -> str:
    return str(code or "").strip().upper()


def _merge_rules(rules: dict | None) -> dict[str, Any]:
    out = {k: (dict(v) if isinstance(v, dict) else v) for k, v in DEFAULT_RULES.items()}
    for k, v in (rules or {}).items():
        out[k] = dict(v) if isinstance(v, dict) else v
    return out


def _ordno(n: int) -> str:
    s = ""
    while n:
        n, r = divmod(n, 36)
        s = _B36[r] + s
    return "P" + s.rjust(4, "0")[-4:]


def _third_wednesday(year: int, month: int) -> dt.date:
    first = dt.date(year, month, 1)
    return first + dt.timedelta(days=(2 - first.weekday()) % 7 + 14)


def _add_month(year: int, month: int, n: int) -> tuple[int, int]:
    m = month - 1 + n
    return year + m // 12, m % 12 + 1


def _year_for_digit(digit: int, today: dt.date) -> int:
    y = today.year - today.year % 10 + digit
    return y + 10 if y < today.year - 1 else y


def _new_cost(cost: Decimal | None, before: int, after: int, price: Decimal) -> Decimal | None:
    """部位均價：加碼加權平均、減碼不變、歸零 None、翻向用成交價。"""
    if after == 0:
        return None
    if before == 0 or (before > 0) != (after > 0):
        return price
    if abs(after) > abs(before):
        base = cost if cost is not None else price
        return ((base * abs(before) + price * (abs(after) - abs(before))) / abs(after)).quantize(_Q4)
    return cost


# ── 內部資料 ──────────────────────────────────────────────────────────────

@dataclass
class _Book:
    """一個 (kind, code, cond) 的部位。net 以該 cond 的自然方向為正：
    現股／融資／期貨＝多方（期貨負數＝空方），融券＝空方張數。"""
    yd: int = 0          # 開盤前（昨日）部位
    buy: int = 0         # 今日買進成交
    sell: int = 0        # 今日賣出成交
    dts_sell: int = 0    # 其中現股當沖先賣（只會出現在 Cash）
    cost: Decimal | None = None
    short_side: bool = False

    @property
    def net(self) -> int:
        return self.yd + self.sell - self.buy if self.short_side else self.yd + self.buy - self.sell


@dataclass
class _Order:
    seq: int
    broker_id: str
    seqno: str
    ordno: str
    kind: str
    code: str
    side: str
    price: Decimal
    qty: int
    cond: str
    daytrade_short: bool
    price_type: str
    order_type: str
    custom_field: str
    grid_id: str
    order_datetime: dt.datetime
    filled: int = 0
    cancelled: int = 0
    failed: bool = False
    active: bool = False         # 掛在「交易所」、可被撮合
    msg: str = ""
    closed_by: str = ""          # 剩餘量歸零的原因（Filled／Cancelled），決定最後狀態
    deals: list[tuple] = field(default_factory=list)   # [(exchange_seq, price, qty, ts)]

    @property
    def remaining(self) -> int:
        return max(0, self.qty - self.filled - self.cancelled)

    @property
    def status(self) -> str:
        """Shioaji 狀態字串。部分成交後被刪（IOC 剩餘、本程式刪單）＝Cancelled；減量後剩下的成交完＝Filled。"""
        if self.failed:
            return SJ_FAILED
        if self.remaining > 0:
            return SJ_PARTFILLED if self.filled > 0 else SJ_SUBMITTED
        if self.closed_by:
            return self.closed_by
        return SJ_FILLED if self.filled >= self.qty else SJ_CANCELLED


# ── 紙上券商 ──────────────────────────────────────────────────────────────

class BrokerPaper(Broker):
    """紙上撮合券商（env='paper'）。

    contracts：{代號: ContractInfo}。鍵與 ContractInfo.code 不同時，鍵視為別名（例 {'TXFR1': 期貨 TXFJ6 合約}）；
               ContractInfo.query_code 不同於 code 時也視為別名。
    positions：開盤前的帳上部位。PositionRow.yd_qty 為 0 時以 qty 當昨日庫存；qty 與 yd_qty 不同時，
               差額算成今日已成交的買（賣）。股票 cond 空白＝Cash（direction Sell＝融券）。
    clock：() -> 台北時間 naive datetime（None＝datetime.now）。
    rules：覆蓋 DEFAULT_RULES；之後也可直接改 broker.rules[...]（即時生效）。
    """

    env = "paper"

    def __init__(self, contracts: dict[str, ContractInfo] | None = None,
                 positions: list[PositionRow] | None = None, *,
                 clock: Callable[[], dt.datetime] | None = None, rules: dict | None = None) -> None:
        super().__init__()
        self._lock = threading.RLock()        # 保護所有狀態
        self._emit_lock = threading.RLock()   # 依序送出事件（一次只有一條執行緒在送）
        self._clock: Callable[[], dt.datetime] = clock or dt.datetime.now
        self.rules: dict[str, Any] = _merge_rules(rules)
        self._contracts: dict[str, ContractInfo] = {}
        self._aliases: dict[str, str] = {}
        self._books: dict[tuple[str, str, str], _Book] = {}
        # 股票零股（不足一張的股數；(代號, cond) → 股數）：初始部位 PositionRow.odd 給、set_odd() 改。網格與出清只送整股，
        # 所以撮合不會改它；positions() 的 odd、stock_shares() 的股數照這個（庫存頁 2026-10-04）
        self._odd: dict[tuple[str, str], int] = {}
        self._orders: dict[str, _Order] = {}      # broker_id → 委託（含以前交易日）
        self._today: list[_Order] = []            # 本交易日的委託（sync_orders 回這些）
        self._history: list[_Order] = []
        self._last: dict[str, tuple[Decimal, dt.datetime]] = {}
        self._prev_last: dict[str, tuple[Decimal, dt.datetime]] = {}   # 換日前最後一筆成交（快照的 last）
        self._subs: set[str] = set()
        self._outbox: deque = deque()
        self._deferred: list = []
        self._connected = False
        self._seq = 0
        self._ev_seq = 0
        self._deal_seq = 0
        self._timeouts: deque[tuple[bool, bool]] = deque()   # (accept, events)
        self._cancel_timeouts: deque[bool] = deque()         # accept
        self._rejects: deque[str] = deque()
        # 信用別退路 2026-10-07（測試用）：指定條件的委託才退（reject_match）；每條規則 {match: {...}, msg, n}，n 用完就拿掉
        self._reject_rules: list[dict] = []
        # 暫時性退單 2026-10-07（測試用）：同一個 key 前 n 次送單都退、第 n+1 次起接受（reject_per_key）；每條 {match, msg, n, seen: {key: 次數}}
        self._key_rules: list[dict] = []
        # 轉倉限價 2026-10-21（測試用）：rules['market_fill'] 的 list 每個代號用到第幾個（代號 → (list 的 id, 下一個位置)）
        self._market_fill_used: dict[str, tuple[int, int]] = {}
        self._connect_fail: deque[str] = deque()
        self._day_key: dt.date | None = None      # auto_roll 用：目前的交易日
        self._feeder: RandomWalkFeeder | None = None
        self.calls: deque[tuple[str, dt.datetime, dict]] = deque(maxlen=20000)   # (動作, 時間, LiveOrder.to_dict())
        self.stats: dict[str, int] = {k: 0 for k in (
            "place_calls", "accepted", "rejected", "timeouts", "cancel_calls", "cancels", "manual",
            "deals", "filled_qty", "dropped_deals", "dup_deals", "lost_events", "muted_events", "expired",
            "contract_reloads")}
        for key, info in (contracts or {}).items():
            self._add_contract(info, key)
        for row in positions or []:
            self._init_position(row)

    # ── 小工具 ──
    def _now(self) -> dt.datetime:
        return self._clock()

    def _contract_date(self) -> dt.date:
        v = self.rules.get("update_date")
        if isinstance(v, dt.datetime):
            return v.date()
        if isinstance(v, dt.date):
            return v
        if isinstance(v, str) and v:
            return dt.date.fromisoformat(v[:10])
        return self._now().date()

    def _liquidity(self) -> int | None:
        v = self.rules.get("liquidity")
        return None if v is None else max(0, int(v))

    @staticmethod
    def _rule(info: ContractInfo) -> TickRule | None:
        try:
            return rule_for(info)
        except TickError:
            return None

    def _next_event_id(self) -> str:
        self._ev_seq += 1
        return f"paper:{self._ev_seq}"

    def _maybe_roll(self) -> None:
        """rules['auto_roll']：時鐘過了 rules['roll_time'] 進入新的一天 → 自動 roll_day()（呼叫時已持有狀態鎖）。"""
        if not self.rules.get("auto_roll"):
            return
        try:
            hh, mm = (int(x) for x in str(self.rules.get("roll_time") or "06:00").split(":")[:2])
        except ValueError:
            hh, mm = 6, 0
        key = (self._now() - dt.timedelta(hours=hh, minutes=mm)).date()
        if self._day_key is None:
            self._day_key = key
        elif key != self._day_key:
            self._day_key = key
            self.roll_day()

    # ── 合約 ──
    def _add_contract(self, info: ContractInfo, key: str | None = None) -> ContractInfo:
        info = dataclasses.replace(info)
        info.code = _norm(info.code or key)
        if not info.code:
            raise ValueError("合約沒有代號")
        self._contracts[info.code] = info
        for a in (key, info.query_code):
            a = _norm(a)
            if a and a != info.code:
                self._aliases[a] = info.code
        return info

    def _resolve(self, code: Any) -> str:
        """代號 → 實際代號（別名、自動合成時的 R1/R2 近月）。"""
        c = _norm(code)
        if c in self._contracts:
            return c
        a = self._aliases.get(c)
        if a is None:
            for k, v in (self.rules.get("aliases") or {}).items():
                if _norm(k) == c:
                    a = _norm(v)
                    break
        if a:
            return a
        if self.rules.get("auto_contracts"):
            m = _RE_FUT_R.match(c)
            if m and m.group(1) in _FUT_SPECS:
                y, mo = self._near_month(int(m.group(2)))
                return f"{m.group(1)}{_MONTH_LETTERS[mo - 1]}{y % 10}"
        return c

    def _lookup(self, kind: str | None, code: Any) -> ContractInfo:
        info = self._contracts.get(self._resolve(code))
        if info is None and self.rules.get("auto_contracts"):
            info = self._synthesize(kind, _norm(code))
        if info is None or (kind and info.kind != kind):
            raise LookupError(f"{MSG_NO_CONTRACT}：{code}")
        return info

    def _near_month(self, offset: int) -> tuple[int, int]:
        """近月（offset=1）／次近月（2）。結算日 14:45 後近月換成下個月（同 Shioaji R1 換約）。"""
        now = self._now()
        d = now.date()
        y, mo = d.year, d.month
        tw = _third_wednesday(y, mo)
        if d > tw or (d == tw and now.time() >= dt.time(14, 45)):
            y, mo = _add_month(y, mo, 1)
        return _add_month(y, mo, offset - 1)

    def _auto_ref(self, keys: Iterable[str], default: Any) -> Decimal:
        refs = self.rules.get("auto_ref") or {}
        for k in keys:
            if not k:
                continue
            for kk, v in refs.items():
                if _norm(kk) == k and v not in (None, ""):
                    return D(v)  # type: ignore[return-value]
        return D(default) or Decimal("100")

    def _synthesize(self, kind: str | None, c: str) -> ContractInfo | None:
        """演練用：自動合成合約（股票／ETF；期貨只合成 TXF／MXF／TMF）。"""
        m = _RE_FUT_R.match(c) or _RE_FUT_M.match(c)
        if kind in (None, "", KIND_FUTURE) and m and m.group(1) in _FUT_SPECS:
            root = m.group(1)
            if len(m.groups()) == 2:            # R1／R2
                y, mo = self._near_month(int(m.group(2)))
            else:
                mo = _MONTH_LETTERS.index(m.group(2)) + 1
                y = _year_for_digit(int(m.group(3)), self._now().date())
            code = f"{root}{_MONTH_LETTERS[mo - 1]}{y % 10}"
            if code in self._contracts:
                return self._contracts[code]
            name, mult = _FUT_SPECS[root]
            tick = Decimal("1")
            rule = TickRule(fixed=tick, name=root)
            ref = rule.round_nearest(self._auto_ref((c, code), self.rules.get("auto_future_ref")))
            dn, up = rule.limits(ref)
            info = ContractInfo(kind=KIND_FUTURE, code=code, query_code=c, name=f"{name}{mo:02d}（演練）",
                                exchange="TAIFEX", reference=ref, limit_up=up, limit_down=dn, tick=tick,
                                underlying_kind="I", root=root, day_trade="Yes",
                                last_trading_date=_third_wednesday(y, mo), delivery_month=f"{y}{mo:02d}",
                                multiplier=mult)
            self._contracts[code] = info
            return info
        if kind in (None, "", KIND_STOCK) and _RE_STOCK.match(c):
            etf = is_etf_code(c)
            rule = ETF_RULE if etf else STOCK_RULE
            ref = rule.round_nearest(self._auto_ref((c,), self.rules.get("auto_default_ref")))
            dn, up = rule.limits(ref)
            info = ContractInfo(kind=KIND_STOCK, code=c, query_code=c, name=f"演練{c}", exchange="TSE",
                                reference=ref, limit_up=up, limit_down=dn, is_etf=etf, day_trade="Yes",
                                multiplier=Decimal("1000"))
            self._contracts[c] = info
            return info
        return None

    # ── 部位 ──
    def _book(self, kind: str, code: str, cond: str) -> _Book:
        key = (kind, code, cond if kind == KIND_STOCK else "")
        bk = self._books.get(key)
        if bk is None:
            bk = self._books[key] = _Book(short_side=(kind == KIND_STOCK and cond == COND_SHORT))
        return bk

    def _init_position(self, row: PositionRow) -> None:
        kind = row.kind or KIND_STOCK
        code = self._resolve(row.code)
        qty = int(row.qty or 0)
        yd = int(row.yd_qty or 0) or qty
        delta = qty - yd
        if kind == KIND_STOCK and int(getattr(row, "odd", 0) or 0) > 0:
            cond0 = row.cond or (COND_SHORT if row.direction == SELL else COND_CASH)
            self._odd[(code, cond0)] = self._odd.get((code, cond0), 0) + int(row.odd)
        if kind == KIND_FUTURE:
            bk = self._book(KIND_FUTURE, code, "")
            sign = -1 if row.direction == SELL else 1
            grow_is_buy = sign > 0
        else:
            cond = row.cond or (COND_SHORT if row.direction == SELL else COND_CASH)
            bk = self._book(KIND_STOCK, code, cond)
            if cond == COND_SHORT:
                sign, grow_is_buy = 1, False
            else:
                sign = -1 if row.direction == SELL else 1
                grow_is_buy = sign > 0
        bk.yd += sign * yd
        if delta > 0:
            if grow_is_buy:
                bk.buy += delta
            else:
                bk.sell += delta
        elif delta < 0:
            if grow_is_buy:
                bk.sell += -delta
            else:
                bk.buy += -delta
        if row.price is not None:
            bk.cost = D(row.price)

    def _working_qty(self, code: str, side: str, cond: str, dts: bool | None = None) -> int:
        return sum(o.remaining for o in self._today
                   if o.active and o.code == code and o.side == side and o.cond == cond
                   and (dts is None or o.daytrade_short == dts))

    # ── 事件 ──
    def _queue(self, ev: object, mute: bool = False) -> None:
        if mute:
            self.stats["muted_events"] += 1
            return
        self._outbox.append(ev)

    def _order_event(self, r: _Order, op: str, ok: bool, msg: str) -> OrderEvent:
        return OrderEvent(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno, op=op, ok=ok, msg=msg,
                          kind=r.kind, code=r.code, side=r.side, price=r.price, order_qty=r.qty,
                          cancel_qty=r.cancelled, custom_field=r.custom_field, event_id=self._next_event_id(),
                          ts=self._now())

    def _drain(self) -> None:
        """依產生順序送出 outbox（呼叫時不可持有狀態鎖）。"""
        with self._emit_lock:
            while True:
                with self._lock:
                    if not self._outbox:
                        return
                    ev = self._outbox.popleft()
                self._deliver(ev)

    def _deliver(self, ev: object) -> None:
        if isinstance(ev, SessionEvent):
            self.emit(ev)
            return
        if not self._connected and self.rules.get("lose_events_when_down", True):
            with self._lock:
                self.stats["lost_events"] += 1
            return
        if not isinstance(ev, TickEvent) and self.rules.get("defer_events"):
            with self._lock:
                self._deferred.append(ev)
            return
        self.emit(ev)

    # ── 連線 ──
    def connect(self) -> dict:
        with self._lock:
            if self._connect_fail:
                raise LoginError(self._connect_fail.popleft())
            self._connected = True
            info = {
                "stock": ({"account_id": "PAPER-S01", "broker_id": "PAPER", "signed": True, "username": "演練帳號"}
                          if self.rules.get("stock_account", True) else None),
                "future": ({"account_id": "PAPER-F01", "broker_id": "PAPER", "signed": True, "username": "演練帳號"}
                           if self.rules.get("future_account", True) else None),
                "person_id_masked": "演練（紙上撮合）",
                "account_key": str(self.rules.get("account_key") or ""),
            }
            self._outbox.append(SessionEvent(kind="up", info="紙上撮合已連線"))
        self._drain()
        self._start_demo_feed()
        return info

    def close(self) -> None:
        with self._lock:
            self._connected = False
            feeder, self._feeder = self._feeder, None
        if feeder is not None:
            feeder.stop()

    def is_connected(self) -> bool:
        return self._connected

    def _start_demo_feed(self) -> None:
        cfg = self.rules.get("demo_feed")
        if not cfg:
            return
        with self._lock:
            if self._feeder is not None:
                return
            kw = dict(cfg) if isinstance(cfg, dict) else {}
            self._feeder = RandomWalkFeeder(self, None, **kw)
            feeder = self._feeder
        feeder.start()

    @property
    def feeder(self) -> RandomWalkFeeder | None:
        """rules['demo_feed'] 啟動的餵價器（沒有就 None）。"""
        return self._feeder

    # ── 合約與行情 ──
    def contract(self, kind: str, code: str) -> ContractInfo:
        with self._lock:
            self._maybe_roll()
            info = self._lookup(kind, code)
            return dataclasses.replace(info, query_code=_norm(code), update_date=self._contract_date())

    def quotes(self, infos: list[ContractInfo]) -> dict[str, Quote]:
        out: dict[str, Quote] = {}
        with self._lock:
            self._maybe_roll()
            for info in infos:
                c = self._resolve(info.code)
                base = self._contracts.get(c)
                last = self._last.get(c)
                prev = last or self._prev_last.get(c)          # 盤前：上一個交易日最後一筆成交（同真實快照）
                out[c] = Quote(code=c, price=last[0] if last else None,
                               reference=base.reference if base is not None else info.reference,
                               ts=last[1] if last else None,
                               last=prev[0] if prev else None, last_ts=prev[1] if prev else None)
        return out

    def subscribe(self, info: ContractInfo, quote_types: tuple = ("Tick", "BidAsk")) -> None:
        with self._lock:
            self._subs.add(self._resolve(info.code))

    def unsubscribe(self, info: ContractInfo) -> None:
        with self._lock:
            self._subs.discard(self._resolve(info.code))

    # ── 下單 ──
    def place(self, o: LiveOrder) -> PlaceResult:
        """下單。股票 custom_field＝models.order_tag(o)（網格的單 tag_for(grid_id)、庫存出清 LIQ_TAG）；期貨回報沒有
        custom_field（同真實）。
        成功時 status='Submitted'、filled 一律 0（成交只走 DealEvent，避免引擎重複計算）。"""
        try:
            return self._place(o, external=False, custom_field=None)
        except Exception as e:  # noqa: BLE001  介面約定：不可丟例外
            return PlaceResult(ok=False, msg=f"紙上撮合內部錯誤：{type(e).__name__}: {e}")
        finally:
            self._drain()

    def manual_place(self, o: LiveOrder, custom_field: str = "") -> PlaceResult:
        """模擬「別的程式／App／營業員」下的單（不吃 timeout_next／reject_next；預設沒有 SG 標記）。"""
        try:
            return self._place(o, external=True, custom_field=custom_field)
        finally:
            self._drain()

    def _place(self, o: LiveOrder, *, external: bool, custom_field: str | None) -> PlaceResult:
        with self._lock:
            self._maybe_roll()
            now = self._now()
            self.stats["place_calls"] += 1
            self.calls.append(("manual_place" if external else "place", now, o.to_dict()))
            if not self._connected:
                return PlaceResult(ok=False, msg=MSG_NOT_CONNECTED)
            timeout: tuple[bool, bool] | None = None
            forced: str | None = None
            if not external:
                if self._timeouts:
                    timeout = self._timeouts.popleft()
                    self.stats["timeouts"] += 1
                    if not timeout[0]:                     # 沒送到券商
                        return PlaceResult(ok=False, timeout=True, msg=MSG_TIMEOUT)
                if self._rejects:
                    forced = self._rejects.popleft()
                elif self._reject_rules:
                    forced = self._match_reject(o)
                if forced is None and self._key_rules:
                    forced = self._match_key_reject(o)     # 暫時性退單 2026-10-07：同一個 key 前幾次退、之後接受
            mute = timeout is not None and not timeout[1]
            rec, reason = self._new_order(o, now, custom_field)
            if forced is not None:
                reason = forced
            if reason:
                self._reject(rec, reason, mute)
                if not external and self.rules.get("async_reject"):
                    # 期貨補初始部位 2026-10-05 審查：同真實券商——下單當下只知道「送出了」，退單是之後的委託回報
                    res = PlaceResult(ok=True, broker_id=rec.broker_id, seqno=rec.seqno, ordno=rec.ordno,
                                      status="PendingSubmit")
                else:
                    res = PlaceResult(ok=False, broker_id=rec.broker_id, seqno=rec.seqno, ordno=rec.ordno,
                                      status=SJ_FAILED, msg=reason)
            else:
                self._accept(rec, mute)
                res = PlaceResult(ok=True, broker_id=rec.broker_id, seqno=rec.seqno, ordno=rec.ordno,
                                  status=SJ_SUBMITTED)
            if timeout is not None:                        # 其實送到了，但呼叫端只知道逾時
                return PlaceResult(ok=False, timeout=True, msg=MSG_TIMEOUT)
            return res

    def _new_order(self, o: LiveOrder, now: dt.datetime, custom_field: str | None) -> tuple[_Order, str]:
        self._seq += 1
        n = self._seq
        kind = o.kind or KIND_STOCK
        price = D(o.price)
        r = _Order(seq=n, broker_id=f"pp{n:06x}", seqno=f"{n:06d}", ordno=_ordno(n), kind=kind,
                   code=_norm(o.code), side=o.side, price=price if price is not None else Decimal("0"),
                   qty=int(o.qty or 0), cond=o.cond or "", daytrade_short=bool(o.daytrade_short),
                   price_type=_norm(o.price_type) or "LMT", order_type=_norm(o.order_type) or "ROD",
                   custom_field="", grid_id=o.grid_id or "", order_datetime=now)
        if custom_field is not None:
            r.custom_field = custom_field
        elif kind == KIND_STOCK:
            r.custom_field = order_tag(o)
        reason = ""
        try:
            info = self._lookup(kind, o.code)
            r.code = info.code
            reason = self._validate(r, info)
        except LookupError:
            reason = MSG_NO_CONTRACT
        self._orders[r.broker_id] = r
        self._today.append(r)
        return r, reason

    # ── 檢查（仿真實券商） ──
    def _validate(self, r: _Order, info: ContractInfo) -> str:
        if r.side not in (BUY, SELL):
            return MSG_SIDE
        if r.price_type not in PRICE_TYPES or r.order_type not in ORDER_TYPES:
            return MSG_TYPE
        if r.qty <= 0:
            return MSG_QTY
        if info.kind == KIND_FUTURE:
            cap = 499 if (info.underlying_kind or "").upper() in ("S", "E") else int(self.rules.get("max_qty_future", 100))
        else:
            cap = int(self.rules.get("max_qty_stock", 499))
        if r.qty > cap:
            return MSG_QTY_MAX
        if info.trading_suspended:
            return MSG_SUSPENDED
        if r.price_type == "LMT":
            rule = self._rule(info)
            if r.price <= 0 or (rule is not None and not rule.is_valid(r.price)):
                return MSG_TICK
            if ((info.limit_up is not None and r.price > info.limit_up)
                    or (info.limit_down is not None and r.price < info.limit_down)):
                return MSG_LIMIT
            ex = self._exchange_limits(info.code)
            if ex is not None and (r.price < ex[0] or r.price > ex[1]):
                return MSG_LIMIT               # 交易所真正的漲跌幅（期貨補初始部位 2026-10-05：合約資料的漲停價還是日盤的）
        if info.kind == KIND_FUTURE:
            return self._validate_future(r)
        return self._validate_stock(r, info)

    def _validate_stock(self, r: _Order, info: ContractInfo) -> str:
        if r.cond not in STOCK_CONDS:
            return MSG_COND
        if r.daytrade_short and (r.side != SELL or r.cond != COND_CASH):
            return MSG_COND
        if r.side == BUY:
            if r.cond == COND_MARGIN and not info.margin_ok:
                return MSG_NO_MARGIN
            if r.cond == COND_SHORT:                        # 券買（回補）
                avail = max(0, self._book(KIND_STOCK, r.code, COND_SHORT).net) \
                    - self._working_qty(r.code, BUY, COND_SHORT)
                if r.qty > avail:
                    return MSG_SHORT_COVER
            return ""
        if r.cond == COND_CASH:
            if r.daytrade_short:                            # 現股當沖先賣：只看資格，不看庫存
                if ((info.day_trade or "") != "Yes" or not self.rules.get("daytrade_short_ok", True)
                        or info.disposition_level > 0 or info.full_delivery):
                    return MSG_NOT_DAYTRADE
                return ""
            bk = self._book(KIND_STOCK, r.code, COND_CASH)
            used = (bk.sell - bk.dts_sell) + self._working_qty(r.code, SELL, COND_CASH, dts=False)
            avail = bk.yd + (bk.buy if self.rules.get("daytrade_ok") else 0) - used
            return MSG_CASH_SELL if r.qty > avail else ""
        if r.cond == COND_MARGIN:                           # 資賣：只認昨日融資庫存
            bk = self._book(KIND_STOCK, r.code, COND_MARGIN)
            avail = bk.yd - bk.sell - self._working_qty(r.code, SELL, COND_MARGIN)
            return MSG_MARGIN_SELL if r.qty > avail else ""
        if not info.short_ok:                               # 券賣
            return MSG_NO_SHORT
        if (r.price_type == "LMT" and not info.below_ref_shortable and info.reference is not None
                and r.price < info.reference):
            return MSG_BELOW_REF
        return ""

    def _validate_future(self, r: _Order) -> str:
        if r.cond not in FUT_CONDS or r.daytrade_short:
            return MSG_COND
        if r.cond == OC_COVER:
            net = self._book(KIND_FUTURE, r.code, "").net
            if r.side == SELL:
                avail = max(0, net) - self._working_qty(r.code, SELL, OC_COVER)
            else:
                avail = max(0, -net) - self._working_qty(r.code, BUY, OC_COVER)
            if r.qty > avail:
                return MSG_COVER
        return ""

    # ── 接受／拒絕／成交／刪單 ──
    def _reject(self, r: _Order, reason: str, mute: bool) -> None:
        r.failed, r.active, r.msg = True, False, reason
        self.stats["rejected"] += 1
        self._queue(self._order_event(r, "New", False, reason), mute)

    def _accept(self, r: _Order, mute: bool) -> None:
        r.active = True
        self.stats["accepted"] += 1
        self._queue(self._order_event(r, "New", True, ""), mute)
        last = self._last.get(r.code)
        lp = last[0] if last else None
        market = r.price_type in PT_MARKET
        fok = r.order_type == "FOK"
        ioc = market or r.order_type == "IOC"
        n = 0
        if lp is not None and (market or self._crosses(r, lp)):
            liq = self._liquidity()
            n = r.remaining if liq is None else min(r.remaining, liq)
            if market:
                cap = self._market_fill_cap(r.code)        # 轉倉限價 2026-10-21：範圍市價這一筆最多成交幾口（測試用）
                if cap is not None:
                    n = min(n, cap)
            if fok and n < r.remaining:
                n = 0
        if n > 0:
            self._fill(r, n, lp, self._now(), mute)        # type: ignore[arg-type]  價格改善：以現價成交
        if (ioc or fok) and r.remaining > 0:
            if market and lp is None:
                msg = MSG_NO_PRICE
            elif fok:
                msg = MSG_FOK_CANCEL
            elif market:
                msg = MSG_MKT_CANCEL
            else:
                msg = MSG_IOC_CANCEL
            self._cancel_rest(r, msg, mute)

    def _market_fill_cap(self, code: str) -> int | None:
        """rules['market_fill'] 這個代號（或它的別名）這一筆範圍市價／市價最多成交幾口：n＝每一筆都是 n；list＝照送單順序
        每一筆各自的上限（用完回 None＝不限；換一個新的 list 從頭算）；沒設回 None。（呼叫時已持有狀態鎖）"""
        table = self.rules.get("market_fill") or {}
        if not isinstance(table, dict) or not table:
            return None
        c = _norm(code)
        for k, v in table.items():
            if self._resolve(k) != c:
                continue
            if isinstance(v, (list, tuple)):
                vid, i = self._market_fill_used.get(c, (0, 0))
                if vid != id(v):
                    i = 0
                self._market_fill_used[c] = (id(v), i + 1)
                if i >= len(v):
                    return None
                v = v[i]
            try:
                return max(0, int(v))
            except (TypeError, ValueError):
                return None
        return None

    def _crosses(self, r: _Order, p: Decimal) -> bool:
        touch = bool(self.rules.get("fill_on_touch", True))
        if r.side == BUY:
            return p < r.price or (touch and p == r.price)
        return p > r.price or (touch and p == r.price)

    def _fill(self, r: _Order, n: int, price: Decimal, ts: dt.datetime, mute: bool = False) -> None:
        self._deal_seq += 1
        seq = f"{self._deal_seq:06d}"
        r.filled += n
        r.deals.append((seq, price, n, ts))
        if r.remaining <= 0:
            r.active = False
            r.closed_by = SJ_FILLED
        bk = self._book(r.kind, r.code, r.cond)
        before = bk.net
        if r.side == BUY:
            bk.buy += n
        else:
            bk.sell += n
            if r.daytrade_short:
                bk.dts_sell += n
        bk.cost = _new_cost(bk.cost, before, bk.net, price)
        self.stats["deals"] += 1
        self.stats["filled_qty"] += n
        if mute:
            self.stats["muted_events"] += 1
            return
        drop = int(self.rules.get("drop_deals") or 0)
        if drop > 0:
            self.rules["drop_deals"] = drop - 1
            self.stats["dropped_deals"] += 1
            return
        ev = DealEvent(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno, exchange_seq=seq,
                       event_id=self._next_event_id(), kind=r.kind, code=r.code, side=r.side, price=price,
                       qty=n, cond=r.cond, ts=ts)
        self._outbox.append(ev)
        dup = int(self.rules.get("dup_deals") or 0)
        if dup > 0:
            self.rules["dup_deals"] = dup - 1
            self.stats["dup_deals"] += 1
            self._outbox.append(dataclasses.replace(ev))

    def _cancel_rest(self, r: _Order, msg: str, mute: bool = False, op: str = "Cancel") -> int:
        n = r.remaining
        r.cancelled += n
        r.active = False
        r.closed_by = SJ_CANCELLED
        if msg:
            r.msg = msg
        self._queue(self._order_event(r, op, True, msg), mute)
        return n

    def cancel(self, o: LiveOrder) -> PlaceResult:
        """刪單（用 o.broker_id）。已成交／已刪 → ok=False（不送事件）；timeout_next_cancel 可注入逾時。"""
        try:
            with self._lock:
                self._maybe_roll()
                self.stats["cancel_calls"] += 1
                self.calls.append(("cancel", self._now(), o.to_dict()))
                if not self._connected:
                    return PlaceResult(ok=False, msg=MSG_NOT_CONNECTED)
                timeout = self._cancel_timeouts.popleft() if self._cancel_timeouts else None
                if timeout is False:
                    return PlaceResult(ok=False, timeout=True, msg=MSG_TIMEOUT)
                r = self._orders.get(o.broker_id or "")
                if r is None:
                    res = PlaceResult(ok=False, msg=MSG_NO_ORDER)
                elif not r.active:
                    res = PlaceResult(ok=False, broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno,
                                      status=r.status, msg=MSG_CANNOT_CANCEL)
                else:
                    self._cancel_rest(r, "")
                    self.stats["cancels"] += 1
                    res = PlaceResult(ok=True, broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno,
                                      status=r.status)
                if timeout is not None:
                    return PlaceResult(ok=False, timeout=True, msg=MSG_TIMEOUT)
                return res
        except Exception as e:  # noqa: BLE001
            return PlaceResult(ok=False, msg=f"紙上撮合內部錯誤：{type(e).__name__}: {e}")
        finally:
            self._drain()

    # ── 查詢 ──
    @staticmethod
    def _snapshot(r: _Order) -> OrderSnapshot:
        return OrderSnapshot(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno, kind=r.kind, code=r.code,
                             side=r.side, price=r.price, qty=r.qty, filled=r.filled, cancelled=r.cancelled,
                             status=r.status, msg=r.msg, cond=r.cond, daytrade_short=r.daytrade_short,
                             custom_field=r.custom_field, order_datetime=r.order_datetime, deals=list(r.deals))

    def sync_orders(self, kinds=None, refresh: bool = False, *, manual: bool = False) -> list[OrderSnapshot]:
        """本交易日（上次 roll_day() 之後）所有委託，含被拒絕的（Failed）。kinds＝只回這幾種帳戶的（None＝全部；
        last_sync_kinds 跟著設）；refresh、manual 紙上撮合用不到。未連線丟 BrokerError。"""
        with self._lock:
            if not self._connected:
                raise BrokerError(MSG_NOT_CONNECTED)
            self._maybe_roll()
            want = None if kinds is None else set(kinds)
            self.last_sync_kinds = want
            return [self._snapshot(r) for r in self._today if want is None or r.kind in want]

    def positions(self, kind: str, *, manual: bool = False) -> list[PositionRow]:
        """股票：每個 (代號, cond, 方向) 一列（帶 yd_qty；現股淨賣超＝先賣未回補 → direction Sell；odd＝零股股數，
        只有零股的也列一列（qty 0））；期貨：每個月份代號一列淨部位（平倉後不列）。last＝最新成交價（沒有用前一個交易日的）。
        未連線丟 BrokerError。"""
        rows: list[PositionRow] = []
        with self._lock:
            if not self._connected:
                raise BrokerError(MSG_NOT_CONNECTED)
            self._maybe_roll()

            def last_of(code: str) -> Decimal | None:
                v = self._last.get(code) or self._prev_last.get(code)
                return v[0] if v else None

            seen_odd: set[tuple[str, str]] = set()
            for (k, code, cond), bk in sorted(self._books.items()):
                if k != kind:
                    continue
                net = bk.net
                last = last_of(code)
                if k == KIND_FUTURE:
                    if net != 0:
                        yd_same = abs(bk.yd) if bk.yd != 0 and (bk.yd > 0) == (net > 0) else 0
                        rows.append(PositionRow(kind=k, code=code, direction=BUY if net > 0 else SELL, cond="",
                                                qty=abs(net), yd_qty=yd_same, price=bk.cost, last=last))
                    continue
                odd = self._odd.get((code, cond), 0)
                seen_odd.add((code, cond))
                if cond == COND_SHORT:
                    if net > 0 or bk.yd > 0 or odd > 0:
                        rows.append(PositionRow(kind=k, code=code, direction=SELL, cond=cond, qty=max(net, 0),
                                                yd_qty=max(bk.yd, 0), price=bk.cost if net > 0 else None, odd=odd,
                                                last=last))
                else:
                    if net > 0 or bk.yd > 0 or odd > 0:
                        rows.append(PositionRow(kind=k, code=code, direction=BUY, cond=cond, qty=max(net, 0),
                                                yd_qty=max(bk.yd, 0), price=bk.cost if net > 0 else None, odd=odd,
                                                last=last))
                    if net < 0:
                        rows.append(PositionRow(kind=k, code=code, direction=SELL, cond=cond, qty=-net,
                                                yd_qty=max(-bk.yd, 0), price=bk.cost, last=last))
            if kind == KIND_STOCK:
                for (code, cond), odd in sorted(self._odd.items()):
                    if odd > 0 and (code, cond) not in seen_odd:     # 只有零股（整股 0 張）
                        rows.append(PositionRow(kind=KIND_STOCK, code=code,
                                                direction=SELL if cond == COND_SHORT else BUY, cond=cond, qty=0,
                                                yd_qty=0, odd=odd, last=last_of(code)))
        return rows

    def stock_shares(self, *, manual: bool = False) -> dict[str, int] | None:
        """股票帳上部位的股數（整股×每張股數＋零股；庫存頁 2026-10-04）：{'代號|cond|direction': 股數}。
        每張股數照合約的 multiplier（沒有＝1000）。未連線丟 BrokerError。"""
        out: dict[str, int] = {}
        for r in self.positions(KIND_STOCK):
            with self._lock:
                info = self._contracts.get(r.code)
            unit = int(info.multiplier) if info is not None and info.multiplier else 1000
            key = f"{r.code}|{r.cond or COND_CASH}|{r.direction or BUY}"
            out[key] = out.get(key, 0) + int(r.qty) * unit + int(r.odd or 0)
        return out

    def set_odd(self, code: str, shares: int, cond: str = COND_CASH) -> None:
        """設定零股股數（測試／演練；不送事件）。"""
        with self._lock:
            key = (self._resolve(code), cond or COND_CASH)
            if int(shares) > 0:
                self._odd[key] = int(shares)
            else:
                self._odd.pop(key, None)

    def usage(self) -> dict:
        return {"connections": 1 if self._connected else 0, "bytes": 0, "limit_bytes": 0, "remaining_bytes": 0}

    def kbars(self, info: ContractInfo, start: Any, end: Any) -> list[dict] | None:
        """演練用的歷史 1 分 K（合成的，不是真的行情）：以合約參考價為中心慢慢上下擺動的隨機走勢，
        同一個代號同一天永遠一樣（種子＝代號＋日期，回測結果可重現）。只有週一到週五；股票 09:01～13:30；
        期貨日盤 08:46～13:45、夜盤 15:01～隔天 05:00。start／end 是 date（含頭含尾，以 K 棒日期算）。"""
        s, e = _as_date(start), _as_date(end)
        if s is None or e is None:
            raise BrokerError(f"歷史 K 線的日期不對：{start!r}～{end!r}")
        code = _norm(info.query_code or info.code)
        with self._lock:
            ref = info.reference
            if ref is None or ref <= 0:
                known = self._contracts.get(self._resolve(info.code)) or self._contracts.get(self._resolve(code))
                ref = known.reference if known is not None else None
            if ref is None or ref <= 0:
                ref = D(self.rules.get("auto_future_ref" if info.kind == KIND_FUTURE else "auto_default_ref")) \
                    or Decimal("100")
        rule = self._rule(info) or (TickRule(fixed=Decimal("1"), name="期貨") if info.kind == KIND_FUTURE
                                    else (ETF_RULE if info.is_etf or is_etf_code(code) else STOCK_RULE))
        return synthetic_kbars(code, info.kind, Decimal(ref), rule, s, e)

    def account_flags(self) -> dict:
        return {"env": self.env,
                "stock_signed": bool(self.rules.get("stock_account", True)),
                "future_signed": bool(self.rules.get("future_account", True)),
                "daytrade_ok": bool(self.rules.get("daytrade_ok")),
                "daytrade_short_ok": bool(self.rules.get("daytrade_short_ok", True))}

    def account_quotas(self, kinds=None, *, limits: bool = True, manual: bool = False) -> dict:
        """演練沒有額度（帳戶額度 2026-10-05）：引擎的快照 note 寫「演練沒有額度」。"""
        return {"paper": True}

    def order(self, broker_id: str) -> OrderSnapshot | None:
        """任一交易日的一筆委託（測試用）。"""
        with self._lock:
            r = self._orders.get(broker_id)
            return self._snapshot(r) if r is not None else None

    def working_orders(self, code: str | None = None) -> list[OrderSnapshot]:
        """還掛在「交易所」的委託（測試用）。"""
        with self._lock:
            c = self._resolve(code) if code else None
            return [self._snapshot(r) for r in self._today if r.active and (c is None or r.code == c)]

    def last_price(self, code: str) -> Decimal | None:
        with self._lock:
            last = self._last.get(self._resolve(code))
            return last[0] if last else None

    def subscribed_codes(self) -> list[str]:
        with self._lock:
            return sorted(self._subs)

    def resolve_contract(self, code: str, kind: str | None = None) -> ContractInfo | None:
        """查合約（任一種類；auto_contracts 時會合成）；找不到回 None。回傳複本。"""
        with self._lock:
            try:
                return dataclasses.replace(self._lookup(kind, code))
            except LookupError:
                return None

    # ── 價格與撮合 ──
    def feed_price(self, code: str, price: Any, ts: dt.datetime | None = None) -> int:
        """設定最新成交價並撮合掛著的單（時間優先）。有訂閱的代號送 TickEvent。回傳這次成交的總量。"""
        total = 0
        p = D(price)
        if p is None or p <= 0:
            raise ValueError(f"成交價要大於 0：{price!r}")
        with self._lock:
            self._maybe_roll()
            c = self._resolve(code)
            now = ts or self._now()
            self._last[c] = (p, now)
            if c in self._subs:
                self._outbox.append(TickEvent(code=c, price=p, ts=now))
            liq = self._liquidity()
            improve = bool(self.rules.get("gap_improve"))
            for r in [x for x in self._today if x.active and x.code == c and self._crosses(x, p)]:
                n = r.remaining if liq is None else min(r.remaining, liq)
                if n <= 0:
                    continue
                self._fill(r, n, p if improve else r.price, now)
                total += n
        self._drain()
        return total

    # ── 合約維護（測試／演練） ──
    def add_contract(self, info: ContractInfo, *aliases: str) -> None:
        with self._lock:
            info = self._add_contract(info)
            for a in aliases:
                self._aliases[_norm(a)] = info.code

    def set_alias(self, alias: str, code: str) -> None:
        """例：結算日換約 set_alias('TXFR1', 'TXFK6')。"""
        with self._lock:
            self._aliases[_norm(alias)] = _norm(code)

    def set_reference(self, code: str, reference: Any, *, limit_up: Any = None, limit_down: Any = None) -> None:
        """改參考價（除權息、換日、夜盤）；沒給漲跌停就依升降單位重算 ±10%。"""
        with self._lock:
            self._set_reference(self._resolve(code), D(reference), D(limit_up), D(limit_down))

    def _set_reference(self, c: str, ref: Decimal | None, up: Decimal | None, dn: Decimal | None) -> None:
        info = self._contracts.get(c)
        if info is None:
            raise LookupError(f"{MSG_NO_CONTRACT}：{c}")
        if ref is None or ref <= 0:
            raise ValueError("參考價要大於 0")
        if up is None or dn is None:
            rule = self._rule(info)
            cdn, cup = rule.limits(ref) if rule is not None else (ref * Decimal("0.9"), ref * Decimal("1.1"))
            up = cup if up is None else up
            dn = cdn if dn is None else dn
        self._contracts[c] = dataclasses.replace(info, reference=ref, limit_up=up, limit_down=dn)

    def update_contract(self, code: str, **changes: Any) -> None:
        """直接改合約欄位（例 day_trade='OnlyBuy'、short_ok=False、disposition_level=1）。"""
        with self._lock:
            c = self._resolve(code)
            info = self._contracts.get(c)
            if info is None:
                raise LookupError(f"{MSG_NO_CONTRACT}：{code}")
            for k in ("reference", "limit_up", "limit_down", "tick", "multiplier"):
                if k in changes:
                    changes[k] = D(changes[k])
            self._contracts[c] = dataclasses.replace(info, **changes)

    def set_update_date(self, d: dt.date | str | None) -> None:
        """合約 update_date 固定成某天（測「合約還沒更新」）；None＝回到時鐘的今天。"""
        self.rules["update_date"] = d

    def _exchange_limits(self, code: str) -> tuple[Decimal, Decimal] | None:
        """rules['exchange_limits'] 裡這個代號（或它的別名，例 TXFR1）的 (跌停, 漲停)；沒有回 None。"""
        table = self.rules.get("exchange_limits") or {}
        if not isinstance(table, dict) or not table:
            return None
        c = _norm(code)
        for k, v in table.items():
            if self._resolve(k) != c:
                continue
            try:
                dn, up = v
                dn, up = D(dn), D(up)
            except (TypeError, ValueError):
                return None
            if dn is None or up is None:
                return None
            return dn, up
        return None

    def refresh_contracts(self, kind: str) -> bool:
        """重新載入合約資料（同 BrokerSJ.refresh_contracts；期貨補初始部位 2026-10-05：引擎在夜盤時段準備前呼叫）。
        紙上撮合只記次數（stats['contract_reloads']、calls）；rules['refresh_fail'] 時回 False（模擬抓不到）。不丟例外。"""
        with self._lock:
            self.stats["contract_reloads"] += 1
            self.calls.append(("refresh_contracts", self._now(), {"kind": kind}))
            return not bool(self.rules.get("refresh_fail"))

    # ── 事件控制（測試） ──
    def flush(self, *, deals_first: bool = False, reverse: bool = False, limit: int | None = None) -> int:
        """送出 defer_events 暫存的事件。deals_first＝成交回報排在委託回報前面（穩定排序）；
        reverse＝倒序；limit＝只送前 n 筆（其餘保留原順序）。回傳送出筆數。"""
        with self._emit_lock:
            self._drain()
            with self._lock:
                evs = list(self._deferred)
                order = list(reversed(evs)) if reverse else list(evs)
                if deals_first:
                    order = ([e for e in order if isinstance(e, DealEvent)]
                             + [e for e in order if not isinstance(e, DealEvent)])
                send = order if limit is None else order[:max(0, limit)]
                sent = {id(e) for e in send}
                self._deferred = [e for e in evs if id(e) not in sent]
            for ev in send:
                self.emit(ev)
        return len(send)

    def pending_events(self) -> list:
        """defer_events 暫存中的事件（複本清單）。"""
        with self._lock:
            return list(self._deferred)

    def discard_pending(self) -> int:
        """丟掉暫存的事件（模擬回報整批遺失）。"""
        with self._lock:
            n = len(self._deferred)
            self._deferred = []
            return n

    # ── 故障注入（測試） ──
    def timeout_next(self, n: int = 1, accept: bool = True, events: bool = True) -> None:
        """接下來 n 次 place() 回 PlaceResult(ok=False, timeout=True)。accept=True：其實委託有送到
        （照常撮合；events=False 時這筆的下單當下事件也不送，只能靠 sync_orders 找回）。"""
        with self._lock:
            self._timeouts.extend([(bool(accept), bool(events))] * max(0, n))

    def timeout_next_cancel(self, n: int = 1, accept: bool = True) -> None:
        """接下來 n 次 cancel() 回逾時；accept=True 時其實有刪掉（會送 Cancel 事件）。"""
        with self._lock:
            self._cancel_timeouts.extend([bool(accept)] * max(0, n))

    def reject_next(self, msg: str = MSG_REJECT_DEFAULT, n: int = 1) -> None:
        """接下來 n 次 place() 被券商拒絕（原因 msg）。"""
        with self._lock:
            self._rejects.extend([msg] * max(0, n))

    def reject_match(self, msg: str = MSG_REJECT_DEFAULT, n: int = 1, *, side: str | None = None, cond: str | None = None,
                     dts: bool | None = None, price: Any = None, role: str | None = None, grid_id: str | None = None,
                     code: str | None = None) -> None:
        """信用別退路 2026-10-07（測試用）：接下來符合條件的 n 筆 place() 被券商拒絕（原因 msg），不符合的照常；
        條件（都可以不填）：買賣別、信用別（cond）、先賣（dts）、價格、role（grid／initial…）、網格編號、代號。
        例：reject_match('信用額度不足', side='Buy', cond='MarginTrading')＝下一筆資買被退；reject_match('融資庫存不足', side='Sell',
        cond='MarginTrading', price='110')＝110 的下一筆資賣被退。reject_next 的規則先用（有排隊的就不看這裡）。"""
        with self._lock:
            match = {"side": side, "cond": cond, "dts": dts, "price": D(price) if price is not None else None,
                     "role": role, "grid_id": grid_id, "code": _norm(code) if code else None}
            self._reject_rules.append({"match": match, "msg": msg, "n": max(0, int(n))})

    @staticmethod
    def _rule_fits(m: dict, o: LiveOrder) -> bool:
        """reject_match／reject_per_key 的條件（都可以不填）符不符合這筆委託。"""
        if m["side"] is not None and m["side"] != o.side:
            return False
        if m["cond"] is not None and m["cond"] != (o.cond or ""):
            return False
        if m["dts"] is not None and m["dts"] != bool(o.daytrade_short):
            return False
        if m["price"] is not None and (D(o.price) is None or D(o.price) != m["price"]):
            return False
        if m["role"] is not None and m["role"] != (o.role or ""):
            return False
        if m["grid_id"] is not None and m["grid_id"] != (o.grid_id or ""):
            return False
        if m["code"] is not None and m["code"] != _norm(o.code):
            return False
        return True

    def _match_reject(self, o: LiveOrder) -> str | None:
        """reject_match 的規則裡第一條符合這筆委託的：回原因、次數減一（用完就拿掉）；沒有＝None。（呼叫時已持有狀態鎖）"""
        for rule in list(self._reject_rules):
            if not self._rule_fits(rule["match"], o):
                continue
            rule["n"] -= 1
            if rule["n"] <= 0:
                self._reject_rules.remove(rule)
            return str(rule["msg"])
        return None

    def reject_per_key(self, msg: str = MSG_REJECT_DEFAULT, n: int = 1, *, side: str | None = None, cond: str | None = None,
                       dts: bool | None = None, price: Any = None, role: str | None = None, grid_id: str | None = None,
                       code: str | None = None) -> None:
        """暫時性退單 2026-10-07（測試用）：符合條件的委託，**同一個 key**（商品類型、代號、買賣別、價格、信用別、先賣）前 n 次送單
        都被拒（原因 msg），第 n+1 次起接受——模擬「MMA前筆委託扣款未完成，請稍後再委託!」這種退幾次就好的退單（每個 key 各自算：
        同一輪四個價位一起被退、退避後各自重送）。條件同 reject_match；reject_next、reject_match 的規則先用；manual_place 不吃。"""
        with self._lock:
            match = {"side": side, "cond": cond, "dts": dts, "price": D(price) if price is not None else None,
                     "role": role, "grid_id": grid_id, "code": _norm(code) if code else None}
            self._key_rules.append({"match": match, "msg": msg, "n": max(0, int(n)), "seen": {}})

    def _match_key_reject(self, o: LiveOrder) -> str | None:
        """reject_per_key 的規則裡第一條符合、而且這個 key 還沒退滿 n 次的：回原因、這個 key 的次數加一；沒有＝None。（呼叫時已持有狀態鎖）"""
        key = (o.kind or KIND_STOCK, _norm(o.code), o.side, D(o.price), o.cond or "", bool(o.daytrade_short))
        for rule in self._key_rules:
            if not self._rule_fits(rule["match"], o):
                continue
            seen = rule["seen"]
            c = int(seen.get(key, 0))
            if c >= int(rule["n"]):
                continue
            seen[key] = c + 1
            return str(rule["msg"])
        return None

    def fail_next_connect(self, msg: str = "登入失敗（演練）") -> None:
        """下一次 connect() 丟 LoginError(msg)。"""
        with self._lock:
            self._connect_fail.append(msg)

    def disconnect(self, info: str = "連線中斷（演練）") -> None:
        """模擬斷線：送 SessionEvent('down')；之後 place／cancel 失敗、事件遺失，直到 reconnect()／connect()。"""
        with self._lock:
            self._connected = False
            self._outbox.append(SessionEvent(kind="down", info=info))
        self._drain()

    def reconnect(self, info: str = "已重新連線（演練）") -> None:
        with self._lock:
            self._connected = True
            self._outbox.append(SessionEvent(kind="reconnected", info=info))
        self._drain()

    # ── 手動改單（模擬使用者在別處操作） ──
    def manual_cancel(self, broker_id: str) -> bool:
        """當成使用者在 App／營業員那邊刪單：送 Cancel 事件（本程式沒有送過刪單）。"""
        with self._lock:
            r = self._orders.get(broker_id)
            if r is None or not r.active:
                return False
            self._cancel_rest(r, "")
            self.stats["manual"] += 1
        self._drain()
        return True

    def manual_reduce(self, broker_id: str, n: int) -> bool:
        """手動減量 n：送 UpdateQty 事件（cancel_qty 為累計刪除量）。"""
        with self._lock:
            r = self._orders.get(broker_id)
            if r is None or not r.active or n <= 0:
                return False
            k = min(int(n), r.remaining)
            r.cancelled += k
            if r.remaining == 0:
                r.active = False
                r.closed_by = SJ_CANCELLED
            self._queue(self._order_event(r, "UpdateQty", True, ""))
            self.stats["manual"] += 1
        self._drain()
        return True

    def manual_update_price(self, broker_id: str, price: Any) -> bool:
        """手動改價：送 UpdatePrice 事件；新價可成交就立刻以現價成交。"""
        with self._lock:
            r = self._orders.get(broker_id)
            p = D(price)
            if r is None or not r.active or p is None:
                return False
            r.price = p
            self._queue(self._order_event(r, "UpdatePrice", True, ""))
            self.stats["manual"] += 1
            last = self._last.get(r.code)
            if last is not None and self._crosses(r, last[0]):
                liq = self._liquidity()
                n = r.remaining if liq is None else min(r.remaining, liq)
                if n > 0:
                    self._fill(r, n, last[0], self._now())
        self._drain()
        return True

    def change_cond(self, code: str, qty: int, frm: str = COND_MARGIN, to: str = COND_CASH) -> int:
        """模擬營業員「更改交易類別」（例 今日資買 → 現買，讓現股當沖先賣配對）。只改今日已成交的買進。
        回傳實際改了幾張。"""
        with self._lock:
            c = self._resolve(code)
            src = self._book(KIND_STOCK, c, frm)
            k = max(0, min(int(qty), src.buy))
            if k:
                src.buy -= k
                self._book(KIND_STOCK, c, to).buy += k
            return k

    # ── 時段／換日 ──
    def end_session(self, kind: str | None = None, *, codes: Iterable[str] | None = None,
                    mark_cancelled: bool = True) -> int:
        """時段結束：還掛著的 ROD 單失效，**不送事件**（同真實交易所）。mark_cancelled=True 時 sync_orders 顯示
        Cancelled（cancelled＝剩餘量）；False 時狀態維持 Submitted／PartFilled（但已不會成交）。回傳失效筆數。"""
        with self._lock:
            want = {self._resolve(c) for c in codes} if codes is not None else None
            n = 0
            for r in self._today:
                if not r.active or (kind and r.kind != kind) or (want is not None and r.code not in want):
                    continue
                r.active = False
                if mark_cancelled:
                    r.cancelled += r.remaining
                    r.closed_by = SJ_CANCELLED
                    r.msg = MSG_EXPIRED
                n += 1
            self.stats["expired"] += n
            return n

    def roll_day(self) -> int:
        """換到下一個交易日：還掛著的單失效（不送事件）、今日部位轉成昨日庫存、sync_orders 清空、
        （rules['roll_reference']）以最後成交價當新參考價並重算漲跌停、清掉現價（等新的 feed_price）。
        回傳失效的委託筆數。"""
        with self._lock:
            n = self.end_session()
            self._history.extend(self._today)
            self._today = []
            for key, bk in list(self._books.items()):
                net = bk.net
                bk.yd, bk.buy, bk.sell, bk.dts_sell = net, 0, 0, 0
                if net == 0:
                    del self._books[key]
            if self.rules.get("roll_reference", True):
                for c, (p, _ts) in self._last.items():
                    if c in self._contracts and p > 0:
                        self._set_reference(c, p, None, None)
            self._prev_last.update(self._last)
            self._last.clear()
            return n


# ── 演練用的歷史 K 線（BrokerPaper.kbars） ─────────────────────────────────

def _as_date(x: Any) -> dt.date | None:
    if isinstance(x, dt.datetime):
        return x.date()
    if isinstance(x, dt.date):
        return x
    try:
        return dt.date.fromisoformat(str(x)[:10])
    except (TypeError, ValueError):
        return None


def _seed(*parts: Any) -> int:
    return zlib.crc32("|".join(str(p) for p in parts).encode("utf-8"))


_SYN_SESSIONS = {          # (開始那天的第一根結束分鐘, 根數)：股票 09:01～13:30；期貨日盤 08:46～13:45、夜盤 15:01～05:00
    KIND_STOCK: (("S", 9 * 60 + 1, 270),),
    KIND_FUTURE: (("D", 8 * 60 + 46, 300), ("N", 15 * 60 + 1, 840)),
}


def synthetic_kbars(code: str, kind: str, reference: Decimal, rule: TickRule, start: dt.date,
                    end: dt.date) -> list[dict]:
    """合成的 1 分 K（演練回測用）。每個時段獨立產生（種子＝代號＋日期＋盤別），所以分段抓、整段抓結果一樣；
    時段的中心價＝參考價×(1＋幾個慢慢變化的正弦波)，時段之間會有小跳空；價格都是合法的升降單位、在中心價 ±10% 內。"""
    code = _norm(code)
    ref = float(reference)
    phase = (_seed(code) % 1000) / 1000.0 * 2 * math.pi
    out: list[dict] = []
    lo_s, hi_s = start.isoformat(), (end + dt.timedelta(days=1)).isoformat()
    d = start - dt.timedelta(days=1)                # 前一天晚上的夜盤有一段在 start 當天凌晨
    while d <= end:
        if d.isoweekday() <= 5:
            for sess, first_min, count in _SYN_SESSIONS.get(kind, _SYN_SESSIONS[KIND_STOCK]):
                for b in _syn_session(code, d, sess, first_min, count, ref, phase, rule):
                    if lo_s <= b["t"] < hi_s:
                        out.append(b)
        d += dt.timedelta(days=1)
    out.sort(key=lambda b: b["t"])
    return out


def _syn_session(code: str, day: dt.date, sess: str, first_min: int, count: int, ref: float, phase: float,
                 rule: TickRule) -> list[dict]:
    rng = random.Random(_seed(code, day.isoformat(), sess))
    o = day.toordinal() + (0.5 if sess == "N" else 0.0)
    center = ref * (1 + 0.05 * math.sin(2 * math.pi * o / 37.0 + phase) + 0.02 * math.sin(2 * math.pi * o / 9.3))
    c_dec = Decimal(repr(round(center, 6)))
    try:
        lo_lim, hi_lim = rule.limits(c_dec)
        tick = rule.tick_at(c_dec)
        uniform = rule.tick_at(lo_lim) == rule.tick_at(hi_lim) == tick    # 整個範圍同一個升降單位：用快速取整
    except TickError:
        return []
    lo_f, hi_f, tick_f = float(lo_lim), float(hi_lim), float(tick)
    exp = tick.as_tuple().exponent
    places = -exp if isinstance(exp, int) and exp < 0 else 0

    def px(x: float) -> str:
        x = min(max(x, lo_f), hi_f)
        if uniform:
            return f"{round(x / tick_f) * tick_f:.{places}f}"
        return str(rule.round_nearest(Decimal(repr(round(x, 6)))))

    sigma = center * 0.0003                          # 每一小步（一分鐘 4 步）；均值回歸很弱，一天大約來回 1～2%
    x = center * (1 + rng.uniform(-0.004, 0.004))    # 開盤：跟中心價差一點（時段之間的跳空）
    base = dt.datetime.combine(day, dt.time(0, 0))
    bars: list[dict] = []
    for i in range(count):
        o_x = x
        hi_x = lo_x = x
        for _ in range(4):
            x += rng.gauss(0.0, sigma) + 0.0015 * (center - x)
            hi_x, lo_x = max(hi_x, x), min(lo_x, x)
        t = base + dt.timedelta(minutes=first_min + i)
        o_s, h_s, l_s, c_s = px(o_x), px(hi_x), px(lo_x), px(x)
        bars.append({"t": t.strftime("%Y-%m-%dT%H:%M"), "o": o_s, "h": h_s, "l": l_s, "c": c_s,
                     "v": rng.randint(1, 60)})
    return bars


# ── 離線演練：隨機漫步餵價 ────────────────────────────────────────────────

class RandomWalkFeeder:
    """隨機漫步餵價器（離線演練用）。

    - 每個代號第一步餵「參考價」（＝開盤價），之後每步上下走 step_ticks 檔（照升降單位，不超過漲跌停）。
    - 帶一點均值回歸（revert，0＝純隨機）：離參考價越遠越容易往回走，網格比較看得到來回成交。
    - codes=None：每一步都走 broker 目前有訂閱的代號（引擎訂閱哪些就走哪些）。
    - seed 固定 → 價格序列固定（測試用）。
    """

    def __init__(self, broker: BrokerPaper, codes: Iterable[str] | None = None, *, seed: int | None = None,
                 step_ticks: int = 1, interval_s: float = 1.0, revert: float = 0.3) -> None:
        self.broker = broker
        self.codes: list[str] | None = list(codes) if codes is not None else None
        self.rng = random.Random(seed)
        self.step_ticks = max(1, int(step_ticks))
        self.interval_s = max(0.001, float(interval_s))
        self.revert = max(0.0, min(0.45, float(revert)))
        self.steps = 0
        self.last_error = ""
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def _next_price(self, info: ContractInfo, cur: Decimal | None) -> Decimal | None:
        try:
            rule = rule_for(info)
        except TickError:
            return None
        ref, lo, hi = info.reference, info.limit_down, info.limit_up

        def clamp(p: Decimal) -> Decimal:
            if hi is not None and p > hi:
                p = hi
            if lo is not None and p < lo:
                p = lo
            return p

        if cur is None:
            return clamp(rule.round_nearest(ref)) if ref is not None and ref > 0 else None
        base = cur if rule.is_valid(cur) else rule.round_nearest(cur)
        p_up = 0.5
        if ref is not None and self.revert:
            dev = 0.0
            if base > ref and hi is not None and hi > ref:
                dev = float((base - ref) / (hi - ref))
            elif base < ref and lo is not None and ref > lo:
                dev = -float((ref - base) / (ref - lo))
            p_up = min(0.95, max(0.05, 0.5 - self.revert * dev))
        n = self.step_ticks if self.rng.random() < p_up else -self.step_ticks
        try:
            new = rule.step(base, n)
        except TickError:
            new = base
        new = clamp(new)
        return new if new > 0 else base

    def step(self) -> dict[str, Decimal]:
        """每個代號走一步並餵進 broker。回傳 {實際代號: 新價}。"""
        codes = list(self.codes) if self.codes is not None else self.broker.subscribed_codes()
        out: dict[str, Decimal] = {}
        for code in codes:
            info = self.broker.resolve_contract(code)
            if info is None:
                continue
            p = self._next_price(info, self.broker.last_price(info.code))
            if p is None:
                continue
            self.broker.feed_price(info.code, p)
            out[info.code] = p
        self.steps += 1
        return out

    def start(self) -> None:
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="paper-feeder", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while not self._stop.wait(self.interval_s):
            try:
                self.step()
            except Exception as e:  # noqa: BLE001  餵價執行緒不能死
                self.last_error = f"{type(e).__name__}: {e}"

    def stop(self, timeout: float = 2.0) -> None:
        self._stop.set()
        t = self._thread
        if t is not None and t is not threading.current_thread():
            t.join(timeout)
        self._thread = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()


def make_demo_broker(*, clock: Callable[[], dt.datetime] | None = None, account: dict | None = None,
                     auto_ref: dict | None = None, positions: list[PositionRow] | None = None,
                     seed: int | None = None, interval_s: float = 1.0, step_ticks: int = 1) -> BrokerPaper:
    """視窗「離線演練」用的紙上券商：任何代號都能查（自動合成合約）、connect() 後自動隨機漫步餵價
    （走引擎訂閱的代號）、close() 停止；程式整夜開著時每天 06:00 後自動換日（auto_roll）。

    account：設定檔的 account（can_daytrade／can_daytrade_short），讓紙上券商的檢查跟引擎的假設一致；None＝都允許。
    auto_ref：{代號: 參考價}，建議填各網格的中間價（或起始價），不然股票預設參考價 100、期貨 46000。
    """
    acct = account or {}
    rules = {
        "auto_contracts": True,
        "auto_ref": dict(auto_ref or {}),
        "daytrade_ok": bool(acct.get("can_daytrade", True)),
        "daytrade_short_ok": bool(acct.get("can_daytrade_short", True)),
        "gap_improve": True,
        "auto_roll": True,
        "demo_feed": {"interval_s": interval_s, "seed": seed, "step_ticks": step_ticks},
    }
    return BrokerPaper(positions=positions, clock=clock, rules=rules)


# ── 自我檢查（不連網；給 app.py --selftest，打包後在別台電腦也能跑） ─────

def paper_selftest() -> list[tuple[bool, str]]:
    """跑一輪紙上撮合的基本情境，回傳 [(通過, 項目說明)]。不需要 shioaji、不寫檔、不連網。"""
    results: list[tuple[bool, str]] = []

    def check(name: str, fn: Callable[[], bool]) -> None:
        try:
            results.append((bool(fn()), name))
        except Exception as e:  # noqa: BLE001
            results.append((False, f"{name}：{type(e).__name__}: {e}"))

    now = [dt.datetime(2026, 10, 5, 9, 0, 0)]
    stock = ContractInfo(kind=KIND_STOCK, code="2330", name="台積電", reference=Decimal("100"),
                         limit_up=Decimal("110"), limit_down=Decimal("90"), day_trade="Yes")
    fut = ContractInfo(kind=KIND_FUTURE, code="TXFJ6", query_code="TXFR1", name="臺股期貨10",
                       reference=Decimal("23000"), limit_up=Decimal("25300"), limit_down=Decimal("20700"),
                       tick=Decimal("1"), root="TXF", underlying_kind="I")
    b = BrokerPaper({"2330": stock, "TXFR1": fut},
                    [PositionRow(kind=KIND_STOCK, code="2330", direction=BUY, cond=COND_CASH, qty=5, yd_qty=5)],
                    clock=lambda: now[0])
    events: list[object] = []
    b.set_sink(events.append)
    b.connect()

    def lo(side: str, price: str, qty: int = 1, **kw: Any) -> LiveOrder:
        return LiveOrder(grid_id="g001", side=side, price=Decimal(price), qty=qty, code=kw.pop("code", "2330"),
                         kind=kw.pop("kind", KIND_STOCK), cond=kw.pop("cond", COND_CASH), **kw)

    b.feed_price("2330", "100")
    buy = b.place(lo(BUY, "99"))
    check("掛買單（未成交先掛著）", lambda: buy.ok and b.order(buy.broker_id).status == SJ_SUBMITTED)
    check("價格碰到才成交（成交價＝委託價）",
          lambda: b.feed_price("2330", "99") == 1 and b.order(buy.broker_id).deals[0][1] == Decimal("99"))
    imm = b.place(lo(BUY, "100", 1))
    check("可成交的單立即以現價成交", lambda: imm.ok and b.order(imm.broker_id).status == SJ_FILLED)
    check("價格檔數錯誤會被拒絕", lambda: b.place(lo(BUY, "99.95")).msg == MSG_TICK)
    check("超過漲跌幅會被拒絕", lambda: b.place(lo(BUY, "111")).msg == MSG_LIMIT)
    check("現股賣超過庫存會被拒絕", lambda: b.place(lo(SELL, "101", 6)).msg == MSG_CASH_SELL)
    ioc = b.place(lo(BUY, "95", 2, order_type="IOC"))
    check("IOC 沒成交的部分會刪除", lambda: b.order(ioc.broker_id).status == SJ_CANCELLED)
    check("期貨近月代號對應到實際月份", lambda: b.contract(KIND_FUTURE, "TXFR1").code == "TXFJ6")
    check("期貨平倉超過部位會被拒絕",
          lambda: b.place(lo(SELL, "23000", 1, code="TXFJ6", kind=KIND_FUTURE, cond=OC_COVER)).msg == MSG_COVER)
    rest = b.place(lo(SELL, "105", 2))
    check("時段結束：掛著的單失效且不送事件",
          lambda: (lambda n0: b.end_session() >= 1 and len(events) == n0
                   and b.order(rest.broker_id).status == SJ_CANCELLED)(len(events)))
    b.roll_day()
    check("換日後部位轉成昨日庫存",
          lambda: any(p.cond == COND_CASH and p.yd_qty == 7 for p in b.positions(KIND_STOCK)))
    check("事件有委託與成交回報",
          lambda: any(isinstance(e, DealEvent) for e in events) and any(isinstance(e, OrderEvent) for e in events))
    b.close()
    return results
