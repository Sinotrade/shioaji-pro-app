"""券商介面。引擎只認這個介面；實作有 broker_sj（永豐 Shioaji）與 broker_paper（紙上撮合）。

執行緒約定（很重要）：
- 下面所有方法都只會被**引擎執行緒**呼叫（同一條），實作不必自己加鎖。
- 券商的 callback（委託／成交／tick／連線事件）在券商自己的執行緒觸發：
  實作只能把正規化後的事件物件（models.OrderEvent／DealEvent／TickEvent／SessionEvent）
  丟給 `self.emit(event)`，**不可以在 callback 裡呼叫任何下單或查詢 API**。
"""
from __future__ import annotations

import abc
from typing import Callable

from .models import ContractInfo, LiveOrder, OrderSnapshot, PlaceResult, PositionRow, Quote


class BrokerError(Exception):
    """券商層錯誤（訊息給人看，中文）。"""


class LoginError(BrokerError):
    pass


class Broker(abc.ABC):
    env: str = "paper"          # 'sim'（永豐模擬）／'prod'（永豐正式）／'paper'（紙上）
    # 上一次 sync_orders() 真的有更新到的帳戶種類（{'stock','future'} 的子集合）。None＝全部都有（不會部分失敗）。
    # 引擎只對「有更新到的種類」判斷委託不見了／孤兒委託；沒更新到的種類當作這次沒同步。
    last_sync_kinds: set[str] | None = None

    def __init__(self) -> None:
        self._sink: Callable[[object], None] | None = None

    # ── 事件出口 ──
    def set_sink(self, put: Callable[[object], None]) -> None:
        self._sink = put

    def emit(self, event: object) -> None:
        s = self._sink
        if s is not None:
            try:
                s(event)
            except Exception:  # noqa: BLE001  事件出口絕不能讓券商執行緒掛掉
                pass

    # ── 連線 ──
    @abc.abstractmethod
    def connect(self) -> dict:
        """登入（正式環境另外啟用憑證）。回傳帳戶資訊：
        {'stock': {'account_id', 'signed'} 或 None, 'future': {...} 或 None, 'person_id_masked': str}
        失敗丟 LoginError（訊息要能直接給使用者看，例如「IP 不在白名單」「憑證密碼錯誤」）。"""

    @abc.abstractmethod
    def close(self) -> None:
        """登出、釋放連線（可重複呼叫）。"""

    @abc.abstractmethod
    def is_connected(self) -> bool: ...

    # ── 合約與行情 ──
    @abc.abstractmethod
    def contract(self, kind: str, code: str) -> ContractInfo:
        """查合約（期貨 R1/R2 要解析成實際月份，ContractInfo.code＝月份代號、query_code＝原輸入）。
        找不到丟 LookupError。"""

    @abc.abstractmethod
    def quotes(self, infos: list[ContractInfo]) -> dict[str, Quote]:
        """快照：{實際代號: Quote}。"""

    @abc.abstractmethod
    def subscribe(self, info: ContractInfo, quote_types: tuple = ("Tick", "BidAsk")) -> None:
        """訂閱行情：Tick＝逐筆成交（TickEvent）、BidAsk＝五檔（BidAskEvent），事件經 emit 送出。"""

    @abc.abstractmethod
    def unsubscribe(self, info: ContractInfo) -> None: ...

    # ── 委託 ──
    @abc.abstractmethod
    def place(self, o: LiveOrder) -> PlaceResult:
        """依 LiveOrder 下單（kind、code、side、price、qty、cond、daytrade_short、price_type、order_type）。
        委託的 custom_field 用 models.order_tag(o)（股票、期貨都帶）。
        - 成功：ok=True，帶 broker_id（trade.order.id）、seqno、ordno（可能空）。
        - 券商拒絕：ok=False、msg＝原因。
        - 逾時或結果不明：ok=False、timeout=True（引擎會標 unknown，不重送）。
        - 沒有送到券商（暫時性）：ok=False、not_sent=True（引擎退避後重送）。
        不可丟例外（全部轉成 PlaceResult）。"""

    @abc.abstractmethod
    def cancel(self, o: LiveOrder) -> PlaceResult:
        """刪單（用 o.broker_id 找回 trade）。規則同 place。"""

    @abc.abstractmethod
    def sync_orders(self, kinds=None, refresh: bool = False, *, manual: bool = False) -> list[OrderSnapshot]:
        """今天的委託。kinds＝要同步的帳戶種類（None＝全部）；refresh＝True 才向券商更新委託狀態（算一次帳務查詢），
        預設只讀伺服器的委託快取。只回今天的（加上更早但還活著的）。manual＝使用者按的（不受自動查詢的額度限制）。"""

    @abc.abstractmethod
    def positions(self, kind: str, *, manual: bool = False) -> list[PositionRow]:
        """帳上部位（只查這一種帳戶）。股票分 cond（Cash／MarginTrading／ShortSelling）並帶 yd_qty；期貨帶實際月份代號。"""

    def subs_total(self) -> int | None:
        """整台伺服器的行情訂閱數；不知道回 None（這個實作沒有）。不算帳務查詢。"""
        return None

    def acct_total_today(self, now=None) -> tuple[int, bool] | None:
        """整台電腦今天的帳務查詢次數 (次數, 有缺口＝至少)；不知道回 None（這個實作沒有）。不算帳務查詢。"""
        return None

    def stock_shares(self, *, manual: bool = False) -> dict[str, int] | None:
        """股票帳上部位的**股數**（含零股；庫存頁顯示零股用，2026-10-04）：{'代號|cond|direction': 股數}
        （cond＝Cash／MarginTrading／ShortSelling、direction＝Buy／Sell，同 positions()）。
        不支援回 None（引擎把零股當 0、說明查不到）；查詢失敗丟 BrokerError。整股張數一律看 positions()。"""
        return None

    def usage(self) -> dict:
        """流量／連線數（有就回）。"""
        return {}

    def account_flags(self) -> dict:
        """帳戶層資訊（signed 等），給一鍵檢查用。"""
        return {}

    def account_quotas(self, kinds=None, *, limits: bool = True, manual: bool = False) -> dict | None:
        """帳戶額度（帳戶額度 2026-10-05，DESIGN §6.12）：證券當日買賣額度／融資券額度／銀行餘額、期貨保證金，給畫面顯示
        （只顯示、只提醒，不擋單）。引擎在背景執行緒呼叫，**不可丟例外**（每個查詢各自包好、失敗寫在 error）。
        kinds＝要查的帳戶種類（None＝全部）：保證金只在要求 future 時查。
        limits=False＝這次不查當日買賣額度（永豐文件：只在交易日 08:30～15:00 查得到），其他照查。
        回 {'ts', 'sim', 'stock': {...}|None, 'future': {...}|None, 'error'}（欄位見 broker_sj.account_quotas）；
        演練回 {'paper': True}；這個實作沒有額度回 None。"""
        return None

    def kbars(self, info: ContractInfo, start, end) -> list[dict] | None:
        """歷史 1 分 K（回測用；只會被引擎執行緒呼叫）。start／end 是 datetime.date（含頭含尾）。
        回傳 [{'t': 'YYYY-MM-DDTHH:MM'（台北時間、K 棒結束那一分）, 'o','h','l','c': 價格字串, 'v': int}]，
        依時間排序；不支援回 None；查詢失敗丟 BrokerError。"""
        return None

    def catalog(self) -> dict | None:
        """商品表（畫面的代號搜尋用；引擎登入後每天存一次 data/catalog.json）。格式同 store.load_catalog：
        {'stocks': [{'code','name','ex','cat'}], 'futures': [{'root','name','uk','under','under_name','mult','tick',
        'months': [{'code','month','ltd'}]}]}。沒有（紙上撮合）或讀不到回 None；**不可丟例外**。"""
        return None
