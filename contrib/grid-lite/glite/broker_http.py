"""網頁版 Shioaji Pro 的 shioaji server 券商實作（HTTP＋SSE；env＝'sim'／'prod'，跟著伺服器目前的登入）。

網頁版（shioaji-pro-web）的啟動器在本機開一個 shioaji server（預設 http://127.0.0.1:21322），使用者在網頁上登入。
這個實作不自己登入永豐：下單、刪單、查委託、部位、額度、合約、快照、K 線都走那個伺服器的 HTTP API，委託／成交回報與
逐筆成交走它的 SSE 串流——整台電腦只有網頁版那一個登入（使用者 2026-10-29：「都吃同一個 API 登入」）。

跟 broker_sj 同一份 Broker 介面、同樣的規則（DESIGN §11、broker_base 的執行緒約定）：
- 欄位跟 SDK 幾乎一樣（2026-10-29 對過 1.7.8 伺服器的 openapi 與實際回傳）：回報 dict、Trade、部位、合約資料都用 broker_sj 的
  轉換函式，HTTP 的 dict 用 _Obj 包一層讓 getattr 讀得到。不一樣的地方：委託時間是 status.order_ts（epoch 秒）、快照與 K 線的時間是
  台北時間的 ISO 字串（K 棒時間＝結束那一分，跟 SDK 一樣）。
- place／cancel 絕不丟例外：伺服器回 409／OrderOutcomeUnknown、其他 5xx、送出後逾時或斷線 → timeout=True（結果不明，引擎標待確認、
  不重送，等 sync_orders）；503／NotConnected、連不上伺服器、伺服器剛重開還沒確認（都沒有送出）→ ok=False、原因帶「請稍後再試」
  （引擎當成暫時性退單：退避幾秒後自動重送，不封鎖價位；不能回 timeout：沒送出的單同步永遠查不到，那一格會整個時段卡在待確認）；
  其他 4xx → 拒絕＋原因。503／NotConnected（網頁版伺服器跟永豐的連線斷了）另外先停止送單、等伺服器說恢復了才接回：
  不然引擎每格自動重送 5 次（約 93 秒）就用完，那個價位整個時段不再送。
- 不登出：close() 只停掉自己的串流，網頁版的登入不動。
- 伺服器重新啟動（回應標頭 x-shioaji-instance 變了）→ 先不送單、不查（stale），環境、帳戶沒變就自己接回來（reconnected）；
  網頁版換了模擬／正式或帳戶 → 這個連線不再用（dropped_why），由網頁版主機（webhost.py）中斷引擎。引擎自己重新連線（同一個物件
  close()＋connect()）也只接第一次連上的那組帳戶。委託編號只在同一個伺服器程序有效：重開後換成引擎認得的編號。規則細節在 BrokerHTTP 的說明。
- 委託回報串流斷了就送 down，接回來送 reconnected：引擎會先跟券商核對委託（斷線期間的回報靠同步補回來）。
- 行情訂閱跟網頁版共用：訂閱可以重複送（伺服器當成同一個）；**不取消訂閱**——網頁版的面板可能也在看同一檔，取消了它們會停住。
  每 RESUB_EVERY_S 秒把自己要的訂閱再送一次，網頁版那邊取消了也會補回來。逐筆（Tick）跟五檔（BidAsk）分開記、分開訂。
- 委託都帶 custom_field（models.order_tag；股票、期貨都帶）：期貨的標記只在委託清單看得到，期貨回報本身沒有，回報照舊靠編號、序號對。
- 帳務查詢（/portfolio/*、/order/trades 沒有明寫 refresh:false 的）整台一天不能超過 3000 次：每一次都記進 budget
  （budget.py）；自動的查詢先問 budget.allow_auto()，不准就不送（丟 AcctBudgetError），使用者按的（manual=True）照送照記。
  委託同步預設只讀伺服器的委託快取（refresh:false，不算次數）＋快取健康度（trade_cache_health，不算次數）。
- 成交回報的訂閱：先讀 trade_cache_health，寫 NotSubscribed（或讀不到）才 subscribe_trade（重複訂閱會把同一個登入
  另一個帳戶的回報弄掉）。
"""
from __future__ import annotations

import datetime as dt
import hashlib
import http.client
import json
import os
import re
import socket
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from decimal import Decimal
from typing import Any, Callable

from .broker_base import Broker, BrokerError, LoginError
from .broker_sj import (ALIVE_STATUSES, FUT_QUOTE_MAX_AGE, FUTURE_OCTYPES, MAX_FUTURE_LOTS, MAX_STOCK_LOTS,
                        QUOTA_FUTURE_FIELDS, QUOTA_STOCK_FIELDS, SNAPSHOT_CHUNK, STOCK_CONDS, SYNC_WINDOW, TPE,
                        _acct_info, _dec, _dec_pos, _dec_text, _int, _is_uncertain_text, _short, _val, account_key,
                        catalog_future_row, deal_event_from, epoch_to_taipei, futures_contract_info, mask_id,
                        normalize_future_code, order_error_message, order_event_from, result_from_trade,
                        snapshot_from_trade, state_code, stock_contract_info, stock_position_row, future_position_row,
                        taipei_now, _date_text)
from .models import (BIDASK_DEPTH, KIND_FUTURE, KIND_STOCK, BidAskEvent, ContractInfo, LiveOrder, OrderSnapshot,
                     PlaceResult, PositionRow, Quote, SessionEvent, TickEvent, order_tag)

try:  # 日誌模組（沒有也不能害本模組 import 失敗）
    from . import log as _logmod
except Exception:  # noqa: BLE001
    _logmod = None  # type: ignore[assignment]


def _log(msg: str, level: str = "info") -> None:
    try:
        if _logmod is not None:
            _logmod.log(f"[網頁版] {msg}", level)
    except Exception:  # noqa: BLE001
        pass


# ── 常數 ──────────────────────────────────────────────────────────────────

# 網頁版啟動器的網頁埠：/api 轉送到啟動器自己開的 shioaji server（不直連 21322：官方桌面版占用 21322 時才不會連錯）。
# 正式執行時一律用啟動器給的 --sidecar
DEFAULT_BASE = "http://127.0.0.1:5173"
UA = "gridlite-web"
ORDER_TIMEOUT_S = 10.0           # place_order／cancel_order（同 broker_sj 的 10 秒）
QUERY_TIMEOUT_S = 15.0           # trades（refresh）、部位、快照、額度
KBARS_TIMEOUT_S = 60.0
INFO_TIMEOUT_S = 5.0
CONNECT_WAIT_S = 6.0             # connect()：等委託回報串流接上最多幾秒
SSE_READ_TIMEOUT_S = 45.0        # 串流這麼久什麼都沒收到（伺服器會送 heartbeat）→ 當成斷了、重接
SSE_BACKOFF_S = (1, 2, 5, 10)
RESUB_EVERY_S = 60.0
REVAL_EVERY_S = 5.0              # 伺服器重新啟動後：隔多久確認一次環境與帳戶（網頁版可能還在登入）
REVAL_TRIES = 60                 # 最多試幾次（5 分鐘；引擎自己的重新連線（close＋connect，5～30 秒一次）通常更早接手）
UPSTREAM_PROBE_S = 3.0           # 網頁版伺服器跟永豐的連線斷了（下單回 503／NotConnected）之後：隔多久問一次恢復了沒
LEARN_WAIT_S = 5.0               # 新的物件：第一次 learn_orders 之前到的委託／成交回報先排隊，最多等幾秒
INSTANCE_HEADER = "x-shioaji-instance"
OUTCOME_UNKNOWN = "OrderOutcomeUnknown"
NOT_CONNECTED = "NotConnected"
SESSION_NOT_ESTABLISHED = "SessionNotEstablished"   # 永豐那端（Solace）的連線還在恢復：資料端點回 500
# 沒送出的下單／刪單原因結尾：引擎（engine.TRANSIENT_REJECT 有「請稍後」「稍後再試」）當成暫時性退單——退避幾秒後自動重送，
# 不封鎖價位、不算停損／出清／結算／轉倉的退單。結尾有這一句的一律 PlaceResult.not_sent=True（引擎看 not_sent，不比對字串）
RETRY_LATER = "，請稍後再試"
NOT_SUBSCRIBED = "NotSubscribed"              # trade_cache_health 的 reasons：這個帳戶沒有訂成交回報
TRADE_RESUB_GAP_S = 60.0                      # 同步時看到 NotSubscribed 補訂：同一種帳戶兩次至少隔幾秒
CACHE_HEALTHY = "Healthy"                     # trade_cache_health 的 state：Unknown／Healthy／Degraded
HEALTH_TIMEOUT_S = 5.0
MONITOR_TIMEOUT_S = 5.0
MONITOR_HEADERS = {"X-Shioaji-Activity": "dashboard"}   # 本機監控的讀取（同網頁版）：只問本機統計，不吃券商額度
METRICS_PATH = "/api/v1/monitor/metrics"
SUBS_PATH = "/api/v1/monitor/subscriptions?limit=1"
# 委託類裡真的下單、改單、刪單的（不是帳務查詢；同網頁版 src/lib/index-arb.ts 的 ORDER_ACTION_EP）
ORDER_ACTION_EP = re.compile(r"/(place_order|cancel_order|update_order|update_price|update_qty|place_comboorder|"
                             r"cancel_comboorder)$")
# 五檔串流：single＝每種事件一條（/api/v1/stream/data/bidask_stk、bidask_fop）；all＝總串流（/api/v1/stream/data?region=TW，
# 先比事件名稱、只解析五檔）；auto＝先用 single，路徑不存在（4xx）就自己改用 all。環境變數 GRIDLITE_BIDASK_STREAM 可以指定
BIDASK_EVENTS = ("bidask_stk", "bidask_fop")
BIDASK_ALL_PATH = "/api/v1/stream/data?region=TW"
BIDASK_MODES = ("auto", "single", "all")
BIDASK_MISSING_STATUS = frozenset({400, 404, 405, 410, 422, 501})   # 單一事件路徑「沒有這條」的回應
BIDASK_OLDER_S = 1.0             # 同一檔的五檔：比手上的舊、又差不到這麼多秒 → 晚到的舊資料，不蓋掉新的
ID_KEEP = 20000                  # 委託編號對照最多記幾筆（超過留後面一半）
ID_MAX_AGE_S = 36 * 3600         # 委託編號對照多久沒看到就丟（序號跨日可能重複；ROD 只當盤有效，夜盤跨午夜也夠）
ID_MATCH_WINDOW_S = 1800         # 用序號找回同一筆：兩邊都有委託時間的話，相差要在 30 分鐘內（同引擎 _snap_fits）
_SEC_KIND = {"STK": KIND_STOCK, "FUT": KIND_FUTURE}
_KIND_SEC = {KIND_STOCK: "STK", KIND_FUTURE: "FUT"}
_SEC_NAME = {"STK": "股票", "FUT": "期貨", "OPT": "選擇權", "IND": "指數", "WRT": "權證"}
_STATE_FOR_VARIANT = ("StockOrder", "StockDeal", "FuturesOrder", "FuturesDeal")


# ── 小工具 ────────────────────────────────────────────────────────────────

class _Obj:
    """HTTP 的 dict 包成可以 getattr 的物件（給 broker_sj 讀 SDK 物件的轉換函式用）；巢狀的 dict／list 一樣包。
    沒有的欄位丟 AttributeError（getattr(x, 'copy', None) 這種會拿到預設值）。dict() 回原本的 dict（_getter 會用）。"""

    __slots__ = ("_d",)

    def __init__(self, d: dict) -> None:
        self._d = d

    def __getattr__(self, name: str) -> Any:
        try:
            v = self._d[name]
        except (KeyError, TypeError):
            raise AttributeError(name) from None
        return _wrap(v)

    def dict(self) -> dict:
        return self._d


def _wrap(v: Any) -> Any:
    if isinstance(v, dict):
        return _Obj(v)
    if isinstance(v, list):
        return [_wrap(x) for x in v]
    return v


def parse_naive(x: Any) -> dt.datetime | None:
    """伺服器的時間字串（'2026-10-29T23:49:41.599000'；台北時間）→ naive datetime；帶時區的換成台北。看不懂回 None。"""
    if not x or not isinstance(x, str):
        return None
    try:
        d = dt.datetime.fromisoformat(x.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if d.tzinfo is not None:
        d = d.astimezone(TPE).replace(tzinfo=None)
    return d


def acct_req(acct: dict) -> dict:
    """帳務／委託查詢的帳戶欄位（AccountRequest）。"""
    return {"account_type": acct.get("account_type"), "broker_id": acct.get("broker_id"),
            "account_id": acct.get("account_id")}


def quote_from_http(d: dict, kind: str, now: dt.datetime) -> Quote | None:
    """/api/v1/data/snapshots 的一筆 → Quote（規則同 broker_sj.quote_from_snapshot；時間是 datetime 字串）。"""
    code = str(d.get("code") or "")
    if not code:
        return None
    ts = parse_naive(d.get("datetime"))
    close = _dec_pos(d.get("close"))
    vol = _int(d.get("total_volume"), 0) or 0
    last = close if (close is not None and vol > 0 and ts is not None) else None
    last_ts = ts if last is not None else None
    fresh = False
    if close is not None and vol > 0 and ts is not None:
        fresh = (now - ts) <= FUT_QUOTE_MAX_AGE if kind == KIND_FUTURE else ts.date() == now.date()
    # 快照只有委買1／委賣1（0＝沒有掛單）：五檔串流沒來時當備援（新不新由呼叫端看 ts）
    bid1, ask1 = _dec_pos(d.get("buy_price")), _dec_pos(d.get("sell_price"))
    if not fresh:
        return Quote(code=code, price=None, reference=None, ts=ts, last=last, last_ts=last_ts, bid1=bid1, ask1=ask1)
    chg = _dec(d.get("change_price")) or Decimal("0")
    ref = close - chg
    return Quote(code=code, price=close, reference=ref if ref > 0 else None, ts=ts, last=last, last_ts=last_ts,
                 bid1=bid1, ask1=ask1)


def trade_snapshot(t: dict) -> OrderSnapshot | None:
    """/api/v1/order/trades 的一筆 Trade → OrderSnapshot（broker_sj.snapshot_from_trade；委託時間在 status.order_ts）。"""
    if not isinstance(t, dict):
        return None
    status = dict(t.get("status") or {})
    if "order_datetime" not in status:
        status["order_datetime"] = epoch_to_taipei(status.get("order_ts"))
    return snapshot_from_trade(_Obj({**t, "status": status}))


def http_kbars_to_bars(kb: Any) -> list[dict]:
    """/api/v1/data/kbars（datetime 字串＝台北時間、K 棒結束那一分；Open/High/Low/Close/Volume 欄）→
    [{'t': 'YYYY-MM-DDTHH:MM', 'o','h','l','c': 價格字串, 'v': int}]（規則同 broker_sj.kbars_to_bars）。"""
    if not isinstance(kb, dict):
        return []
    cols = {k: list(kb.get(k) or []) for k in ("datetime", "Open", "High", "Low", "Close", "Volume")}
    n = min(len(cols[c]) for c in ("datetime", "Open", "High", "Low", "Close"))
    vols = cols["Volume"]
    out: dict[str, dict] = {}
    for i in range(n):
        ts = parse_naive(cols["datetime"][i])
        o, h, l, c = (_dec_pos(cols[k][i]) for k in ("Open", "High", "Low", "Close"))
        if ts is None or o is None or h is None or l is None or c is None:
            continue
        hi, lo = max(o, h, l, c), min(o, h, l, c)
        t = ts.strftime("%Y-%m-%dT%H:%M")
        out[t] = {"t": t, "o": str(o), "h": str(hi), "l": str(lo), "c": str(c),
                  "v": max(0, _int(vols[i] if i < len(vols) else 0, 0) or 0)}
    return [out[k] for k in sorted(out)]


def tick_from_sse(d: dict) -> TickEvent | None:
    """tick_stk／tick_fop 串流的一則 → TickEvent（close 是字串；盤中零股不要）。"""
    if not isinstance(d, dict) or d.get("intraday_odd") is True:
        return None
    code = str(d.get("code") or "")
    price = _dec(d.get("close"))
    if not code or price is None:
        return None
    # 伺服器的日期是「2026/10/30」（斜線；網頁版自己也是先換成「-」才解析；均價當沖空機網頁版 2026-11-16 查到的），
    # 時間「10:00:02.500000」。以前直接解析斜線格式 → ts 一直是 None（引擎改用自己的時間）
    day = str(d.get("date") or "").strip().replace("/", "-")
    tm = str(d.get("time") or "").strip()
    ts = parse_naive(f"{day}T{tm}") if day and tm else None
    return TickEvent(code=code, price=price, ts=ts, simtrade=bool(d.get("simtrade") or False))


def _book_side(prices: Any, volumes: Any) -> tuple[list, list]:
    """五檔的一邊 → (價格 BIDASK_DEPTH 個, 量 BIDASK_DEPTH 個)：價格 ≤ 0、看不懂、或那一檔沒有量 → None／0；不足 5 檔補 None／0。"""
    ps = list(prices) if isinstance(prices, (list, tuple)) else []
    vs = list(volumes) if isinstance(volumes, (list, tuple)) else []
    out_p: list = []
    out_v: list = []
    for i in range(BIDASK_DEPTH):
        p = _dec_pos(ps[i]) if i < len(ps) else None
        v = (_int(vs[i], 0) or 0) if i < len(vs) else 0
        if p is None or v <= 0:
            p, v = None, 0
        out_p.append(p)
        out_v.append(v)
    return out_p, out_v


def bidask_from_sse(d: Any, kind: str, recv: dt.datetime | None = None) -> BidAskEvent | None:
    """bidask_stk／bidask_fop 串流的一則 → BidAskEvent（價格是字串、日期是「2026/10/30」斜線格式；盤中零股不要）。
    kind＝事件名稱決定的商品種類；recv＝收到的時間。看不懂回 None。"""
    if not isinstance(d, dict) or d.get("intraday_odd") is True:
        return None
    code = str(d.get("code") or "").strip()
    if not code:
        return None
    day = str(d.get("date") or "").strip().replace("/", "-")
    tm = str(d.get("time") or "").strip()
    ts = parse_naive(f"{day}T{tm}") if day and tm else None
    bp, bv = _book_side(d.get("bid_price"), d.get("bid_volume"))
    ap, av = _book_side(d.get("ask_price"), d.get("ask_volume"))
    return BidAskEvent(code=code, kind=kind, ts=ts, bid_price=bp, bid_volume=bv, ask_price=ap, ask_volume=av,
                       simtrade=bool(d.get("simtrade") or False), recv=recv)


def acct_queries_of(endpoints: Any) -> int:
    """本機請求統計的一份 endpoints 裡算帳務查詢的次數（同網頁版 src/lib/index-arb.ts 的 acctQueriesOf）：
    portfolio 類全部，加上 order 類裡不是下單／改單／刪單的（update_status 等）。"""
    n = 0
    for e in endpoints or []:
        if not isinstance(e, dict):
            continue
        c = e.get("count")
        if isinstance(c, bool) or not isinstance(c, (int, float)) or not c > 0:
            continue
        cat = e.get("category")
        if cat == "portfolio" or (cat == "order" and not ORDER_ACTION_EP.search(str(e.get("endpoint") or ""))):
            n += int(c)
    return n


def _count_ok(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0


def metrics_report(r: Any) -> dict | None:
    """/api/v1/monitor/metrics 的回應檢查（同網頁版 server-monitor.ts 的 parseMetrics 會看的欄位）；格式不對回 None。"""
    if not isinstance(r, dict) or r.get("source") != "backend" or not isinstance(r.get("endpoints"), list):
        return None
    settings = r.get("settings")
    capture = settings.get("capture") if isinstance(settings, dict) else None
    if not isinstance(capture, dict) or not isinstance(capture.get("metrics"), bool):
        return None
    if not isinstance(r.get("history_incomplete"), bool) or not _count_ok(r.get("dropped")):
        return None
    for e in r["endpoints"]:
        if not isinstance(e, dict) or not isinstance(e.get("endpoint"), str) or not isinstance(e.get("category"), str) \
                or not _count_ok(e.get("count")):
            return None
    return r


def _iso_utc(t: dt.datetime) -> str:
    """台北時間 naive → UTC ISO（同網頁版 Date.toISOString：'2026-12-01T16:00:00.000Z'）。"""
    return (t - dt.timedelta(hours=8)).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def split_order_event(payload: Any) -> tuple[str, dict] | None:
    """order_event 串流的一則 → (StockOrder／StockDeal／FuturesOrder／FuturesDeal, 內容 dict)。
    包起來的 {state, data: {StockOrder: {...}}} 與舊的攤平格式都收；看不懂回 None。"""
    if not isinstance(payload, dict):
        return None
    data = payload.get("data")
    if isinstance(data, dict):
        for v in _STATE_FOR_VARIANT:
            body = data.get(v)
            if isinstance(body, dict):
                return v, body
        st = _val(payload.get("state"))
        if st in _STATE_FOR_VARIANT:
            return st, data
    st = _val(payload.get("state"))
    if st in _STATE_FOR_VARIANT and isinstance(payload.get("msg"), dict):
        return st, payload["msg"]
    return None


def _event_account_id(variant: str, body: dict) -> str:
    """回報是哪個帳戶的（委託回報在 order.account、成交回報在 account_id）；沒帶回 ''。"""
    if variant.endswith("Deal"):
        return str(body.get("account_id") or "")
    acct = (body.get("order") or {}).get("account") if isinstance(body.get("order"), dict) else None
    return str((acct or {}).get("account_id") or "") if isinstance(acct, dict) else ""


# ── HTTP 與 SSE ───────────────────────────────────────────────────────────

class SidecarError(BrokerError):
    """呼叫網頁版伺服器失敗。status＝HTTP 狀態碼（0＝沒收到回應）；code＝伺服器的 details.error_code；
    sent＝請求可能已經送到（送出後逾時、斷線）；timeout＝等回應逾時。"""

    def __init__(self, message: str, *, status: int = 0, code: str = "", sent: bool = True,
                 timeout: bool = False) -> None:
        super().__init__(message)
        self.message = message
        self.status = int(status or 0)
        self.code = code or ""
        self.sent = bool(sent)
        self.timeout = bool(timeout)


class AcctBudgetError(SidecarError):
    """自動的帳務查詢被 budget 擋下（本模組今天的次數到上限、或整台到停止的數字）：沒有送出。訊息寫原因（白話）。"""

    def __init__(self, message: str) -> None:
        super().__init__(message, code="AcctBudget", sent=False)


class SidecarClient:
    """網頁版 shioaji server 的 HTTP 用戶端（urllib；不經代理）。每個回應都看 x-shioaji-instance：變了就呼叫 on_instance。"""

    def __init__(self, base: str = DEFAULT_BASE) -> None:
        self.base = base.rstrip("/")
        u = urllib.parse.urlsplit(self.base)
        self.host = u.hostname or "127.0.0.1"
        self.port = u.port or 80
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.instance: str | None = None
        self.on_instance: Callable[[str, str], None] | None = None

    def seen_headers(self, headers: Any) -> None:
        try:
            inst = headers.get(INSTANCE_HEADER) if headers is not None else None
        except Exception:  # noqa: BLE001
            inst = None
        if not inst:
            return
        old = self.instance
        if old is None:
            self.instance = inst
        elif inst != old:
            self.instance = inst
            cb = self.on_instance
            if cb is not None:
                try:
                    cb(old, inst)
                except Exception:  # noqa: BLE001
                    pass

    def request(self, method: str, path: str, body: Any = None, *, timeout: float = QUERY_TIMEOUT_S,
                headers: dict | None = None) -> Any:
        data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
        hdrs = {"Content-Type": "application/json", "Accept": "application/json", "User-Agent": UA}
        if headers:
            hdrs.update({str(k): str(v) for k, v in headers.items()})
        req = urllib.request.Request(self.base + path, data=data, method=method, headers=hdrs)
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                raw = resp.read()
                self.seen_headers(resp.headers)
        except urllib.error.HTTPError as e:
            self.seen_headers(e.headers)
            message, code = "", ""
            try:
                payload = json.loads(e.read() or b"null")
            except Exception:  # noqa: BLE001
                payload = None
            if isinstance(payload, dict):
                message = str(payload.get("message") or "")
                det = payload.get("details")
                if isinstance(det, dict):
                    code = str(det.get("error_code") or "")
                elif isinstance(det, str) and not message:
                    message = det
            raise SidecarError(message or f"HTTP {e.code}", status=e.code, code=code) from None
        except urllib.error.URLError as e:
            reason = e.reason
            if isinstance(reason, (socket.timeout, TimeoutError)):
                raise SidecarError("網頁版伺服器沒有在時間內回覆", timeout=True) from None
            refused = isinstance(reason, (ConnectionRefusedError, socket.gaierror))
            raise SidecarError(f"連不上網頁版伺服器（{reason}）", sent=not refused) from None
        except (socket.timeout, TimeoutError):
            raise SidecarError("網頁版伺服器沒有在時間內回覆", timeout=True) from None
        except (http.client.HTTPException, ConnectionError, OSError) as e:
            raise SidecarError(f"和網頁版伺服器的連線中斷（{type(e).__name__}）") from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            raise SidecarError("網頁版伺服器的回覆看不懂（不是 JSON）") from None


class _Dechunk:
    """HTTP/1.1 分塊傳輸（Transfer-Encoding: chunked）一段一段餵進來、吐出解開的內容。"""

    def __init__(self) -> None:
        self.buf = bytearray()
        self.state = "size"
        self.left = 0

    @property
    def done(self) -> bool:
        return self.state == "done"

    def feed(self, data: bytes) -> bytes:
        self.buf += data
        out = bytearray()
        while True:
            if self.state == "size":
                i = self.buf.find(b"\r\n")
                if i < 0:
                    break
                line = bytes(self.buf[:i]).split(b";", 1)[0].strip()
                del self.buf[:i + 2]
                if not line:
                    continue
                n = int(line, 16)
                if n == 0:
                    self.state = "done"
                    break
                self.left, self.state = n, "data"
            elif self.state == "data":
                if not self.buf:
                    break
                take = min(self.left, len(self.buf))
                out += self.buf[:take]
                del self.buf[:take]
                self.left -= take
                if self.left == 0:
                    self.state = "crlf"
            elif self.state == "crlf":
                if len(self.buf) < 2:
                    break
                del self.buf[:2]
                self.state = "size"
            else:
                break
        return bytes(out)


class SseStream(threading.Thread):
    """一條 SSE 串流（自己重接）。on_event(事件名稱, 解析過的 JSON)；on_state(True／False, 說明)：接上／斷了（只在變的時候叫）。
    事件在這條執行緒呼叫：只能丟給 Broker.emit（broker_base 的約定），不可以呼叫任何查詢或下單。

    自己用 socket 讀（不用 http.client）：Windows 上設了逾時的 socket 等資料時，從別的執行緒關掉它叫不醒（2026-10-30 實測），
    所以每 POLL_S 秒醒來一次看要不要停；read_timeout 秒什麼都沒收到（伺服器會送 heartbeat）才當成斷了、重接。"""

    POLL_S = 1.0

    def __init__(self, client: SidecarClient, path: str, on_event: Callable[[str, Any], None],
                 on_state: Callable[[bool, str], None] | None = None, *, name: str = "sse",
                 read_timeout: float = SSE_READ_TIMEOUT_S, backoff: tuple = SSE_BACKOFF_S,
                 events: Any = None, on_fail: Callable[[int, str], None] | None = None) -> None:
        super().__init__(daemon=True, name=f"glite-{name}")
        self.client = client
        self.path = path
        self.on_event = on_event
        self.on_state = on_state
        self.read_timeout = float(read_timeout)
        self.backoff = tuple(backoff) or (1,)
        # events：只收這幾個事件名稱（總串流用：先比名稱，不是要的就不解析 JSON）；None＝全部
        self.events = frozenset(events) if events is not None else None
        # on_fail(HTTP 狀態碼（0＝沒收到回應）, 原因)：每一次接不上都叫（在這條執行緒；只能記下或叫別的執行緒做事）
        self.on_fail = on_fail
        self.last_status = 0
        self._stop_evt = threading.Event()
        self._sock: socket.socket | None = None
        self._lock = threading.Lock()
        self.up = False
        self.last_rx = 0.0

    def stop(self) -> None:
        self._stop_evt.set()
        with self._lock:
            sock = self._sock
        if sock is not None:
            for fn in (lambda: sock.shutdown(socket.SHUT_RDWR), sock.close):
                try:
                    fn()
                except OSError:
                    pass

    @property
    def stopped(self) -> bool:
        return self._stop_evt.is_set()

    def _set(self, up: bool, info: str) -> None:
        if up == self.up:
            return
        self.up = up
        cb = self.on_state
        if cb is not None and not self._stop_evt.is_set():
            try:
                cb(up, info)
            except Exception:  # noqa: BLE001
                pass

    def _recv(self, sock: socket.socket) -> bytes | None:
        """收一段；這 POLL_S 秒沒資料回 None、對方關了回 b''。要停、或 read_timeout 秒什麼都沒收到丟 OSError。"""
        if self._stop_evt.is_set():
            raise OSError("stopped")
        try:
            data = sock.recv(65536)
        except socket.timeout:
            if time.monotonic() - self.last_rx > self.read_timeout:
                raise OSError(f"{int(self.read_timeout)} 秒沒有收到任何東西") from None
            return None
        if data:
            self.last_rx = time.monotonic()
        return data

    def _open(self) -> tuple[socket.socket, bytes, bool]:
        host, port = self.client.host, self.client.port
        sock = socket.create_connection((host, port), timeout=5)
        with self._lock:
            self._sock = sock
        if self._stop_evt.is_set():
            raise OSError("stopped")
        req = (f"GET {self.path} HTTP/1.1\r\nHost: {host}:{port}\r\nAccept: text/event-stream\r\n"
               f"Cache-Control: no-cache\r\nUser-Agent: {UA}\r\n\r\n")
        sock.sendall(req.encode("ascii"))
        sock.settimeout(self.POLL_S)
        self.last_rx = time.monotonic()
        buf = b""
        while b"\r\n\r\n" not in buf:
            if len(buf) > 65536:
                raise OSError("回應標頭太長")
            got = self._recv(sock)
            if got == b"":
                raise OSError("伺服器關閉了連線")
            if got:
                buf += got
        head, rest = buf.split(b"\r\n\r\n", 1)
        lines = head.decode("latin-1").split("\r\n")
        parts = lines[0].split(" ", 2)
        status = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
        self.last_status = status
        headers: dict[str, str] = {}
        for ln in lines[1:]:
            k, _, v = ln.partition(":")
            headers[k.strip().lower()] = v.strip()
        if status != 200:
            raise OSError(f"HTTP {status}")
        self.client.seen_headers(headers)
        return sock, rest, "chunked" in headers.get("transfer-encoding", "").lower()

    def run(self) -> None:
        fails = 0
        while not self._stop_evt.is_set():
            why = ""
            opened = False
            try:
                self.last_status = 0
                sock, rest, chunked = self._open()
                opened = True
                self._set(True, "")
                fails = 0
                self._read(sock, rest, chunked)
                why = "串流結束"
            except Exception as e:  # noqa: BLE001
                why = f"{type(e).__name__}: {_short(str(e), 80)}" if str(e) else type(e).__name__
                cb = self.on_fail
                if cb is not None and not opened and not self._stop_evt.is_set():
                    try:
                        cb(self.last_status, why)
                    except Exception:  # noqa: BLE001
                        pass
            finally:
                with self._lock:
                    sock_, self._sock = self._sock, None
                if sock_ is not None:
                    try:
                        sock_.close()
                    except OSError:
                        pass
            if self._stop_evt.is_set():
                break
            self._set(False, why)
            wait = self.backoff[min(fails, len(self.backoff) - 1)]
            fails += 1
            self._stop_evt.wait(wait)

    def _read(self, sock: socket.socket, rest: bytes, chunked: bool) -> None:
        dec = _Dechunk() if chunked else None
        pending = b""
        event, data = "", []
        raw = rest
        while not self._stop_evt.is_set():
            if raw:
                pending += dec.feed(raw) if dec is not None else raw
                raw = b""
                while True:
                    i = pending.find(b"\n")
                    if i < 0:
                        break
                    line, pending = pending[:i], pending[i + 1:]
                    s = line.decode("utf-8", "replace").rstrip("\r")
                    if not s:
                        if data:
                            self._dispatch(event or "message", "\n".join(data))
                        event, data = "", []
                        continue
                    if s.startswith(":"):
                        continue
                    field, _, value = s.partition(":")
                    if value.startswith(" "):
                        value = value[1:]
                    if field == "event":
                        event = value
                    elif field == "data":
                        data.append(value)
                if dec is not None and dec.done:
                    return
            got = self._recv(sock)
            if got == b"":
                return
            if got:
                raw = got

    def _dispatch(self, name: str, raw: str) -> None:
        if self.events is not None and name not in self.events:
            return                      # 總串流：不是要的事件，連 JSON 都不解析
        try:
            payload = json.loads(raw)
        except ValueError:
            return
        try:
            self.on_event(name, payload)
        except Exception:  # noqa: BLE001  事件處理出錯不能讓串流斷掉
            pass


# ── 券商實作 ──────────────────────────────────────────────────────────────

def _id_tag(instance: str | None) -> str:
    """伺服器程序的代碼（撞號時加在給引擎的委託編號前面）：x-shioaji-instance 雜湊的前 8 碼；不知道的時候 '0'。"""
    return hashlib.sha1(str(instance).encode("utf-8")).hexdigest()[:8] if instance else "0"


def _first_ids(accts: Any) -> tuple[str, str]:
    """帳戶清單 → (第一個證券帳號, 第一個期貨帳號)；沒有的是 ''。"""
    rows = [a for a in accts if isinstance(a, dict)] if isinstance(accts, list) else []
    s = next((str(a.get("account_id") or "") for a in rows if a.get("account_type") == "S"), "")
    f = next((str(a.get("account_id") or "") for a in rows if a.get("account_type") == "F"), "")
    return s, f


def _trade_ts(t: Any) -> dt.datetime | None:
    """Trade 的委託時間（status.order_ts，epoch 秒 → 台北時間）；沒有回 None。"""
    st = t.get("status") if isinstance(t, dict) else None
    return epoch_to_taipei(st.get("order_ts")) if isinstance(st, dict) else None


class BrokerHTTP(Broker):
    """網頁版 shioaji server。方法只會被引擎執行緒呼叫；串流執行緒只呼叫 emit()（broker_base 的約定）。

    額外（不在 Broker 介面）：refresh_contracts(kind)（引擎夜盤準備前呼叫；這裡每次都向伺服器查，只清掉本機的代號快取）、
    learn_orders(委託)（網頁版引擎登入時把今天委託紀錄裡的委託交給這裡，見下面的委託編號）、dropped_why、
    last_sync_unhealthy／last_cache_health（上一次 sync_orders 快取不健康的帳戶種類與健康度，引擎看了決定要不要 refresh:true）、
    bidask_stream（現在用哪一種五檔串流：single／all）。
    budget：帳務查詢計數（budget.Budget；None＝不計、不擋，只給測試用）。bidask_mode：auto／single／all（None＝看環境變數
    GRIDLITE_BIDASK_STREAM，沒有就 auto）。client／stream_factory 給測試換成假的。

    伺服器重新啟動（網頁版換環境、換金鑰、看門狗重開；回應標頭 x-shioaji-instance 變了）：
    - 送單、刪單前（_gate）：重開過還沒確認環境與帳戶（stale）不送；回報串流斷著的時候先問一次 /api/v1/info（回應帶程序代碼，
      換了就變 stale；環境不對也不送）。沒送出一律回明確失敗、原因結尾「請稍後再試」（RETRY_LATER）。
    - stale 期間：查詢（_call）一律丟錯、回報事件不收（新伺服器的編號、帳戶還沒確認；接回後引擎會先同步）。
    - 確認是同一個環境、同一組帳戶 → 接回來（reconnected）；換了環境或帳戶（含新的金鑰少了原本有的帳戶）→ _drop：這個連線
      不再用、dropped_why 寫原因（網頁版主機看到就中斷引擎）。引擎自己重新連線（同一個物件 close()＋connect()）也一樣：
      connect() 只接第一次連上的那組帳戶（_bound），換了環境或帳戶就丟 LoginError、寫 dropped_why，不會把網格接到別的帳戶。
    - 委託編號（trade_id）只在同一個伺服器程序有效（網頁版 docs/adr/0003）：重開後同一筆委託會換編號，舊編號也可能變成別筆。
      引擎只用編號對單（同步、委託回報），所以這裡給引擎的一律是「引擎認得的編號」：同一筆（同種類、序號或委託書號相同、
      代號／買賣別／委託標記不衝突、委託時間 30 分鐘內）就用以前給引擎的編號；引擎手上已經有這個編號、序號（或委託書號）也相同 →
      原樣（模擬環境的編號＝序號、每個盤別重編：日盤與夜盤的單同號，交給引擎照時間、代號、買賣別分，不能用代號／買賣別擋）；
      序號不同（真的被別筆拿走）才加上伺服器程序代碼（「代碼:編號」）；其他照原樣（沒有重開過的時候編號原樣進出）。
      回報沒有委託時間：它做出的「原樣」或有歧義的決定不記進對照，留給之後有時間的同步決定。刪單：引擎的編號 → 現在這個程序的
      編號（_raw_of，用之前再核對序號、代號、買賣別、委託標記）；對不到就更新委託、用序號／委託書號＋代號、買賣別、委託標記找唯一
      一筆，找不到就不送。重開網頁版（新的物件）的時候，網頁版引擎登入時把今天委託紀錄裡的委託交給 learn_orders（空的也叫），
      伺服器也重開過的話一樣找得回來；第一次 learn_orders 之前到的委託／成交回報先排隊（最多 LEARN_WAIT_S 秒），learn 完再依序處理。
    - 網頁版伺服器跟永豐的連線斷了（伺服器還開著、回報串流也通，但下單／刪單回 503／NotConnected，或回 SessionNotEstablished）
      → _up_down：不送單（is_connected() False、送 down、_gate 擋）；背景每 UPSTREAM_PROBE_S 秒問 /api/v1/health（session_recovering
      不是 true 才算好），恢復了送 reconnected（引擎先同步再送單）。這段時間引擎自己的重新連線（close()＋connect()）也接不上：
      connect() 丟 LoginError（不然接回去又送，每格的自動重送次數一下就用完）。exe 版 broker_sj 遇到 SDK 斷線也是 is_connected() False。"""

    def __init__(self, env: str, *, base: str | None = None, clock: Callable[[], dt.datetime] | None = None,
                 client: SidecarClient | None = None,
                 stream_factory: Callable[..., Any] | None = None, budget: Any = None,
                 bidask_mode: str | None = None) -> None:
        super().__init__()
        if env not in ("sim", "prod"):
            raise ValueError(f"網頁版只能是 sim 或 prod：{env!r}")
        self.env = env
        self._client = client or SidecarClient(base or os.environ.get("GRIDLITE_SIDECAR") or DEFAULT_BASE)
        self._budget = budget
        mode = (bidask_mode or os.environ.get("GRIDLITE_BIDASK_STREAM") or "auto").strip().lower()
        if mode not in BIDASK_MODES:
            raise ValueError(f"五檔串流只能是 {'／'.join(BIDASK_MODES)}：{mode!r}")
        self._bidask_mode = mode
        # auto 試出來的結果（single／all；None＝還沒試）：同一個物件重新連線沿用
        self._bidask_auto: str | None = None
        self.bidask_stream = ""                     # 這次連線用的五檔串流（single／all；沒連上是 ''）
        self._streams_lock = threading.Lock()       # self._streams 的增減（auto 改用總串流是在串流執行緒做的）
        self._ba_lock = threading.Lock()
        self._ba_last: dict[str, dt.datetime] = {}  # 代號 → 最後送出的五檔的交易所時間（晚到的舊資料不蓋新的）
        self.last_sync_unhealthy: set[str] = set()  # 上一次 sync_orders（refresh:false）快取不健康的帳戶種類
        self.last_cache_health: dict[str, dict | None] = {}   # 種類 → {'state', 'reasons'}（None＝讀不到）
        self._refresh_err = ""                      # _refresh_kind 上一次失敗的原因
        self._trade_sub_at: dict[str, float] = {}   # 種類 → 上一次同步時補訂成交回報的時間（monotonic）
        self._client.on_instance = self._instance_changed
        self._now: Callable[[], dt.datetime] = clock or taipei_now
        self._stream_factory = stream_factory or SseStream
        self._lock = threading.Lock()
        self._gen = 0
        self._connected = False
        self._order_up = False
        self._down_sent = False
        self._stale = False                         # 伺服器重新啟動過、還沒確認環境與帳戶
        # 網頁版伺服器跟永豐的連線斷了的原因（''＝沒事）：不送單，等伺服器說恢復了才接回。close() 之後留著（引擎重新連線
        # 用同一個物件：connect() 要先確認恢復了）
        self._up_down = ""
        self._up_probe: threading.Thread | None = None
        self.dropped_why = ""                       # 網頁版換了環境或帳戶、這個連線不再用的原因（主機看到就中斷引擎）
        self._bound: tuple[str, str] | None = None  # 第一次連上的（證券帳號, 期貨帳號）：之後重新連線只接這一組
        self._streams: list[Any] = []
        self._accounts: dict[str, dict | None] = {KIND_STOCK: None, KIND_FUTURE: None}
        self._others: frozenset[str] = frozenset()  # 網頁版登入的其他帳戶（同一種、不是本模組用的）：它們的回報不收
        self._meta: dict[str, dict] = {}            # 實際代號 → {kind, exchange, security_type}
        # 訂閱中的代號（逐筆、五檔分開）：串流執行緒也會讀，改的時候整個換新（不在原地改，讀的那邊不會遇到「迭代中被改」）
        self._subscribed: frozenset[str] = frozenset()
        self._subscribed_ba: frozenset[str] = frozenset()
        # 要訂的 (代號, 種類 Tick／BidAsk) → 商品類型（重送訂閱、合約資料沒查到時重查）
        self._want: dict[tuple[str, str], str] = {}
        # 委託快取（現在這個伺服器程序的原始編號）：伺服器重開時整個換新（別的執行緒可能正在讀，不在原地清）
        self._placed: dict[tuple[str, str], dict] = {}
        self._listed: dict[str, list[dict]] = {KIND_STOCK: [], KIND_FUTURE: []}
        self._login_info: dict = {}
        self._resub: threading.Thread | None = None
        self._resub_stop = threading.Event()
        self._reval: threading.Thread | None = None
        # 委託編號對照（見類別說明）：串流執行緒（回報）跟引擎執行緒（下單、刪單、同步）都會用，讀寫都拿 _id_lock。
        # 給過引擎的編號、第一次連上的帳戶在 close() 之後留著（引擎重新連線用同一個物件）
        self._id_lock = threading.Lock()
        self._inst = "0"                            # 現在這個伺服器程序的代碼
        # 都分商品種類（模擬環境證券、期貨帳戶的編號會撞號；引擎也是分種類對單）
        self._ids: dict[tuple[str, str], dict] = {}          # (種類, 引擎的編號) → {kind, code, side, seqno, ordno, tag, ts, seen, inst, raw}
        self._by_seq: dict[tuple[str, str], set[str]] = {}   # (種類, 序號) → 引擎的編號
        self._by_ord: dict[tuple[str, str], set[str]] = {}   # (種類, 委託書號) → 引擎的編號
        self._alias: dict[tuple[str, str], str] = {}         # (種類, 這個程序的編號) → 引擎的編號
        self._raw_of: dict[tuple[str, str], str] = {}        # (種類, 引擎的編號) → 這個程序的編號
        self._raw_meta: dict[tuple[str, str], dict] = {}     # (種類, 這個程序的編號) → 那筆的序號、代號…（刪單前核對）
        # 新的物件：第一次 learn_orders（網頁版引擎登入後一定會叫，空的也叫）之前到的委託／成交回報先排隊，learn 完再依序處理
        # （不然回報先把新伺服器的編號記成「原樣」，learn 進來的引擎編號就對不回去）；最多等 LEARN_WAIT_S 秒。
        # 串流執行緒處理回報一律拿著 _held_lock（排著的放出來時，新到的要等它們處理完，順序才不會亂）
        self._held_lock = threading.Lock()
        self._holding = True
        self._hold_until = 0.0
        self._held: list[tuple[int, Any]] = []

    # ── 連線 ─────────────────────────────────────────────────────────────

    def connect(self) -> dict:
        """確認網頁版的伺服器開著、登入的環境跟這次一樣、有帳戶，接上回報與逐筆串流。失敗丟 LoginError（中文）。
        同一個物件再連（引擎斷線後重新連線、每天重新登入）只接第一次連上的那組帳戶：換了環境或帳戶 → 寫 dropped_why、丟 LoginError。"""
        self.close()
        c = self._client
        c.instance = None
        try:
            info = c.request("GET", "/api/v1/info", timeout=INFO_TIMEOUT_S) or {}
        except SidecarError as e:
            raise LoginError(f"連不上網頁版的 shioaji server（{c.base}）：請先打開網頁版並登入"
                             f"（{e.message}）") from None
        sim = bool(info.get("simulation"))
        if sim != (self.env == "sim"):
            now_env = "模擬環境" if sim else "正式環境"
            want = "模擬環境" if self.env == "sim" else "正式環境"
            if self._bound is not None:
                self.dropped_why = "網頁版換了環境（模擬／正式）"
            raise LoginError(f"網頁版目前登入的是{now_env}，不是{want}：請在網頁版切換後再連線")
        if info.get("instance_id"):
            c.instance = str(info["instance_id"])
        inst0 = c.instance
        if self._up_down:
            # 永豐那端斷過、還沒確認恢復（引擎自己的重新連線）：恢復了才接，不然接回去又送單、每格的自動重送次數一下就用完
            if not self._upstream_ok():
                raise LoginError(f"網頁版伺服器跟永豐的連線還沒恢復（{self._up_down}），恢復後會自動接回")
            self._up_down = ""
            _log("網頁版伺服器跟永豐的連線恢復了")
        try:
            accts = c.request("GET", "/api/v1/auth/accounts", timeout=QUERY_TIMEOUT_S) or []
        except SidecarError as e:
            raise LoginError(f"網頁版還沒登入永豐（{e.message}）：請先在網頁版輸入金鑰登入") from None
        accts = [a for a in accts if isinstance(a, dict)] if isinstance(accts, list) else []
        stock = next((a for a in accts if a.get("account_type") == "S"), None)
        fut = next((a for a in accts if a.get("account_type") == "F"), None)
        if stock is None and fut is None:
            raise LoginError("網頁版還沒登入永豐、或這組 API Key 沒有證券／期貨帳戶：請先在網頁版登入")
        ids = _first_ids(accts)
        if self._bound is not None and ids != self._bound:
            why = self._acct_change_why(ids)
            self.dropped_why = why
            _log(f"{why}：網格是原本帳戶的，不接到新的帳戶", "warn")
            raise LoginError(f"{why}：網格是原本帳戶的，這個連線不接新的帳戶")
        warnings: list[str] = []
        for label, a in (("證券", stock), ("期貨", fut)):
            n = sum(1 for x in accts if a is not None and x.get("account_type") == a.get("account_type"))
            if n > 1:
                warnings.append(f"網頁版有 {n} 個{label}帳戶，簡易蛛網只用第一個（{mask_id(a.get('account_id'))}）")
        if self.env == "prod":
            signed = {k: bool(a.get("signed")) for k, a in (("stock", stock), ("future", fut)) if a is not None}
            if not any(signed.values()):
                raise LoginError("帳戶還沒簽署 API 使用條款，或還沒完成 API 測試（406）：請先到永豐簽署中心簽署，"
                                 "再用模擬環境完成登入與下單測試，約 5 分鐘後再登入正式環境")
            for k, s in signed.items():
                if not s:
                    warnings.append(("證券" if k == "stock" else "期貨") + "帳戶還沒簽署 API，這類商品不能下單")
        self._gen += 1
        gen = self._gen
        self._accounts = {KIND_STOCK: stock, KIND_FUTURE: fut}
        mine_ids = {str(a.get("account_id") or "") for a in (stock, fut) if a is not None}
        self._others = frozenset(str(a.get("account_id") or "") for a in accts
                                 if a.get("account_type") in ("S", "F") and a.get("account_id")
                                 and str(a.get("account_id")) not in mine_ids)
        # 成交回報：先讀快取健康度，寫 NotSubscribed（或讀不到）才訂（重複訂閱會把同一個登入另一個帳戶的回報弄掉）
        warnings.extend(self._ensure_trade_subs([k for k in (KIND_STOCK, KIND_FUTURE) if self._accounts.get(k)],
                                                direct=True))
        self._order_up = False
        self._down_sent = False
        self._stale = False
        # 這次連上的伺服器程序：編號對照從頭建（伺服器可能重開過、這邊沒看到；給過引擎的編號留著，序號找得回來）
        self._set_instance(c.instance)
        up = threading.Event()

        def on_order_state(ok: bool, why: str) -> None:
            if self._gen != gen:
                return
            self._order_state(ok, why)
            if ok:
                up.set()

        if self._holding:
            # 還沒 learn_orders 過（新的物件）：回報先排隊，最多 LEARN_WAIT_S 秒（網頁版引擎登入後馬上會叫）
            self._hold_until = time.monotonic() + LEARN_WAIT_S
            t = threading.Timer(LEARN_WAIT_S + 0.05, self._release_held, kwargs={"timer": True})
            t.daemon = True
            t.start()
        mk = self._stream_factory
        streams = [
            mk(c, "/api/v1/stream/data/order_event", lambda n, p: self._on_order_event(gen, n, p), on_order_state,
               name="orders"),
            mk(c, "/api/v1/stream/data/tick_stk", lambda n, p: self._on_tick(gen, n, p), None, name="tick-stk"),
            mk(c, "/api/v1/stream/data/tick_fop", lambda n, p: self._on_tick(gen, n, p), None, name="tick-fop"),
        ] + self._bidask_streams(gen)
        with self._streams_lock:
            self._streams = streams
        for s in streams:
            s.start()
        if not up.wait(CONNECT_WAIT_S):
            self._stop_streams()
            raise LoginError("網頁版伺服器的委託回報串流接不上：請重新整理網頁版或重開 shioaji server 後再試")
        if self._stale or (c.instance or "") != (inst0 or ""):
            self._stop_streams()
            raise LoginError("連線的時候網頁版伺服器剛好重新啟動：請稍後再連線")
        self._resub_stop = threading.Event()
        self._resub = threading.Thread(target=self._resub_loop, args=(gen, self._resub_stop), daemon=True,
                                       name="glite-resub")
        self._resub.start()
        self._connected = True
        self._bound = ids
        self.dropped_why = ""
        pid = str((stock or fut or {}).get("person_id") or "").strip().upper()
        acct_objs = [_Obj(a) for a in (stock, fut) if a is not None]
        info_out = {
            "env": self.env,
            "simulation": self.env == "sim",
            "stock": _acct_info(_Obj(stock)) if stock else None,
            "future": _acct_info(_Obj(fut)) if fut else None,
            "person_id_masked": mask_id(pid) if pid else "",
            "account_key": account_key(pid, *acct_objs),
            "ca_activated": self.env == "prod",      # 正式環境的憑證由網頁版的伺服器啟用（沒啟用的話下單會被退並寫原因）
            "warnings": warnings,
            "via": "web",
            "bidask_stream": self.bidask_stream,
        }
        self._login_info = info_out
        for w in warnings:
            _log(w, "warn")
        _log(f"已連上網頁版（{'模擬' if self.env == 'sim' else '正式'}環境）：證券 "
             f"{(info_out['stock'] or {}).get('account_id', '無')}、期貨 {(info_out['future'] or {}).get('account_id', '無')}")
        return info_out

    def _acct_change_why(self, ids: tuple[str, str]) -> str:
        bs, bf = self._bound or ("", "")
        ns, nf = ids
        if bs and not ns:
            return "網頁版換了帳戶（API Key）：新的金鑰沒有證券帳戶"
        if bf and not nf:
            return "網頁版換了帳戶（API Key）：新的金鑰沒有期貨帳戶"
        return "網頁版換了帳戶（API Key）"

    def _order_state(self, ok: bool, why: str) -> None:
        self._order_up = ok
        if ok:
            if self._stale:
                self._start_revalidate()
            else:
                self._resume("網頁版委託回報串流接回來了", "委託回報串流接回來了")
        else:
            if self._connected and not self._down_sent:
                self._down_sent = True
                _log(f"委託回報串流斷了：{why}", "warn")
                self.emit(SessionEvent(kind="down", info=f"網頁版委託回報串流斷了（{why}）"))

    def _resume(self, info: str, log_text: str) -> None:
        """送過 down 之後：連線、回報串流、伺服器程序、永豐那端都好了才送 reconnected（引擎先同步委託再送單）；
        還有一樣沒好就先不送（好了的那一個會再叫這裡）。"""
        if self._down_sent and self.is_connected():
            self._down_sent = False
            _log(log_text)
            self.emit(SessionEvent(kind="reconnected", info=info))

    @staticmethod
    def _session_lost(e: SidecarError, *, mutation: bool) -> bool:
        """這個錯誤是不是「網頁版伺服器跟永豐的連線斷了」：NotConnected、SessionNotEstablished（錯誤碼或訊息）；
        下單／刪單另外加 503（網頁版的 order-outcome.ts：確定沒送出）。查詢的 503 不算（可能是別的原因）。"""
        text = e.message or ""
        if e.code in (NOT_CONNECTED, SESSION_NOT_ESTABLISHED) or NOT_CONNECTED in text or SESSION_NOT_ESTABLISHED in text:
            return True
        return mutation and e.status == 503

    def _mark_upstream_down(self, e: SidecarError) -> None:
        """網頁版伺服器還開著、回報串流也通，但它跟永豐的連線斷了（下單回 503／NotConnected、SessionNotEstablished）：
        先不送單（is_connected() False、送 down、_gate 擋），背景問伺服器恢復了沒（_probe_upstream）。
        不這樣的話券商層一直說「連著」，引擎每格自動重送 5 次（約 93 秒）就用完、那個價位整個時段不再送。"""
        if not self._connected:
            return
        detail = _short(" ".join(x for x in (str(e.status or ""), e.code or e.message) if x), 60)
        with self._lock:
            if self._up_down:
                return
            self._up_down = detail or NOT_CONNECTED
        _log(f"網頁版伺服器跟永豐的連線斷了（{detail}）：先不送單，等恢復再接回", "warn")
        if not self._down_sent:
            self._down_sent = True
            self.emit(SessionEvent(kind="down", info=f"永豐那端斷線，網頁版伺服器回 {detail}；等恢復再送單"))
        self._start_upstream_probe()

    def _start_upstream_probe(self) -> None:
        with self._lock:
            th = self._up_probe
            if th is not None and th.is_alive():
                return
            self._up_probe = threading.Thread(target=self._probe_upstream, args=(self._gen,), daemon=True,
                                              name="glite-upstream")
            self._up_probe.start()

    def _probe_upstream(self, gen: int) -> None:
        """每 UPSTREAM_PROBE_S 秒問一次伺服器跟永豐的連線恢復了沒；恢復了清掉 _up_down、送 reconnected（_resume）。
        這個連線關了（引擎自己重新連線：close()＋connect()）就不問了：connect() 自己會先確認。"""
        while True:
            time.sleep(UPSTREAM_PROBE_S)
            if gen != self._gen or not self._up_down:
                return
            if self._upstream_ok():
                if gen != self._gen:
                    return
                self._up_down = ""
                self._resume("網頁版伺服器跟永豐的連線恢復了", "網頁版伺服器跟永豐的連線恢復了：先跟券商核對委託")
                return

    def _upstream_ok(self) -> bool:
        """網頁版伺服器跟永豐的連線好了沒：GET /api/v1/health 回得出來、session_recovering 不是 true、status 是
        healthy／degraded（沒有這個欄位也算；同網頁版 server-health.ts）。沒有 /api/v1/health 的舊伺服器（404）：/api/v1/info 回得出來就算。"""
        c = self._client
        try:
            h = c.request("GET", "/api/v1/health", timeout=INFO_TIMEOUT_S)
        except SidecarError as e:
            if e.status != 404:
                return False                # 503＝還在恢復；連不上也不算好
            try:
                c.request("GET", "/api/v1/info", timeout=INFO_TIMEOUT_S)
                return True
            except SidecarError:
                return False
        if not isinstance(h, dict):
            return True
        if h.get("session_recovering") is True:
            return False
        st = str(h.get("status") or "").strip().lower()
        return st in ("", "healthy", "degraded")

    def _instance_changed(self, old: str, new: str) -> None:
        self._mark_stale(f"網頁版伺服器重新啟動了（{old} → {new}）")

    def _mark_stale(self, why: str) -> None:
        """伺服器可能換過（重開、換了環境）：先不送單、不查，確認環境與帳戶後再接回。舊程序的委託快取作廢（換新的物件）。"""
        if not self._connected or self._stale:
            return
        self._stale = True
        self._placed = {}
        self._listed = {KIND_STOCK: [], KIND_FUTURE: []}
        _log(f"{why}：確認環境與帳戶後再接回（這段時間不送單）", "warn")
        if not self._down_sent:
            self._down_sent = True
            self.emit(SessionEvent(kind="down", info=why))
        self._start_revalidate()

    def _start_revalidate(self) -> None:
        with self._lock:
            th = self._reval
            if th is not None and th.is_alive():
                return
            self._reval = threading.Thread(target=self._revalidate, args=(self._gen,), daemon=True, name="glite-reval")
            self._reval.start()

    def _drop(self, gen: int, why: str) -> None:
        """伺服器換了環境或帳戶：這個連線不再用（不送單、不查）、dropped_why 寫原因（網頁版主機看到就中斷引擎）。"""
        if gen != self._gen:
            return
        self._connected = False
        self.dropped_why = why
        self._resub_stop.set()
        self._stop_streams()
        _log(f"{why}：這個連線不再用（不送單、不查），等重新連線", "warn")
        self.emit(SessionEvent(kind="error", info=why))

    def _revalidate(self, gen: int) -> None:
        """伺服器重新啟動後：還是同一個環境、同一組帳戶（網頁版用同一組金鑰重新登入）就接回來——重新訂委託回報與行情，
        換成新的伺服器程序（編號對照從頭建）、送 reconnected（引擎會先同步委託再送單）。換了環境或帳戶（含新的金鑰少了原本有的
        帳戶）→ _drop。每 REVAL_EVERY_S 秒試一次，最多 REVAL_TRIES 次；網頁版一直沒登入就停（引擎自己的重新連線會一直試，
        失敗時畫面寫原因、不送單）。"""
        c = self._client
        for _ in range(REVAL_TRIES):
            if gen != self._gen or not self._stale or not self._connected:
                return
            try:
                info = c.request("GET", "/api/v1/info", timeout=INFO_TIMEOUT_S) or {}
                if bool(info.get("simulation")) != (self.env == "sim"):
                    self._drop(gen, "網頁版換了環境（模擬／正式）")
                    return
                accts = c.request("GET", "/api/v1/auth/accounts", timeout=QUERY_TIMEOUT_S) or []
                ids = _first_ids(accts)
                if any(ids) and self._bound is not None and ids != self._bound:
                    self._drop(gen, self._acct_change_why(ids))
                    return
                if any(ids) and self._order_up:
                    # 新的伺服器程序：成交回報照樣先看健康度，寫 NotSubscribed（或讀不到）才訂
                    for w in self._ensure_trade_subs([k for k in (KIND_STOCK, KIND_FUTURE) if self._accounts.get(k)],
                                                     direct=True):
                        _log(w, "warn")
                    if gen != self._gen:
                        return
                    if info.get("instance_id"):
                        c.instance = str(info["instance_id"])
                    self._set_instance(c.instance)
                    self._placed = {}
                    self._listed = {KIND_STOCK: [], KIND_FUTURE: []}
                    self._stale = False
                    self._resubscribe_all()
                    # 永豐那端也斷著（_up_down）的話先不送 reconnected：_probe_upstream 確認恢復了再送
                    self._resume("網頁版伺服器重新啟動後接回來了",
                                 "網頁版伺服器重新啟動後接回來了（同一個環境、同一組帳戶）：先跟券商核對委託")
                    return
            except SidecarError:
                pass
            time.sleep(REVAL_EVERY_S)

    def _stop_streams(self) -> None:
        with self._streams_lock:
            streams, self._streams = list(self._streams), []
        for s in streams:
            try:
                s.stop()
            except Exception:  # noqa: BLE001
                pass

    def close(self) -> None:
        """停掉本實作的串流（不登出網頁版；可重複呼叫；不丟例外）。給過引擎的委託編號、第一次連上的帳戶、dropped_why、
        永豐那端斷線（_up_down）留著（引擎重新連線用同一個物件：connect() 要比對帳戶、先確認永豐那端恢復了，
        伺服器重開過也要找得回舊的編號）。"""
        self._gen += 1
        self._connected = False
        self._order_up = False
        self._resub_stop.set()
        self._stop_streams()
        with self._held_lock:
            self._held = []                 # 排著的回報是這次連線的（gen 也對不上了）
        self._placed = {}
        self._listed = {KIND_STOCK: [], KIND_FUTURE: []}
        self._subscribed = frozenset()
        self._subscribed_ba = frozenset()
        self._want = {}
        with self._ba_lock:
            self._ba_last = {}
        self.bidask_stream = ""
        self._meta.clear()
        self._accounts = {KIND_STOCK: None, KIND_FUTURE: None}
        self._others = frozenset()
        self._login_info = {}

    def is_connected(self) -> bool:
        return self._connected and self._order_up and not self._stale and not self._up_down

    def _require(self) -> None:
        if not self._connected:
            raise BrokerError("尚未連上網頁版")

    def _gate(self) -> str:
        """送單、刪單之前：還是不是同一個伺服器程序、同一個環境。回 ''＝可以送；不然回不送的原因。
        回報串流斷著的時候，可能只是斷一下，也可能伺服器重開了（甚至換了模擬／正式）：先問一次 /api/v1/info
        （回應帶伺服器程序代碼，換了就會變 stale）。"""
        if not self._connected:
            return "還沒連上網頁版（或網頁版換了環境、帳戶）"
        if self._stale:
            return "網頁版伺服器剛重新啟動，還在確認環境與帳戶"
        if self._up_down:
            return f"網頁版伺服器跟永豐的連線中斷（{self._up_down}），等恢復再送"
        if not self._order_up:
            try:
                info = self._client.request("GET", "/api/v1/info", timeout=INFO_TIMEOUT_S) or {}
            except SidecarError as e:
                return f"連不上網頁版伺服器（{e.message}）"
            if self._stale or not self._connected:
                return "網頁版伺服器剛重新啟動，還在確認環境與帳戶"
            if bool(info.get("simulation")) != (self.env == "sim"):
                self._mark_stale("網頁版伺服器的環境換了")
                return "網頁版伺服器的環境換了（模擬／正式）"
        return ""

    @staticmethod
    def is_acct_query(path: str, body: Any = None) -> bool:
        """這個呼叫算不算帳務查詢（整台一天 3000 次）：/portfolio/* 全部；/order/trades 沒有明寫 refresh:false 的
        （伺服器預設 refresh＝true，會向券商 update_status）。其他（快照、合約、健康度、下單、刪單）不算。"""
        p = str(path or "").split("?", 1)[0]
        if p.startswith("/api/v1/portfolio/"):
            return True
        if p == "/api/v1/order/trades":
            return not (isinstance(body, dict) and body.get("refresh") is False)
        return False

    def _call(self, method: str, path: str, body: Any = None, *, timeout: float = QUERY_TIMEOUT_S,
              manual: bool = False) -> Any:
        """查詢：伺服器重開過還沒確認（或這個連線已經不用）的時候不查；這次的回應發現伺服器換了（stale）也不算。
        帳務查詢（is_acct_query）：自動的先問 budget.allow_auto()，不准就丟 AcctBudgetError（沒送出）；送出前記一次
        （manual＝使用者按的：不擋、照記）。"""
        if self._stale:
            raise SidecarError("網頁版伺服器剛重新啟動，還在確認環境與帳戶", sent=False)
        if not self._connected:
            raise SidecarError("還沒連上網頁版", sent=False)
        budget = self._budget
        if budget is not None and self.is_acct_query(path, body):
            if not manual:
                ok, why = budget.allow_auto()
                if not ok:
                    raise AcctBudgetError(why or "今天的帳務查詢次數到上限了，自動查詢先停到明天")
            budget.count(path, manual=manual)
        try:
            r = self._client.request(method, path, body, timeout=timeout)
        except SidecarError as e:
            if self._session_lost(e, mutation=False):
                self._mark_upstream_down(e)     # 查詢回 SessionNotEstablished：永豐那端還在恢復，先不送單
            raise
        if self._stale:
            raise SidecarError("網頁版伺服器剛重新啟動，這次讀到的不算", sent=False)
        return r

    # ── 成交回報訂閱、委託快取健康度（只讀伺服器自己的快取，不算帳務查詢） ─────────

    @staticmethod
    def _health_of(r: Any) -> dict | None:
        """trade_cache_health 的回應 → {'state': Healthy／Degraded／Unknown, 'reasons': [原因代碼]}；看不懂回 None。"""
        if not isinstance(r, dict):
            return None
        state = _val(r.get("state"))
        if not state:
            return None
        reasons = [_val((x or {}).get("reason") if isinstance(x, dict) else x) for x in (r.get("reasons") or [])]
        return {"state": state, "reasons": [x for x in reasons if x]}

    def _read_health(self, kind: str, *, direct: bool = False) -> dict | None:
        """讀這種帳戶的委託快取健康度；讀不到（沒有帳戶、連線錯誤、舊伺服器沒有這個路徑）回 None。
        direct＝不經過 _call（連線途中、伺服器重開後確認時：那時候 _call 一律不查）。"""
        acct = self._accounts.get(kind)
        if acct is None:
            return None
        try:
            if direct:
                r = self._client.request("POST", "/api/v1/order/trade_cache_health", acct_req(acct),
                                         timeout=HEALTH_TIMEOUT_S)
            else:
                r = self._call("POST", "/api/v1/order/trade_cache_health", acct_req(acct), timeout=HEALTH_TIMEOUT_S)
        except SidecarError:
            return None
        return self._health_of(r)

    def _ensure_trade_subs(self, kinds: list[str], *, direct: bool = False,
                           health: dict[str, dict | None] | None = None, min_gap: float = 0.0) -> list[str]:
        """成交回報的訂閱（同網頁版與啟動器的做法）：每種帳戶先讀快取健康度，寫 NotSubscribed（或讀不到）才 subscribe_trade；
        有訂的話全部再讀一次（訂一個帳戶可能把另一個帳戶的回報弄掉），又寫 NotSubscribed 的再訂一次（最多兩輪）。
        health＝已經讀過的健康度（不用再讀）；min_gap＝同一種帳戶兩次補訂至少隔幾秒（同步時用：訂閱一直不成功也不會每次同步都訂）。
        回警告文字（沒訂成功的帳戶）。不丟例外。"""
        labels = {KIND_STOCK: "證券", KIND_FUTURE: "期貨"}
        known = dict(health or {})
        warnings: list[str] = []
        failed: dict[str, str] = {}
        now_m = time.monotonic()
        if min_gap > 0:
            kinds = [k for k in kinds if now_m - self._trade_sub_at.get(k, -1e18) >= min_gap]
        for rnd in range(2):
            subbed: list[str] = []
            for kind in kinds:
                acct = self._accounts.get(kind)
                if acct is None:
                    continue
                h = known[kind] if kind in known else self._read_health(kind, direct=direct)
                # 讀不到健康度：第一輪照訂（同網頁版）；第二輪只補「確定寫 NotSubscribed」的，不重複訂
                need = (h is None and rnd == 0) or (h is not None and NOT_SUBSCRIBED in h["reasons"])
                if not need:
                    if h is not None:
                        failed.pop(kind, None)
                    continue
                if min_gap > 0:
                    self._trade_sub_at[kind] = time.monotonic()     # 同步時的補訂才算（連線時的訂閱不擋之後的補訂）
                try:
                    r = self._client.request("POST", "/api/v1/auth/subscribe_trade", acct_req(acct),
                                             timeout=QUERY_TIMEOUT_S)
                    if isinstance(r, dict) and r.get("subscribe_trade") is False:
                        failed[kind] = "沒有成功"
                    else:
                        failed.pop(kind, None)
                        subbed.append(kind)
                except SidecarError as e:
                    failed[kind] = f"失敗：{e.message}"
            if not subbed or rnd == 1:
                break
            known = {}                      # 再讀一次全部的健康度（不能用剛才讀的）
        for kind, why in failed.items():
            warnings.append(f"{labels.get(kind, kind)}帳戶的委託回報訂閱{why}（之後靠同步補）")
        return warnings

    # ── 委託編號（伺服器重開後換成引擎認得的；見類別說明） ──────────────────

    def _set_instance(self, inst: str | None) -> None:
        """換成（確認過的）伺服器程序：這個程序的編號對照從頭建（舊程序的編號作廢；給過引擎的編號留著，序號找得回來）。"""
        with self._id_lock:
            self._inst = _id_tag(inst)
            self._alias = {}
            self._raw_of = {}
            self._raw_meta = {}
            self._prune_ids(old=True)

    def _eid(self, kind: str, raw: Any, *, seqno: Any = "", ordno: Any = "", code: Any = "", side: Any = "",
             tag: Any = "", ts: dt.datetime | None = None, deal: bool = False, event: bool = False) -> str:
        """這個伺服器程序的委託編號 → 給引擎的編號（順便記下對照）。deal＝成交回報（期貨的委託書號多了成交序號）。
        event＝委託／成交回報（沒有委託時間）：「原樣」或有歧義的決定不記進對照、也不記新的紀錄，留給之後有時間的同步決定
        （不然 learn_orders 之前先到的回報會把新伺服器的編號釘成「原樣」，引擎的編號就對不回去）。"""
        raw = str(raw or "")
        if not raw:
            return ""
        kind = kind or KIND_STOCK
        seqno, ordno, side = str(seqno or ""), str(ordno or ""), str(side or "")
        code = str(code or "").strip().upper()
        tag = str(tag or "")              # 股票、期貨都比（期貨回報沒有標記：兩邊都有才比）
        with self._id_lock:
            e = self._alias.get((kind, raw))
            if e is not None:
                rec = self._ids.get((kind, e))
                if rec is None or self._same_ids(rec, kind, seqno, ordno, deal) is not False:
                    self._note(e, kind, raw, seqno, ordno, code, side, tag, ts, deal)
                    self._note_raw(kind, raw, seqno, ordno, code, side, tag, deal)
                    return e
                # 這個程序同一個編號、序號卻不一樣（模擬環境每個盤別重編）：重新找
            cands = [x for x in self._cands(kind, seqno, ordno, deal)
                     if self._fits(self._ids[(kind, x)], code, side, tag, ts)
                     and self._raw_of.get((kind, x)) in (None, raw)]
            if len(cands) > 1:
                cands = [x for x in cands if x == raw] or cands      # 編號也一樣的優先（伺服器沒有換編號）
            sure = len(cands) <= 1          # 有確實的根據（序號／委託書號比過、只有一筆）；回報做出的沒根據的決定不記
            if len(cands) == 1:
                e = cands[0]
            else:
                rec = self._ids.get((kind, raw))
                if rec is None:
                    e = raw                                          # 新的編號：原樣
                    sure = False
                else:
                    # 引擎手上已經有這個編號：序號（或委託書號）相同＝同一個編號的單 → 原樣。模擬環境的編號＝序號、每個盤別重編，
                    # 日盤與夜盤的單同號（代號、買賣別、時間不一樣）：舊版原樣傳、由引擎照時間分，這裡不能用代號／買賣別擋
                    # （不然對照清掉後〔重新連線、伺服器重開〕還掛著的那筆會被改名，引擎對不到）。
                    # 序號不同、或引擎的這個編號已經對到這個程序的別筆（真的被別筆拿走）→ 加上伺服器程序代碼
                    same = self._same_ids(rec, kind, seqno, ordno, deal)
                    if same is None:
                        # 比不了序號：同一個伺服器程序的同一個編號、代號／買賣別／委託標記也不衝突才算同一筆
                        same = rec.get("inst") == self._inst and self._fits(rec, code, side, tag, None)
                        sure = False
                    taken = self._raw_of.get((kind, raw)) not in (None, raw)  # 引擎的這個編號已經對到這個程序的別筆
                    e = raw if same and not taken else f"{self._inst}:{raw}"
            if event and not sure:
                return e
            self._alias[(kind, raw)] = e
            self._raw_of[(kind, e)] = raw
            self._note(e, kind, raw, seqno, ordno, code, side, tag, ts, deal)
            self._note_raw(kind, raw, seqno, ordno, code, side, tag, deal)
            return e

    def _note_raw(self, kind: str, raw: str, seqno: str, ordno: str, code: str, side: str, tag: str,
                  deal: bool) -> None:
        """這個程序的編號 raw 那筆的資料（刪單前核對 _raw_of 對到的是不是引擎那筆）：有值的就蓋過去（模擬環境同一個編號
        每個盤別重編：留最近看到的那筆）。呼叫的時候拿著 _id_lock。"""
        m = self._raw_meta.setdefault((kind, raw), {"seqno": "", "ordno": "", "code": "", "side": "", "tag": ""})
        for k, v in (("seqno", seqno), ("ordno", "" if deal else ordno), ("code", code), ("side", side), ("tag", tag)):
            if v:
                m[k] = v

    def _raw_fits(self, kind: str, raw: str, o: LiveOrder) -> bool:
        """對照給的這個程序的編號 raw，跟引擎要刪的那筆 o 不衝突嗎（序號、委託書號、代號、買賣別、委託標記；兩邊都有才比）。
        對照萬一記錯（例：回報先把拿到舊編號的別人那筆記成原樣），也不會拿去刪到別筆。"""
        with self._id_lock:
            m = dict(self._raw_meta.get((kind, raw)) or {})
        if not m:
            return True
        tag = order_tag(o)
        for k, v in (("seqno", o.seqno), ("ordno", o.ordno), ("code", (o.code or "").strip().upper()), ("side", o.side),
                     ("tag", tag)):
            if v and m.get(k) and str(v) != m[k]:
                return False
        return True

    def _cands(self, kind: str, seqno: str, ordno: str, deal: bool) -> list[str]:
        """同一種商品、序號（沒有就委託書號）相同的引擎編號。呼叫的時候拿著 _id_lock。"""
        if seqno:
            got = [x for x in self._by_seq.get((kind, seqno), ()) if (kind, x) in self._ids]
            if got:
                return got
        if not ordno:
            return []
        keys = [(kind, ordno)]
        if deal and kind == KIND_FUTURE and len(ordno) > 5:
            keys.append((kind, ordno[:5]))          # 期貨成交回報的委託書號＝委託書號 5 碼＋成交序號 3 碼
        out: list[str] = []
        for k in keys:
            out.extend(x for x in self._by_ord.get(k, ()) if (kind, x) in self._ids and x not in out)
        return [x for x in out if self._same_ids(self._ids[(kind, x)], kind, seqno, ordno, deal) is not False]

    @staticmethod
    def _same_ids(rec: dict, kind: str, seqno: str, ordno: str, deal: bool) -> bool | None:
        """同一筆委託嗎：種類不同 → False；序號兩邊都有 → 序號相同；委託書號兩邊都有 → 委託書號相同（期貨成交回報比開頭）；
        都比不了 → None。"""
        if rec.get("kind") and rec["kind"] != kind:
            return False
        rs, ro = rec.get("seqno") or "", rec.get("ordno") or ""
        if seqno and rs:
            return seqno == rs
        if ordno and ro:
            if ordno == ro:
                return True
            return bool(deal and kind == KIND_FUTURE and len(ro) >= 5 and ordno.startswith(ro))
        return None

    @staticmethod
    def _fits(rec: dict, code: str, side: str, tag: str, ts: dt.datetime | None) -> bool:
        """代號、買賣別、委託標記不衝突（兩邊都有才比）；委託時間兩邊都有的話相差 ID_MATCH_WINDOW_S 內。"""
        if code and rec.get("code") and code != rec["code"]:
            return False
        if side and rec.get("side") and side != rec["side"]:
            return False
        if tag and rec.get("tag") and tag != rec["tag"]:
            return False
        rt = rec.get("ts")
        if ts is not None and rt is not None and abs((ts - rt).total_seconds()) > ID_MATCH_WINDOW_S:
            return False
        return True

    def _note(self, e: str, kind: str, raw: str, seqno: str, ordno: str, code: str, side: str, tag: str,
              ts: dt.datetime | None, deal: bool) -> None:
        """記下（補上）這種商品的引擎編號 e 的資料。呼叫的時候拿著 _id_lock。"""
        rec = self._ids.get((kind, e))
        if rec is None:
            rec = self._ids[(kind, e)] = {"kind": kind, "code": "", "side": "", "seqno": "", "ordno": "", "tag": "",
                                          "ts": None, "seen": None, "inst": None, "raw": ""}
        if raw:
            rec["inst"], rec["raw"] = self._inst, raw
        if seqno and not rec["seqno"]:
            rec["seqno"] = seqno
            self._by_seq.setdefault((kind, seqno), set()).add(e)
        if ordno and not rec["ordno"] and not deal:          # 成交回報的委託書號（期貨多了成交序號）不記
            rec["ordno"] = ordno
            self._by_ord.setdefault((kind, ordno), set()).add(e)
        for k, v in (("code", code), ("side", side), ("tag", tag)):
            if v and not rec[k]:
                rec[k] = v
        if ts is not None and rec["ts"] is None:
            rec["ts"] = ts
        try:
            rec["seen"] = self._now()
        except Exception:  # noqa: BLE001
            pass
        if len(self._ids) > ID_KEEP:
            self._prune_ids()

    def _prune_ids(self, old: bool = False) -> None:
        """編號對照太多（留後面一半）或 old＝丟掉 ID_MAX_AGE_S 沒看到的；索引跟著重建。呼叫的時候拿著 _id_lock。"""
        items = list(self._ids.items())
        if old:
            try:
                cut = self._now() - dt.timedelta(seconds=ID_MAX_AGE_S)
            except Exception:  # noqa: BLE001
                return
            keep = [(k, r) for k, r in items if r.get("seen") is None or r["seen"] >= cut]
            if len(keep) == len(items):
                return
        else:
            keep = items[-(ID_KEEP // 2):]
        self._ids = dict(keep)
        self._by_seq, self._by_ord = {}, {}
        for (kind, e), rec in keep:
            if rec.get("seqno"):
                self._by_seq.setdefault((kind, rec["seqno"]), set()).add(e)
            if rec.get("ordno"):
                self._by_ord.setdefault((kind, rec["ordno"]), set()).add(e)
        self._raw_of = {k: r for k, r in self._raw_of.items() if k in self._ids}
        self._alias = {k: e for k, e in self._alias.items() if (k[0], e) in self._ids}
        self._raw_meta = {k: m for k, m in self._raw_meta.items() if k in self._alias}

    def _raw_for(self, kind: str, e: Any) -> str:
        """這種商品的引擎編號 → 現在這個伺服器程序的編號（下單、回報、同步、更新委託時對過的）；還沒對到回 ''。"""
        with self._id_lock:
            return self._raw_of.get((kind or KIND_STOCK, str(e or "")), "")

    def learn_orders(self, orders: Any) -> int:
        """引擎手上的委託（網頁版引擎登入時從今天的委託紀錄讀的）：記下引擎的編號和序號／委託書號、代號、買賣別、委託標記、
        委託時間，伺服器重開過（編號換了）也找得回來。不送任何東西。回傳記了幾筆。
        第一次呼叫之後，連線時先排著的委託／成交回報依序處理（照剛記下的委託對編號）。"""
        n = 0
        with self._id_lock:
            for o in orders or []:
                e = str(getattr(o, "broker_id", "") or "")
                kind = str(getattr(o, "kind", "") or "") or KIND_STOCK
                if not e or (kind, e) in self._ids:
                    continue
                tag = order_tag(o)
                self._note(e, kind, "", str(getattr(o, "seqno", "") or ""), str(getattr(o, "ordno", "") or ""),
                           str(getattr(o, "code", "") or "").strip().upper(), str(getattr(o, "side", "") or ""), tag,
                           parse_naive(getattr(o, "created", None)), False)
                n += 1
        self._release_held()
        return n

    # ── 串流事件（串流執行緒：只 emit） ─────────────────────────────────

    def _on_order_event(self, gen: int, name: str, payload: Any) -> None:
        if gen != self._gen or name != "order_event" or self._stale:
            return                      # stale：新伺服器的編號、帳戶還沒確認，不收（接回來之後引擎會同步）
        with self._held_lock:
            if self._holding:
                if time.monotonic() < self._hold_until:
                    self._held.append((gen, payload))      # 還沒 learn_orders（新的物件、剛連上）：先排隊
                    return
                self._flush_held()                         # 等太久了（計時器還沒叫到）：排著的先處理
            self._order_event(gen, payload)

    def _release_held(self, *, timer: bool = False) -> None:
        """不再排隊（第一次 learn_orders；或計時器：等了 LEARN_WAIT_S 秒還沒 learn）：排著的回報依序處理。"""
        with self._held_lock:
            if not self._holding or (timer and time.monotonic() < self._hold_until):
                return
            self._flush_held()

    def _flush_held(self) -> None:
        """呼叫的時候拿著 _held_lock（串流執行緒新到的回報等這些處理完才處理，順序不亂）。"""
        self._holding = False
        held, self._held = self._held, []
        for gen, payload in held:
            try:
                self._order_event(gen, payload)
            except Exception:  # noqa: BLE001  一則出錯不影響其他的
                pass

    def _order_event(self, gen: int, payload: Any) -> None:
        """一則委託／成交回報 → 引擎的事件（編號換成引擎認得的）。呼叫的時候拿著 _held_lock。"""
        if gen != self._gen or self._stale:
            return
        got = split_order_event(payload)
        if got is None:
            return
        variant, body = got
        # 網頁版同時登入的其他帳戶（帳戶清單裡、同一種、不是本模組用的那個）的回報不收；帳號格式認不得的照收
        # （寧可多收一筆讓引擎當成手動的，也不能漏掉自己的成交）
        aid = _event_account_id(variant, body)
        if aid and aid in self._others:
            return
        st = state_code(variant, body)
        if st in ("SORDER", "FORDER"):
            ev: Any = order_event_from(st, body)
            ev.broker_id = self._eid(ev.kind, ev.broker_id, seqno=ev.seqno, ordno=ev.ordno, code=ev.code, side=ev.side,
                                     tag=ev.custom_field, event=True)
        elif st in ("SDEAL", "FDEAL"):
            ev = deal_event_from(st, body)
            ev.broker_id = self._eid(ev.kind, ev.broker_id, seqno=ev.seqno, ordno=ev.ordno, code=ev.code, side=ev.side,
                                     deal=True, event=True)
        else:
            return
        self.emit(ev)

    def _on_tick(self, gen: int, name: str, payload: Any) -> None:
        if gen != self._gen or name not in ("tick_stk", "tick_fop"):
            return
        ev = tick_from_sse(payload)
        if ev is not None and ev.code in self._subscribed:
            self.emit(ev)

    def _on_bidask(self, gen: int, name: str, payload: Any) -> None:
        """五檔（單一事件串流或總串流）：只送自己訂了五檔的代號；同一檔比手上的舊、又差不到 BIDASK_OLDER_S 秒的不送
        （期貨五檔一批一批來，同一批裡比較舊的那則可能晚到：不能蓋掉新的；差更多當成重新開始，照送）。"""
        if gen != self._gen or name not in BIDASK_EVENTS:
            return
        try:
            recv = self._now()
        except Exception:  # noqa: BLE001
            recv = None
        ev = bidask_from_sse(payload, KIND_STOCK if name == "bidask_stk" else KIND_FUTURE, recv)
        if ev is None or ev.code not in self._subscribed_ba:
            return
        if ev.ts is not None:
            with self._ba_lock:
                last = self._ba_last.get(ev.code)
                if last is not None and ev.ts < last and (last - ev.ts).total_seconds() < BIDASK_OLDER_S:
                    return
                self._ba_last[ev.code] = ev.ts
        self.emit(ev)

    def _bidask_streams(self, gen: int) -> list:
        """這次連線要開的五檔串流（還沒 start）：single＝bidask_stk、bidask_fop 各一條；all＝總串流一條（只收五檔）。
        auto：還沒試過或試過可以 → single，單一事件路徑回「沒有這條」（4xx）時 _bidask_missing 自己改成 all。"""
        mode = self._bidask_mode
        if mode == "auto":
            mode = self._bidask_auto or "single"
        mk = self._stream_factory
        c = self._client
        on_ev = (lambda n, p: self._on_bidask(gen, n, p))
        self.bidask_stream = mode
        if mode == "all":
            return [mk(c, BIDASK_ALL_PATH, on_ev, None, name="bidask-all", events=BIDASK_EVENTS)]
        fail = (lambda status, why: self._bidask_missing(gen, status, why)) if self._bidask_mode == "auto" else None
        if fail is None:
            return [mk(c, f"/api/v1/stream/data/{ev}", on_ev, None, name=ev.replace("_", "-")) for ev in BIDASK_EVENTS]
        return [mk(c, f"/api/v1/stream/data/{ev}", on_ev, None, name=ev.replace("_", "-"), on_fail=fail)
                for ev in BIDASK_EVENTS]

    def _bidask_missing(self, gen: int, status: int, why: str) -> None:
        """（串流執行緒）auto：單一事件的五檔串流接不上。回的是「沒有這條路徑」（4xx）→ 這個物件以後都用總串流：
        停掉兩條單一事件的五檔串流、改開總串流。連不上伺服器、5xx 這種照舊讓串流自己重接。"""
        if status not in BIDASK_MISSING_STATUS or self._bidask_mode != "auto":
            return
        with self._streams_lock:
            if gen != self._gen or self.bidask_stream != "single":
                return
            self._bidask_auto = "all"
            self.bidask_stream = "all"
            old = [s for s in self._streams if str(getattr(s, "path", "")).startswith("/api/v1/stream/data/bidask_")]
            on_ev = (lambda n, p: self._on_bidask(gen, n, p))
            new = self._stream_factory(self._client, BIDASK_ALL_PATH, on_ev, None, name="bidask-all",
                                       events=BIDASK_EVENTS)
            self._streams = [s for s in self._streams if s not in old] + [new]
            new.start()
        for s in old:
            try:
                s.stop()
            except Exception:  # noqa: BLE001
                pass
        _log(f"五檔的單一事件串流接不上（{why}），改用總串流")

    def _resubscribe_all(self) -> None:
        """要訂的（代號, 逐筆／五檔）全部再送一次（伺服器重開、訂閱失敗過、網頁版那邊取消了都會補回來）；合約資料沒查到的先查。"""
        for (code, qtype), kind in list(self._want.items()):
            if self._resub_stop.is_set() or self._stale or not self._connected:
                return
            try:
                meta = self._meta.get(code) or self._meta_for(kind, code)
                self._call("POST", "/api/v1/stream/subscribe", self._sub_body(code, meta, qtype), timeout=10)
            except Exception:  # noqa: BLE001  下一輪再試
                continue

    def _resub_loop(self, gen: int, stop: threading.Event) -> None:
        while not stop.wait(RESUB_EVERY_S):
            if gen != self._gen:
                return
            self._resubscribe_all()

    # ── 合約與行情 ───────────────────────────────────────────────────────

    def _base(self, code: str) -> dict | None:
        """GET /api/v1/data/contracts/{code}（基本合約；期貨連續月帶 target_code）。找不到回 None；其他錯誤丟 BrokerError。"""
        try:
            d = self._call("GET", f"/api/v1/data/contracts/{urllib.parse.quote(code, safe='')}")
        except SidecarError as e:
            if e.status == 404:
                return None
            raise BrokerError(f"查合約 {code} 失敗：{e.message}") from None
        return d if isinstance(d, dict) and d.get("code") else None

    def _remember(self, code: str, kind: str, exchange: str, sec: str) -> dict:
        m = {"kind": kind, "exchange": exchange or ("TAIFEX" if kind == KIND_FUTURE else "TSE"), "security_type": sec}
        self._meta[code] = m
        return m

    def _meta_for(self, kind: str, code: str) -> dict:
        """下單／訂閱／快照要帶的交易所與商品類型（快取；沒有就查一次）。找不到丟 LookupError。"""
        m = self._meta.get(code)
        if m is not None:
            return m
        base = self._base(code)
        if base is None:
            raise LookupError(f"找不到代號 {code}")
        sec = str(base.get("security_type") or "")
        if _SEC_KIND.get(sec) != kind:
            raise LookupError(f"{code} 不是{'股票' if kind == KIND_STOCK else '期貨'}")
        real = str(base.get("target_code") or "").strip() or code
        if real != code:
            rb = self._base(real) or base
            return self._remember(code, kind, str(rb.get("exchange") or ""), sec)
        return self._remember(code, kind, str(base.get("exchange") or ""), sec)

    def refresh_contracts(self, kind: str) -> bool:
        """這個實作每次都向伺服器查合約資料；只清掉本機的代號快取。"""
        for code in [c for c, m in self._meta.items() if m.get("kind") == kind]:
            self._meta.pop(code, None)
        return True

    def contract(self, kind: str, code: str) -> ContractInfo:
        self._require()
        raw_in = (code or "").strip()
        q = raw_in.upper()
        if not q:
            raise LookupError("請填商品代號")
        if kind not in (KIND_STOCK, KIND_FUTURE):
            raise LookupError(f"商品類型錯誤：{kind}")
        if kind == KIND_FUTURE:
            q = normalize_future_code(q)
        base = self._base(q)
        if base is None and kind == KIND_FUTURE and re.fullmatch(r"[A-Z0-9]{3}", q):
            base = self._base(q + "R1")             # 只填商品根（TXF）→ 近月
        if base is None:
            raise LookupError(f"找不到代號 {raw_in}")
        sec = str(base.get("security_type") or "")
        if _SEC_KIND.get(sec) != kind:
            what = _SEC_NAME.get(sec, "其他商品")
            raise LookupError(f"{raw_in} 是{what}，不是{'股票' if kind == KIND_STOCK else '期貨'}")
        real = str(base.get("target_code") or "").strip() or str(base.get("code") or q)
        exchange = str(base.get("exchange") or "")
        try:
            info = self._call(
                "GET", f"/api/v1/data/contracts/{urllib.parse.quote(real, safe='')}/info?"
                + urllib.parse.urlencode({"security_type": sec, "exchange": exchange}))
        except SidecarError as e:
            if e.status == 404:
                raise LookupError(f"{raw_in} 查不到合約資料（{e.message}）") from None
            raise BrokerError(f"查合約 {raw_in} 失敗：{e.message}") from None
        if not isinstance(info, dict):
            raise LookupError(f"{raw_in} 查不到合約資料")
        if kind == KIND_STOCK:
            ci = stock_contract_info(_Obj(info), query_code=raw_in)
            real = ci.code or real
        else:
            ci = futures_contract_info(_Obj(info), real_code=real, query_code=raw_in)
        self._remember(real, kind, str(info.get("exchange") or exchange), sec)
        return ci

    def futures_contracts(self, root: str) -> list[dict]:
        """同一個商品根的期貨合約清單（GET /api/v1/data/contracts/futures?root=…&region=TW；簡易蛛網找下個月合約用）：
        [{code, root, delivery_month, last_trading_date}]。伺服器會連 R1／R2 連續代號、週契約一起回，由呼叫端排除
        （expiry.next_contract）。只回商品根相同或前兩碼相同的（週契約、調整型的商品根第三碼是數字）。不算帳務查詢。
        找不到回 []；連線錯丟 BrokerError。"""
        self._require()
        r = (root or "").strip().upper()
        if not re.fullmatch(r"[A-Z0-9]{3}", r):
            return []
        try:
            rows = self._call("GET", "/api/v1/data/contracts/futures?" + urllib.parse.urlencode({"root": r, "region": "TW"}),
                              timeout=20)
        except SidecarError as e:
            if e.status == 404:
                return []
            raise BrokerError(f"列 {r} 的合約失敗：{e.message}") from None
        out: list[dict] = []
        for x in rows if isinstance(rows, list) else []:
            if not isinstance(x, dict):
                continue
            code = str(x.get("code") or "").strip().upper()
            xr = str(x.get("root") or "").strip().upper() or code[:3]
            if not code or xr[:2] != r[:2]:
                continue
            out.append({"code": code, "root": xr, "delivery_month": str(x.get("delivery_month") or "").strip(),
                        "last_trading_date": str(x.get("last_trading_date") or x.get("delivery_date") or "")[:10]})
        return out

    def quotes(self, infos: list[ContractInfo]) -> dict[str, Quote]:
        self._require()
        rows: list[dict] = []
        kinds: dict[str, str] = {}
        seen: set[str] = set()
        for info in infos or []:
            code = info.code
            if not code or code in seen:
                continue
            seen.add(code)
            try:
                m = self._meta_for(info.kind, code)
            except LookupError as e:
                _log(f"快照略過 {code}：{e}", "warn")
                continue
            rows.append({"code": code, "exchange": m["exchange"], "security_type": m["security_type"]})
            kinds[code] = info.kind
        out: dict[str, Quote] = {}
        now = self._now()
        for i in range(0, len(rows), SNAPSHOT_CHUNK):
            try:
                snaps = self._call("POST", "/api/v1/data/snapshots", {"contracts": rows[i:i + SNAPSHOT_CHUNK]})
            except SidecarError as e:
                raise BrokerError(f"取不到行情快照：{e.message}") from None
            for s in snaps or []:
                if not isinstance(s, dict):
                    continue
                code = str(s.get("code") or "")
                q = quote_from_http(s, kinds.get(code) or (self._meta.get(code) or {}).get("kind", KIND_STOCK), now)
                if q is not None:
                    out[q.code] = q
        return out

    @staticmethod
    def _sub_body(code: str, meta: dict, quote_type: str = "Tick") -> dict:
        return {"code": code, "exchange": meta["exchange"], "security_type": meta["security_type"], "target_code": None,
                "quote_type": quote_type, "intraday_odd": False}

    def subscribe(self, info: ContractInfo, quote_types: tuple = ("Tick", "BidAsk")) -> None:
        """訂閱行情（Tick＝逐筆成交、BidAsk＝五檔；預設兩種都訂，每種各佔一個訂閱）。失敗只記日誌、不丟例外（價格另有快照）；
        (代號, 種類) 記著，RESUB_EVERY_S 秒後重送時再試（合約資料沒查到的也會重查）。已經訂過的種類不再送。"""
        code = info.code
        if not code or not self._connected:
            return
        want = [q for q in ("Tick", "BidAsk") if q in tuple(quote_types or ())]
        names = {"Tick": "逐筆成交", "BidAsk": "五檔"}
        for qtype in want:
            if (code, qtype) in self._want:
                continue
            self._want[(code, qtype)] = info.kind or KIND_STOCK
            try:
                meta = self._meta_for(info.kind, code)
                r = self._call("POST", "/api/v1/stream/subscribe", self._sub_body(code, meta, qtype), timeout=10)
                if isinstance(r, dict) and r.get("success") is False:
                    raise BrokerError(str(r.get("message") or "訂閱失敗"))
            except Exception as e:  # noqa: BLE001
                _log(f"訂閱 {code} {names[qtype]}失敗（{int(RESUB_EVERY_S)} 秒內再試）："
                     f"{type(e).__name__}：{_short(str(e), 120)}", "warn")
            if qtype == "Tick":
                self._subscribed = self._subscribed | {code}
            else:
                self._subscribed_ba = self._subscribed_ba | {code}

    def unsubscribe(self, info: ContractInfo) -> None:
        """只是不再處理這檔的逐筆與五檔（不向伺服器取消：網頁版的面板可能也在看同一檔）。"""
        self._subscribed = self._subscribed - {info.code}
        self._subscribed_ba = self._subscribed_ba - {info.code}
        for qtype in ("Tick", "BidAsk"):
            self._want.pop((info.code, qtype), None)
        with self._ba_lock:
            self._ba_last.pop(info.code, None)

    # ── 委託 ─────────────────────────────────────────────────────────────

    def _order_body(self, o: LiveOrder) -> dict | PlaceResult:
        side = o.side
        if side not in ("Buy", "Sell"):
            return PlaceResult(ok=False, msg=f"買賣別錯誤：{side!r}")
        if not isinstance(o.qty, int) or isinstance(o.qty, bool) or o.qty < 1:
            return PlaceResult(ok=False, msg=f"數量錯誤：{o.qty!r}")
        pt = (o.price_type or "LMT").upper()
        ot = (o.order_type or "ROD").upper()
        if pt not in ("LMT", "MKT", "MKP") or ot not in ("ROD", "IOC", "FOK"):
            return PlaceResult(ok=False, msg=f"委託條件錯誤：{pt}／{ot}")
        if pt == "LMT":
            p = _dec(o.price)
            if p is None or p <= 0:
                return PlaceResult(ok=False, msg=f"價格錯誤：{o.price!r}")
            price: float | int = float(p)
        else:
            price = 0
        if o.kind == KIND_STOCK:
            acct = self._accounts.get(KIND_STOCK)
            if acct is None:
                return PlaceResult(ok=False, msg="沒有證券帳戶，不能下股票委託")
            if self.env == "prod" and not bool(acct.get("signed")):
                return PlaceResult(ok=False, msg="證券帳戶還沒簽署 API，不能下單")
            if o.qty > MAX_STOCK_LOTS:
                return PlaceResult(ok=False, msg=f"股票每筆最多 {MAX_STOCK_LOTS} 張（{o.qty}）")
            if pt == "MKP":
                return PlaceResult(ok=False, msg="股票不能用範圍市價")
            cond = o.cond or "Cash"
            if cond not in STOCK_CONDS:
                return PlaceResult(ok=False, msg=f"股票信用別錯誤：{cond!r}")
            if o.daytrade_short and not (side == "Sell" and cond == "Cash"):
                return PlaceResult(ok=False, msg="現股當沖先賣只能是 現股（Cash）賣出")
            order = {"action": side, "price": price, "quantity": o.qty, "price_type": pt, "order_type": ot,
                     "order_lot": "Common", "order_cond": cond, "daytrade_short": bool(o.daytrade_short),
                     "custom_field": order_tag(o), "account": acct}
            key = "stock_order"
        elif o.kind == KIND_FUTURE:
            acct = self._accounts.get(KIND_FUTURE)
            if acct is None:
                return PlaceResult(ok=False, msg="沒有期貨帳戶，不能下期貨委託")
            if self.env == "prod" and not bool(acct.get("signed")):
                return PlaceResult(ok=False, msg="期貨帳戶還沒簽署 API，不能下單")
            if o.qty > MAX_FUTURE_LOTS:
                return PlaceResult(ok=False, msg=f"期貨每筆最多 {MAX_FUTURE_LOTS} 口（{o.qty}）")
            octype = o.cond or ""
            if octype not in FUTURE_OCTYPES:
                return PlaceResult(ok=False, msg=f"期貨開平倉別錯誤：{octype!r}")
            order = {"action": side, "price": price, "quantity": o.qty, "price_type": pt, "order_type": ot,
                     "octype": octype, "custom_field": order_tag(o), "account": acct}
            key = "futures_order"
        else:
            return PlaceResult(ok=False, msg=f"商品類型錯誤：{o.kind!r}")
        meta = self._meta_for(o.kind, o.code)
        return {"contract": {"code": o.code, "exchange": meta["exchange"], "security_type": meta["security_type"],
                             "target_code": None}, key: order}

    @staticmethod
    def _mutation_failed(e: SidecarError, *, base: PlaceResult) -> PlaceResult:
        """下單／刪單呼叫失敗 → PlaceResult。
        結果不明（409／OrderOutcomeUnknown、其他 5xx、送出後逾時或斷線、訊息是處理中／請再確認）→ timeout=True：引擎等同步、不重送。
        沒有送出（503／NotConnected、連不上網頁版伺服器）→ ok=False、原因結尾 RETRY_LATER：引擎當成暫時性退單（退避後重送、
        不封鎖價位）；不回 timeout（沒送出的單同步永遠查不到，引擎會把那一格整個時段當待確認）。其他 4xx → 拒絕＋原因。"""
        text = e.message or ""
        kw = {"broker_id": base.broker_id, "seqno": base.seqno, "ordno": base.ordno}
        if e.status == 0:
            if e.timeout or e.sent:
                return PlaceResult(ok=False, timeout=True, msg="結果不明，等同步確認：" + text, **kw)
            return PlaceResult(ok=False, not_sent=True, msg=f"沒有送出（連不上網頁版伺服器：{text}）{RETRY_LATER}", **kw)
        if e.code == OUTCOME_UNKNOWN or OUTCOME_UNKNOWN in text or e.status == 409:
            return PlaceResult(ok=False, timeout=True, msg="結果不明，等同步確認：" + text, **kw)
        if e.code == NOT_CONNECTED or NOT_CONNECTED in text or e.status == 503:
            return PlaceResult(ok=False, not_sent=True,
                               msg=f"沒有送出（網頁版伺服器跟永豐的連線中斷：{text}）{RETRY_LATER}", **kw)
        if e.status >= 500 or _is_uncertain_text(text):
            return PlaceResult(ok=False, timeout=True, msg="結果不明，等同步確認：" + text, **kw)
        return PlaceResult(ok=False, msg=order_error_message(BrokerError(text)) or f"HTTP {e.status}", **kw)

    def place(self, o: LiveOrder) -> PlaceResult:
        """下單。絕不丟例外（全部轉成 PlaceResult）；送出後逾時／結果不明 → timeout=True；沒送出 → ok=False＋RETRY_LATER。"""
        why = self._gate()
        if why:
            _log(f"沒有送出 {o.cid} {o.code} {o.side} {o.qty}：{why}", "warn")
            return PlaceResult(ok=False, not_sent=True, msg=f"沒有送出：{why}{RETRY_LATER}")
        kind = o.kind or KIND_STOCK
        try:
            body = self._order_body(o)
        except LookupError as e:
            return PlaceResult(ok=False, msg=str(e))
        except BrokerError as e:          # 查合約時連不上、伺服器剛重開（還沒送出）
            return PlaceResult(ok=False, not_sent=True,
                               msg=f"沒有送出：{_short(str(e)) or type(e).__name__}{RETRY_LATER}")
        except Exception as e:  # noqa: BLE001  還沒送出：一定是明確失敗
            return PlaceResult(ok=False, msg=f"委託建立失敗：{_short(str(e)) or type(e).__name__}")
        if isinstance(body, PlaceResult):
            return body
        label = f"{o.cid} {o.code} {o.side} {o.price}x{o.qty} {o.cond}{' 先賣' if o.daytrade_short else ''}"
        try:
            trade = self._client.request("POST", "/api/v1/order/place_order", body, timeout=ORDER_TIMEOUT_S)
        except SidecarError as e:
            res = self._mutation_failed(e, base=PlaceResult(ok=False))
            if self._session_lost(e, mutation=True):
                self._mark_upstream_down(e)             # 永豐那端斷了：先不送單，等恢復（不耗引擎的自動重送次數）
            if self._stale and not res.timeout and 400 <= e.status < 500:
                # 錯誤回應帶了新的伺服器程序代碼（伺服器剛重開，環境、帳戶還沒確認）：不是券商拒絕這筆，是沒有送出
                # （當成拒絕的話引擎會封鎖價位、存檔，換回原本的帳戶也一樣）。409、5xx、逾時照舊是結果不明
                res = PlaceResult(ok=False, not_sent=True, msg=f"沒有送出：網頁版伺服器剛重新啟動，環境與帳戶還沒確認"
                                                               f"（{_short(e.message, 80)}）{RETRY_LATER}")
            _log(f"下單{'結果不明' if res.timeout else '失敗'} {label}：{_short(e.message, 160)}", "warn")
            return res
        if self._stale:
            # 這筆的回應帶了新的伺服器程序代碼：送到的是重開後的伺服器（環境、帳戶還沒確認）。編號不給（新程序的編號，
            # 引擎還不能用），序號／委託書號給（同步時找得到是哪一筆）
            order = trade.get("order") if isinstance(trade, dict) else None
            order = order if isinstance(order, dict) else {}
            _log(f"下單結果不明 {label}：送出時網頁版伺服器剛重新啟動", "warn")
            return PlaceResult(ok=False, timeout=True, seqno=str(order.get("seqno") or ""), ordno=str(order.get("ordno") or ""),
                               msg="結果不明：送出時網頁版伺服器剛重新啟動，等同步確認")
        try:
            res = result_from_trade(_Obj(trade) if isinstance(trade, dict) else None)
            raw = res.broker_id
            if raw and isinstance(trade, dict):
                self._placed[(kind, raw)] = trade       # 只有引擎執行緒會加；別的執行緒只會整個換新
            if raw:
                res.broker_id = self._eid(kind, raw, seqno=res.seqno, ordno=res.ordno, code=o.code, side=o.side,
                                          tag=order_tag(o), ts=_trade_ts(trade) or self._now())
            _log(f"下單 {label} → {res.status or '?'} {res.broker_id} {res.ordno}"
                 f"{'' if res.ok else '：' + res.msg}", "info" if res.ok else "warn")
            return res
        except Exception as e:  # noqa: BLE001  已送出但回覆看不懂：當不明
            return PlaceResult(ok=False, timeout=True, msg=f"下單回覆看不懂，等同步確認（{type(e).__name__}）")

    def _trade_kind(self, t: dict) -> str:
        sec = str(((t.get("contract") or {}).get("security_type")) or "")
        return _SEC_KIND.get(sec) or KIND_STOCK

    def _find_trade_id(self, o: LiveOrder, *, by_seq: bool = False) -> str:
        """刪單要的委託編號（現在這個伺服器程序的）：引擎的編號對得到（_raw_of）就用；對不到、沒有、或 by_seq＝在最近一次的
        委託清單用序號／委託書號＋商品類型、代號、買賣別、委託標記找，找到唯一一筆才算。by_seq（刪單 404、剛更新過委託）只看
        剛更新的清單：下單時記的那份可能還是舊的編號，兩份一起看會變成同一個序號兩筆、找不到。
        對照（_raw_of）給的編號先核對那筆的序號、代號、買賣別、委託標記：對不上就不用（改用序號找），不會刪到別人的單。"""
        want_kind = o.kind or KIND_STOCK
        real = "" if by_seq else self._raw_for(want_kind, o.broker_id)
        if real:
            if self._raw_fits(want_kind, real, o):
                return real
            _log(f"刪單 {o.cid}：引擎的編號 {o.broker_id} 對到的 {real} 跟這筆對不上（序號、代號或買賣別不同），改用序號找",
                 "warn")
        tag = order_tag(o)
        pool = ([] if by_seq else list(self._placed.values())) + list(self._listed.get(want_kind) or [])
        cands: dict[str, dict] = {}
        for t in pool:
            order = t.get("order") or {}
            tid = str(order.get("id") or "")
            if not tid or self._trade_kind(t) != want_kind:
                continue
            s = trade_snapshot(t)
            if s is None or (o.code and s.code not in ("", o.code)) or (o.side and s.side not in ("", o.side)):
                continue
            if tag and s.custom_field and s.custom_field != tag:
                continue
            if (o.seqno and str(order.get("seqno") or "") == o.seqno) or (o.ordno and str(order.get("ordno") or "") == o.ordno):
                cands[tid] = t
        return next(iter(cands)) if len(cands) == 1 else ""

    def _learn_rows(self, kind: str, rows: list[dict]) -> None:
        """委託清單：每一筆的編號對好（_raw_of；伺服器重開過的話用序號找回引擎的編號）。看不懂的略過。"""
        for t in rows:
            try:
                s = trade_snapshot(t)
            except Exception:  # noqa: BLE001
                s = None
            if s is not None and s.broker_id:
                self._eid(s.kind or kind, s.broker_id, seqno=s.seqno, ordno=s.ordno, code=s.code, side=s.side,
                          tag=s.custom_field, ts=s.order_datetime)

    def _refresh_kind(self, kind: str, refresh: bool = False, *, manual: bool = False) -> bool:
        """讀這種帳戶的委託清單（給刪單找編號）：refresh＝False 只讀伺服器的委託快取（不算次數）；True 向券商更新
        （算一次帳務查詢，自動的要 budget 准）。失敗回 False、原因記在 _refresh_err。"""
        self._refresh_err = ""
        acct = self._accounts.get(kind)
        if acct is None:
            self._refresh_err = "沒有這種帳戶"
            return False
        try:
            rows = self._call("POST", "/api/v1/order/trades", {**acct_req(acct), "refresh": bool(refresh)},
                              timeout=QUERY_TIMEOUT_S, manual=manual)
        except SidecarError as e:
            self._refresh_err = e.message
            _log(f"更新{'證券' if kind == KIND_STOCK else '期貨'}委託失敗：{e.message}", "warn")
            return False
        listed = [t for t in rows or [] if isinstance(t, dict)]
        self._listed = {**self._listed, kind: listed}
        self._learn_rows(kind, listed)
        return True

    def cancel(self, o: LiveOrder) -> PlaceResult:
        """刪單。引擎的編號 → 現在這個伺服器程序的編號；對不到（伺服器重開過、沒有編號）→ 讀伺服器的委託快取（refresh:false，
        不算帳務查詢）後用序號找唯一一筆。伺服器沒有這筆（404）→ 再過一次關卡、向券商更新委託（refresh:true，算一次帳務查詢）
        成功後只用剛更新的清單裡用序號找到的那一筆再刪（找不到、更新失敗、伺服器剛重開都不送：絕不退回原本的編號）。
        沒送出（關卡擋下、503、連不上、帳務查詢額度用完）回 ok=False、not_sent=True＋RETRY_LATER：引擎隔一段時間再刪。
        絕不丟例外。"""
        kind = o.kind or KIND_STOCK
        why = self._gate()
        if why:
            return PlaceResult(ok=False, not_sent=True, broker_id=o.broker_id, seqno=o.seqno, ordno=o.ordno,
                               msg=f"刪單沒有送出：{why}{RETRY_LATER}")
        tid = self._find_trade_id(o)
        if not tid:
            self._refresh_kind(kind)                    # 先查伺服器的委託快取（refresh:false）
            tid = self._find_trade_id(o)
        if not tid:
            return PlaceResult(ok=False, broker_id=o.broker_id, seqno=o.seqno, ordno=o.ordno,
                               msg="找不到這筆委託（可能已全部成交、已刪除，或伺服器重開後對不到唯一一筆），請按「同步」確認")
        base = PlaceResult(ok=False, broker_id=o.broker_id or tid, seqno=o.seqno, ordno=o.ordno)
        for attempt in (0, 1):
            try:
                trade = self._client.request("POST", "/api/v1/order/cancel_order", {"trade_id": tid},
                                             timeout=ORDER_TIMEOUT_S)
            except SidecarError as e:
                low = (e.message or "").lower()
                missing = 400 <= e.status < 500 and (e.status == 404 or "not found" in low or "找不到" in e.message)
                if attempt == 0 and missing:
                    # 伺服器找不到這筆（沒有刪到任何東西）。這個 404 可能就是重開後的新伺服器回的（回應帶新的程序代碼 → stale）：
                    # 重送之前再過一次關卡；只用剛更新成功的清單裡用序號找到的那一筆，找不到、更新失敗都不送
                    # （絕不退回原本的編號：重開後舊編號可能是別人的單）
                    why = self._gate()
                    if why:
                        return PlaceResult(ok=False, not_sent=True, broker_id=base.broker_id, seqno=o.seqno,
                                           ordno=o.ordno, msg=f"刪單沒有送出：{why}{RETRY_LATER}")
                    if not self._refresh_kind(kind, refresh=True):
                        err = getattr(self, "_refresh_err", "")
                        return PlaceResult(ok=False, not_sent=True, broker_id=base.broker_id, seqno=o.seqno,
                                           ordno=o.ordno, msg=f"刪單沒有送出：伺服器找不到這筆委託、更新委託也失敗"
                                                              f"{'（' + _short(err, 80) + '）' if err else ''}{RETRY_LATER}")
                    tid = self._find_trade_id(o, by_seq=True)
                    if not tid:
                        return PlaceResult(ok=False, broker_id=base.broker_id, seqno=o.seqno, ordno=o.ordno,
                                           msg="找不到這筆委託（可能已全部成交、已刪除，或伺服器重開後對不到唯一一筆），請按「同步」確認")
                    continue
                res = self._mutation_failed(e, base=base)
                if self._session_lost(e, mutation=True):
                    self._mark_upstream_down(e)         # 永豐那端斷了：先不送單，等恢復
                _log(f"刪單{'結果不明' if res.timeout else '失敗'} {o.cid} {tid}：{_short(e.message, 160)}", "warn")
                return res
            if self._stale:
                return PlaceResult(ok=False, broker_id=base.broker_id, timeout=True,
                                   msg="刪單結果不明：送出時網頁版伺服器剛重新啟動，等同步確認")
            try:
                res = result_from_trade(_Obj(trade) if isinstance(trade, dict) else None, cancel=True, fallback=o)
                res.broker_id = base.broker_id
                _log(f"刪單 {o.cid} {o.code} {tid} → {res.status or '?'}{'' if res.ok else '：' + res.msg}",
                     "info" if res.ok else "warn")
                return res
            except Exception as e:  # noqa: BLE001
                return PlaceResult(ok=False, broker_id=base.broker_id, timeout=True,
                                   msg=f"刪單回覆看不懂，等同步確認（{type(e).__name__}）")
        return PlaceResult(ok=False, broker_id=base.broker_id, msg="刪單沒有送出")

    def sync_orders(self, kinds=None, refresh: bool = False, *, manual: bool = False) -> list[OrderSnapshot]:
        """要求的帳戶種類（kinds；None＝有的全部）各自讀 trades → 最近 20 小時的委託，加上更早但還活著的
        （同 broker_sj.sync_orders）。委託編號換成給引擎的（伺服器重開過的用序號找回原本的）。
        - refresh＝False（預設）：只讀伺服器的委託快取（明寫 refresh:false，不算帳務查詢），接著讀快取健康度（也不算）；
          不是 Healthy 的種類**不算同步到**（不在 last_sync_kinds，記在 last_sync_unhealthy、last_cache_health；伺服器剛重開時
          快取是空的，算進去引擎會以為委託都不見了），也不回它的委託。寫 NotSubscribed 的帳戶順便補訂成交回報。
        - refresh＝True（只有呼叫端要求才送）：向券商更新委託（算一次帳務查詢；自動的要 budget 准，不准丟 AcctBudgetError）。
        所有要求的種類都失敗（連線錯誤）才丟 BrokerError；只有成功的種類算「這次有同步到」。"""
        self._require()
        want = None if kinds is None else {str(k) for k in kinds}
        kinds_now = [k for k in (KIND_STOCK, KIND_FUTURE)
                     if self._accounts.get(k) is not None and (want is None or k in want)]
        ok_kinds: set[str] = set()
        unhealthy: set[str] = set()
        errors: list[str] = []
        listed = dict(self._listed)
        labels = {KIND_STOCK: "證券", KIND_FUTURE: "期貨"}
        for kind in kinds_now:
            acct = self._accounts[kind] or {}
            if self.env == "prod" and not bool(acct.get("signed")):
                continue                    # 未簽署的帳戶查了只會 406
            try:
                rows = self._call("POST", "/api/v1/order/trades", {**acct_req(acct), "refresh": bool(refresh)},
                                  timeout=QUERY_TIMEOUT_S, manual=manual)
            except AcctBudgetError:
                self.last_sync_kinds = set(ok_kinds)
                raise
            except SidecarError as e:
                errors.append(f"{labels[kind]}：{e.message}")
                continue
            if not refresh:
                h = self._read_health(kind)
                self.last_cache_health[kind] = h
                if h is None or h["state"] != CACHE_HEALTHY:
                    unhealthy.add(kind)
                    if h is not None and NOT_SUBSCRIBED in h["reasons"]:
                        for w in self._ensure_trade_subs([kind], health={kind: h}, min_gap=TRADE_RESUB_GAP_S):
                            _log(w, "warn")
                    continue                # 快取不健康：這次不算同步到、不用它的清單
            listed[kind] = [t for t in rows or [] if isinstance(t, dict)]
            ok_kinds.add(kind)
        self._listed = listed
        if not refresh:
            self.last_sync_unhealthy = unhealthy
        else:
            self.last_sync_unhealthy = self.last_sync_unhealthy - ok_kinds
        if not ok_kinds and errors:
            self.last_sync_kinds = set()
            raise BrokerError("同步委託失敗：" + "；".join(errors))
        for e in errors:
            _log(f"同步委託部分失敗：{e}", "warn")
        self.last_sync_kinds = set(ok_kinds)
        cutoff = self._now() - SYNC_WINDOW
        listed_keys = {(k, str((t.get("order") or {}).get("id") or "")) for k in ok_kinds for t in listed[k]}
        extra = [t for key, t in self._placed.items() if key[0] in ok_kinds and key not in listed_keys]
        out: list[OrderSnapshot] = []
        seen: set[str] = set()
        for t in [t for k in ok_kinds for t in listed[k]] + extra:
            try:
                s = trade_snapshot(t)
            except Exception:  # noqa: BLE001
                s = None
            if s is None:
                continue
            alive = (s.status or "") in ALIVE_STATUSES and int(s.qty or 0) - int(s.filled or 0) - int(s.cancelled or 0) > 0
            if s.order_datetime is not None and s.order_datetime < cutoff and not alive:
                continue
            if s.broker_id:
                s.broker_id = self._eid(s.kind or KIND_STOCK, s.broker_id, seqno=s.seqno, ordno=s.ordno, code=s.code,
                                        side=s.side, tag=s.custom_field, ts=s.order_datetime)
            key = f"{s.kind}|{s.broker_id}|{s.order_datetime}|{s.seqno}"
            if key in seen:
                continue
            seen.add(key)
            out.append(s)
        return out

    def positions(self, kind: str, *, manual: bool = False) -> list[PositionRow]:
        """帳上部位（只查這一種帳戶；算一次帳務查詢，自動的要 budget 准，不准丟 AcctBudgetError）。"""
        self._require()
        acct = self._accounts.get(kind)
        if acct is None:
            return []
        try:
            rows = self._call("POST", "/api/v1/portfolio/position_unit", {**acct_req(acct), "unit": "Common"},
                              manual=manual)
        except AcctBudgetError:
            raise
        except SidecarError as e:
            raise BrokerError(f"查{'證券' if kind == KIND_STOCK else '期貨'}庫存失敗：{e.message}") from None
        conv = stock_position_row if kind == KIND_STOCK else future_position_row
        out: list[PositionRow] = []
        for p in rows or []:
            if not isinstance(p, dict):
                continue
            try:
                out.append(conv(_Obj(p)))
            except Exception:  # noqa: BLE001
                continue
        return out

    def stock_shares(self, *, manual: bool = False) -> dict[str, int] | None:
        self._require()
        acct = self._accounts.get(KIND_STOCK)
        if acct is None:
            return {}
        try:
            rows = self._call("POST", "/api/v1/portfolio/position_unit", {**acct_req(acct), "unit": "Share"},
                              manual=manual)
        except AcctBudgetError:
            raise
        except SidecarError as e:
            raise BrokerError(f"查證券零股庫存失敗：{e.message}") from None
        out: dict[str, int] = {}
        for p in rows or []:
            if not isinstance(p, dict):
                continue
            try:
                r = stock_position_row(_Obj(p))
            except Exception:  # noqa: BLE001
                continue
            if not r.code:
                continue
            key = f"{r.code.upper()}|{r.cond or 'Cash'}|{r.direction or 'Buy'}"
            out[key] = out.get(key, 0) + max(0, int(r.qty or 0))
        return out

    # ── 歷史 K 線（回測用） ─────────────────────────────────────────────

    def kbars(self, info: ContractInfo, start: Any, end: Any) -> list[dict] | None:
        """歷史 1 分 K（start／end 是 date，含頭含尾）。用使用者填的代號（query_code）：期貨 TXFR1 是近月連續序列。
        算在網頁版同一個「盤中 kbars 270 次」額度裡。查詢失敗丟 BrokerError（中文）。"""
        self._require()
        kind = info.kind
        code = (info.query_code or info.code or "").strip().upper()
        if not code:
            raise BrokerError("請填商品代號")
        if kind == KIND_FUTURE:
            code = normalize_future_code(code)
        base = self._base(code)
        if base is None and kind == KIND_FUTURE and re.fullmatch(r"[A-Z0-9]{3}", code):
            code += "R1"
            base = self._base(code)
        if base is None:
            raise BrokerError(f"找不到代號 {code}")
        sec = str(base.get("security_type") or "")
        if _SEC_KIND.get(sec) != kind:
            raise BrokerError(f"{code} 不是{'股票' if kind == KIND_STOCK else '期貨'}")
        s, e = _date_text(start), _date_text(end)
        if not s or not e:
            raise BrokerError(f"歷史 K 線的日期不對：{start!r}～{end!r}")
        body = {"contract": {"code": code, "exchange": str(base.get("exchange") or ""), "security_type": sec},
                "start": s, "end": e}
        try:
            kb = self._call("POST", "/api/v1/data/kbars", body, timeout=KBARS_TIMEOUT_S)
        except SidecarError as ex:
            raise BrokerError(f"取不到 {code} 的歷史 K 線（{s}～{e}）：{ex.message}") from None
        return http_kbars_to_bars(kb)

    # ── 其他 ─────────────────────────────────────────────────────────────

    def usage(self) -> dict:
        try:
            u = self._client.request("GET", "/api/v1/auth/usage") or {}
            return {"connections": _int(u.get("connections")), "bytes": _int(u.get("bytes")),
                    "limit_bytes": _int(u.get("limit_bytes")), "remaining_bytes": _int(u.get("remaining_bytes"))}
        except SidecarError as e:
            return {"error": e.message}

    def account_flags(self) -> dict:
        out: dict[str, Any] = {"env": self.env, "connected": self.is_connected(), "ca_activated": self.env == "prod",
                               "person_id_masked": self._login_info.get("person_id_masked", ""), "via": "web"}
        for kind in (KIND_STOCK, KIND_FUTURE):
            acct = self._accounts.get(kind)
            info = _acct_info(_Obj(acct)) if acct else None
            if info is not None and self._connected:
                try:
                    h = self._call("POST", "/api/v1/order/trade_cache_health", acct_req(acct), timeout=5) or {}
                    info["trade_cache"] = _val(h.get("state"))
                    info["trade_cache_reasons"] = [_val((r or {}).get("reason") if isinstance(r, dict) else r)
                                                   for r in (h.get("reasons") or [])]
                except SidecarError:
                    pass
            out[kind] = info
        return out

    def account_quotas(self, kinds=None, *, limits: bool = True, manual: bool = False) -> dict:
        """帳戶額度（規則同 broker_sj.account_quotas；HTTP 的回傳沒有 status 欄，查得到就算 Fetched）。不丟例外。
        kinds＝要查的帳戶種類（None＝有的全部）：證券＝當日買賣額度（limits）＋銀行餘額、期貨＝保證金，每一項算一次帳務查詢
        （自動的要 budget 准，不准的寫在 error）；沒要求的種類回 None、不查。"""
        out: dict[str, Any] = {"ts": self._now().isoformat(timespec="seconds"), "sim": self.env == "sim",
                               "stock": None, "future": None}
        if not self._connected:
            out["error"] = "尚未連上網頁版"
            return out
        want = None if kinds is None else {str(k) for k in kinds}
        acct = self._accounts.get(KIND_STOCK) if want is None or KIND_STOCK in want else None
        if acct is not None:
            s: dict[str, Any] = {"ok": None, "status": "", "skipped": not limits, "error": "",
                                 "cash_balance": None, "cash_date": "", "cash_error": ""}
            for f in QUOTA_STOCK_FIELDS:
                s[f] = None
            if limits:
                try:
                    tl = self._call("POST", "/api/v1/portfolio/trading_limits", acct_req(acct), manual=manual)
                    if not isinstance(tl, dict):
                        s["ok"], s["error"] = False, "查當日買賣額度失敗：券商沒有回資料"
                    else:
                        for f in QUOTA_STOCK_FIELDS:
                            s[f] = _dec_text(tl.get(f))
                        s["ok"], s["status"] = True, "Fetched"
                except SidecarError as e:
                    s["ok"], s["error"] = False, f"查當日買賣額度失敗：{e.message}"
            try:
                ab = self._call("POST", "/api/v1/portfolio/account_balance", acct_req(acct), manual=manual)
                if not isinstance(ab, dict):
                    s["cash_error"] = "查銀行餘額失敗：券商沒有回資料"
                elif ab.get("errmsg"):
                    s["cash_error"] = f"查銀行餘額失敗：{ab.get('errmsg')}"
                else:
                    s["cash_balance"] = _dec_text(ab.get("acc_balance"))
                    s["cash_date"] = str(ab.get("date") or "")
            except SidecarError as e:
                s["cash_error"] = f"查銀行餘額失敗：{e.message}"
            out["stock"] = s
        facct = self._accounts.get(KIND_FUTURE) if want is None or KIND_FUTURE in want else None
        if facct is not None:
            fu: dict[str, Any] = {"ok": False, "status": "", "error": ""}
            for f in QUOTA_FUTURE_FIELDS:
                fu[f] = None
            try:
                m = self._call("POST", "/api/v1/portfolio/margin", acct_req(facct), manual=manual)
                if not isinstance(m, dict):
                    fu["error"] = "查期貨保證金失敗：券商沒有回資料"
                else:
                    for f in QUOTA_FUTURE_FIELDS:
                        fu[f] = _dec_text(m.get(f))
                    fu["ok"], fu["status"] = True, "Fetched"
            except SidecarError as e:
                fu["error"] = f"查期貨保證金失敗：{e.message}"
            out["future"] = fu
        return out

    # ── 本機監控（只問本機伺服器的統計，不算帳務查詢） ───────────────────────

    def subs_total(self) -> int | None:
        """整台伺服器的行情訂閱數（GET /api/v1/monitor/subscriptions?limit=1 的 market_data，同網頁版 parseSubscriptions）；
        unavailable、查不到、格式不對 → None。不算帳務查詢。"""
        try:
            r = self._client.request("GET", SUBS_PATH, timeout=MONITOR_TIMEOUT_S, headers=MONITOR_HEADERS)
        except SidecarError:
            return None
        if not isinstance(r, dict) or r.get("unavailable") is not False or not isinstance(r.get("partial"), bool):
            return None
        if not all(_count_ok(r.get(k)) for k in ("total", "market_data", "trade_accounts")):
            return None
        return int(r["market_data"])

    def acct_total_today(self, now: dt.datetime | None = None) -> tuple[int, bool] | None:
        """整台電腦今天（台北 00:00 起）到現在的帳務查詢次數（算法同網頁版 src/lib/index-arb.ts 的 acctQueriesOf：
        本機統計 category=portfolio 全部＋category=order 扣掉下單／改單／刪單）→ (次數, partial)。partial＝統計有缺口
        （history_incomplete 或 dropped），次數當成「至少」。統計停錄（capture.metrics 是 false）、讀不到、格式不對 → None。
        只算經過這台伺服器的請求（自己登入永豐的程式不在裡面）。不算帳務查詢。"""
        try:
            now = now or self._now()
        except Exception:  # noqa: BLE001
            return None
        frm = now.replace(hour=0, minute=0, second=0, microsecond=0)
        to = max(now, frm + dt.timedelta(seconds=1))
        base = METRICS_PATH + "?" + urllib.parse.urlencode({"source": "backend", "origin": "all",
                                                            "from": _iso_utc(frm), "to": _iso_utc(to)})
        n, partial = 0, False
        for cat in ("portfolio", "order"):
            try:
                r = self._client.request("GET", f"{base}&category={cat}", timeout=MONITOR_TIMEOUT_S,
                                         headers=MONITOR_HEADERS)
            except SidecarError:
                return None
            rep = metrics_report(r)
            if rep is None or not rep["settings"]["capture"]["metrics"]:
                return None             # 格式不對／統計停錄：數字不是現在的，當讀不到
            partial = partial or bool(rep["history_incomplete"]) or rep["dropped"] > 0
            n += acct_queries_of(rep["endpoints"])
        return n, partial

    def catalog(self) -> dict | None:
        """商品表：期貨（各商品的月份、乘數、跳動）從伺服器的合約資料；股票的名稱伺服器沒有整批的，用內建商品表的名稱、
        代號清單用伺服器的（新上市的沒有名稱就只有代號）。不丟例外：讀不到回 None。"""
        if not self._connected:
            return None
        try:
            roots = self._call("GET", "/api/v1/data/contracts/futures/roots?region=TW") or []
            rows = self._call("GET", "/api/v1/data/contracts/futures?region=TW", timeout=60) or []
            live = self._call("GET", "/api/v1/data/contracts?security_type=STK&region=TW", timeout=60) or {}
        except SidecarError as e:
            _log(f"商品表讀取失敗：{e.message}", "warn")
            return None
        try:
            from . import store
            seed = store.load_catalog(None)
        except Exception:  # noqa: BLE001
            seed = {"stocks": [], "futures": []}
        known = {str(s.get("code")): s for s in seed.get("stocks") or [] if isinstance(s, dict)}
        stocks: list[dict] = []
        for b in (live.get("contracts") if isinstance(live, dict) else None) or []:
            if not isinstance(b, dict):
                continue
            ex = str(b.get("exchange") or "")
            code = str(b.get("code") or "").strip()
            if ex not in ("TSE", "OTC") or not code:
                continue
            k = known.get(code) or {}
            stocks.append({"code": code, "name": str(k.get("name") or ""), "ex": ex, "cat": str(k.get("cat") or "")})
        names = {s["code"]: s["name"] for s in stocks if s["name"]}
        rname = {str(r.get("root") or "").upper(): str(r.get("name") or "") for r in roots if isinstance(r, dict)}
        groups: dict[str, list[Any]] = {}
        for r in rows:
            if isinstance(r, dict) and r.get("root"):
                groups.setdefault(str(r["root"]).upper(), []).append(_Obj(r))
        futures: list[dict] = []
        for root in sorted(groups):
            try:
                row = catalog_future_row(root, rname.get(root, ""), groups[root], names)
            except Exception as e:  # noqa: BLE001
                _log(f"商品表：期貨 {root} 讀不到（{type(e).__name__}），略過", "warn")
                continue
            if row is not None:
                futures.append(row)
        if not stocks or not futures:
            _log(f"商品表不完整（股票 {len(stocks)} 檔、期貨 {len(futures)} 種），這次不更新", "warn")
            return None
        return {"version": 1, "stocks": stocks, "futures": futures}


def make_factory(base: str | None = None, *, clock: Callable[[], dt.datetime] | None = None,
                 paper: Callable[[], Broker] | None = None, budget: Any = None,
                 bidask_mode: str | None = None) -> Callable[[str, dict], Broker]:
    """給 Engine(broker_factory=...)：模擬／正式走網頁版伺服器（不用金鑰）；演練用 paper()（引擎的紙上撮合）。
    budget：帳務查詢計數（budget.Budget），每個連線共用同一個。"""
    def factory(env: str, creds: dict) -> Broker:
        if env == "paper":
            if paper is None:
                raise LoginError("這個版本沒有演練模式")
            return paper()
        return BrokerHTTP(env, base=base, clock=clock, budget=budget, bidask_mode=bidask_mode)
    return factory


__all__ = ["BrokerHTTP", "SidecarClient", "SidecarError", "AcctBudgetError", "SseStream", "make_factory",
           "quote_from_http", "trade_snapshot", "http_kbars_to_bars", "tick_from_sse", "bidask_from_sse",
           "split_order_event", "parse_naive", "acct_queries_of", "metrics_report", "DEFAULT_BASE"]
