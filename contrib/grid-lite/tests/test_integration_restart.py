"""重開接續（端到端）：真的引擎＋真的 broker_http＋假伺服器＋假交易所（tests/integration_rig.py）。跑到一半停掉引擎（補部位中、
停損出場中、轉倉中、有結果不明的單），用同一個資料夾開新的引擎（新的券商物件：learn_orders → refresh:true 同步），
狀態接得上、不重複送單。做多、做空各一份。不連網、不碰正式埠。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import fut_spec
from integration_rig import E2E, prepare

DIRS = ["long", "short"]
D = {"long": 1, "short": -1}


def placed(e, code="TXFL6"):
    return e.ex.placed(code)


def establish(e, gid, code="TXFL6"):
    init = e.ex.live(code)[0]
    e.ex.fill(init)
    assert e.deliver()
    assert e.st(gid).established


@pytest.fixture
def e(tmp_path):
    rig = E2E(tmp_path)
    yield rig
    rig.close()


# ── 補部位中 ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_restart_during_initial_fill_does_not_resend(e, direction):
    e.login()
    gid = e.save(fut_spec(direction, per_side=2, chase="wait"))
    e.start(gid)
    e.step(2)
    assert len(placed(e)) == 1 and e.orders("initial")[0].state == "working"
    bid = e.orders("initial")[0].broker_id
    n_pos = len(e.fs.bodies("/api/v1/portfolio/position_unit"))
    e.restart()
    g = e.grid(gid)                                                       # 還沒連上：讀回來給畫面看
    assert g["status"] == "running" and g["q"] == 0 and g["working"] and g["working"][0]["role"] == "initial"
    e.login()
    assert e.snap()["connected"] is True
    assert e.trades_refresh().count(True) == 1                            # 連上：refresh:true 同步一次
    o = e.orders("initial")
    assert len(o) == 1 and o[0].state == "working" and o[0].broker_id == bid
    e.step(10)
    assert len(placed(e)) == 1                                            # 認得那一筆：不重送
    assert len(e.fs.bodies("/api/v1/portfolio/position_unit")) == n_pos + 1   # 重開後這個時段再準備一次（讀一次部位）
    establish(e, gid)
    assert e.q(gid) == 5 and D[direction] * e.ex.net[("F", "TXFL6")] == 5
    e.step(2)
    assert len(placed(e)) == 5                                            # 照常掛格子單（每邊 2 格）


# ── 結果不明 ────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_restart_with_an_unknown_order_matches_it_after_connect(e, direction):
    e.login()
    gid = e.save(fut_spec(direction, per_side=2))
    e.start(gid)
    e.fs.place_status = 500                                               # 送到了，但這邊只知道「結果不明」
    e.step(1)
    assert e.orders("initial")[0].state == "unknown"
    body = e.fs.bodies("/api/v1/order/place_order")[0]
    t = e.fs.new_trade(body["contract"], body["futures_order"], "Submitted", elsewhere=True)
    e.fs.trades["F"].append(t)
    e.fs.place_status = 200
    e.restart()                                                           # 還沒同步就重開
    assert e.eng._orders[e.orders("initial")[0].cid].state == "unknown"
    e.login()                                                             # 連上先 refresh:true、對回結果不明的單
    o = e.orders("initial")
    assert len(o) == 1 and o[0].state == "working" and o[0].broker_id == t["order"]["id"]
    e.step(12)
    assert len(placed(e)) == 1
    e.ex.fill(t)
    assert e.deliver()
    assert e.q(gid) == 5 and e.st(gid).established


@pytest.mark.parametrize("direction", DIRS)
def test_order_left_in_sending_is_unknown_after_restart_and_matched(e, direction):
    """送單前寫了 journal（sending）就當機：重開後一律當結果不明；伺服器其實收到了 → 同步對回、不重送。"""
    e.login()
    gid = e.save(fut_spec(direction, per_side=2, chase="wait"))
    e.start(gid)
    real_place = e.eng._broker.place

    def crash(o):                                                         # 委託送到交易所了，回覆還沒回來程式就掛了
        real_place(o)
        raise SystemExit("當機")

    e.eng._broker.place = crash
    with pytest.raises(SystemExit):
        e.step(1)
    assert len(placed(e)) == 1
    sending = e.orders("initial")
    assert len(sending) == 1 and sending[0].state == "sending"
    cid = sending[0].cid
    e.restart()
    assert e.eng._orders[cid].state == "unknown"                          # 不知道有沒有送出：結果不明（絕不重送）
    e.login()
    o = e.eng._orders[cid]
    assert o.state == "working" and o.broker_id == e.fs.trades["F"][0]["order"]["id"]
    e.step(10)
    assert len(placed(e)) == 1 and len(e.orders("initial")) == 1
    establish(e, gid)
    assert e.q(gid) == 5


# ── 停損出場中 ──────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_restart_during_stop_exit_continues_once(e, direction):
    sp = "21800" if direction == "long" else "24200"
    e.login()
    gid = e.save(fut_spec(direction, per_side=2, stop_on=True, stop_price=sp))
    e.start(gid)
    e.step(1)
    establish(e, gid)
    hit = 21700 if direction == "long" else 24300
    e.tick("TXFL6", hit)                                                  # 觸發停損：先刪格子單
    assert e.st(gid).stop["state"] == "cancel"
    e.ex.ack_cancels()
    assert e.wait_until(lambda: e.st(gid).stop["state"] == "exit" and any(o.role == "stop" for o in e.orders()))
    stops = [o for o in e.orders("stop")]
    assert len(stops) == 1 and stops[0].qty == 5 and stops[0].price_type == "MKP" and stops[0].order_type == "IOC"
    side = "Sell" if direction == "long" else "Buy"
    t = e.ex.live("TXFL6", side=side)[0]
    assert t["order"]["octype"] == "Cover"
    e.restart()                                                           # 停損單還在路上就重開
    e.login()
    e.step(6)
    assert len(e.orders("stop")) == 1                                     # 上一筆還沒結果：不送下一筆
    e.ex.fill(t, 2, price=hit)                                            # IOC：成交 2 口、剩下的交易所刪掉
    e.ex.cancel(t)
    assert e.deliver(2)
    assert e.q(gid) == 3
    assert e.wait_until(lambda: len(e.orders("stop")) == 2, secs=0.5)
    second = e.orders("stop")[1]
    assert second.qty == 3                                                # 只出剩下的
    e.ex.fill(e.ex.live("TXFL6", side=side)[0], price=hit)
    assert e.deliver()
    assert e.wait_until(lambda: e.st(gid).stop["state"] == "done", secs=0.5)
    assert e.q(gid) == 0 and e.ex.net[("F", "TXFL6")] == 0                # 不多出、不重複出
    assert sum(o.filled for o in e.orders("stop")) == 5
    assert e.grid(gid)["status"] == "stopped_loss"


# ── 轉倉中 ──────────────────────────────────────────────────────────────────

def at14(h, m, s=0):
    return dt.datetime(2026, 12, 14, h, m, s)


@pytest.mark.parametrize("direction", DIRS)
def test_restart_during_roll_continues_from_done(tmp_path, direction):
    e = E2E(tmp_path, now=at14(9, 30))
    try:
        prepare(e.fs, e.clock)
        e.login()
        gid = e.save(fut_spec(direction, per_side=2, expiry="roll", roll_days=2, roll_time="10:00", roll_lots=2,
                              roll_gap_secs=5))
        e.start(gid)
        e.step(1)
        establish(e, gid)
        assert e.q(gid) == 5
        e.clock.set(at14(10, 0, 1))
        e.step(2)
        assert e.ex.ack_cancels() > 0                                     # 轉倉先刪網格單
        out_side, in_side = ("Sell", "Buy") if direction == "long" else ("Buy", "Sell")

        def legs():
            return [o for o in e.orders() if o.role in ("roll_out", "roll_in")]

        def live_leg(role):
            return [o for o in legs() if o.role == role and e.eng._is_live(o)]

        def fill_leg():
            """交易所把轉倉還掛著的那一腳整筆成交（照引擎的委託編號找）。"""
            for o in legs():
                if not e.eng._is_live(o):
                    continue
                t = next((x for x in e.ex.trades("F") if x["order"]["id"] == o.broker_id), None)
                if t is not None and e.ex.fill(t):
                    return e.deliver()
            return False

        # 第 1 筆：平近月 2 口 → 建遠月 2 口
        assert e.wait_until(lambda: bool(live_leg("roll_out")), secs=0.5, timeout=8)
        o1 = live_leg("roll_out")[0]
        assert (o1.code, o1.side, o1.qty, o1.cond) == ("TXFL6", out_side, 2, "Cover")
        assert fill_leg()
        assert e.wait_until(lambda: bool(live_leg("roll_in")), secs=0.5, timeout=8)
        i1 = live_leg("roll_in")[0]
        assert (i1.code, i1.side, i1.qty, i1.cond) == ("TXFA7", in_side, 2, "New")
        assert fill_leg()
        assert e.wait_until(lambda: (e.st(gid).roll or {}).get("done") == 2, secs=0.5, timeout=8)
        # 第 2 筆的第 1 腳送出了、還沒成交就重開
        assert e.wait_until(lambda: bool(live_leg("roll_out")), secs=0.5, timeout=8)
        n_legs = len(legs())
        e.restart()
        e.login()
        assert (e.st(gid).roll or {}).get("state") == "rolling" and e.st(gid).roll["done"] == 2
        e.step(4)
        assert len(legs()) == n_legs                                      # 還掛著的那一腳認得：不重送
        for _ in range(40):
            if e.st(gid).held_code == "TXFA7":
                break
            if not fill_leg():
                e.step(2)
        assert e.st(gid).held_code == "TXFA7" and e.q(gid) == 5
        assert any("轉倉完成" in a["text"] for a in e.snap()["alerts"])
        assert e.ex.net.get(("F", "TXFL6"), 0) == 0 and D[direction] * e.ex.net[("F", "TXFA7")] == 5
        outs = [o for o in legs() if o.role == "roll_out"]
        ins = [o for o in legs() if o.role == "roll_in"]
        assert sum(o.filled for o in outs) == 5 and sum(o.filled for o in ins) == 5   # 只建真的平掉的口數
        assert all(o.qty <= 2 for o in outs + ins)
    finally:
        e.close()
