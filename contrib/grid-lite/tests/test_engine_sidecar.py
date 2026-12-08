"""引擎＋真的 broker_http（預設的 broker_factory）＋假伺服器（tests/fake_sidecar.py，只綁 127.0.0.1 的隨機埠）：
連線、訂閱、下單本文（期貨也帶 LG 標記、開平倉別 New）、委託同步一律 refresh:false、帳務查詢只在開始網格時查、
整台帳務次數、停止網格會刪單、換帳戶 drop。不連網、不碰正式埠。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import Clock, fut_spec, trading_day
from fake_sidecar import FakeSidecar
from glite.engine import Engine

IDENT = "0123456789abcdef"


@pytest.fixture
def fs():
    s = FakeSidecar().start()
    s.infos["TMFK6"].update(update_date="2026-12-02", last_trading_date="2026-12-16", delivery_date="2026-12-16",
                            delivery_month="202612", reference=23000.0, limit_up=25300.0, limit_down=20700.0,
                            name="微型臺指期貨 202612")
    s.snapshots = [{"code": "TMFK6", "close": 23000.0, "total_volume": 10, "datetime": "2026-12-02T09:00:00",
                    "buy_price": 22999.0, "sell_price": 23001.0, "change_price": 0.0}]
    yield s
    s.stop()


def web(ident=IDENT):
    return {"logged_in": True, "env": "sim", "accounts": {"stock": "98***02", "future": "91***98"},
            "instance": "inst-1", "why": "", "reachable": True, "ident": ident}


def make(fs, tmp_path):
    clock = Clock(dt.datetime(2026, 12, 2, 9, 0, 0))
    eng = Engine(tmp_path / "data", fs.base, log=lambda m, l="info": None, clock=clock, calendar=trading_day)
    eng.RATE_1S = 1000
    eng.RATE_10S = 10000
    return eng, clock


def steps(eng, clock, n, secs=0.5):
    for _ in range(n):
        clock.advance(secs)
        eng.step()


def test_engine_over_broker_http(fs, tmp_path):
    eng, clock = make(fs, tmp_path)
    try:
        eng.web_state(web())
        eng.step()
        s = eng.snapshot()
        assert s["connected"] is True, s["conn_text"]
        assert s["accounts"]["future"] and "*" in s["accounts"]["future"]
        gid = eng.call("save_grid", spec=fut_spec("long", code="TMF"))["id"]
        r = eng.call("start_grid", id=gid)
        r = eng.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
        assert r["ok"], r
        steps(eng, clock, 4)
        bodies = fs.bodies("/api/v1/order/place_order")
        assert bodies, fs.paths()
        fo = bodies[0]["futures_order"]
        assert fo["custom_field"] == "LG0001" and fo["octype"] == "New" and fo["action"] == "Buy"
        assert fo["price_type"] == "LMT" and fo["order_type"] == "ROD" and fo["quantity"] == 5
        assert fo["price"] == 23001.0                         # 委賣1（五檔沒來用快照的委賣1）
        assert ("TMFK6", "Tick") in fs.subscribed_quotes and ("TMFK6", "BidAsk") in fs.subscribed_quotes
        steps(eng, clock, 40)                                 # 20 秒：定時同步只讀快取
        trades = fs.bodies("/api/v1/order/trades")
        assert trades and all(b.get("refresh") is False for b in trades)
        assert len(fs.bodies("/api/v1/portfolio/position_unit")) == 1   # 只有開始網格那一次
        assert eng._budget.mine_today() == 1
        assert any(p == "/api/v1/monitor/metrics" for p in fs.paths("GET"))
        assert eng.snapshot()["budget"]["total"] is not None
        r = eng.call("stop_grid", id=gid)
        assert r["ok"]
        steps(eng, clock, 2)
        assert fs.bodies("/api/v1/order/cancel_order")       # 停止網格：刪掉掛著的單
    finally:
        eng.stop()


def test_account_change_on_the_web_drops(fs, tmp_path):
    eng, clock = make(fs, tmp_path)
    try:
        eng.web_state(web())
        eng.step()
        assert eng.snapshot()["connected"]
        eng.web_state(web("fedcba9876543210"))                 # 網頁版換了金鑰
        eng.step()
        s = eng.snapshot()
        assert any("換了帳戶" in a["text"] for a in s["alerts"])
        steps(eng, clock, 2)
        assert eng.snapshot()["connected"] is True             # 新的帳戶照樣連（模擬環境自動連）
    finally:
        eng.stop()
