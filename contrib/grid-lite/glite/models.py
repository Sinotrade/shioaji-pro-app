"""共用資料結構（引擎、券商介面、網格數學、視窗都用這一份）。

約定：
- 價格一律 Decimal（送單時才轉 float）；數量一律 int（股票＝張、期貨＝口）。
- 字串常數直接用 Shioaji 的值（"Buy"、"Cash"、"MarginTrading"、"New"…），券商層不用再翻譯。
- 所有 dataclass 都有 to_dict()/from_dict()，存檔用 JSON（Decimal 存成字串）。
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass, field, fields
from decimal import Decimal
from typing import Any

# ── 列舉（用字串常數，JSON 友善） ─────────────────────────────────────────

KIND_STOCK = "stock"
KIND_FUTURE = "future"

BUY = "Buy"
SELL = "Sell"

COND_CASH = "Cash"
COND_MARGIN = "MarginTrading"
COND_SHORT = "ShortSelling"
OC_NEW = "New"
OC_COVER = "Cover"
COND_LABEL = {
    (BUY, COND_CASH, False): "現買",
    (SELL, COND_CASH, False): "現賣",
    (SELL, COND_CASH, True): "現股當沖先賣",
    (BUY, COND_MARGIN, False): "資買",
    (SELL, COND_MARGIN, False): "資賣",
    (SELL, COND_SHORT, False): "券賣",
    (BUY, COND_SHORT, False): "券買",
    (BUY, OC_NEW, False): "新倉買",
    (SELL, OC_COVER, False): "平倉賣",
    (SELL, OC_NEW, False): "新倉賣",
    (BUY, OC_COVER, False): "平倉買",
}

# 委託的用途（journal 的 role，DESIGN §12）
ROLE_GRID = "grid"          # 網格格子單
ROLE_INITIAL = "initial"    # 補部位（開始、到期換月補回）
ROLE_STOP = "stop"          # 停損出場
ROLE_EXIT = "exit"          # 出清（網格部位照送單價格出場，保留的留著）
ROLE_ROLL_OUT = "roll_out"  # 自動轉倉：平近月
ROLE_ROLL_IN = "roll_in"    # 自動轉倉：建遠月（只建真的平掉的口數）
ROLE_LABEL = {ROLE_GRID: "網格", ROLE_INITIAL: "補部位", ROLE_STOP: "停損", ROLE_EXIT: "出清",
              ROLE_ROLL_OUT: "轉倉平近月", ROLE_ROLL_IN: "轉倉建遠月"}

ST_SENDING = "sending"        # 已寫檔、送單中（還沒拿到券商回覆）
ST_WORKING = "working"        # 掛在交易所（含部分成交）
ST_CANCELLING = "cancelling"  # 已送刪單、等確認
ST_DONE = "done"              # 全部成交或已刪
ST_FAILED = "failed"          # 券商拒絕
ST_UNKNOWN = "unknown"        # 送單逾時／結果不明：絕不自動重送，等同步
LIVE_STATES = frozenset({ST_SENDING, ST_WORKING, ST_CANCELLING, ST_UNKNOWN})
BUSY_STATES = frozenset({ST_SENDING, ST_CANCELLING, ST_UNKNOWN})
STATE_LABEL = {ST_SENDING: "送單中", ST_WORKING: "委託中", ST_CANCELLING: "刪單中",
               ST_DONE: "完成", ST_FAILED: "失敗", ST_UNKNOWN: "待確認"}

TAG_PREFIX = "LG"   # 委託 custom_field 前綴（≤6 英數；股票、期貨都帶）


def tag_for(grid_id: str) -> str:
    """'0001' → 'LG0001'（委託的 custom_field，6 碼英數；網格編號只增不回收）。"""
    digits = "".join(ch for ch in grid_id if ch.isdigit())[-4:] or "0"
    return f"{TAG_PREFIX}{int(digits):04d}"


def order_tag(o: Any) -> str:
    """這筆委託的 custom_field＝tag_for(grid_id)（股票、期貨都帶）。
    券商下單（broker_http／broker_paper）與引擎對回逾時的單都用這一個，兩邊才一致。"""
    return tag_for(str(getattr(o, "grid_id", "") or ""))


# ── 序列化小工具 ──────────────────────────────────────────────────────────

def _enc(v: Any) -> Any:
    if isinstance(v, Decimal):
        return str(v)
    if isinstance(v, dt.datetime):
        return v.isoformat(timespec="seconds")
    if isinstance(v, dt.date):
        return v.isoformat()
    if isinstance(v, (list, tuple)):
        return [_enc(x) for x in v]
    if isinstance(v, dict):
        return {k: _enc(x) for k, x in v.items()}
    return v


def D(v: Any) -> Decimal | None:
    """寬鬆轉 Decimal（None／空字串 → None）。float 先轉字串避免二進位誤差。"""
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    if isinstance(v, float):
        return Decimal(repr(v))
    return Decimal(str(v).strip())


class _Serial:
    _decimal_fields: tuple[str, ...] = ()
    _date_fields: tuple[str, ...] = ()

    def to_dict(self) -> dict:
        return {f.name: _enc(getattr(self, f.name)) for f in fields(self)}  # type: ignore[arg-type]

    @classmethod
    def from_dict(cls, d: dict):
        names = {f.name for f in fields(cls)}  # type: ignore[arg-type]
        kw = {}
        for k, v in (d or {}).items():
            if k not in names:
                continue
            if k in cls._decimal_fields:
                v = D(v)
            elif k in cls._date_fields and isinstance(v, str) and v:
                v = dt.date.fromisoformat(v[:10])
            kw[k] = v
        return cls(**kw)


# ── 委託（先寫檔再送單） ──────────────────────────────────────────────────

@dataclass
class LiveOrder(_Serial):
    cid: str = ""                  # 本地序號（journal 內唯一，如 L000123）
    grid_id: str = ""
    session: str = ""              # 時段 id（如 2026-10-05_S）
    role: str = ROLE_GRID
    level: int = -1                # 網格第幾格（initial／stop／exit／roll_out／roll_in 用 -1）
    side: str = BUY
    price: Decimal = Decimal("0")
    qty: int = 0
    cond: str = COND_CASH          # 股票 Cash/MarginTrading/ShortSelling；期貨 New/Cover
    daytrade_short: bool = False   # 現股當沖先賣
    kind: str = KIND_STOCK
    code: str = ""                 # 實際下單代號（期貨為月份代號）
    price_type: str = "LMT"        # LMT／MKP／MKT
    order_type: str = "ROD"        # ROD／IOC／FOK
    state: str = ST_SENDING
    broker_id: str = ""            # trade.order.id（＝成交回報 trade_id）
    seqno: str = ""
    ordno: str = ""
    filled: int = 0                # 已成交（單調遞增）
    cancelled: int = 0
    msg: str = ""
    cancel_requested: bool = False  # 本程式送過刪單（用來分辨「手動刪單」）
    created: str = ""
    updated: str = ""
    cancel_attempts: int = 0       # 本程式送過幾次刪單（刪單晚生效時，刪單回報仍算本程式刪的，不是手動刪單）
    acked: bool = False            # 券商／交易所已接受（收到委託成功回報，或同步看到掛著）
    batch: int = -1                # 自動轉倉的第幾批（0 起算；ROLE_ROLL_OUT／ROLE_ROLL_IN 才有）。其他委託 -1
    chase: int = 0                 # 追價第幾次（0＝第一次送；DESIGN §5.3）
    attempt: int = 0               # 暫時性退單後第幾次重送（0＝第一次送；DESIGN §5.5）

    _decimal_fields = ("price",)

    @property
    def remaining(self) -> int:
        return max(0, self.qty - self.filled - self.cancelled)

    @property
    def live(self) -> bool:
        """還可能成交的單（含送單中、刪單中、待確認）。"""
        return self.state in LIVE_STATES and self.remaining > 0

    @property
    def key(self) -> tuple:
        return (self.side, self.price, self.cond, self.daytrade_short)

    @property
    def signed_fill(self) -> int:
        return self.filled if self.side == BUY else -self.filled


# ── 券商層 → 引擎 的事件 ─────────────────────────────────────────────────

@dataclass
class OrderEvent:
    broker_id: str
    seqno: str = ""
    ordno: str = ""
    op: str = "New"            # New／Cancel／UpdatePrice／UpdateQty／Reject
    ok: bool = True
    msg: str = ""
    kind: str = KIND_STOCK
    code: str = ""
    side: str = ""
    price: Decimal | None = None
    order_qty: int = 0
    cancel_qty: int = 0
    custom_field: str = ""
    event_id: str = ""
    ts: dt.datetime | None = None


@dataclass
class DealEvent:
    broker_id: str             # trade_id（＝下單時 trade.order.id）
    seqno: str = ""
    ordno: str = ""
    exchange_seq: str = ""
    event_id: str = ""
    kind: str = KIND_STOCK
    code: str = ""
    side: str = ""
    price: Decimal = Decimal("0")
    qty: int = 0
    cond: str = ""
    ts: dt.datetime | None = None

    @property
    def dedup_key(self) -> str:
        return self.event_id or f"{self.broker_id}|{self.exchange_seq}|{self.ordno}|{self.qty}|{self.price}"


@dataclass
class TickEvent:
    code: str
    price: Decimal
    ts: dt.datetime | None = None
    simtrade: bool = False     # 試撮（不當成交價用）


BIDASK_DEPTH = 5


@dataclass
class BidAskEvent:
    """五檔（bidask_stk／bidask_fop 串流的一則）。四個清單一律 BIDASK_DEPTH（5）個：第 0 個是委買1／委賣1。
    那一檔沒有掛單（價格是 0、沒有量、或伺服器沒給）→ 價格 None、量 0；整邊都是 None＝那一邊沒有掛單（鎖漲跌停）。
    ts＝交易所時間（台北時間 naive）；recv＝券商層收到的時間（券商層的時鐘）；simtrade＝試撮（不能拿來送單）。"""
    code: str
    kind: str = KIND_STOCK
    ts: dt.datetime | None = None
    bid_price: list = field(default_factory=lambda: [None] * BIDASK_DEPTH)
    bid_volume: list = field(default_factory=lambda: [0] * BIDASK_DEPTH)
    ask_price: list = field(default_factory=lambda: [None] * BIDASK_DEPTH)
    ask_volume: list = field(default_factory=lambda: [0] * BIDASK_DEPTH)
    simtrade: bool = False
    recv: dt.datetime | None = None

    @property
    def bid1(self) -> Decimal | None:
        return self.bid_price[0] if self.bid_price else None

    @property
    def ask1(self) -> Decimal | None:
        return self.ask_price[0] if self.ask_price else None


@dataclass
class SessionEvent:
    kind: str                  # up／down／reconnecting／reconnected／error
    info: str = ""


# ── 券商層查詢結果 ────────────────────────────────────────────────────────

@dataclass
class ContractInfo(_Serial):
    kind: str = KIND_STOCK
    code: str = ""             # 實際下單代號（期貨為月份代號，如 TXFJ6）
    query_code: str = ""       # 使用者填的（如 TXFR1）
    name: str = ""
    exchange: str = ""         # TSE／OTC／TAIFEX
    reference: Decimal | None = None
    limit_up: Decimal | None = None
    limit_down: Decimal | None = None
    update_date: dt.date | None = None
    tick: Decimal | None = None          # 期貨固定跳動（指數期）；股票／股期用級距表
    is_etf: bool = False
    underlying_kind: str = ""            # 期貨：I 指數／S 個股／E ETF
    root: str = ""                       # 期貨商品根（TXF、MXF、TMF、CDF…）
    day_trade: str = ""                  # Yes／OnlyBuy／No
    disposition_level: int = 0           # 0＝非處置
    trading_suspended: bool = False
    full_delivery: bool = False          # 全額交割（變更交易方法）
    attention: bool = False
    margin_ok: bool = True               # 可融資買進
    short_ok: bool = True                # 可融券賣出
    below_ref_shortable: bool = True     # 平盤下可融券
    last_trading_date: dt.date | None = None  # 期貨最後交易日
    delivery_month: str = ""
    multiplier: Decimal | None = None    # 期貨每點價值／股票每張股數

    _decimal_fields = ("reference", "limit_up", "limit_down", "tick", "multiplier")
    _date_fields = ("update_date", "last_trading_date")


@dataclass
class Quote:
    code: str
    price: Decimal | None = None       # 最新成交價（盤前為 None 或參考價）
    reference: Decimal | None = None
    ts: dt.datetime | None = None      # 台北時間（naive）
    last: Decimal | None = None        # 最近一次成交價（不管是不是今天的；盤前通常＝上一個交易日收盤）
    last_ts: dt.datetime | None = None  # last 的成交時間（台北時間 naive）
    bid1: Decimal | None = None        # 快照的委買1／委賣1（只有一檔；沒有掛單或沒給＝None）：五檔沒來時當備援
    ask1: Decimal | None = None


@dataclass
class PositionRow:
    kind: str
    code: str
    direction: str             # Buy＝多／Sell＝空（股票 Sell＝融券）
    cond: str = ""             # 股票：Cash／MarginTrading／ShortSelling；期貨空字串
    qty: int = 0               # 目前（含今日）
    yd_qty: int = 0            # 昨日庫存
    price: Decimal | None = None
    # 2026-10-04 庫存頁：odd＝股票零股（不足一張的股數；紙上撮合的初始部位可以給，永豐的另外用 Broker.stock_shares 查），
    # last＝券商部位資料帶的現價（沒有＝None）。只加不改
    odd: int = 0
    last: Decimal | None = None


@dataclass
class OrderSnapshot:
    """sync_orders() 的一筆（update_status＋list_trades 正規化）。"""
    broker_id: str
    seqno: str = ""
    ordno: str = ""
    kind: str = KIND_STOCK
    code: str = ""
    side: str = ""
    price: Decimal | None = None
    qty: int = 0
    filled: int = 0
    cancelled: int = 0
    status: str = ""           # PendingSubmit／PreSubmitted／Submitted／PartFilled／Filled／Cancelled／Failed／Inactive
    msg: str = ""
    cond: str = ""
    daytrade_short: bool = False
    custom_field: str = ""
    order_datetime: dt.datetime | None = None
    deals: list[tuple] = field(default_factory=list)   # [(seq, price, qty, ts)]


@dataclass
class PlaceResult:
    ok: bool
    broker_id: str = ""
    seqno: str = ""
    ordno: str = ""
    status: str = ""
    msg: str = ""
    timeout: bool = False      # 逾時／結果不明 → 引擎標 unknown、不重送
    filled: int = 0            # 下單回傳時已知的成交量（通常 0）
    # 沒有送到券商（連線中斷、伺服器剛重開、送單關卡擋下、帳務查詢額度用完…；原因結尾「，請稍後再試」）→ 引擎當暫時性退單：
    # 退避後重送、不封鎖價位。送單前就檢查出來的錯（數量、價格、代號、信用別）不算（not_sent=False，照退單處理）
    not_sent: bool = False
