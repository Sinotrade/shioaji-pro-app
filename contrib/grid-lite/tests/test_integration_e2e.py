"""端到端：真的引擎＋真的 broker_http＋假伺服器（tests/fake_sidecar.py，只綁 127.0.0.1 的隨機埠）＋假交易所（tests/integration_rig.py）。
連線（模擬自動連、正式要 confirm_prod、環境不對不接）、期貨做空網格與股票做多網格（補部位、成交、相鄰格反向單、刪單）、
結果不明照 refresh:true 對回不重送、別人的委託成交暫停、帳務計數只在該查的時候增加（refresh:false 不算、部位只在準備與事件時讀）、
五檔兩種串流（單一事件、總串流）、整台帳務數字讀不到、伺服器重開接回先同步。不連網、不碰正式埠、不送任何真的委託。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import fut_spec
from fake_sidecar import ALL
from glite import broker_http
from integration_rig import E2E, long_stock, set_snapshots, short_fut


@pytest.fixture
def e(tmp_path):
    rig = E2E(tmp_path)
    yield rig
    rig.close()


def started(e, spec, *, book=None):
    """存檔、開始、補部位那一筆成交 → 網格建立好了。回網格編號。"""
    code = spec["code"] if spec["kind"] == "stock" else "TXFL6"
    gid = e.save(spec)
    e.start(gid)
    e.step(1)
    if book is not None:
        e.book(code, *book)
    init = [t for t in e.ex.live(code) if t["order"]["quantity"] == e.st(gid).initial["locked"]]
    assert init, e.ex.placed(code)
    e.ex.fill(init[0])
    assert e.deliver()
    assert e.st(gid).established
    return gid


def prices(e, code, side, octype=None):
    return sorted(float(t["order"]["price"]) for t in e.ex.live(code, side=side, octype=octype))


# ── 連線 ──────────────────────────────────────────────────────────────────

def test_sim_connects_by_itself_without_any_account_query(e):
    s = e.snap()
    assert s["connected"] is False and s["env"] is None
    e.login()
    s = e.snap()
    assert s["connected"] is True and s["env"] == "sim" and "模擬" in s["conn_text"]
    assert "*" in s["accounts"]["future"] and "9100098" not in str(s["accounts"])
    paths = [p for _m, p, _b in e.fs.calls]
    assert paths[:2] == ["/api/v1/info", "/api/v1/auth/accounts"]
    assert "/api/v1/order/trade_cache_health" in paths                    # 先看健康度（NotSubscribed 才訂成交回報）
    assert len(e.fs.bodies("/api/v1/auth/subscribe_trade")) == 2
    assert e.fs.wait_connected("order_event") and e.fs.wait_connected("bidask_fop")
    assert e.acct_requests() == 0 and e.eng._budget.mine_today() == 0     # 還沒有網格：一次帳務查詢都不用
    assert e.broker.bidask_stream == "single"


def test_prod_waits_for_confirm_then_connects(tmp_path):
    e = E2E(tmp_path)
    try:
        e.fs.simulation = False
        e.login("prod")
        s = e.snap()
        assert s["connected"] is False and s["need_prod_confirm"] is True and "確認連正式環境" in s["conn_text"]
        e.step(4)
        assert e.n_calls("/api/v1/info") == 0                             # 還沒確認：券商層連問都沒問
        assert e.call("confirm_prod")["ok"] is True
        e.step()
        s = e.snap()
        assert s["connected"] is True and s["env"] == "prod" and s["need_prod_confirm"] is False
        assert e.broker.env == "prod"
    finally:
        e.close()


def test_wrong_env_on_the_server_is_not_connected(tmp_path):
    e = E2E(tmp_path)
    try:
        e.fs.simulation = False                                           # 網頁版說模擬、伺服器其實是正式環境
        e.login("sim")
        s = e.snap()
        assert s["connected"] is False and "正式環境" in s["conn_text"]
        assert not e.fs.bodies("/api/v1/order/place_order")
    finally:
        e.close()


# ── 期貨做空＋股票做多 ──────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", ["short", "long"])
def test_futures_grid_end_to_end(e, direction):
    short = direction == "short"
    opn, cls = ("Sell", "Buy") if short else ("Buy", "Sell")              # 開倉、平倉的買賣別（做空是鏡像）
    d = -1 if short else 1
    e.login()
    gid = e.save(fut_spec(direction, per_side=2))
    r = e.call("start_grid", id=gid)
    nc = r["need_confirm"]                                                # 一開始就要補 5 口（≥ 最多部位的一半）：要確認
    assert nc["lines"][0].startswith(f"開始後會先{'賣出' if short else '買進'} 5 口")
    assert e.call("start_grid", id=gid, confirm=nc["token"])["ok"] is True
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == 1       # 開始網格讀一次期貨部位
    e.step(1)
    first = e.ex.placed("TXFL6")
    assert len(first) == 1
    fo = first[0]
    assert (fo["action"], fo["octype"], fo["price_type"], fo["order_type"], fo["quantity"]) == (opn, "New", "LMT", "ROD", 5)
    assert fo["price"] == (22999.0 if short else 23001.0)                 # 做空用委買1、做多用委賣1（快照）
    assert fo["custom_field"] == "LG0001"                                 # 期貨也帶標記
    assert e.grid(gid)["status_text"].startswith("執行中：補部位中")
    e.step(4)
    assert len(e.ex.placed("TXFL6")) == 1                                 # 補部位的單還掛著：不送格子單、不重送
    e.ex.fill(e.ex.live("TXFL6")[0])
    assert e.deliver()
    assert e.q(gid) == 5 and e.st(gid).established
    below, above = [22600.0, 22800.0], [23200.0, 23400.0]
    if short:
        assert prices(e, "TXFL6", "Buy", "Cover") == below and prices(e, "TXFL6", "Sell", "New") == above
    else:
        assert prices(e, "TXFL6", "Buy", "New") == below and prices(e, "TXFL6", "Sell", "Cover") == above
    assert all(o["custom_field"] == "LG0001" for o in e.ex.placed("TXFL6"))
    # 價格走到下一格（做空漲到 23200、做多跌到 22800）：那一格的開倉單成交 → 相鄰格（23000）出現平倉單
    px = 23200 if short else 22800
    e.tick("TXFL6", px)
    e.ex.fill(e.ex.live("TXFL6", side=opn, price=px)[0])
    assert e.deliver()
    assert e.q(gid) == 6
    assert 23000.0 in prices(e, "TXFL6", cls, "Cover")
    assert max(prices(e, "TXFL6", "Buy")) < min(prices(e, "TXFL6", "Sell"))   # 買單都在賣單下面（不會自成交）
    g = e.grid(gid)
    assert g["q"] == 6 and g["label"] == f"大台 12月 {'做空' if short else '做多'}"
    assert (g["next_buy"] if short else g["next_sell"]) == "23000"
    assert [f["role"] for f in g["fills"]] == ["initial", "grid"]
    # 停止：只刪這個網格的單，部位留著
    before = len(e.ex.live("TXFL6"))
    assert e.call("stop_grid", id=gid)["ok"] is True
    e.step(1)
    assert len(e.fs.bodies("/api/v1/order/cancel_order")) == before
    assert e.ex.ack_cancels() == before
    assert e.wait_until(lambda: not e.eng._grid_orders(gid, live_only=True))
    assert e.ex.live("TXFL6") == [] and e.q(gid) == 6 and e.ex.net[("F", "TXFL6")] == 6 * d
    assert e.grid(gid)["status"] == "stopped" and e.st(gid).paused is None   # 交易所的刪單回報不算手動刪單


def test_stock_long_grid_end_to_end(e):
    e.login()
    gid = e.save(long_stock())
    e.start(gid)
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == 1
    assert e.fs.bodies("/api/v1/portfolio/position_unit")[0]["account_type"] == "S"
    e.step(1)
    so = e.ex.placed("2330")[0]
    assert (so["action"], so["order_cond"], so["order_lot"], so["price_type"], so["quantity"]) == ("Buy", "Cash", "Common", "LMT", 5)
    assert so["price"] == 1005.0 and so["custom_field"] == "LG0001"       # 委賣1（快照）
    e.ex.fill(e.ex.live("2330")[0])
    assert e.deliver()
    assert e.q(gid) == 5 and e.st(gid).established
    assert prices(e, "2330", "Buy") == [980.0, 990.0] and prices(e, "2330", "Sell") == [1010.0, 1020.0]
    e.tick("2330", 990)
    e.ex.fill(e.ex.live("2330", side="Buy", price=990)[0])
    assert e.deliver()
    assert e.q(gid) == 6 and 1000.0 in prices(e, "2330", "Sell")          # 相鄰格的賣單
    assert all(o["order_cond"] == "Cash" and o["custom_field"] == "LG0001" for o in e.ex.placed("2330"))
    # 交易所刪掉一筆格子單（不是本模組要求的）＝手動刪單：暫停
    t = e.ex.live("2330", side="Sell", price=1020)[0]
    e.ex.cancel(t)
    assert e.deliver()
    st = e.st(gid)
    assert st.paused and st.paused["kind"] == "manual"
    a = next(a for a in e.snap()["alerts"] if a["grid"] == gid)
    assert [b["id"] for b in a["actions"]] == ["resume", "stop"]


def test_two_grids_futures_short_and_stock_long_side_by_side(e):
    e.login()
    g1 = started(e, short_fut())
    g2 = started(e, long_stock())
    assert {o["custom_field"] for o in e.ex.placed("TXFL6")} == {"LG0001"}
    assert {o["custom_field"] for o in e.ex.placed("2330")} == {"LG0002"}
    assert e.call("stop_grid", id=g1)["ok"]
    e.step(1)
    e.ex.ack_cancels()
    assert e.wait_until(lambda: not e.eng._grid_orders(g1, live_only=True))
    assert e.ex.live("2330") and e.grid(g2)["status"] == "running"        # 停一個不影響另一個
    assert [g["label"] for g in e.snap()["grids"]] == ["大台 12月 做空", "2330 台積電 做多"]


# ── 結果不明 ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", ["short", "long"])
def test_unknown_order_is_matched_by_refresh_and_never_resent(e, direction):
    e.login()
    gid = e.save(fut_spec(direction, per_side=2))
    e.start(gid)
    e.fs.place_status = 500                                               # 伺服器回 500：送到了沒有不知道
    e.step(1)
    unk = e.orders("initial")
    assert len(unk) == 1 and unk[0].state == "unknown" and len(e.fs.bodies("/api/v1/order/place_order")) == 1
    # 其實交易所收到了（伺服器的快取沒有記到：refresh:false 看不到）
    body = e.fs.bodies("/api/v1/order/place_order")[0]
    t = e.fs.new_trade(body["contract"], body["futures_order"], "Submitted", elsewhere=True)
    e.fs.trades["F"].append(t)
    e.fs.place_status = 200
    mine = e.eng._budget.mine_today()
    e.step(2)
    assert True not in e.trades_refresh()                                 # 還沒到時間
    e.step(6)                                                             # 3 秒後 refresh:true 同步
    assert True in e.trades_refresh()
    o = e.orders("initial")[0]
    assert o.state == "working" and o.broker_id == t["order"]["id"]
    assert e.eng._budget.mine_today() == mine + 1                          # 這次 refresh:true 算一次
    e.step(10)
    assert len(e.fs.bodies("/api/v1/order/place_order")) == 1             # 絕不重送
    e.ex.fill(t)
    assert e.deliver()
    assert e.q(gid) == 5 and e.st(gid).established


def test_unknown_order_never_seen_is_given_up_after_two_refreshes(e):
    e.login()
    gid = e.save(short_fut(chase="wait"))
    e.start(gid)
    e.fs.place_status = 409                                               # 409：OrderOutcomeUnknown
    e.step(1)
    assert e.orders("initial")[0].state == "unknown"
    e.fs.place_status = 200
    e.step(8)                                                             # 第一次 refresh:true：查不到
    assert e.trades_refresh().count(True) == 1 and e.orders("initial")[0].state == "unknown"
    assert len(e.fs.bodies("/api/v1/order/place_order")) == 1
    e.step(170)                                                           # 89 秒：還不到 90 秒，照樣等
    assert e.orders("initial")[0].state == "unknown" and len(e.fs.bodies("/api/v1/order/place_order")) == 1
    assert e.wait_until(lambda: e.orders("initial")[0].state == "failed", secs=0.5, timeout=8)
    n = e.trades_refresh().count(True)
    assert n == 2                                                         # 隔 60 秒以上的兩次都查不到、送出超過 90 秒（第二次就排在 90 秒）
    first = e.orders("initial")[0]
    assert first.msg.startswith("沒有送出")
    assert e.wait_until(lambda: len(e.fs.bodies("/api/v1/order/place_order")) >= 2, secs=0.5)   # 確定沒送出才重新補
    assert e.eng._budget.mine_today() == 1 + n


# ── 別人的委託或成交 ────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", ["short", "long"])
def test_foreign_fill_pauses_then_mine_deducts_it(e, direction):
    short = direction == "short"
    opn, cls = ("Sell", "Buy") if short else ("Buy", "Sell")
    e.login()
    gid = started(e, fut_spec(direction, per_side=2))
    n_pos = len(e.fs.bodies("/api/v1/portfolio/position_unit"))
    n_place = len(e.fs.bodies("/api/v1/order/place_order"))
    e.ex.foreign_fill("TXFL6", cls, 1, 23000.0)                           # 有人在同一個帳戶平掉 1 口
    assert e.deliver()
    st = e.st(gid)
    assert st.paused and st.paused["kind"] == "foreign"
    a = next(a for a in e.snap()["alerts"] if a["grid"] == gid)
    assert [b["id"] for b in a["actions"]] == ["mine", "ignore"] and "扣掉 1" in a["actions"][0]["label"]
    px = 23200 if short else 22800
    e.tick("TXFL6", px)
    e.ex.fill(e.ex.live("TXFL6", side=opn, price=px)[0])                  # 暫停中格子單成交：記帳，但不送新單
    assert e.deliver()
    e.step(3)
    assert len(e.fs.bodies("/api/v1/order/place_order")) == n_place
    assert e.call("alert_action", alert_id=a["id"], action="mine")["ok"] is True
    assert e.q(gid) == 5 and e.st(gid).paused is None                    # 6 − 1
    e.step(36, secs=0.5)                                                  # 10 秒、16 秒後各讀一次帳上部位
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == n_pos + 2
    assert e.st(gid).paused is None                                       # 帳上 5 口，對得起來
    assert len(e.fs.bodies("/api/v1/order/place_order")) > n_place        # 繼續了：照常掛單


def test_foreign_order_on_stock_pauses_and_ignore_resumes(e):
    e.login()
    gid = started(e, long_stock())
    n_pos = len(e.fs.bodies("/api/v1/portfolio/position_unit"))
    t = e.fs.new_trade({"code": "2330", "security_type": "STK", "exchange": "TSE"},
                       {"action": "Buy", "price": 995.0, "quantity": 1, "custom_field": "", "account": {}},
                       elsewhere=True)
    e.fs.push("order_event", e.ex.order_payload(t, "New"))               # 別人的新委託（沒有 LG 標記）
    assert e.deliver()
    st = e.st(gid)
    assert st.paused and st.paused["kind"] == "foreign"
    a = next(a for a in e.snap()["alerts"] if a["grid"] == gid)
    assert [b["id"] for b in a["actions"]] == ["ignore"]                  # 只有委託、沒有成交：沒有「扣掉」
    assert e.call("alert_action", alert_id=a["id"], action="ignore")["ok"] is True
    assert e.st(gid).paused is None
    e.step(36)
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == n_pos  # 只有委託：不用讀部位


# ── 帳務查詢 ────────────────────────────────────────────────────────────────

def test_account_queries_only_when_due(e):
    e.login()
    started(e, short_fut())
    started(e, long_stock())
    pos = e.fs.bodies("/api/v1/portfolio/position_unit")
    assert [b["account_type"] for b in pos] == ["F", "S"]                 # 開始網格：各讀一次
    e.step(80)                                                            # 40 秒
    refresh = e.trades_refresh()
    assert len(refresh) >= 2 and all(x is False for x in refresh)         # 定時同步只讀快取（明寫 refresh:false）
    assert e.n_calls("/api/v1/order/trade_cache_health") >= 2             # 健康度也不算
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == 2
    assert e.eng._budget.mine_today() == e.acct_requests() == 2
    assert not e.fs.bodies("/api/v1/portfolio/margin")                    # 保證金不自動查
    assert e.call("query_margin")["ok"] is True                           # 使用者按的：照查、照算
    assert e.eng._budget.mine_today() == e.acct_requests() == 3
    e.eng._next_total = None
    e.step()
    b = e.snap()["budget"]
    assert b["total"] == e.acct_requests() and b["mine"] == 3 and "整台 3／3000" in b["text"]
    # 夜盤準備：期貨再讀一次（換時段）；股票沒有夜盤不讀
    e.clock.set(dt.datetime(2026, 12, 2, 14, 59, 20))
    set_snapshots(e.fs, e.clock, {"TXFL6": (23000, 1), "2330": (1000, 5)})
    e.step(4)
    pos = e.fs.bodies("/api/v1/portfolio/position_unit")
    assert [b["account_type"] for b in pos] == ["F", "S", "F"]
    assert e.eng._budget.mine_today() == e.acct_requests()


def test_budget_cap_stops_auto_queries_but_manual_still_reads(e):
    e.login()
    gid = started(e, short_fut())
    e.fs.acct_others = 2500                                               # 別的程式用掉很多：整台到 2000 就停自動查詢
    e.eng._next_total = None
    e.step()
    b = e.snap()["budget"]
    assert b["auto_off"] is True and b["total"] >= 2000
    n = len(e.fs.bodies("/api/v1/portfolio/position_unit"))
    e.ex.foreign_fill("TXFL6", "Buy", 1, 23000.0)
    assert e.deliver()
    e.step(36)
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == n       # 自動的不查（只靠成交回報）
    assert e.st(gid).paused["kind"] == "foreign"
    r = e.call("read_positions", kind="future")                           # 手動照查
    assert r["ok"] is True and len(e.fs.bodies("/api/v1/portfolio/position_unit")) == n + 1


@pytest.mark.parametrize("how", ["status", "capture"])
def test_whole_machine_count_unreadable(tmp_path, how):
    e = E2E(tmp_path)
    try:
        if how == "status":
            e.fs.metrics_status = 503
        else:
            e.fs.metrics_capture = False                                  # 統計停錄：數字不是現在的
        e.login()
        b = e.snap()["budget"]
        assert b["total"] is None and "整台讀不到" in b["text"] and b["auto_off"] is False
        gid = started(e, short_fut())                                     # 必要的查詢照做（開始網格讀一次部位）
        assert e.eng._budget.mine_today() == 1 and e.q(gid) == 5
        e.fs.metrics_status, e.fs.metrics_capture, e.fs.metrics_incomplete = 200, True, True
        e.eng._next_total = None
        e.step()
        b = e.snap()["budget"]
        assert b["total"] == 1 and b["total_partial"] is True and "至少" in b["text"]
    finally:
        e.close()


# ── 五檔兩種串流 ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("mode", ["single", "auto-missing", "all-env"])
def test_bidask_streams_reach_the_engine(tmp_path, monkeypatch, mode):
    if mode == "all-env":
        monkeypatch.setenv("GRIDLITE_BIDASK_STREAM", "all")
    e = E2E(tmp_path)
    try:
        if mode == "auto-missing":
            e.fs.missing_streams = {"bidask_stk", "bidask_fop"}           # 單一事件路徑回 404：自己改用總串流
        e.login()
        want = "single" if mode == "single" else "all"
        assert e.wait_until(lambda: e.broker.bidask_stream == want)
        if want == "single":
            assert e.fs.wait_connected("bidask_fop") and e.fs.wait_connected("bidask_stk")
        else:
            assert e.fs.wait_connected(ALL) and e.fs.connected("bidask_fop") == 0
        gid = started(e, short_fut())
        e.book("TXFL6", 22990, 22993)
        g = e.grid(gid)
        assert (g["price"]["bid1"], g["price"]["ask1"]) == ("22990", "22993")
        e.book("TXFL6", 22000, 22001, simtrade=True)                      # 試撮的五檔：送單不用
        book, why = e.eng._book(gid, e.clock())
        assert book.source == "snapshot" and "快照" in why
        e.book("TXFL6", 22990, 22993)
        r = e.call("exit_grid", id=gid)
        assert e.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"] is True
        e.step(1)
        e.ex.ack_cancels()
        assert e.wait_until(lambda: any(o.role == "exit" for o in e.orders()), secs=0.1)
        ex = [o for o in e.ex.placed("TXFL6") if o["action"] == "Buy" and o["quantity"] == 5]
        assert ex and ex[-1]["price"] == 22993.0 and ex[-1]["octype"] == "Cover"   # 出清用串流的委賣1
    finally:
        e.close()


def test_stock_book_from_the_stream(e):
    e.login()
    gid = started(e, long_stock())
    e.book("2330", 995, 1005, step=5)
    g = e.grid(gid)
    assert (g["price"]["bid1"], g["price"]["ask1"]) == ("995", "1005")


# ── 伺服器重開 ──────────────────────────────────────────────────────────────

def test_server_restart_resyncs_with_refresh_and_keeps_the_same_orders(e, monkeypatch):
    monkeypatch.setattr(broker_http, "REVAL_EVERY_S", 0.05)
    e.login()
    gid = started(e, short_fut())
    live_before = sorted((t["order"]["action"], t["order"]["price"]) for t in e.ex.live("TXFL6"))
    n_place = len(e.fs.bodies("/api/v1/order/place_order"))
    mine = e.eng._budget.mine_today()
    e.fs.restart()                                                        # 編號重編、串流斷、快取清空
    assert e.wait_until(lambda: e.eng._need_resync or True in e.trades_refresh(), timeout=6)
    assert e.wait_until(lambda: True in e.trades_refresh() and not e.eng._need_resync, timeout=6, secs=0.1)
    assert e.eng._budget.mine_today() == mine + 1                          # 接回：refresh:true 一次
    e.step(6)
    assert len(e.fs.bodies("/api/v1/order/place_order")) == n_place       # 委託都認得：不重送
    assert sorted((t["order"]["action"], t["order"]["price"]) for t in e.ex.live("TXFL6")) == live_before
    e.tick("TXFL6", 23200)                                                # 編號換過以後成交照樣認得
    e.ex.fill(e.ex.live("TXFL6", side="Sell", price=23200)[0])
    assert e.deliver()
    assert e.q(gid) == 6 and e.st(gid).paused is None


def test_order_stream_reconnect_syncs_once_before_sending(e):
    e.login()
    gid = started(e, short_fut())
    n_place = len(e.fs.bodies("/api/v1/order/place_order"))
    mine = e.eng._budget.mine_today()
    e.fs.drop("order_event")                                              # 回報串流斷了又接回來
    assert e.wait_until(lambda: True in e.trades_refresh(), timeout=8)
    assert e.wait_until(lambda: not e.eng._need_resync, timeout=4)
    assert e.trades_refresh().count(True) == 1 and e.eng._budget.mine_today() == mine + 1
    e.step(6)
    assert len(e.fs.bodies("/api/v1/order/place_order")) == n_place and e.q(gid) == 5


def test_unhealthy_cache_refreshes_at_most_once_a_minute(e):
    e.login()
    started(e, short_fut())
    e.fs.health_override["F"] = {"state": "Degraded", "reasons": [{"event_type": "FuturesDeal", "reason": "SequenceGap"}]}
    e.step(34)                                                            # 17 秒：定時讀快取看到不健康 → refresh:true 一次
    assert e.trades_refresh().count(True) == 1
    e.step(60)                                                            # 再 30 秒：還不到 60 秒，不再 refresh
    assert e.trades_refresh().count(True) == 1
    e.step(70)                                                            # 超過 60 秒、還是不健康：再一次
    assert e.trades_refresh().count(True) == 2
    del e.fs.health_override["F"]
    e.step(140)
    assert e.trades_refresh().count(True) == 2                            # 健康了：只讀快取
    assert e.eng._budget.mine_today() == 1 + 2                             # 開始網格讀部位 1＋refresh:true 2
