"""引擎：時段與其他（試撮不送單、行事曆讀不到不送單、股票網格與收盤集合競價、行情訂閱上限、限速、市價口數拆單、
出清（做多、做空）、部位來源＝帳上（做多、做空）、補部位中遇到反方向部位、夜盤準備）。紙上撮合＋假時鐘。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import D, Rig, fut_spec, pos, stock_spec
from glite.models import KIND_STOCK

DIRS = ["long", "short"]


def rig_at(tmp_path, when, **kw):
    rig = Rig(tmp_path, now=when, **kw)
    rig.login()
    return rig


def test_futures_trial_sends_nothing_until_continuous(tmp_path):
    rig = rig_at(tmp_path, dt.datetime(2026, 12, 2, 8, 40, 0))
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(20)                                             # 08:40～08:50 之前都在試撮
    rig.clock.set(dt.datetime(2026, 12, 2, 8, 44, 50))
    rig.step(2)
    assert rig.broker.stats["place_calls"] == 0              # 試撮不送單
    rig.clock.set(dt.datetime(2026, 12, 2, 8, 45, 1))
    rig.feed("TXFL6", 23000)
    rig.step(3)
    assert rig.placed("initial")


def test_calendar_unreadable_sends_nothing(tmp_path):
    rig = Rig(tmp_path)
    rig.eng._cal = lambda d: None
    rig.login()
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(6)
    assert rig.broker.stats["place_calls"] == 0
    s = rig.snap()
    assert "行事曆讀不到" in s["sessions"]["future"]


def test_stock_grid_trades_whole_lots_in_cash(tmp_path):
    rig = rig_at(tmp_path, dt.datetime(2026, 12, 2, 9, 0, 30))
    gid = rig.save(stock_spec())
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5 and rig.st(gid).established
    orders = rig.placed()
    assert all(o.cond == "Cash" and o.kind == KIND_STOCK for o in orders)
    assert all(o.price_type == "LMT" for o in orders)
    grid = [o for o in orders if o.role == "grid"]
    assert sorted({o.price for o in grid if o.side == "Buy"})[-1] == D("178")
    assert sorted({o.price for o in grid if o.side == "Sell"})[0] == D("182")
    rig.feed("2317", "177.5")                                # 跌過 178 那一格（176 還沒到）
    rig.step(3)
    assert rig.q(gid) == 6 and rig.net("2317", KIND_STOCK) == 6


def test_stock_auction_turns_market_into_limit(tmp_path):
    rig = rig_at(tmp_path, dt.datetime(2026, 12, 2, 13, 26, 0))
    gid = rig.save(stock_spec(px_buy="mkt"))
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(3)
    inits = rig.placed("initial")
    assert inits and inits[0].price_type == "LMT" and inits[0].order_type == "ROD"   # 收盤集合競價只收限價 ROD
    assert inits[0].price == rig.broker.resolve_contract("2317").limit_up


def test_subscription_cap_refuses_new_codes(tmp_path):
    rig = Rig(tmp_path)
    rig.broker.subs_total = lambda: 184
    rig.login()
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    assert rig.broker.subscribed_codes() == []
    assert any("訂閱" in a["text"] and "上限" in a["text"] for a in rig.snap()["alerts"])
    assert rig.snap()["subs"]["total"] == 184


def test_rate_limit_spreads_orders(tmp_path):
    rig = Rig(tmp_path)
    rig.eng.RATE_1S = 3
    rig.eng.RATE_10S = 30
    rig.login()
    gid = rig.save(fut_spec(per_side=5))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    times = []
    for _ in range(24):
        n = rig.broker.stats["place_calls"]
        rig.step(1, secs=0.25)
        times.append(rig.broker.stats["place_calls"] - n)
    per_sec = [sum(times[i:i + 4]) for i in range(0, 24)]   # 任何連續 1 秒
    assert max(per_sec) <= 3 and sum(times) == 11            # 1 筆補部位＋10 筆格子單，每秒最多 3 筆


def test_market_orders_split_by_futures_cap(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(lots=5, px_buy="mkt"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    inits = rig.placed("initial")
    assert [o.qty for o in inits] == [10, 10, 5]             # 期貨市價日盤每筆 ≤10 口
    assert all(o.price_type == "MKT" and o.order_type == "IOC" for o in inits)


@pytest.mark.parametrize("direction", DIRS)
def test_exit_grid_leaves_the_keep(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, keep=2, px_buy="mkp", px_sell="mkp"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 7
    r = rig.call("exit_grid", id=gid)
    r = rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"]
    rig.step(8)
    assert rig.q(gid) == 2 and abs(rig.net("TXFL6")) == 2
    exits = rig.placed("exit")
    assert exits and all(o.side == ("Sell" if direction == "long" else "Buy") for o in exits)
    assert all(o.cond == "Cover" for o in exits)
    assert rig.grid(gid)["status"] == "stopped" and rig.working("TXFL6") == []


@pytest.mark.parametrize("direction", DIRS)
def test_source_account_counts_existing_position(tmp_path, direction):
    have = pos("TXFL6", 3, "Buy" if direction == "long" else "Sell")
    rig = Rig(tmp_path, positions=[have])
    rig.login()
    gid = rig.save(fut_spec(direction, source="account"))
    rig.feed("TXFL6", 23000)
    r = rig.call("start_grid", id=gid)
    lines = r["need_confirm"]["lines"]
    assert lines[0].startswith(("開始後會先買進 2 口", "開始後會先賣出 2 口"))
    assert any("算進網格 3 口" in x for x in lines)
    assert rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    rig.step(4)
    assert rig.st(gid).counted == 3 and rig.q(gid) == 5 and abs(rig.net("TXFL6")) == 5
    assert sum(o.qty for o in rig.placed("initial")) == 2


@pytest.mark.parametrize("direction", DIRS)
def test_g2_during_initial_cancels_the_fill_order(tmp_path, direction):
    px = {"px_buy": "bid5"} if direction == "long" else {"px_sell": "ask5"}
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, chase="wait", **px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(2)
    assert rig.working("TXFL6")
    from glite.models import PositionRow
    opp = PositionRow(kind="future", code="TXFL6", direction="Sell" if direction == "long" else "Buy", qty=4)
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: [opp]
    rig.call("read_positions", kind="future")
    rig.broker.positions = real
    rig.step(3)
    assert rig.st(gid).paused["kind"] == "g2"
    assert rig.working("TXFL6") == []                        # 補部位的單也刪掉


def test_catalog_is_refreshed_once_a_day_when_idle(tmp_path):
    rig = Rig(tmp_path, now=dt.datetime(2026, 12, 2, 7, 30, 0))    # 開盤前（沒有網格在時段裡）
    calls = []
    cat = {"version": 1, "stocks": [{"code": "9999", "name": "測試股", "ex": "TSE", "cat": "24"}],
           "futures": [{"root": "TMF", "name": "微型臺指期貨", "uk": "I", "under": "", "under_name": "", "mult": 10,
                        "tick": 1, "months": [{"code": "TMFA7", "month": "202701", "ltd": "2027-01-20"}]}]}
    rig.broker.catalog = lambda: (calls.append(1), None)[1]          # 第一次讀不到：30 分鐘後再試
    rig.login()
    rig.step(3)
    assert len(calls) == 1
    rig.broker.catalog = lambda: (calls.append(1), cat)[1]
    rig.step(2, secs=1800)
    assert len(calls) == 2 and (rig.data / "catalog.json").exists()
    assert rig.call("search", q="9999")[0]["name"] == "測試股"
    assert any(m["month"] == "202701" for m in rig.call("months", root="TMF"))
    rig.step(10)
    assert len(calls) == 2                                   # 成功之後一天一次


def test_night_session_prep_reloads_contracts_and_reads_once(tmp_path):
    rig = rig_at(tmp_path, dt.datetime(2026, 12, 2, 13, 0, 0))
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    reads = []
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: (reads.append(rig.clock()), real(kind, manual=manual))[1]
    rig.broker.end_session()
    rig.clock.set(dt.datetime(2026, 12, 2, 14, 58, 30))
    rig.step(2)
    assert reads == []                                       # 夜盤準備在 14:59 之後
    rig.clock.set(dt.datetime(2026, 12, 2, 14, 59, 10))
    rig.step(4)
    assert len(reads) == 1 and rig.broker.stats["contract_reloads"] >= 1
    assert rig.st(gid).sod_sid == "2026-12-02_FN"
    rig.clock.set(dt.datetime(2026, 12, 2, 15, 0, 5))
    rig.feed("TXFL6", 23000)
    rig.step(4)
    assert len(reads) == 1
    night = [o for o in rig.placed("grid") if o.session == "2026-12-02_FN"]
    assert night                                             # 夜盤重新鋪單
