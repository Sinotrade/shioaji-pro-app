"""網頁版券商（glite/broker_http.py）：用假的網頁版 shioaji server（tests/fake_sidecar.py）測，不連網、不登入。

照搬的部分（同網頁版蛛網的券商層）：不用金鑰、環境要跟網頁版一樣；下單／刪單絕不丟例外、結果不明一律 timeout（不重送）、
沒送出回明確失敗＋「請稍後再試」＋not_sent；伺服器重新啟動、回報串流斷線要讓引擎知道（down／reconnected）；重開後換了環境或帳戶 →
不再用（dropped_why），同一個物件重新連線也不接別的帳戶；重開後委託編號換成引擎認得的；learn_orders 之前的回報先排隊；
永豐那端斷線（503／NotConnected）先停止送單、等伺服器說恢復才接回；別的帳戶的回報不收；不取消網頁版的行情訂閱；close() 不登出網頁版。

簡易蛛網改的：委託同步預設只讀快取（refresh:false）＋快取健康度、不健康的種類不算同步到；成交回報先看健康度、NotSubscribed 才訂；
只查要求的帳戶種類；帳務查詢計數（budget）與自動查詢的上限；五檔（單一事件串流／總串流，可以切換，auto 會自己改）；
期貨委託也帶標記；not_sent；整台的訂閱數與帳務查詢次數（本機監控）。
"""
from __future__ import annotations

import datetime as dt
import threading
import time
from decimal import Decimal

import pytest

from glite import broker_http as bh
from glite.broker_base import BrokerError, LoginError
from glite.budget import Budget
from glite.models import BidAskEvent, DealEvent, LiveOrder, OrderEvent, SessionEvent, TickEvent
from fake_sidecar import ALL, FUT_ACCT, STOCK_ACCT, FakeSidecar

NOW = dt.datetime(2026, 10, 30, 10, 0, 0)


@pytest.fixture()
def fs():
    s = FakeSidecar().start()
    yield s
    s.stop()


def make(fs: FakeSidecar, env: str = "sim", **kw) -> tuple[bh.BrokerHTTP, list]:
    events: list = []
    b = bh.BrokerHTTP(env, base=fs.base, clock=lambda: NOW, **kw)
    b.set_sink(events.append)
    return b, events


def wait_for(pred, timeout: float = 3.0) -> bool:
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        if pred():
            return True
        time.sleep(0.02)
    return False


@pytest.fixture()
def conn(fs):
    b, ev = make(fs)
    b.connect()
    b.learn_orders([])          # 網頁版引擎登入後一定會叫（空的也叫）：之後的回報才不用排隊
    yield b, ev
    b.close()


def trades_bodies(fs: FakeSidecar) -> list:
    return fs.bodies("/api/v1/order/trades")


# ── 連線 ──────────────────────────────────────────────────────────────────

def test_connect_uses_the_web_login_and_hashes_the_person_like_broker_sj(fs):
    b, _ev = make(fs)
    info = b.connect()
    try:
        assert info["env"] == "sim" and info["via"] == "web"
        assert info["stock"]["account_id"] == "98***02" and info["future"]["broker_id"] == "F002000"
        from glite.broker_sj import account_key
        assert info["account_key"] == account_key("A123456789")       # 跟 exe 版同一個人＝同一個代碼
        assert b.is_connected()
        assert "/api/v1/auth/subscribe_trade" in fs.paths("POST")
        assert fs.wait_connected("order_event") and fs.wait_connected("tick_stk") and fs.wait_connected("tick_fop")
        assert fs.wait_connected("bidask_stk") and fs.wait_connected("bidask_fop")
        assert info["bidask_stream"] == "single"
        # 不用金鑰：沒有任何登入／登出的呼叫
        assert not [p for p in fs.paths() if "login" in p or "logout" in p]
    finally:
        b.close()


def test_connect_refuses_when_the_web_login_is_the_other_environment(fs):
    b, _ = make(fs, "prod")
    with pytest.raises(LoginError, match="模擬環境"):
        b.connect()
    fs.simulation = False
    b2, _ = make(fs, "sim")
    with pytest.raises(LoginError, match="正式環境"):
        b2.connect()


def test_connect_refuses_when_the_web_page_has_not_logged_in(fs):
    fs.accounts = []
    b, _ = make(fs)
    with pytest.raises(LoginError, match="還沒登入"):
        b.connect()


def test_connect_without_the_web_server():
    b = bh.BrokerHTTP("sim", base="http://127.0.0.1:1")
    with pytest.raises(LoginError, match="請先打開網頁版並登入"):
        b.connect()


def test_default_server_goes_through_the_web_port_not_21322(monkeypatch):
    assert bh.DEFAULT_BASE == "http://127.0.0.1:5173"
    assert bh.BrokerHTTP("sim")._client.base == "http://127.0.0.1:5173"
    monkeypatch.setenv("GRIDLITE_SIDECAR", "http://127.0.0.1:1")
    assert bh.BrokerHTTP("sim")._client.base == "http://127.0.0.1:1"
    assert bh.UA == "gridlite-web"


def test_prod_needs_a_signed_account(fs):
    fs.simulation = False
    fs.accounts = [{**FUT_ACCT, "signed": False}, {**STOCK_ACCT, "signed": False}]
    b, _ = make(fs, "prod")
    with pytest.raises(LoginError, match="簽署"):
        b.connect()


def test_close_only_stops_its_own_streams(fs, conn):
    b, _ = conn
    assert fs.wait_connected("order_event")
    names = ("glite-orders", "glite-tick-stk", "glite-tick-fop", "glite-bidask-stk", "glite-bidask-fop")
    assert wait_for(lambda: {t.name for t in threading.enumerate() if t.is_alive()} >= set(names))
    b.close()
    assert not b.is_connected()
    assert wait_for(lambda: not [t for t in threading.enumerate() if t.name in names and t.is_alive()])
    assert not [p for p in fs.paths() if "logout" in p]      # 網頁版的登入不動


def test_two_accounts_of_one_kind_warn_with_the_neutral_name(fs):
    fs.accounts.append({**STOCK_ACCT, "account_id": "0000001"})
    b, _ = make(fs)
    try:
        info = b.connect()
        assert any("簡易蛛網只用第一個" in w for w in info["warnings"])
    finally:
        b.close()


# ── 成交回報的訂閱：先看快取健康度，NotSubscribed 才訂 ───────────────────────────

def test_connect_reads_the_cache_health_before_subscribing(fs):
    b, _ = make(fs)
    b.connect()
    try:
        posts = fs.paths("POST")
        assert posts.index("/api/v1/order/trade_cache_health") < posts.index("/api/v1/auth/subscribe_trade")
        assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == 2           # 兩個帳戶都沒訂：各訂一次
        assert fs.subscribed_accts == {STOCK_ACCT["account_id"], FUT_ACCT["account_id"]}
    finally:
        b.close()
    # 已經訂了（網頁版或上一個物件訂過）：不再訂（重複訂閱會把同一個登入另一個帳戶的回報弄掉）
    b2, _ = make(fs)
    b2.connect()
    try:
        assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == 2
    finally:
        b2.close()


def test_connect_subscribes_only_the_account_that_is_not_subscribed(fs):
    fs.subscribed_accts = {STOCK_ACCT["account_id"]}
    b, _ = make(fs)
    b.connect()
    try:
        assert [x["account_id"] for x in fs.bodies("/api/v1/auth/subscribe_trade")] == [FUT_ACCT["account_id"]]
    finally:
        b.close()


def test_health_unreadable_subscribes_once_like_the_web_page(fs):
    """舊伺服器沒有健康度（404）／讀不到：照網頁版的做法訂一次，不會一輪又一輪重複訂。"""
    fs.health_status = {"S": 404, "F": 404}
    b, _ = make(fs)
    b.connect()
    try:
        assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == 2
    finally:
        b.close()


def test_subscribing_one_account_that_drops_the_other_is_checked_again(fs):
    """訂一個帳戶把另一個帳戶的回報弄掉（上游 sw#183）：訂完全部再讀一次，掉了的再訂一次。"""
    fs.subscribed_accts = set()
    fs.sub_clear_once = True
    b, _ = make(fs)
    b.connect()
    try:
        assert fs.subscribed_accts == {STOCK_ACCT["account_id"], FUT_ACCT["account_id"]}
        assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == 3
    finally:
        b.close()


# ── 合約與行情 ────────────────────────────────────────────────────────────

def test_contract_maps_the_info_record(conn):
    b, _ = conn
    c = b.contract("stock", "2330")
    assert (c.code, c.name, c.exchange, c.limit_up, c.multiplier, c.day_trade) == ("2330", "台積電", "TSE", Decimal("2665.0"), Decimal("1000.0"), "Yes")
    f = b.contract("future", "TMFR1")
    assert (f.code, f.query_code, f.root, f.tick, f.multiplier, f.last_trading_date) == (
        "TMFK6", "TMFR1", "TMF", Decimal("1.0"), Decimal("10.0"), dt.date(2026, 11, 18))
    assert b.contract("future", "TMF").code == "TMFK6"          # 只填商品根＝近月
    with pytest.raises(LookupError, match="是期貨，不是股票"):
        b.contract("stock", "TMFR1")
    with pytest.raises(LookupError, match="是股票，不是期貨"):
        b.contract("future", "2330")
    with pytest.raises(LookupError, match="找不到代號"):
        b.contract("stock", "9999")


def test_quotes_only_count_todays_trades(fs, conn):
    b, _ = conn
    fs.snapshots = [{"code": "2330", "datetime": "2026-10-30T09:59:58", "close": 2415.0, "total_volume": 100, "change_price": -10.0,
                     "buy_price": 2410.0, "sell_price": 2415.0},
                    {"code": "TMFK6", "datetime": "2026-10-28T13:45:00", "close": 46000.0, "total_volume": 5, "change_price": 0.0,
                     "buy_price": 0, "sell_price": 46010.0}]
    q = b.quotes([b.contract("stock", "2330"), b.contract("future", "TMFR1")])
    assert q["2330"].price == Decimal("2415.0") and q["2330"].reference == Decimal("2425.0")
    assert q["TMFK6"].price is None and q["TMFK6"].last == Decimal("46000.0")      # 超過 16 小時：不是現價
    body = fs.bodies("/api/v1/data/snapshots")[-1]
    assert {"code": "TMFK6", "exchange": "TAIFEX", "security_type": "FUT"} in body["contracts"]
    # 快照的委買1／委賣1（五檔沒來時的備援；0＝沒有掛單）
    assert (q["2330"].bid1, q["2330"].ask1) == (Decimal("2410.0"), Decimal("2415.0"))
    assert (q["TMFK6"].bid1, q["TMFK6"].ask1) == (None, Decimal("46010.0"))


def test_quotes_without_bid_ask_fields(fs, conn):
    b, _ = conn
    fs.snapshots = [{"code": "2330", "datetime": "2026-10-30T09:59:58", "close": 2415.0, "total_volume": 100}]
    q = b.quotes([b.contract("stock", "2330")])
    assert q["2330"].bid1 is None and q["2330"].ask1 is None


def test_ticks_only_for_subscribed_codes_and_never_unsubscribe(fs, conn):
    b, ev = conn
    f = b.contract("future", "TMFR1")
    b.subscribe(f)
    subs = fs.bodies("/api/v1/stream/subscribe")
    assert subs[-2:] == [{"code": "TMFK6", "exchange": "TAIFEX", "security_type": "FUT", "target_code": None,
                          "quote_type": q, "intraday_odd": False} for q in ("Tick", "BidAsk")]
    assert fs.wait_connected("tick_fop")
    fs.push("tick_fop", {"code": "MXFK6", "date": "2026-10-30", "time": "10:00:01.000000", "close": "46500", "simtrade": False})
    fs.push("tick_fop", {"code": "TMFK6", "date": "2026-10-30", "time": "10:00:02.500000", "close": "46510", "simtrade": True})
    fs.push("tick_fop", {"code": "TMFK6", "date": "2026-10-30", "time": "10:00:03", "close": "46511", "intraday_odd": True})
    assert wait_for(lambda: any(isinstance(e, TickEvent) for e in ev))
    time.sleep(0.2)
    ticks = [e for e in ev if isinstance(e, TickEvent)]
    assert ticks == [TickEvent(code="TMFK6", price=Decimal("46510"), ts=dt.datetime(2026, 10, 30, 10, 0, 2, 500000), simtrade=True)]
    b.unsubscribe(f)
    assert "/api/v1/stream/unsubscribe" not in fs.paths()
    fs.push("tick_fop", {"code": "TMFK6", "date": "2026-10-30", "time": "10:00:04", "close": "46512"})
    time.sleep(0.2)
    assert len([e for e in ev if isinstance(e, TickEvent)]) == 1


def test_subscribe_each_quote_type_once(fs, conn):
    b, _ = conn
    c = b.contract("stock", "2330")
    b.subscribe(c, quote_types=("Tick",))
    assert [x["quote_type"] for x in fs.bodies("/api/v1/stream/subscribe")] == ["Tick"]
    assert "2330" in b._subscribed and "2330" not in b._subscribed_ba
    b.subscribe(c)                                   # 預設兩種：只補沒訂過的五檔
    assert [x["quote_type"] for x in fs.bodies("/api/v1/stream/subscribe")] == ["Tick", "BidAsk"]
    b.subscribe(c)
    assert len(fs.bodies("/api/v1/stream/subscribe")) == 2
    assert fs.subscribed_quotes == {("2330", "Tick"), ("2330", "BidAsk")}


def test_tick_dates_from_the_server_use_slashes():
    """真的伺服器逐筆的日期是「2026/10/30」（網頁版自己也是先換成「-」）：要解析得到成交時間。"""
    ev = bh.tick_from_sse({"code": "TMFK6", "date": "2026/10/30", "time": "10:00:02.500000", "close": "46510"})
    assert ev is not None and ev.ts == dt.datetime(2026, 10, 30, 10, 0, 2, 500000)
    assert bh.tick_from_sse({"code": "TMFK6", "date": "2026-10-30", "time": "10:00:03", "close": "46510"}).ts \
        == dt.datetime(2026, 10, 30, 10, 0, 3)
    assert bh.tick_from_sse({"code": "TMFK6", "date": "", "time": "10:00:03", "close": "46510"}).ts is None


def test_subscriptions_are_resent_so_the_web_page_cannot_drop_them(fs, monkeypatch):
    monkeypatch.setattr(bh, "RESUB_EVERY_S", 0.2)
    b, _ = make(fs)
    b.connect()
    try:
        b.subscribe(b.contract("future", "TMFR1"))
        assert wait_for(lambda: len(fs.bodies("/api/v1/stream/subscribe")) >= 6)
        assert {x["quote_type"] for x in fs.bodies("/api/v1/stream/subscribe")[2:]} == {"Tick", "BidAsk"}
    finally:
        b.close()


# ── 五檔 ──────────────────────────────────────────────────────────────────

def ba(code: str, t: str, bids, asks, *, simtrade=False, date="2026/10/30", **kw) -> dict:
    return {"code": code, "date": date, "time": t,
            "bid_price": [str(p) for p, _v in bids], "bid_volume": [v for _p, v in bids],
            "ask_price": [str(p) for p, _v in asks], "ask_volume": [v for _p, v in asks], "simtrade": simtrade, **kw}


def test_bidask_from_sse_pads_and_blanks_empty_levels():
    ev = bh.bidask_from_sse(ba("TMFK6", "10:00:01.125000", [(46500, 3), (46499, 0), ("0", 5)], [(46501, 2)]),
                            "future", NOW)
    assert isinstance(ev, BidAskEvent) and ev.kind == "future" and ev.ts == dt.datetime(2026, 10, 30, 10, 0, 1, 125000)
    assert ev.bid_price == [Decimal("46500"), None, None, None, None] and ev.bid_volume == [3, 0, 0, 0, 0]
    assert ev.ask_price == [Decimal("46501"), None, None, None, None] and ev.ask_volume == [2, 0, 0, 0, 0]
    assert (ev.bid1, ev.ask1, ev.recv, ev.simtrade) == (Decimal("46500"), Decimal("46501"), NOW, False)
    # 鎖漲停：委賣整邊沒有
    up = bh.bidask_from_sse(ba("2330", "10:00:02", [(2665, 900)], []), "stock")
    assert up.ask_price == [None] * 5 and up.ask1 is None
    assert bh.bidask_from_sse(ba("2330", "10:00:02", [(2665, 1)], [], intraday_odd=True), "stock") is None
    assert bh.bidask_from_sse({"date": "2026/10/30"}, "stock") is None
    assert bh.bidask_from_sse("x", "stock") is None


def test_bidask_events_single_streams(fs, conn):
    b, ev = conn
    assert b.bidask_stream == "single"
    b.subscribe(b.contract("future", "TMFR1"))
    assert fs.wait_connected("bidask_fop")
    fs.push("bidask_fop", ba("MXFK6", "10:00:00.500000", [(1, 1)], [(2, 1)]))                 # 沒訂的代號
    fs.push("bidask_fop", ba("TMFK6", "10:00:01.000000", [(46500, 3)], [(46501, 4)], simtrade=True))
    fs.push("bidask_fop", ba("TMFK6", "10:00:01.250000", [(46502, 1)], [(46503, 1)]))
    assert wait_for(lambda: len([e for e in ev if isinstance(e, BidAskEvent)]) >= 2)
    time.sleep(0.15)
    got = [e for e in ev if isinstance(e, BidAskEvent)]
    assert [(e.code, e.bid1, e.simtrade) for e in got] == [("TMFK6", Decimal("46500"), True), ("TMFK6", Decimal("46502"), False)]
    assert all(e.kind == "future" and e.recv == NOW for e in got)


def test_older_bidask_within_one_second_does_not_overwrite_the_newer(fs, conn):
    """期貨五檔一批一批來，同一批裡比較舊的那則可能晚到：比手上的舊、又差不到 1 秒就不送；差更多當成重新開始，照送。"""
    b, ev = conn
    b.subscribe(b.contract("future", "TMFR1"))
    assert fs.wait_connected("bidask_fop")
    fs.push("bidask_fop", ba("TMFK6", "18:41:11.968000", [(46510, 1)], [(46511, 1)]))
    fs.push("bidask_fop", ba("TMFK6", "18:41:11.940000", [(46500, 1)], [(46501, 1)]))      # 晚到的舊的：不送
    fs.push("bidask_fop", ba("TMFK6", "18:41:13.000000", [(46520, 1)], [(46521, 1)]))
    fs.push("bidask_fop", ba("TMFK6", "18:41:10.000000", [(46400, 1)], [(46401, 1)]))      # 舊 3 秒：重新開始，照送
    assert wait_for(lambda: len([e for e in ev if isinstance(e, BidAskEvent)]) >= 3)
    time.sleep(0.15)
    assert [e.bid1 for e in ev if isinstance(e, BidAskEvent)] == [Decimal("46510"), Decimal("46520"), Decimal("46400")]


def test_bidask_on_the_all_stream_reads_only_bidask_events(fs):
    b, ev = make(fs, bidask_mode="all")
    b.connect()
    b.learn_orders([])
    try:
        assert b.bidask_stream == "all"
        assert fs.wait_connected(ALL) and fs.connected("bidask_fop") == 0 and fs.connected("bidask_stk") == 0
        b.subscribe(b.contract("stock", "2330"))
        assert fs.wait_connected("tick_stk")
        fs.push("bidask_stk", ba("2330", "10:00:01", [(2410, 5), (2405, 9)], [(2415, 2)]))
        fs.push("tick_stk", {"code": "2330", "date": "2026/10/30", "time": "10:00:02", "close": "2415"})
        assert wait_for(lambda: any(isinstance(e, BidAskEvent) for e in ev) and any(isinstance(e, TickEvent) for e in ev))
        time.sleep(0.2)
        got = [e for e in ev if isinstance(e, BidAskEvent)]
        assert len(got) == 1 and got[0].kind == "stock" and got[0].bid_price[:2] == [Decimal("2410"), Decimal("2405")]
        # 總串流也有逐筆、回報：只收五檔（逐筆照舊只從逐筆的串流來，不會收兩次）
        assert len([e for e in ev if isinstance(e, TickEvent)]) == 1
    finally:
        b.close()


def test_auto_switches_to_the_all_stream_when_the_single_path_is_missing(fs):
    fs.missing_streams = {"bidask_stk", "bidask_fop"}
    b, ev = make(fs)                                 # 預設 auto
    b.connect()
    b.learn_orders([])
    try:
        assert wait_for(lambda: b.bidask_stream == "all" and fs.connected(ALL) >= 1)
        b.subscribe(b.contract("future", "TMFR1"))
        fs.push("bidask_fop", ba("TMFK6", "10:00:01", [(46500, 1)], [(46501, 1)]))
        assert wait_for(lambda: any(isinstance(e, BidAskEvent) for e in ev))
        assert wait_for(lambda: not [t for t in threading.enumerate()
                                     if t.name in ("glite-bidask-stk", "glite-bidask-fop") and t.is_alive()])
        # 同一個物件重新連線：直接用總串流（不用再試一次）
        b.close()
        n = len([r for r in fs.requests if r["path"].startswith("/api/v1/stream/data/bidask_")])
        b.connect()
        assert b.bidask_stream == "all" and fs.wait_connected(ALL)
        assert len([r for r in fs.requests if r["path"].startswith("/api/v1/stream/data/bidask_")]) == n
    finally:
        b.close()


def test_single_mode_never_switches_and_bad_mode_is_refused(fs):
    fs.missing_streams = {"bidask_stk", "bidask_fop"}
    b, _ = make(fs, bidask_mode="single")
    b.connect()
    try:
        time.sleep(0.3)
        assert b.bidask_stream == "single" and fs.connected(ALL) == 0
    finally:
        b.close()
    with pytest.raises(ValueError):
        bh.BrokerHTTP("sim", base=fs.base, bidask_mode="quote")


def test_bidask_mode_from_the_environment(fs, monkeypatch):
    monkeypatch.setenv("GRIDLITE_BIDASK_STREAM", "all")
    b, _ = make(fs)
    b.connect()
    try:
        assert b.bidask_stream == "all" and fs.wait_connected(ALL)
    finally:
        b.close()


def test_all_stream_filter_skips_json_of_other_events(monkeypatch):
    """總串流：先比事件名稱，不是五檔的連 JSON 都不解析。"""
    got: list = []
    parsed: list = []
    s = bh.SseStream(bh.SidecarClient("http://127.0.0.1:1"), bh.BIDASK_ALL_PATH, lambda n, p: got.append((n, p)),
                     events=bh.BIDASK_EVENTS)
    real = bh.json.loads

    class J:
        @staticmethod
        def loads(raw):
            parsed.append(raw)
            return real(raw)

    monkeypatch.setattr(bh, "json", J)
    s._dispatch("tick_fop", "{not json")
    s._dispatch("order_event", '{"a": 1}')
    s._dispatch("bidask_fop", '{"code": "TMFK6"}')
    assert got == [("bidask_fop", {"code": "TMFK6"})] and parsed == ['{"code": "TMFK6"}']


# ── 委託 ──────────────────────────────────────────────────────────────────

def stock_order(**kw) -> LiveOrder:
    d = dict(cid="L000001", grid_id="0501", kind="stock", code="2330", side="Buy", price=Decimal("2400"), qty=1,
             cond="Cash", price_type="LMT", order_type="ROD")
    d.update(kw)
    return LiveOrder(**d)


def fut_order(**kw) -> LiveOrder:
    d = dict(cid="L000002", grid_id="0502", kind="future", code="TMFK6", side="Buy", price=Decimal("46000"), qty=2,
             cond="New", price_type="LMT", order_type="ROD")
    d.update(kw)
    return LiveOrder(**d)


def test_place_sends_the_tag_on_stock_and_futures_orders(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order())
    assert r.ok and r.broker_id and r.status == "PendingSubmit" and not r.not_sent
    body = fs.bodies("/api/v1/order/place_order")[-1]
    assert body["contract"] == {"code": "2330", "exchange": "TSE", "security_type": "STK", "target_code": None}
    so = body["stock_order"]
    assert (so["action"], so["price"], so["quantity"], so["price_type"], so["order_type"], so["order_lot"],
            so["order_cond"], so["daytrade_short"], so["custom_field"]) == ("Buy", 2400.0, 1, "LMT", "ROD", "Common", "Cash", False, "LG0501")
    assert so["account"]["account_id"] == STOCK_ACCT["account_id"]
    r2 = b.place(fut_order(price_type="MKP", order_type="IOC"))
    fo = fs.bodies("/api/v1/order/place_order")[-1]["futures_order"]
    assert r2.ok and (fo["price"], fo["price_type"], fo["order_type"], fo["octype"]) == (0, "MKP", "IOC", "New")
    assert fo["custom_field"] == "LG0502"                       # 期貨也帶標記（委託清單看得到）
    assert fs.bodies("/api/v1/order/place_order")[-1]["contract"]["exchange"] == "TAIFEX"
    # 委託清單（伺服器的快取）帶標記
    snap = {s.broker_id: s for s in b.sync_orders()}
    assert snap[r2.broker_id].custom_field == "LG0502" and snap[r.broker_id].custom_field == "LG0501"


def test_place_refuses_bad_orders_before_sending(fs, conn):
    b, _ = conn
    n = len(fs.bodies("/api/v1/order/place_order"))
    assert not b.place(stock_order(qty=0)).ok
    assert not b.place(stock_order(cond="Netting")).ok
    assert "當沖先賣" in b.place(stock_order(side="Buy", daytrade_short=True)).msg
    assert not b.place(fut_order(cond="Cash")).ok
    bad = b.place(stock_order(code="9999"))
    assert "找不到" in bad.msg and not bad.not_sent                # 送單前就知道的錯：不是暫時性
    assert len(fs.bodies("/api/v1/order/place_order")) == n


@pytest.mark.parametrize("status,body,timeout,not_sent,ok_text", [
    (409, {"code": 409, "message": "OrderOutcomeUnknown: written but not acknowledged", "details": {"error_code": "OrderOutcomeUnknown"}}, True, False, "結果不明"),
    (400, {"code": 400, "message": "OrderOutcomeUnknown: gateway switched", "details": None}, True, False, "結果不明"),
    (502, {"code": 502, "message": "bad gateway", "details": None}, True, False, "結果不明"),
    (503, {"code": 503, "message": "NotConnected", "details": {"error_code": "NotConnected"}}, False, True, "沒有送出"),
    (400, {"code": 400, "message": "Order price error", "details": None}, False, False, "價格錯誤"),
    (422, {"code": 422, "message": "quantity must be positive", "details": None}, False, False, "quantity"),
])
def test_place_errors_unknown_means_wait_for_sync(fs, conn, status, body, timeout, not_sent, ok_text):
    b, _ = conn
    b.contract("stock", "2330")
    fs.place_status, fs.place_body = status, body
    r = b.place(stock_order())
    assert not r.ok and r.timeout is timeout and r.not_sent is not_sent and ok_text in r.msg
    assert r.msg.endswith(bh.RETRY_LATER) is not_sent


def test_place_failed_status_and_uncertain_text(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    fs.place_body = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                                 {"action": "Buy", "price": 2400.0, "quantity": 1}, status="Failed", msg="庫存不足")
    r = b.place(stock_order())
    assert not r.ok and not r.timeout and not r.not_sent and r.msg == "庫存不足"
    fs.place_body = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                                 {"action": "Buy", "price": 2400.0, "quantity": 1}, status="Failed", msg="處理中，請再確認委託狀態")
    assert b.place(stock_order()).timeout


def test_place_timeout_after_send_is_unknown(fs, conn, monkeypatch):
    b, _ = conn
    b.contract("stock", "2330")
    monkeypatch.setattr(bh, "ORDER_TIMEOUT_S", 0.3)
    fs.delay["/api/v1/order/place_order"] = 1.0
    r = b.place(stock_order())
    assert not r.ok and r.timeout and not r.not_sent and "結果不明" in r.msg


def test_place_when_the_server_is_gone_is_not_sent(fs):
    b, _ = make(fs)
    b.connect()
    try:
        b.contract("stock", "2330")
        b._client.base = "http://127.0.0.1:1"
        r = b.place(stock_order())
        assert not r.ok and not r.timeout and r.not_sent and "沒有送出" in r.msg and r.msg.endswith(bh.RETRY_LATER)
    finally:
        b._client.base = fs.base
        b.close()


def test_cancel_refreshes_from_the_broker_only_after_a_404(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order())
    t = fs.trades["S"][-1]
    ok_trade = {**t, "status": {**t["status"], "status": "Submitted"}}
    fs.cancel_plan = [(404, {"code": 404, "message": f"Trade not found: {r.broker_id}", "details": None}), (200, ok_trade)]
    o = stock_order(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno)
    cr = b.cancel(o)
    assert cr.ok and cr.status == "Submitted"
    assert [x.get("refresh") for x in trades_bodies(fs)] == [True]             # 404 之後才向券商更新委託
    assert [x["trade_id"] for x in fs.bodies("/api/v1/order/cancel_order")] == [r.broker_id, r.broker_id]


def test_cancel_without_broker_id_finds_the_trade_in_the_cache_by_seqno(fs, conn):
    b, _ = conn
    fs.trades["F"] = [fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX"},
                                   {"action": "Buy", "price": 46000.0, "quantity": 2, "custom_field": "LG0502"},
                                   status="Submitted")]
    t = fs.trades["F"][0]
    cr = b.cancel(fut_order(broker_id="", seqno=t["order"]["seqno"]))
    assert cr.ok
    assert fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": t["order"]["id"]}
    assert [x.get("refresh") for x in trades_bodies(fs)] == [False]            # 先查快取（不算帳務查詢）
    nothing = b.cancel(fut_order(broker_id="", seqno="NOPE", ordno=""))
    assert not nothing.ok and "找不到這筆委託" in nothing.msg
    assert all(x.get("refresh") is False for x in trades_bodies(fs))           # 快取找不到：不向券商更新


def test_cancel_by_seqno_checks_the_futures_tag_too(fs, conn):
    """期貨委託清單也帶標記：序號對得到、但標記是別的程式的 → 不刪。"""
    b, _ = conn
    a = fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX"},
                     {"action": "Buy", "price": 46000.0, "quantity": 2, "custom_field": "A00001"}, status="Submitted")
    fs.trades["F"] = [a]
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    r = b.cancel(fut_order(broker_id="", seqno=a["order"]["seqno"]))
    assert not r.ok and len(fs.bodies("/api/v1/order/cancel_order")) == n


def test_cancel_unknown_outcome(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    placed = b.place(stock_order())
    fs.cancel_plan = [(504, {"code": 504, "message": "gateway timeout", "details": None})]
    r = b.cancel(stock_order(broker_id=placed.broker_id, seqno=placed.seqno))
    assert not r.ok and r.timeout and not r.not_sent


def test_cancel_never_sends_an_id_the_server_does_not_list(fs, conn):
    b, _ = conn
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    # 引擎給的編號這個伺服器程序沒看過、委託快取裡也對不到（例：伺服器重開過，舊編號現在可能是別筆）→ 不送
    r = b.cancel(stock_order(broker_id="ABC"))
    assert not r.ok and not r.timeout and "找不到這筆委託" in r.msg
    assert len(fs.bodies("/api/v1/order/cancel_order")) == n
    assert [x.get("refresh") for x in trades_bodies(fs)] == [False]            # 先查過快取


def test_sync_orders_like_broker_sj(fs, conn):
    b, _ = conn
    old_closed = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                              {"action": "Buy", "price": 2400.0, "quantity": 1, "custom_field": "LG0501"}, status="Cancelled",
                              order_ts=time.mktime((NOW - dt.timedelta(hours=30)).timetuple()), cancel_quantity=1)
    old_alive = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                             {"action": "Sell", "price": 2500.0, "quantity": 2}, status="PreSubmitted",
                             order_ts=time.mktime((NOW - dt.timedelta(days=3)).timetuple()))
    fresh = fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX", "target_code": ""},
                         {"action": "Buy", "price": 46000.0, "quantity": 2}, status="PartFilled", deal_quantity=1,
                         order_ts=time.mktime(NOW.timetuple()),
                         deals=[{"seq": "000001", "price": 46000.0, "quantity": 1, "ts": time.mktime(NOW.timetuple())}])
    fs.trades = {"S": [old_closed, old_alive], "F": [fresh]}
    snaps = b.sync_orders()
    assert b.last_sync_kinds == {"stock", "future"} and b.last_sync_unhealthy == set()
    by = {s.broker_id: s for s in snaps}
    assert old_closed["order"]["id"] not in by and old_alive["order"]["id"] in by
    f = by[fresh["order"]["id"]]
    assert (f.kind, f.code, f.side, f.qty, f.filled, f.status, f.order_datetime) == ("future", "TMFK6", "Buy", 2, 1, "PartFilled", NOW)
    assert f.deals and f.deals[0][1] == Decimal("46000.0") and f.deals[0][2] == 1
    assert all(x.get("refresh") is False for x in trades_bodies(fs))           # 明寫 refresh:false（只讀快取）


def test_sync_orders_partial_and_total_failure(fs, conn):
    b, _ = conn
    fs.trades_status["F"] = 500
    b.sync_orders()
    assert b.last_sync_kinds == {"stock"}                  # 期貨沒同步到：引擎不會把期貨委託當成不見了
    fs.trades_status["S"] = 500
    with pytest.raises(BrokerError, match="同步委託失敗"):
        b.sync_orders()
    assert b.last_sync_kinds == set()


# ── 委託同步：快取（refresh:false）＋健康度；refresh:true 只在要求時 ─────────────

def test_cache_does_not_have_orders_from_elsewhere_until_a_refresh(fs, conn):
    b, _ = conn
    mine = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                        {"action": "Buy", "price": 2400.0, "quantity": 1, "custom_field": "LG0501"}, status="Submitted")
    app = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                       {"action": "Sell", "price": 2500.0, "quantity": 2}, status="Submitted", elsewhere=True)
    fs.trades["S"] = [mine, app]
    assert {s.broker_id for s in b.sync_orders()} == {mine["order"]["id"]}
    health = [r for r in fs.requests if r["path"] == "/api/v1/order/trade_cache_health"]
    assert health                                                              # 讀完快取接著讀健康度
    got = {s.broker_id for s in b.sync_orders(refresh=True)}                   # 呼叫端要求才向券商更新
    assert got == {mine["order"]["id"], app["order"]["id"]}
    assert [x.get("refresh") for x in trades_bodies(fs)] == [False, False, True, True]
    assert {s.broker_id for s in b.sync_orders()} == got                       # 更新過：之後快取也有


def test_unhealthy_cache_is_not_counted_as_synced(fs, conn):
    b, _ = conn
    fut = fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX"},
                       {"action": "Buy", "price": 46000.0, "quantity": 2}, status="Submitted")
    fs.trades["F"] = [fut]
    fs.health_override["F"] = {"state": "Degraded", "reasons": [{"event_type": "FuturesDeal", "reason": "SequenceGap"}]}
    snaps = b.sync_orders()
    assert b.last_sync_kinds == {"stock"} and b.last_sync_unhealthy == {"future"}
    assert fut["order"]["id"] not in {s.broker_id for s in snaps}             # 不健康的快取：不用它的清單
    assert b.last_cache_health["future"] == {"state": "Degraded", "reasons": ["SequenceGap"]}
    # 健康度讀不到也一樣不算
    fs.health_override.clear()
    fs.health_status["F"] = 500
    b.sync_orders()
    assert b.last_sync_kinds == {"stock"} and b.last_sync_unhealthy == {"future"} and b.last_cache_health["future"] is None
    # Unknown 也不算；refresh:true 是向券商查的：照樣算同步到
    fs.health_status.clear()
    fs.health_override["F"] = {"state": "Unknown", "reasons": []}
    b.sync_orders()
    assert b.last_sync_kinds == {"stock"}
    snaps = b.sync_orders(["future"], refresh=True)
    assert b.last_sync_kinds == {"future"} and b.last_sync_unhealthy == set()
    assert fut["order"]["id"] in {s.broker_id for s in snaps}


def test_all_kinds_unhealthy_returns_nothing_without_raising(fs, conn):
    b, _ = conn
    fs.health_override = {"S": {"state": "Degraded", "reasons": [{"reason": "NoBaseline"}]},
                          "F": {"state": "Degraded", "reasons": [{"reason": "PendingReport"}]}}
    assert b.sync_orders() == []
    assert b.last_sync_kinds == set() and b.last_sync_unhealthy == {"stock", "future"}


def test_not_subscribed_found_while_syncing_subscribes_again(fs, conn):
    """伺服器每天早上維護後只接回自己訂過的帳戶：同步時健康度寫 NotSubscribed → 補訂，這次照樣不算同步到。"""
    b, _ = conn
    n = len(fs.bodies("/api/v1/auth/subscribe_trade"))
    fs.subscribed_accts = set()
    b.sync_orders()
    assert b.last_sync_kinds == set() and b.last_sync_unhealthy == {"stock", "future"}
    assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == n + 2
    assert fs.subscribed_accts == {STOCK_ACCT["account_id"], FUT_ACCT["account_id"]}
    b.sync_orders()                                     # 訂回來了、快取有基準：健康
    assert b.last_sync_kinds == {"stock", "future"} and b.last_sync_unhealthy == set()


def test_resubscribing_while_syncing_is_throttled(fs, conn, monkeypatch):
    """訂閱一直沒成功（或一直被弄掉）：同步時的補訂同一種帳戶至少隔 TRADE_RESUB_GAP_S 秒，不會每 15 秒的同步都訂。"""
    b, _ = conn
    fs.subscribed_accts = set()
    fs.health_override = {"S": {"state": "Degraded", "reasons": [{"reason": "NotSubscribed"}]}}   # 訂了也一直寫沒訂
    n = len(fs.bodies("/api/v1/auth/subscribe_trade"))
    b.sync_orders(["stock"])
    b.sync_orders(["stock"])
    b.sync_orders(["stock"])
    assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == n + 2       # 第一次同步：訂、再讀一次又訂一次；之後先等
    monkeypatch.setattr(bh, "TRADE_RESUB_GAP_S", 0.0)
    b.sync_orders(["stock"])
    assert len(fs.bodies("/api/v1/auth/subscribe_trade")) > n + 2


def test_sync_only_the_asked_kinds(fs, conn):
    b, _ = conn
    fs.trades["S"] = [fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                                   {"action": "Buy", "price": 2400.0, "quantity": 1}, status="Submitted")]
    n = len(trades_bodies(fs))
    assert b.sync_orders(["future"]) == []
    assert [x["account_type"] for x in trades_bodies(fs)[n:]] == ["F"]
    assert b.last_sync_kinds == {"future"}
    assert len(b.sync_orders(["stock"])) == 1 and b.last_sync_kinds == {"stock"}
    assert b.sync_orders([]) == [] and b.last_sync_kinds == set()


def test_positions_and_odd_lots(fs, conn):
    b, _ = conn
    fs.positions[("F", "Common")] = [{"id": 0, "code": "TMFK6", "direction": "Sell", "quantity": 5, "price": 46449.6, "last_price": 46534.0, "pnl": 0}]
    fs.positions[("S", "Common")] = [{"id": 0, "code": "2330", "direction": "Buy", "cond": "Cash", "quantity": 2, "yd_quantity": 1, "price": 2400.0, "last_price": 2415.0, "pnl": 0}]
    fs.positions[("S", "Share")] = [{"id": 0, "code": "2330", "direction": "Buy", "cond": "Cash", "quantity": 2300, "yd_quantity": 1000, "price": 2400.0, "last_price": 2415.0, "pnl": 0}]
    f = b.positions("future")
    assert [(p.code, p.direction, p.qty) for p in f] == [("TMFK6", "Sell", 5)]
    assert [x["account_type"] for x in fs.bodies("/api/v1/portfolio/position_unit")] == ["F"]   # 只查要求的那一種
    s = b.positions("stock")
    assert [(p.code, p.cond, p.qty, p.yd_qty, p.last) for p in s] == [("2330", "Cash", 2, 1, Decimal("2415.0"))]
    assert b.stock_shares() == {"2330|Cash|Buy": 2300}


def test_account_quotas_only_the_asked_kinds(fs, conn):
    b, _ = conn
    q = b.account_quotas(["future"])
    assert q["stock"] is None and q["future"]["ok"] is True
    assert [p for p in fs.paths("POST") if p.startswith("/api/v1/portfolio/")] == ["/api/v1/portfolio/margin"]
    q2 = b.account_quotas(["stock"], limits=False)
    assert q2["future"] is None and q2["stock"]["skipped"] is True
    assert [p for p in fs.paths("POST") if p.startswith("/api/v1/portfolio/")][1:] == ["/api/v1/portfolio/account_balance"]


def test_kbars_use_the_bar_end_minute(fs, conn):
    b, _ = conn
    fs.kbars_body = {"datetime": ["2026-10-28T08:46:00", "2026-10-28T08:47:00", "2026-10-28T08:47:00", "2026-10-28T08:48:00"],
                     "Open": [100.0, 101.0, 101.5, 0.0], "High": [101.0, 102.0, 102.5, 1.0], "Low": [99.0, 100.0, 100.5, 1.0],
                     "Close": [100.5, 101.5, 102.0, 1.0], "Volume": [10, 20, 30, 40], "Amount": [0, 0, 0, 0]}
    bars = b.kbars(b.contract("future", "TMFR1"), dt.date(2026, 10, 28), dt.date(2026, 10, 28))
    assert bars == [{"t": "2026-10-28T08:46", "o": "100.0", "h": "101.0", "l": "99.0", "c": "100.5", "v": 10},
                    {"t": "2026-10-28T08:47", "o": "101.5", "h": "102.5", "l": "100.5", "c": "102.0", "v": 30}]
    req = fs.bodies("/api/v1/data/kbars")[-1]
    assert req == {"contract": {"code": "TMFR1", "exchange": "TAIFEX", "security_type": "FUT"}, "start": "2026-10-28", "end": "2026-10-28"}


# ── 帳務查詢計數（budget） ─────────────────────────────────────────────────

@pytest.fixture()
def budgeted(fs, tmp_path):
    bud = Budget(tmp_path, clock=lambda: NOW)
    b, ev = make(fs, budget=bud)
    b.connect()
    b.learn_orders([])
    yield b, bud
    b.close()


def test_only_account_queries_are_counted(fs, budgeted):
    b, bud = budgeted
    b.contract("stock", "2330")
    fs.snapshots = []
    b.quotes([b.contract("stock", "2330")])
    b.place(stock_order())
    b.sync_orders()                                  # refresh:false＋健康度：不算
    b.account_flags()                                # 健康度：不算
    b.subs_total()
    b.acct_total_today()
    assert bud.mine_today() == 0
    b.sync_orders(refresh=True)                      # 兩個帳戶各一次
    b.positions("future")
    b.stock_shares()
    b.account_quotas(["stock"])                      # 買賣額度＋銀行餘額
    b.account_quotas(["future"])                     # 保證金
    assert bud.mine_today() == 2 + 1 + 1 + 2 + 1
    snap = bud.snapshot()
    assert snap["mine"] == 7 and snap["manual"] == 0


def test_automatic_queries_stop_at_the_cap_and_manual_ones_go_through(fs, tmp_path):
    bud = Budget(tmp_path, settings={"acct_cap": 2}, clock=lambda: NOW)
    b, _ = make(fs, budget=bud)
    b.connect()
    try:
        b.positions("future")
        b.positions("stock")
        n = len(fs.bodies("/api/v1/portfolio/position_unit"))
        with pytest.raises(bh.AcctBudgetError, match="本模組一天最多 2 次") as ei:
            b.positions("future")
        assert isinstance(ei.value, BrokerError) and not ei.value.sent
        with pytest.raises(BrokerError, match="自動查詢先停到明天"):
            b.sync_orders(refresh=True)
        assert len(fs.bodies("/api/v1/portfolio/position_unit")) == n          # 沒有送出
        assert not [x for x in trades_bodies(fs) if x.get("refresh") is not False]
        q = b.account_quotas(["future"])                 # 不丟例外：原因寫在 error
        assert q["future"]["ok"] is False and "本模組一天最多 2 次" in q["future"]["error"]
        # 委託同步讀快取不算次數：照讀
        b.sync_orders()
        assert b.last_sync_kinds == {"stock", "future"}
        # 使用者按的：照送、照記
        assert [p.code for p in b.positions("future", manual=True)] == []
        assert bud.mine_today() == 3 and bud.snapshot()["manual"] == 1
        b.sync_orders(["future"], refresh=True, manual=True)
        assert bud.mine_today() == 4
    finally:
        b.close()


def test_automatic_queries_stop_when_the_whole_machine_reaches_the_stop(fs, tmp_path):
    bud = Budget(tmp_path, clock=lambda: NOW)
    b, _ = make(fs, budget=bud)
    b.connect()
    try:
        bud.set_total(1999, partial=True)
        b.positions("stock")                         # 1999 → 自己這一次也先加上去：2000
        with pytest.raises(bh.AcctBudgetError, match="至少 2000 次"):
            b.positions("stock")
    finally:
        b.close()


def test_cancel_lookup_that_needs_a_refresh_respects_the_budget(fs, tmp_path):
    bud = Budget(tmp_path, settings={"acct_cap": 1}, clock=lambda: NOW)
    b, _ = make(fs, budget=bud)
    b.connect()
    b.learn_orders([])
    try:
        b.contract("stock", "2330")
        r = b.place(stock_order())
        b.positions("stock")                         # 用掉今天的額度
        fs.cancel_plan = [(404, {"code": 404, "message": f"Trade not found: {r.broker_id}"})]
        res = b.cancel(stock_order(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno))
        assert not res.ok and res.not_sent and "本模組一天最多 1 次" in res.msg and res.msg.endswith(bh.RETRY_LATER)
        assert not [x for x in trades_bodies(fs) if x.get("refresh") is True]
    finally:
        b.close()


def test_is_acct_query():
    f = bh.BrokerHTTP.is_acct_query
    assert f("/api/v1/portfolio/position_unit") and f("/api/v1/portfolio/margin?x=1")
    assert f("/api/v1/order/trades", {"refresh": True}) and f("/api/v1/order/trades", {}) and f("/api/v1/order/trades")
    assert not f("/api/v1/order/trades", {"refresh": False})
    assert not f("/api/v1/order/trade_cache_health") and not f("/api/v1/data/snapshots")
    assert not f("/api/v1/order/place_order") and not f("/api/v1/order/cancel_order")


# ── 本機監控：整台的訂閱數、帳務查詢次數 ───────────────────────────────────

def test_subs_total_reads_the_whole_machine(fs, conn):
    b, _ = conn
    fs.subs_others = 120
    b.subscribe(b.contract("stock", "2330"))
    assert b.subs_total() == 122
    req = [r for r in fs.requests if r["path"] == "/api/v1/monitor/subscriptions"][-1]
    assert req["query"] == {"limit": ["1"]} and req["headers"].get("x-shioaji-activity") == "dashboard"
    fs.subs_unavailable = True
    assert b.subs_total() is None
    fs.subs_unavailable = False
    fs.subs_status = 500
    assert b.subs_total() is None
    fs.subs_status = 200
    fs.subs_report = {"total": 3, "market_data": "x", "trade_accounts": 1, "by_type": {}, "partial": False,
                      "unavailable": False}
    assert b.subs_total() is None


def test_acct_total_today_like_the_web_page(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    b.place(stock_order())                           # 下單：不算
    b.sync_orders()                                  # 快取：不算
    b.sync_orders(refresh=True)                      # 2
    b.positions("future")                            # 1
    fs.acct_others = 40                              # 別的程式
    assert b.acct_total_today(dt.datetime(2026, 10, 30, 10, 0, 0)) == (43, False)
    reqs = [r for r in fs.requests if r["path"] == "/api/v1/monitor/metrics"]
    assert [r["query"]["category"] for r in reqs] == [["portfolio"], ["order"]]
    q = reqs[0]["query"]
    assert (q["source"], q["origin"]) == (["backend"], ["all"])
    assert q["from"] == ["2026-10-29T16:00:00.000Z"] and q["to"] == ["2026-10-30T02:00:00.000Z"]
    assert all(r["headers"].get("x-shioaji-activity") == "dashboard" for r in reqs)
    fs.metrics_dropped = 1
    assert b.acct_total_today() == (43, True)        # 有缺口：數字當「至少」
    fs.metrics_dropped = 0
    fs.metrics_incomplete = True
    assert b.acct_total_today() == (43, True)
    fs.metrics_capture = False
    assert b.acct_total_today() is None              # 統計停錄：讀不到
    fs.metrics_capture = True
    fs.metrics_status = 500
    assert b.acct_total_today() is None


def test_acct_queries_of_skips_order_actions():
    eps = [{"endpoint": "/api/v1/portfolio/margin", "category": "portfolio", "count": 3},
           {"endpoint": "/api/v1/order/update_status", "category": "order", "count": 5},
           {"endpoint": "/api/v1/order/place_order", "category": "order", "count": 9},
           {"endpoint": "/api/v1/order/cancel_comboorder", "category": "order", "count": 2},
           {"endpoint": "/api/v1/data/snapshots", "category": "data", "count": 7},
           {"endpoint": "/api/v1/portfolio/margin", "category": "portfolio", "count": 0}]
    assert bh.acct_queries_of(eps) == 8
    assert bh.metrics_report({"source": "backend", "endpoints": eps, "settings": {"capture": {"metrics": True}},
                              "history_incomplete": False, "dropped": 0}) is not None
    assert bh.metrics_report({"source": "frontend", "endpoints": []}) is None
    assert bh.metrics_report({"source": "backend", "endpoints": [{"endpoint": "/x", "category": "order", "count": -1}],
                              "settings": {"capture": {"metrics": True}}, "history_incomplete": False, "dropped": 0}) is None


def test_acct_total_rejects_a_malformed_report(fs, conn):
    b, _ = conn
    fs.metrics_reports["portfolio"] = {"source": "backend", "endpoints": "nope"}
    assert b.acct_total_today() is None


# ── 回報串流 ──────────────────────────────────────────────────────────────

def test_order_and_deal_reports_become_engine_events(fs):
    fs.accounts.append({**STOCK_ACCT, "account_id": "0000001"})    # 網頁版同時登入的另一個證券帳戶
    b, ev = make(fs)
    b.connect()
    b.learn_orders([])
    assert fs.wait_connected("order_event")
    acct = {"account_id": STOCK_ACCT["account_id"], "broker_id": "9A9i", "account_type": "S"}
    fs.push("order_event", {"state": "StockOrder", "data": {"StockOrder": {
        "operation": {"op_type": "New", "op_code": "00", "op_msg": ""},
        "order": {"id": "AB12", "seqno": "AB12", "ordno": "X1", "action": "Buy", "price": 2400.0, "quantity": 1,
                  "custom_field": "LG0501", "account": acct},
        "status": {"id": "AB12", "exchange_ts": 1793322000.5, "order_quantity": 1, "cancel_quantity": 0, "modified_price": 0},
        "contract": {"code": "2330", "security_type": "STK"}, "event_id": "e1"}}})
    fs.push("order_event", {"state": "FuturesDeal", "data": {"FuturesDeal": {
        "trade_id": "CD34", "seqno": "CD34", "ordno": "X2", "exchange_seq": "s1", "event_id": "e2", "code": "TMF",
        "full_code": "TMFK6", "action": "Sell", "price": 46510.0, "quantity": 1, "ts": 1793322001.0,
        "account_id": FUT_ACCT["account_id"], "broker_id": "F002000"}}})
    # 網頁版同時登入的另一個證券帳戶：不收
    fs.push("order_event", {"state": "StockDeal", "data": {"StockDeal": {
        "trade_id": "ZZ", "code": "2330", "action": "Buy", "price": 1.0, "quantity": 1, "ts": 1.0, "account_id": "0000001"}}})
    # 帳號格式認不得（例如遮罩過）：照收，寧可讓引擎當成手動的也不能漏掉自己的成交
    fs.push("order_event", {"state": "StockDeal", "data": {"StockDeal": {
        "trade_id": "YY", "code": "2330", "action": "Buy", "price": 2400.0, "quantity": 1, "ts": 1.0, "account_id": "98***02"}}})
    assert wait_for(lambda: len([e for e in ev if isinstance(e, (OrderEvent, DealEvent))]) >= 3)
    time.sleep(0.2)
    got = [e for e in ev if isinstance(e, (OrderEvent, DealEvent))]
    b.close()
    assert [getattr(e, "broker_id", "") for e in got] == ["AB12", "CD34", "YY"]
    o, d = got[0], got[1]
    assert isinstance(o, OrderEvent) and (o.broker_id, o.op, o.ok, o.code, o.custom_field, o.event_id) == ("AB12", "New", True, "2330", "LG0501", "e1")
    assert isinstance(d, DealEvent) and (d.broker_id, d.kind, d.code, d.side, d.price, d.qty) == ("CD34", "future", "TMFK6", "Sell", Decimal("46510.0"), 1)


def test_futures_report_without_the_tag_still_maps_to_our_order(fs, conn):
    """期貨的委託清單帶標記、回報本身沒有：回報照舊靠編號、序號對（不能因為沒有標記就對不到）。"""
    b, ev = conn
    b.contract("future", "TMFR1")
    r = b.place(fut_order())
    assert fs.trades["F"][-1]["order"]["custom_field"] == "LG0502"
    acct = {"account_id": FUT_ACCT["account_id"], "broker_id": "F002000", "account_type": "F"}
    fs.push("order_event", {"state": "FuturesOrder", "data": {"FuturesOrder": {
        "operation": {"op_type": "Cancel", "op_code": "00", "op_msg": ""},
        "order": {"id": r.broker_id, "seqno": r.seqno, "ordno": r.ordno, "action": "Buy", "price": 46000.0,
                  "quantity": 2, "account": acct},
        "status": {"id": r.broker_id, "exchange_ts": 1793322000.5, "order_quantity": 2, "cancel_quantity": 2},
        "contract": {"code": "TMF", "full_code": "TMFK6", "security_type": "FUT"}}}})
    assert wait_for(lambda: any(isinstance(e, OrderEvent) for e in ev))
    o = [e for e in ev if isinstance(e, OrderEvent)][0]
    assert (o.broker_id, o.kind, o.custom_field, o.op) == (r.broker_id, "future", "", "Cancel")


def test_order_stream_drop_tells_the_engine_and_recovers(fs, conn):
    b, ev = conn
    assert fs.wait_connected("order_event")
    fs.drop("order_event")
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "down" for e in ev))
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=5)
    assert b.is_connected()


def test_server_restart_with_the_same_login_comes_back_by_itself(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.subscribe(b.contract("future", "TMFR1"))
    n_sub = len(fs.bodies("/api/v1/stream/subscribe"))
    n_trade_sub = len(fs.bodies("/api/v1/auth/subscribe_trade"))
    fs.instance = "inst-2"
    fs.subscribed_accts = set()                 # 新的伺服器程序：成交回報的訂閱沒了
    b.usage()                                   # 任何一個回應帶新的 instance
    assert any(isinstance(e, SessionEvent) and e.kind == "down" for e in ev)
    # 同一個環境、同一組帳戶：看健康度重新訂回報、重訂行情，送 reconnected（引擎會先同步委託）
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert b.is_connected()
    assert len(fs.bodies("/api/v1/stream/subscribe")) > n_sub
    assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == n_trade_sub + 2


def test_server_restart_that_kept_the_trade_subscription_does_not_subscribe_again(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    n_trade_sub = len(fs.bodies("/api/v1/auth/subscribe_trade"))
    fs.instance = "inst-2"                      # 訂閱還在（例：網頁版先訂回來了）
    b.usage()
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert len(fs.bodies("/api/v1/auth/subscribe_trade")) == n_trade_sub


def test_server_restart_with_other_accounts_drops_and_only_a_new_login_takes_them(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    fs.accounts = [{**FUT_ACCT, "account_id": "7777777"}, {**STOCK_ACCT, "account_id": "8888888"}]
    fs.instance = "inst-2"
    b.usage()
    assert wait_for(lambda: b.dropped_why != "")
    assert "換了帳戶" in b.dropped_why and not b.is_connected()
    # _drop 先寫 dropped_why、停掉串流之後才送 error：等它送出來
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "error" for e in ev))
    assert not any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev)
    # 引擎自己重新連線（同一個物件 close＋connect）：不接別的帳戶（網格是原本帳戶的）
    with pytest.raises(LoginError, match="換了帳戶"):
        b.connect()
    assert not b.is_connected() and "換了帳戶" in b.dropped_why
    b2, _ = make(fs)                            # 新的物件：照新的帳戶
    try:
        info = b2.connect()
        assert info["stock"]["account_id"] == "88***88" and b2.is_connected() and b2.dropped_why == ""
    finally:
        b2.close()


def test_server_restart_into_the_other_environment_is_not_resumed(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    fs.simulation = False
    fs.instance = "inst-2"
    b.usage()
    assert wait_for(lambda: b.dropped_why != "")
    assert "環境" in b.dropped_why and not b.is_connected()
    with pytest.raises(LoginError, match="正式環境"):
        b.connect()
    assert "環境" in b.dropped_why


def test_split_order_event_formats():
    assert bh.split_order_event({"state": "StockOrder", "data": {"StockOrder": {"a": 1}}}) == ("StockOrder", {"a": 1})
    assert bh.split_order_event({"state": "FuturesDeal", "data": {"trade_id": "x"}}) == ("FuturesDeal", {"trade_id": "x"})
    assert bh.split_order_event({"type": "heartbeat"}) is None
    assert bh.split_order_event("x") is None


def test_factory_paper_and_web(tmp_path):
    made = []
    bud = Budget(tmp_path)
    f = bh.make_factory("http://127.0.0.1:1", paper=lambda: made.append(1) or "paper-broker", budget=bud,
                        bidask_mode="all")
    assert f("paper", {}) == "paper-broker" and made == [1]
    w = f("sim", {"api_key": "ignored"})
    assert isinstance(w, bh.BrokerHTTP) and w.env == "sim" and w._budget is bud and w._bidask_mode == "all"
    with pytest.raises(ValueError):
        bh.BrokerHTTP("paper")


# ── 沒送出＝暫時性退單（not_sent） ─────────────────────────────────────────

def test_not_sent_is_a_temporary_reject_for_the_engine(fs, conn, monkeypatch):
    """沒送出（503／NotConnected、連不上）→ 明確失敗、不是 timeout（不然同步永遠查不到、那一格整個時段卡在待確認），
    not_sent=True 讓引擎認成暫時性退單（退避後重送，不封鎖價位）；真的被券商拒絕的照舊不是。"""
    monkeypatch.setattr(bh, "UPSTREAM_PROBE_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    placed = b.place(stock_order())
    fs.place_status, fs.place_body = 400, {"code": 400, "message": "Order price error", "details": None}
    rej = b.place(stock_order())
    assert not rej.ok and not rej.timeout and not rej.not_sent
    fs.place_status, fs.place_body = 503, {"code": 503, "message": "NotConnected", "details": {"error_code": "NotConnected"}}
    r = b.place(stock_order())
    assert not r.ok and not r.timeout and "沒有送出" in r.msg and r.not_sent
    # 503 之後券商層先停止送單（永豐那端斷了）；假伺服器的 health 說好了 → 接回來
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    fs.cancel_plan = [(503, {"code": 503, "message": "NotConnected", "details": {"error_code": "NotConnected"}})]
    c = b.cancel(stock_order(broker_id=placed.broker_id, seqno=placed.seqno))
    assert not c.ok and not c.timeout and "沒有送出" in c.msg and c.not_sent
    assert not fs.cancel_plan                        # 刪單真的送出去、回 503（不是被關卡擋下）


def test_server_gone_is_a_temporary_reject(fs):
    b, _ = make(fs)
    b.connect()
    try:
        b.contract("stock", "2330")
        b._client.base = "http://127.0.0.1:1"
        r = b.place(stock_order())
        assert not r.ok and not r.timeout and r.not_sent
    finally:
        b._client.base = fs.base
        b.close()


def test_contract_lookup_failure_while_placing_is_not_a_rejection(fs, conn, monkeypatch):
    b, _ = conn
    n = len(fs.bodies("/api/v1/order/place_order"))

    def boom(code):
        raise BrokerError(f"查合約 {code} 失敗：HTTP 502")

    monkeypatch.setattr(b, "_base", boom)           # 合約還沒查過（_meta 沒有）、這時候伺服器出錯
    r = b.place(stock_order())
    assert not r.ok and not r.timeout and r.not_sent and r.msg.endswith(bh.RETRY_LATER)
    assert len(fs.bodies("/api/v1/order/place_order")) == n


# ── 伺服器重新啟動（網頁版換環境、換金鑰、看門狗重開） ──────────────────────

def test_restart_into_the_other_environment_blocks_orders_and_drops_the_connection(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.contract("future", "TMFR1")
    r0 = b.place(fut_order())
    n = len(fs.bodies("/api/v1/order/place_order"))
    n_cancel = len(fs.bodies("/api/v1/order/cancel_order"))
    fs.restart(simulation=False)                     # 網頁版切到正式環境：伺服器關掉、同一個埠開新的
    assert wait_for(lambda: not b._order_up)
    r = b.place(fut_order())                         # 模擬環境的網格單：一定不能送到正式環境
    assert not r.ok and not r.timeout and "沒有送出" in r.msg and r.not_sent
    assert len(fs.bodies("/api/v1/order/place_order")) == n
    assert wait_for(lambda: b.dropped_why != "")
    assert "環境" in b.dropped_why and not b._connected and not b.is_connected()
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "error" for e in ev))
    c = b.cancel(fut_order(broker_id=r0.broker_id, seqno=r0.seqno))
    assert not c.ok and "沒有送出" in c.msg and c.not_sent
    with pytest.raises(BrokerError):
        b.sync_orders()
    assert len(fs.bodies("/api/v1/order/place_order")) == n
    assert len(fs.bodies("/api/v1/order/cancel_order")) == n_cancel


def test_restart_into_a_key_without_one_of_our_accounts_drops_the_connection(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    fs.restart(accounts=[dict(FUT_ACCT)])            # 網頁版換成只有期貨帳戶的金鑰（原本有證券帳戶）
    assert wait_for(lambda: b.dropped_why != "")
    assert "沒有證券帳戶" in b.dropped_why and not b.is_connected()
    with pytest.raises(LoginError, match="沒有證券帳戶"):
        b.connect()


def test_engine_reconnect_on_the_same_object_with_the_same_accounts(fs, conn):
    b, _ = conn
    fs.accounts = []                                 # 網頁版剛好還沒登入回來：連不上，但不是換了帳戶
    with pytest.raises(LoginError, match="還沒登入"):
        b.connect()
    assert b.dropped_why == ""
    fs.accounts = [dict(FUT_ACCT), dict(STOCK_ACCT)]
    info = b.connect()                               # 同一組帳戶：照常接回來
    assert info["stock"]["account_id"] == "98***02" and b.is_connected() and b.dropped_why == ""


def test_after_a_restart_the_cache_is_unhealthy_until_a_refresh(fs, conn, monkeypatch):
    """伺服器重開後快取是空的（NoBaseline）：refresh:false 的同步不算同步到（不然引擎會以為委託都不見了），
    接回後要 refresh:true 一次（引擎的責任），之後快取就健康。"""
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    r = b.place(stock_order())
    fs.restart(renumber=False)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
    assert b.sync_orders() == [] and b.last_sync_kinds == set() and b.last_sync_unhealthy == {"stock", "future"}
    assert [s.broker_id for s in b.sync_orders(refresh=True)] == [r.broker_id]
    assert [s.broker_id for s in b.sync_orders()] == [r.broker_id] and b.last_sync_kinds == {"stock", "future"}


def test_restart_same_login_keeps_the_engine_ids_and_never_reuses_an_old_one(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    mine = fs.trades["S"][-1]
    old_raw = mine["order"]["id"]
    assert r.broker_id == old_raw                    # 沒有重開過：編號原樣
    fs.restart()                                     # 同一個環境、同一組帳戶：委託編號重編（序號不變）
    new_raw = mine["order"]["id"]
    assert new_raw != old_raw
    # 別人的委託（同一檔、同方向、App 下的）在新的伺服器剛好拿到網格那筆的舊編號
    other = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                         {"action": "Buy", "price": 2400.0, "quantity": 3}, status="Submitted")
    other["order"]["id"] = other["status"]["id"] = old_raw
    fs.trades["S"].append(other)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
    assert b.is_connected()
    by = {s.broker_id: s for s in b.sync_orders(refresh=True)}          # 接回後：引擎先 refresh:true 同步一次
    # 網格那筆：用序號找回、還是引擎手上的編號；別人那筆：舊編號加上伺服器程序代碼，引擎不會把它當成網格的單
    assert by[r.broker_id].seqno == r.seqno and by[r.broker_id].price == Decimal("2410.0")
    tagged = f"{b._inst}:{old_raw}"
    assert by[tagged].qty == 3 and by[tagged].price == Decimal("2400.0")
    # 刪單：引擎的編號 → 新伺服器的編號（絕不刪到拿到舊編號的別人那筆）
    cr = b.cancel(stock_order(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno, price=Decimal("2410")))
    assert cr.ok and fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": new_raw}
    # 回報：網格那筆的刪單回報換回引擎的編號；別人那筆的成交帶代碼
    acct = {"account_id": STOCK_ACCT["account_id"], "broker_id": "9A9i", "account_type": "S"}
    fs.push("order_event", {"state": "StockOrder", "data": {"StockOrder": {
        "operation": {"op_type": "Cancel", "op_code": "00", "op_msg": ""},
        "order": {"id": new_raw, "seqno": r.seqno, "ordno": mine["order"]["ordno"], "action": "Buy", "price": 2410.0,
                  "quantity": 1, "custom_field": "LG0501", "account": acct},
        "status": {"id": new_raw, "exchange_ts": 1793322000.5, "order_quantity": 1, "cancel_quantity": 1},
        "contract": {"code": "2330", "security_type": "STK"}}}})
    fs.push("order_event", {"state": "StockDeal", "data": {"StockDeal": {
        "trade_id": old_raw, "seqno": other["order"]["seqno"], "ordno": other["order"]["ordno"], "exchange_seq": "s9",
        "code": "2330", "action": "Buy", "price": 2400.0, "quantity": 3, "ts": 1793322001.0,
        "account_id": STOCK_ACCT["account_id"]}}})
    assert wait_for(lambda: len([e for e in ev if isinstance(e, (OrderEvent, DealEvent))]) >= 2)
    got = [e for e in ev if isinstance(e, (OrderEvent, DealEvent))]
    assert [(type(e).__name__, e.broker_id) for e in got] == [("OrderEvent", r.broker_id), ("DealEvent", tagged)]
    # 新下的單：新伺服器的編號沒撞號，原樣
    r2 = b.place(stock_order(price=Decimal("2405")))
    assert r2.ok and r2.broker_id == fs.trades["S"][-1]["order"]["id"]


def test_restart_that_keeps_the_ids_changes_nothing(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.contract("future", "TMFR1")
    r = b.place(fut_order())
    fs.restart(renumber=False)                       # 伺服器重開、編號沒換（例：模擬環境編號＝序號）
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
    assert [s.broker_id for s in b.sync_orders(refresh=True)] == [r.broker_id]
    assert b.cancel(fut_order(broker_id=r.broker_id, seqno=r.seqno)).ok
    assert fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": r.broker_id}


def test_a_new_connection_finds_the_engines_orders_after_a_server_restart(fs, conn):
    """網頁版主機跟伺服器都重開（重開啟動器）：新的物件靠 learn_orders（網頁版引擎登入時給的委託紀錄）找回自己的委託。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    b.close()
    fs.restart()                                     # 編號重編
    mine = fs.trades["S"][-1]
    other = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                         {"action": "Buy", "price": 2400.0, "quantity": 3}, status="Submitted")
    other["order"]["id"] = other["status"]["id"] = r.broker_id      # 別人那筆拿到舊編號
    fs.trades["S"].append(other)
    b2, _ = make(fs)
    o = stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno)
    assert b2.learn_orders([o, stock_order(broker_id="")]) == 1
    b2.connect()
    try:
        by = {s.broker_id: s for s in b2.sync_orders(refresh=True)}
        assert by[r.broker_id].price == Decimal("2410.0") and by[r.broker_id].seqno == r.seqno
        assert by[f"{b2._inst}:{r.broker_id}"].qty == 3
        assert b2.cancel(o).ok
        assert fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": mine["order"]["id"]}
    finally:
        b2.close()


def test_futures_ids_after_a_restart_use_the_tag(fs, conn, monkeypatch):
    """期貨委託清單也帶標記：重開後（編號重編）別的程式的期貨單序號跟網格那筆撞號、而且排在前面時，標記不同就不會被
    當成網格的單（不比標記的話，引擎的編號會被它占走，刪單也會刪到它）。"""
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    b.contract("future", "TMFR1")
    r = b.place(fut_order())
    fs.restart()
    mine = fs.trades["F"][-1]
    other = fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX"},
                         {"action": "Buy", "price": 46000.0, "quantity": 2, "custom_field": "A00001"}, status="Submitted")
    other["order"]["seqno"] = r.seqno                # 序號撞號（模擬環境每個盤別重編）
    fs.trades["F"].insert(0, other)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
    by = {s.broker_id: s for s in b.sync_orders(["future"], refresh=True)}
    assert by[r.broker_id].custom_field == "LG0502"
    assert by[other["order"]["id"]].custom_field == "A00001"          # 別人那筆：它自己的編號
    assert b.cancel(fut_order(broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno)).ok
    assert fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": mine["order"]["id"]}


def test_stock_and_futures_ids_are_kept_apart(fs, conn):
    """模擬環境證券、期貨帳戶的委託編號會撞號（各自編號）：編號對照分種類記，兩邊都照原樣（引擎也是分種類對單），
    刪期貨單用的是期貨那筆的對照。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order())
    fut = fs.new_trade({"code": "TMFK6", "security_type": "FUT", "exchange": "TAIFEX"},
                       {"action": "Buy", "price": 46000.0, "quantity": 2}, status="Submitted")
    fut["order"]["id"] = fut["status"]["id"] = r.broker_id
    fs.trades["F"] = [fut]
    assert sorted((s.kind, s.broker_id) for s in b.sync_orders()) == [("future", r.broker_id), ("stock", r.broker_id)]
    assert b._raw_for("future", r.broker_id) == r.broker_id and b._raw_for("stock", r.broker_id) == r.broker_id


def test_cancel_after_a_404_finds_the_order_again_by_seqno(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order())
    t = fs.trades["S"][-1]
    t["order"]["id"] = t["status"]["id"] = "FRESH1"   # 伺服器那邊這筆換了編號（用舊的編號刪單會 404）
    cr = b.cancel(stock_order(broker_id=r.broker_id, seqno=r.seqno))
    assert cr.ok and cr.broker_id == r.broker_id
    assert [x["trade_id"] for x in fs.bodies("/api/v1/order/cancel_order")] == [r.broker_id, "FRESH1"]


def test_cancel_by_seqno_needs_a_unique_match_with_our_tag(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    a = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                     {"action": "Buy", "price": 2400.0, "quantity": 1, "custom_field": "XD0001"}, status="Submitted")
    fs.trades["S"] = [a]
    seq = a["order"]["seqno"]
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    # 序號對得到，但委託標記是別支程式的（XD0001，不是 LG0501）：不刪
    r = b.cancel(stock_order(broker_id="", seqno=seq))
    assert not r.ok and len(fs.bodies("/api/v1/order/cancel_order")) == n


def test_while_stale_nothing_is_queried_and_reports_are_not_taken(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    b, ev = conn
    fs.restart()
    fs.accounts = []                                 # 網頁版還在登入：確認不了
    assert wait_for(lambda: b._stale)
    with pytest.raises(BrokerError, match="重新啟動"):
        b.sync_orders()
    with pytest.raises(BrokerError, match="重新啟動"):
        b.positions("stock")
    with pytest.raises(BrokerError):
        b.contract("stock", "2330")
    q = b.account_quotas()
    assert q["stock"]["ok"] is False and "重新啟動" in q["stock"]["error"]
    assert fs.wait_connected("order_event")
    fs.push("order_event", {"state": "StockDeal", "data": {"StockDeal": {
        "trade_id": "ZZ9", "code": "2330", "action": "Buy", "price": 1.0, "quantity": 1, "ts": 1.0,
        "account_id": STOCK_ACCT["account_id"]}}})
    time.sleep(0.3)
    assert not [e for e in ev if isinstance(e, DealEvent)]           # 新伺服器的編號、帳戶還沒確認：不收
    fs.accounts = [dict(FUT_ACCT), dict(STOCK_ACCT)]
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
    assert b.sync_orders() is not None


def test_stream_down_checks_the_server_before_sending(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    fs.drop("order_event")                           # 只是串流斷一下（同一個伺服器程序）
    assert wait_for(lambda: not b._order_up)
    n_info = len(fs.bodies("/api/v1/info"))
    r = b.place(stock_order())
    assert r.ok                                      # 先問過伺服器（同一個程序、同一個環境）才送
    assert len(fs.bodies("/api/v1/info")) > n_info


def test_connect_while_the_server_restarts_is_refused(fs):
    def mk(*a, **kw):
        fs.instance = "inst-9"                       # 串流接上的時候已經是重開後的伺服器
        return bh.SseStream(*a, **kw)

    b = bh.BrokerHTTP("sim", base=fs.base, clock=lambda: NOW, stream_factory=mk)
    try:
        with pytest.raises(LoginError, match="剛好重新啟動"):
            b.connect()
        assert not b.is_connected()
    finally:
        b.close()


def test_subscribe_without_contract_info_is_retried(fs, monkeypatch):
    monkeypatch.setattr(bh, "RESUB_EVERY_S", 0.2)
    b, _ = make(fs)
    b.connect()
    try:
        c = b.contract("stock", "2330")
        b._meta.pop("2330", None)
        saved = fs.contracts.pop("2330")
        b.subscribe(c)                               # 查不到合約：不丟例外、記著
        assert "2330" in b._subscribed and "2330" in b._subscribed_ba and not fs.bodies("/api/v1/stream/subscribe")
        fs.contracts["2330"] = saved
        assert wait_for(lambda: len(fs.bodies("/api/v1/stream/subscribe")) >= 2)   # 重送時重查合約、補訂（兩種）
    finally:
        b.close()


# ── 模擬環境同號的單、learn 之前的回報、刪單 404、永豐那端斷線、重開後的錯誤回應 ──────

TUE = dt.date(2026, 11, 17)
WED = dt.date(2026, 11, 18)
NOT_CONNECTED_503 = {"code": 503, "message": "NotConnected", "details": {"error_code": "NotConnected"}}


def at(d: dt.date, h: int, m: int = 0) -> dt.datetime:
    return dt.datetime.combine(d, dt.time(h, m))


def ep(t: dt.datetime) -> float:
    from glite.broker_sj import TPE
    return t.replace(tzinfo=TPE).timestamp()


class Clock:
    def __init__(self, t: dt.datetime) -> None:
        self.t = t

    def __call__(self) -> dt.datetime:
        return self.t


def day_and_night_same_id(fs: FakeSidecar, clock: Clock):
    """模擬環境：日盤 A（買）跟夜盤 B（賣）同一個編號／序號（模擬環境的編號＝序號、每個盤別重編），同一個券商物件下的。"""
    b = bh.BrokerHTTP("sim", base=fs.base, clock=clock)
    ev: list = []
    b.set_sink(ev.append)
    b.connect()
    b.learn_orders([])
    b.contract("future", "TMFR1")
    clock.t = at(TUE, 9, 0)
    fs.ts_fn = lambda: ep(at(TUE, 9, 0))
    ra = b.place(fut_order(cid="261117D-00001", side="Buy", qty=1))
    x = ra.broker_id
    fs._next_id = int(x, 16) - 1                     # 夜盤第一筆拿到同一個編號
    clock.t = at(TUE, 15, 30)
    fs.ts_fn = lambda: ep(at(TUE, 15, 30))
    rb = b.place(fut_order(cid="261117N-00001", side="Sell", price=Decimal("47000"), qty=1))
    assert ra.ok and rb.ok and rb.broker_id == x == fs.trades["F"][1]["order"]["id"]       # 沒重開：原樣
    return b, x, rb, ev


def night_order(x: str, rb) -> LiveOrder:
    return fut_order(cid="261117N-00001", side="Sell", price=Decimal("47000"), qty=1, broker_id=x, seqno=rb.seqno,
                     ordno=rb.ordno, created="2026-11-17T15:30:00")


def test_sim_same_number_day_and_night_survive_a_web_host_restart_after_midnight(fs):
    """網頁版主機重開（新的物件）、伺服器沒重開，過了午夜：今天的委託紀錄只剩昨晚夜盤 B；伺服器清單先列日盤 A（同號、買）。
    同一個序號＝原樣（交給引擎照時間、買賣別分）：夜盤 B 不能被改成「代碼:編號」（引擎手上是原本的編號，會對不到）。"""
    clock = Clock(at(TUE, 8, 50))
    b1, x, rb, _ = day_and_night_same_id(fs, clock)
    b1.close()
    clock.t = at(WED, 1, 0)
    b2, _ = make(fs)
    b2._now = clock
    assert b2.learn_orders([night_order(x, rb)]) == 1
    b2.connect()
    try:
        assert sorted((s.side, s.broker_id) for s in b2.sync_orders()) == [("Buy", x), ("Sell", x)]
        assert b2.cancel(night_order(x, rb)).ok and fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": x}
    finally:
        b2.close()


def test_sim_night_order_keeps_its_number_when_its_report_beats_the_sync_after_a_reconnect(fs):
    """同一個物件重新連線（引擎斷線重連；對照從頭建）之後，夜盤 B 的刪單回報比同步先到：還是原本的編號。"""
    clock = Clock(at(TUE, 8, 50))
    b, x, rb, ev = day_and_night_same_id(fs, clock)
    clock.t = at(TUE, 20, 0)
    b.close()
    b.connect()
    try:
        acct = {"account_id": FUT_ACCT["account_id"], "broker_id": "F002000", "account_type": "F"}
        fs.push("order_event", {"state": "FuturesOrder", "data": {"FuturesOrder": {
            "operation": {"op_type": "Cancel", "op_code": "00", "op_msg": ""},
            "order": {"id": x, "seqno": rb.seqno, "ordno": rb.ordno, "action": "Sell", "price": 47000.0,
                      "quantity": 1, "account": acct},
            "status": {"id": x, "exchange_ts": ep(at(TUE, 20, 0)), "order_quantity": 1, "cancel_quantity": 1},
            "contract": {"code": "TMF", "full_code": "TMFK6", "security_type": "FUT"}}}})
        assert wait_for(lambda: any(isinstance(e, OrderEvent) for e in ev))
        assert [e.broker_id for e in ev if isinstance(e, OrderEvent)] == [x]
        assert sorted((s.side, s.broker_id) for s in b.sync_orders()) == [("Buy", x), ("Sell", x)]
    finally:
        b.close()


def test_sim_server_restart_listing_only_tonight_keeps_the_night_number(fs, monkeypatch):
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    clock = Clock(at(TUE, 8, 50))
    b, x, _rb, ev = day_and_night_same_id(fs, clock)
    clock.t = at(TUE, 20, 0)
    try:
        fs.trades["F"] = [fs.trades["F"][1]]          # 重開後的伺服器只列今晚的
        fs.restart(renumber=False)                    # 模擬環境：編號＝序號，重開不變
        assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev), timeout=8)
        assert [(s.side, s.broker_id) for s in b.sync_orders(refresh=True)] == [("Sell", x)]
    finally:
        b.close()


def test_sim_new_day_order_with_yesterdays_number_is_passed_through(fs):
    """每天重新登入（同一個物件、伺服器沒重開）：新的一天第一筆跟昨天同號、方向不同 → 照樣原樣。"""
    clock = Clock(at(TUE, 8, 50))
    b, x, _rb, _ = day_and_night_same_id(fs, clock)
    try:
        clock.t = at(WED, 8, 40)
        b.close()
        b.connect()
        fs._next_id = int(x, 16) - 1
        fs.ts_fn = lambda: ep(at(WED, 8, 45))
        rc = b.place(fut_order(cid="261118F-00001", side="Sell", price=Decimal("47100"), qty=1))
        assert rc.ok and rc.broker_id == x == fs.trades["F"][-1]["order"]["id"]
    finally:
        b.close()


def placed_then_restarted(fs: FakeSidecar, clock: Clock):
    """網格那筆（2330 買 2410）下單後，啟動器重開（伺服器＋主機都重開：編號重編）。回 (引擎手上的那筆, 新的編號)。"""
    fs.ts_fn = lambda: ep(at(TUE, 9, 0))
    b1 = bh.BrokerHTTP("sim", base=fs.base, clock=clock)
    b1.set_sink(lambda e: None)
    b1.connect()
    b1.learn_orders([])
    b1.contract("stock", "2330")
    r = b1.place(stock_order(price=Decimal("2410")))
    b1.close()
    fs.restart()
    new_raw = fs.trades["S"][-1]["order"]["id"]
    assert r.ok and new_raw != r.broker_id
    o = stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno,
                    created="2026-11-17T09:00:00")
    return o, new_raw


def stock_deal(trade_id: str, seqno: str, ordno: str, price: float, qty: int, t: dt.datetime) -> dict:
    return {"state": "StockDeal", "data": {"StockDeal": {
        "trade_id": trade_id, "seqno": seqno, "ordno": ordno, "exchange_seq": f"d{seqno}", "code": "2330",
        "action": "Buy", "price": price, "quantity": qty, "ts": ep(t), "account_id": STOCK_ACCT["account_id"]}}}


def test_reports_before_the_first_learn_orders_wait_for_it(fs):
    """新的物件：connect() 一接上串流就收得到回報，網頁版引擎要等登入結果處理完才 learn_orders。中間到的回報先排隊，
    learn 完照引擎的編號送出；之後同步也是引擎的編號（不會被先到的回報釘成新伺服器的編號）。"""
    clock = Clock(at(TUE, 9, 0))
    o, new_raw = placed_then_restarted(fs, clock)
    clock.t = at(TUE, 9, 5)
    b2, ev = make(fs)
    b2._now = clock
    b2.connect()
    try:
        fs.push("order_event", stock_deal(new_raw, o.seqno, o.ordno, 2410.0, 1, at(TUE, 9, 5)))
        time.sleep(0.4)
        assert not [e for e in ev if isinstance(e, DealEvent)]          # 還沒 learn：排隊
        assert b2.learn_orders([o]) == 1
        assert [e.broker_id for e in ev if isinstance(e, DealEvent)] == [o.broker_id]
        by = {s.broker_id: s for s in b2.sync_orders(refresh=True)}
        assert by[o.broker_id].seqno == o.seqno and new_raw not in by
    finally:
        b2.close()


def test_report_for_the_order_that_got_our_old_number_before_learn_does_not_take_it(fs):
    """learn 之前先到的是「拿到網格那筆舊編號」的別人那筆（App 下的）的回報：它不能把引擎的編號占走（learn 照樣記、
    同步時網格那筆還是引擎的編號、別人那筆加代碼），刪網格那筆送的是新的編號。"""
    clock = Clock(at(TUE, 9, 0))
    o, new_raw = placed_then_restarted(fs, clock)
    fs.ts_fn = lambda: ep(at(TUE, 9, 10))
    other = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                         {"action": "Buy", "price": 2400.0, "quantity": 3}, status="Submitted")
    other["order"]["id"] = other["status"]["id"] = o.broker_id
    fs.trades["S"].append(other)
    clock.t = at(TUE, 9, 12)
    b2, ev = make(fs)
    b2._now = clock
    b2.connect()
    try:
        fs.push("order_event", stock_deal(o.broker_id, other["order"]["seqno"], other["order"]["ordno"], 2400.0, 3,
                                          at(TUE, 9, 11)))
        time.sleep(0.4)
        assert b2.learn_orders([o]) == 1
        tagged = f"{b2._inst}:{o.broker_id}"
        assert [e.broker_id for e in ev if isinstance(e, DealEvent)] == [tagged]
        by = {s.broker_id: s for s in b2.sync_orders(refresh=True)}
        assert by[o.broker_id].price == Decimal("2410.0") and by[o.broker_id].seqno == o.seqno
        assert by[tagged].qty == 3
        assert b2.cancel(o).ok and fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": new_raw}
    finally:
        b2.close()


def test_reports_are_not_held_forever_and_unsure_numbers_are_not_pinned(fs, monkeypatch):
    """learn_orders 一直沒來：最多等 LEARN_WAIT_S 秒就照常處理。回報（沒有委託時間）做出的「原樣」決定不記進對照：
    之後才 learn 進來的引擎編號照樣找得回來（同步、刪單都對）。"""
    monkeypatch.setattr(bh, "LEARN_WAIT_S", 0.2)
    clock = Clock(at(TUE, 9, 0))
    o, new_raw = placed_then_restarted(fs, clock)
    clock.t = at(TUE, 9, 5)
    b2, ev = make(fs)
    b2._now = clock
    b2.connect()
    try:
        fs.push("order_event", stock_deal(new_raw, o.seqno, o.ordno, 2410.0, 1, at(TUE, 9, 5)))
        assert wait_for(lambda: any(isinstance(e, DealEvent) for e in ev))
        assert [e.broker_id for e in ev if isinstance(e, DealEvent)] == [new_raw]     # 還不知道是誰的：原樣
        assert b2.learn_orders([o]) == 1
        by = {s.broker_id: s for s in b2.sync_orders(refresh=True)}
        assert by[o.broker_id].seqno == o.seqno and new_raw not in by
        assert b2.cancel(o).ok and fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": new_raw}
    finally:
        b2.close()


def test_cancel_checks_the_mapped_number_before_using_it(fs, conn):
    """對照萬一把引擎的編號對到別人的單（序號不同）：刪單不用它，改用序號找到自己那筆。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    other = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                         {"action": "Buy", "price": 2400.0, "quantity": 3}, status="Submitted")
    fs.trades["S"].append(other)
    b.sync_orders()
    with b._id_lock:
        b._raw_of[("stock", r.broker_id)] = other["order"]["id"]       # 記錯的對照
    assert b.cancel(stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno)).ok
    assert fs.bodies("/api/v1/order/cancel_order")[-1] == {"trade_id": r.broker_id}


def test_cancel_404_from_a_restarted_server_is_not_sent_again(fs, conn):
    """刪單第一次 404、回應帶新的伺服器程序代碼（伺服器剛重開、串流還沒發現 → stale）：不送第二次（更不能拿舊編號送到
    新的伺服器：舊編號可能已經是別人的單），回「沒有送出…請稍後再試」（引擎隔一段時間再刪）。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    mine = fs.trades["S"][-1]
    fs.instance = "inst-2"
    mine["order"]["id"] = mine["status"]["id"] = "NEW001"
    other = fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                         {"action": "Buy", "price": 2400.0, "quantity": 3}, status="Submitted")
    other["order"]["id"] = other["status"]["id"] = r.broker_id      # App 的另一筆拿到網格那筆的舊編號
    fs.trades["S"].append(other)
    fs.cancel_plan = [(404, {"code": 404, "message": f"Trade not found: {r.broker_id}"})]
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    res = b.cancel(stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno))
    assert b._stale and [x["trade_id"] for x in fs.bodies("/api/v1/order/cancel_order")[n:]] == [r.broker_id]
    assert not res.ok and not res.timeout and res.not_sent and "重新啟動" in res.msg and res.msg.endswith(bh.RETRY_LATER)


def test_cancel_404_with_a_failed_refresh_never_falls_back_to_the_old_number(fs, conn):
    """刪單 404、更新委託又失敗：不拿上一次清單（或對照）裡的舊編號再送一次，回「沒有送出…請稍後再試」。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    b.sync_orders()                                   # 上一次的清單裡有這筆（舊的編號）
    fs.cancel_plan = [(404, {"code": 404, "message": f"Trade not found: {r.broker_id}"})]
    fs.trades_status["S"] = 500
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    res = b.cancel(stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno))
    assert len(fs.bodies("/api/v1/order/cancel_order")) == n + 1
    assert not res.ok and not res.timeout and res.not_sent and "更新委託也失敗" in res.msg
    assert res.msg.endswith(bh.RETRY_LATER)


def test_cancel_404_resends_only_what_the_fresh_list_finds_by_seqno(fs, conn):
    """刪單 404、更新委託成功但剛更新的清單用序號找不到這筆：不送（不退回對照裡的舊編號）。"""
    b, _ = conn
    b.contract("stock", "2330")
    r = b.place(stock_order(price=Decimal("2410")))
    fs.trades["S"] = []                               # 伺服器的清單已經沒有這筆
    fs.cancel_plan = [(404, {"code": 404, "message": f"Trade not found: {r.broker_id}"})]
    n = len(fs.bodies("/api/v1/order/cancel_order"))
    res = b.cancel(stock_order(price=Decimal("2410"), broker_id=r.broker_id, seqno=r.seqno, ordno=r.ordno))
    assert len(fs.bodies("/api/v1/order/cancel_order")) == n + 1
    assert not res.ok and "找不到這筆委託" in res.msg


@pytest.mark.parametrize("status,body,timeout", [
    (400, {"code": 400, "message": "Account not found", "details": None}, False),
    (400, {"code": 400, "message": "OrderOutcomeUnknown: gateway switched", "details": None}, True),
    (409, {"code": 409, "message": "written but not acknowledged", "details": {"error_code": "OrderOutcomeUnknown"}}, True),
    (502, {"code": 502, "message": "bad gateway", "details": None}, True),
])
def test_place_error_from_a_restarted_server(fs, conn, status, body, timeout):
    """下單的錯誤回應帶新的伺服器程序代碼（伺服器剛重開、串流還沒發現）：4xx 不是券商拒絕（當成拒絕的話引擎會封鎖價位、
    存檔，換回原本的帳戶也一樣），是沒有送出＋請稍後再試；409、5xx、OrderOutcomeUnknown 照舊結果不明。"""
    b, _ = conn
    b.contract("stock", "2330")
    fs.instance = "inst-2"
    fs.place_status, fs.place_body = status, body
    r = b.place(stock_order())
    assert b._stale and not r.ok and r.timeout is timeout
    if not timeout:
        assert "沒有送出" in r.msg and r.not_sent and r.msg.endswith(bh.RETRY_LATER)


def test_place_success_from_a_restarted_server_keeps_the_seqno(fs, conn):
    b, _ = conn
    b.contract("stock", "2330")
    fs.instance = "inst-2"
    r = b.place(stock_order())
    t = fs.trades["S"][-1]
    assert not r.ok and r.timeout and r.broker_id == ""            # 新程序的編號不給
    assert (r.seqno, r.ordno) == (t["order"]["seqno"], t["order"]["ordno"])


def outage(fs: FakeSidecar) -> None:
    """網頁版伺服器跟永豐的連線斷了：伺服器還開著（回報串流照常），下單回 503 NotConnected、health 說還在恢復。"""
    fs.recovering = True
    fs.place_status, fs.place_body = 503, NOT_CONNECTED_503


def recover(fs: FakeSidecar) -> None:
    fs.recovering = False
    fs.place_status, fs.place_body = 200, None


def test_upstream_outage_pauses_sending_until_the_server_says_it_recovered(fs, conn, monkeypatch):
    """下單回 503 NotConnected（永豐那端斷了）：這一筆是暫時性退單，券商層說「沒連上」、送 down（引擎停止送單、不耗每格的
    自動重送次數），之後的下單不送出去；伺服器說恢復了（/api/v1/health）才送 reconnected。不是 drop（不中斷網格）。"""
    monkeypatch.setattr(bh, "UPSTREAM_PROBE_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    outage(fs)
    r = b.place(stock_order())
    assert not r.ok and not r.timeout and r.not_sent
    assert not b.is_connected() and b.dropped_why == ""
    assert any(isinstance(e, SessionEvent) and e.kind == "down" for e in ev)
    n = len(fs.bodies("/api/v1/order/place_order"))
    r2 = b.place(stock_order())
    assert not r2.ok and r2.not_sent and "沒有送出" in r2.msg and len(fs.bodies("/api/v1/order/place_order")) == n
    time.sleep(0.3)                                   # 背景問了幾次：還在恢復
    assert len(fs.bodies("/api/v1/health")) >= 2
    assert not b.is_connected() and not any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev)
    recover(fs)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert b.is_connected() and b.place(stock_order()).ok


def test_engine_reconnect_waits_for_the_upstream_to_recover(fs, conn, monkeypatch):
    """永豐那端斷著的時候，引擎自己的重新連線（同一個物件 close＋connect）接不上（不然接回去又送、自動重送次數一下就用完）；
    恢復了就照常接。"""
    b, _ = conn
    monkeypatch.setattr(b, "_start_upstream_probe", lambda: None)     # 只看 connect() 自己的確認
    b.contract("stock", "2330")
    outage(fs)
    b.place(stock_order())
    with pytest.raises(LoginError, match="還沒恢復"):
        b.connect()
    assert not b.is_connected() and b.dropped_why == ""
    recover(fs)
    b.connect()
    b.contract("stock", "2330")
    assert b.is_connected() and b.place(stock_order()).ok


def test_order_stream_coming_back_does_not_resume_while_the_upstream_is_down(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "UPSTREAM_PROBE_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    outage(fs)
    b.place(stock_order())
    fs.drop("order_event")                            # 回報串流斷一下又接回來（永豐那端還斷著）
    assert wait_for(lambda: not b._order_up)
    assert wait_for(lambda: b._order_up, timeout=5)
    time.sleep(0.2)
    assert not b.is_connected() and not any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev)
    recover(fs)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert b.is_connected()


def test_server_restart_during_an_upstream_outage_waits_for_the_upstream(fs, conn, monkeypatch):
    """永豐那端斷著的時候網頁版伺服器又重開（同一個環境、同一組帳戶）：確認完環境與帳戶也還不送 reconnected，
    等伺服器說永豐那端恢復了才送。"""
    monkeypatch.setattr(bh, "REVAL_EVERY_S", 0.05)
    monkeypatch.setattr(bh, "UPSTREAM_PROBE_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    outage(fs)
    b.place(stock_order())
    fs.restart()
    assert wait_for(lambda: not b._stale and b._inst == bh._id_tag(fs.instance), timeout=8)   # 環境、帳戶確認完了
    time.sleep(0.2)
    assert not b.is_connected() and not any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev)
    recover(fs)
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert b.is_connected()


def test_session_not_established_from_a_query_pauses_sending_but_other_503s_do_not(fs, conn, monkeypatch):
    monkeypatch.setattr(bh, "UPSTREAM_PROBE_S", 0.05)
    b, ev = conn
    b.contract("stock", "2330")
    fs.fail["/api/v1/data/snapshots"] = (503, "busy", "")             # 查詢的一般 503：不算永豐那端斷線
    with pytest.raises(BrokerError):
        b.quotes([b.contract("stock", "2330")])
    assert b.is_connected()
    fs.recovering = True
    fs.fail["/api/v1/order/trades"] = (500, "SessionNotEstablished: trading session is recovering",
                                       "SessionNotEstablished")
    with pytest.raises(BrokerError):
        b.sync_orders()
    assert not b.is_connected() and any(isinstance(e, SessionEvent) and e.kind == "down" for e in ev)
    fs.recovering = False
    fs.fail.clear()
    assert wait_for(lambda: any(isinstance(e, SessionEvent) and e.kind == "reconnected" for e in ev))
    assert b.is_connected()
