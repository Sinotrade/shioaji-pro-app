"""tools/sim_check.py（模擬環境確認工具）：只對假伺服器（tests/fake_sidecar.py，綁 127.0.0.1 的隨機埠）跑，不連真的伺服器、
不碰正式埠。不是模擬環境就停、不能用正式的埠、不給 --orders 一筆委託都不送（主機的引擎也擋）、給 --orders 只送檢查用的單（1 口、
掛在漲跌停、標記 LG9999）而且看完就刪、§17 的每一項都有步驟與結果。"""
from __future__ import annotations

import json
import sys
import threading
import time
from pathlib import Path

import pytest

from engine_rig import Clock
from fake_sidecar import FakeSidecar
from glite.models import KIND_FUTURE, LiveOrder
from integration_rig import T0, prepare

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT / "tools") not in sys.path:
    sys.path.insert(0, str(ROOT / "tools"))

import sim_check  # noqa: E402

KEYS = ["env", "host", "bidask", "snapshot", "metrics", "tag", "cover", "night", "r1r2"]


@pytest.fixture
def fs():
    s = FakeSidecar().start()
    prepare(s, Clock(T0))
    yield s
    s.stop()


def run(fs, tmp_path, *extra, pusher=False):
    lines: list[str] = []
    out = tmp_path / "result.json"
    stop = threading.Event()
    if pusher:                                   # 假的交易所一直送台指近月的五檔
        def push():
            while not stop.wait(0.1):
                t = time.localtime()
                fs.push("bidask_fop", {"code": "TXFL6", "date": time.strftime("%Y/%m/%d", t),
                                       "time": time.strftime("%H:%M:%S.000000", t), "bid_price": ["22999"],
                                       "bid_volume": [1], "ask_price": ["23001"], "ask_volume": [1], "simtrade": False})
        threading.Thread(target=push, daemon=True).start()
    try:
        code = sim_check.main(["--sidecar", fs.base, "--port", "0", "--wait", "1.5", "--json", str(out), *extra],
                              out=lines.append)
    finally:
        stop.set()
    res = json.loads(out.read_text("utf-8")) if out.exists() else None
    return code, lines, res


def items(res):
    return {i["key"]: i for i in res["items"]}


def test_refuses_when_the_web_is_not_simulation(fs, tmp_path):
    fs.simulation = False
    code, lines, res = run(fs, tmp_path)
    assert code == 2 and res is None
    assert any("只在模擬環境跑" in x for x in lines)
    assert fs.paths("POST") == []                                           # 沒有開主機、沒有送任何東西
    assert not [t for t in threading.enumerate() if t.name == "glite-engine" and t.is_alive()]


@pytest.mark.parametrize("port", [21346, 5173, 21322, 21340, 8765])
def test_refuses_the_production_ports(fs, tmp_path, port):
    lines: list[str] = []
    assert sim_check.main(["--sidecar", fs.base, "--port", str(port)], out=lines.append) == 2
    assert fs.calls == [] and "正式在用的埠" in lines[0]


def test_every_check_without_orders_sends_nothing(fs, tmp_path, monkeypatch):
    from glite import calendar_tw

    def no_calendar(*a, **k):
        raise AssertionError("檢查工具不該去抓休市表（除了網頁版的伺服器什麼都不連）")

    monkeypatch.setattr(calendar_tw.TradingCalendar, "__init__", no_calendar)
    code, lines, res = run(fs, tmp_path, pusher=True)
    assert code == 0, "\n".join(lines)
    got = items(res)
    assert list(got) == KEYS
    assert all(got[k]["steps"] and got[k]["result"] for k in KEYS)
    assert got["host"]["result"] == "通過" and res["port"] not in sim_check.FORBIDDEN_PORTS
    assert got["bidask"]["result"] == "通過"                                 # 單一事件路徑在、五檔收得到
    assert got["metrics"]["result"] == "通過"                                # 假伺服器不把 refresh:false 記成 order 類
    assert got["snapshot"]["result"] == "要人工看" and any("buy_price" in s for s in got["snapshot"]["steps"])
    assert got["tag"]["result"] == "要人工看" and got["cover"]["result"] == "略過"
    assert got["r1r2"]["result"] == "要人工看" and any("TXFL6" in s for s in got["r1r2"]["steps"])
    assert fs.bodies("/api/v1/order/place_order") == [] and fs.bodies("/api/v1/order/cancel_order") == []
    assert not [r for r in fs.requests if r["path"].startswith("/api/v1/portfolio/")]          # 一次帳務查詢都不用
    assert all(b.get("refresh") is False for b in fs.bodies("/api/v1/order/trades"))
    assert res["orders_sent"] == 0 and res["acct_queries"] == 0
    for k in KEYS:
        assert any(sim_check.TITLES[k] in x for x in lines), k
    assert any("總表" in x for x in lines)
    assert not [t for t in threading.enumerate() if t.name == "glite-engine" and t.is_alive()]  # 主機、引擎都關掉了


def test_orders_flag_sends_only_check_orders_and_cancels_them(fs, tmp_path):
    code, lines, res = run(fs, tmp_path, "--orders")
    assert code == 0, "\n".join(lines)
    got = items(res)
    bodies = [b["futures_order"] for b in fs.bodies("/api/v1/order/place_order")]
    assert len(bodies) == 2 and res["orders_sent"] == 2
    assert all(b["custom_field"] == "LG9999" and b["quantity"] == 1 and b["price_type"] == "LMT" for b in bodies)
    buy, sell = bodies
    assert (buy["action"], buy["octype"], buy["price"]) == ("Buy", "New", 41913.0)                # 掛在跌停
    assert (sell["action"], sell["octype"], sell["price"]) == ("Sell", "Cover", 51225.0)          # 掛在漲停
    assert len(fs.bodies("/api/v1/order/cancel_order")) == 2                                       # 看完就刪
    assert got["tag"]["result"] == "通過" and "清單看得到標記" in got["tag"]["summary"]
    assert got["cover"]["result"] == "要人工看" and "沒有退單" in got["cover"]["summary"]
    assert len([r for r in fs.requests if r["path"] == "/api/v1/portfolio/position_unit"]) == 1
    assert res["acct_queries"] == 1


def test_missing_single_bidask_streams_are_reported(fs, tmp_path):
    fs.missing_streams = {"bidask_stk", "bidask_fop"}
    code, lines, res = run(fs, tmp_path)
    got = items(res)
    assert got["bidask"]["result"] == "要注意" and "總串流" in got["bidask"]["summary"]
    assert any("HTTP 404" in s for s in got["bidask"]["steps"])


def test_metrics_that_count_refresh_false_are_flagged(fs, tmp_path):
    real = fs.metrics_now

    def counting_everything(category):
        rep = real(category)
        if category != "order":
            return rep
        n_trades = len([r for r in fs.requests if r["path"] == "/api/v1/order/trades"])
        n_health = len([r for r in fs.requests if r["path"] == "/api/v1/order/trade_cache_health"])
        rep = dict(rep)
        rep["endpoints"] = [e for e in rep["endpoints"] if not e["endpoint"].endswith("/order/trades")] + [
            {"plane": "backend", "origin": "all", "method": "POST", "endpoint": "/api/v1/order/trades", "category": "order",
             "count": n_trades, "errors": 0, "timeouts": 0, "cancelled": 0, "in_flight": 0, "p95_us": 1},
            {"plane": "backend", "origin": "all", "method": "POST", "endpoint": "/api/v1/order/trade_cache_health",
             "category": "order", "count": n_health, "errors": 0, "timeouts": 0, "cancelled": 0, "in_flight": 0, "p95_us": 1}]
        return rep

    fs.metrics_now = counting_everything
    code, lines, res = run(fs, tmp_path)
    got = items(res)
    assert got["metrics"]["result"] == "要注意" and "要扣掉" in got["metrics"]["summary"]


def test_real_data_folder_is_refused(fs, tmp_path):
    import webhost
    code, lines, res = run(fs, tmp_path, "--data", str(webhost.default_data_dir()))
    assert code == 1 and items(res)["host"]["result"] == "失敗"
    assert fs.bodies("/api/v1/order/place_order") == []


def test_the_host_engine_cannot_place_without_the_orders_flag(fs, tmp_path):
    """主機開著時（--keep-open 讓人打開畫面）也不會送出任何委託：引擎的券商層送單一律擋下。"""
    args = sim_check.parse_args(["--sidecar", fs.base, "--port", "0"])
    ck = sim_check.Checker(args, sim_check.Report(lambda s: None))
    from glite.engine import Engine
    ck.engine = Engine(tmp_path / "d", fs.base, log=lambda m, lv="info": None)
    try:
        factory = ck._factory()
        b = factory("sim", {})
        o = LiveOrder(cid="x", grid_id="0001", side="Buy", qty=1, cond="New", kind=KIND_FUTURE, code="TXFL6")
        r = b.place(o)
        assert r.ok is False and r.not_sent is True and "--orders" in r.msg
        assert fs.bodies("/api/v1/order/place_order") == []
        with pytest.raises(RuntimeError):
            factory("prod", {})
    finally:
        ck.engine.stop()
