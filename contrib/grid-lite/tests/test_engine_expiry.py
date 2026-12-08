"""引擎：期貨到期——結算換月（settle）與提醒（remind）（DESIGN §8.1、§8.3、§16 的 11），做多、做空各一份。紙上撮合＋假時鐘。
TXFL6（12 月）12/16（三）結算；下個月 TXFA7。紙上撮合沒有結算：13:30 以後測試自己把近月部位拿掉（settle_books）。
這個檔也放到期測試共用的小工具（erig、settle_books、q_target…），轉倉的測試（test_engine_expiry_roll.py）從這裡拿。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import D, Rig, fut_spec, pos
from glite import core
from glite.models import KIND_FUTURE
from glite.ticks import TickRule

DIRS = ["long", "short"]
SETTLE = dt.date(2026, 12, 16)
FUT_ROWS = [
    {"code": "TXFR1", "root": "TXF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
    {"code": "TXFL6", "root": "TXF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
    {"code": "TX1A7", "root": "TXF", "delivery_month": "202612W4", "last_trading_date": "2026-12-23"},  # 週契約（不是 6 碼月份）
    {"code": "TX1L6", "root": "TX1", "delivery_month": "202612", "last_trading_date": "2026-12-09"},     # 商品根第三碼是數字
    {"code": "TXFA7", "root": "TXF", "delivery_month": "202701", "last_trading_date": "2027-01-20"},
    {"code": "TXFB7", "root": "TXF", "delivery_month": "202702", "last_trading_date": "2027-02-17"},
]


def at(h, m, s=0, day=16):
    return dt.datetime(2026, 12, day, h, m, s)


def erig(tmp_path, now, **kw):
    """到期測試用的裝置：券商會列 TXF 的合約（含連續代號、週契約、別的商品根，引擎要自己排除）。"""
    rig = Rig(tmp_path, now=now, **kw)
    rig.list_calls = []

    def futures_contracts(root):
        rig.list_calls.append(root)
        return [dict(r) for r in FUT_ROWS if r["root"][:2] == str(root)[:2]]
    rig.broker.futures_contracts = futures_contracts
    return rig


def settle_books(rig, code):
    """交易所 13:30 結算：紙上撮合的近月部位拿掉、掛著的單失效。"""
    rig.broker.end_session(codes=[code])
    for k in [k for k in rig.broker._books if k[1] == code]:
        del rig.broker._books[k]


def q_target(rig, gid, price):
    spec = rig.eng._grids[gid]
    levels = core.build_levels(spec, TickRule(fixed=D("1"), name="TXF"))
    return core.target(spec, core.cell(levels, D(str(price)), spec.direction))


def run_on(rig, spec, price=23000, code="TXFL6"):
    gid = rig.save(spec)
    rig.feed(code, price)
    rig.start(gid)
    rig.step(4)
    return gid


def live_on(rig, gid, code, roles=None):
    return [o for o in rig.eng._grid_orders(gid, live_only=True)
            if o.code == code and (roles is None or o.role in roles)]


# ── 結算換月（settle） ─────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_settle_cancels_at_1325_zeroes_at_close_and_refills_next_session(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))
    assert rig.q(gid) == 5 and rig.working("TXFL6")
    g = rig.grid(gid)["expiry"]
    assert g["mode"] == "settle" and g["settle_date"] == "2026-12-16" and g["state"] == "idle"
    rig.clock.set(at(13, 25, 1))
    rig.feed("TXFL6", 23000)
    rig.step(2)
    assert rig.working("TXFL6") == []                        # 13:25 刪掉近月的網格單
    assert rig.grid(gid)["expiry"]["state"] == "settling"
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)
    rig.step(3)
    assert rig.broker.stats["place_calls"] == n              # 之後不送近月的新單
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    st = rig.st(gid)
    assert rig.q(gid) == 0 and st.held_code == "TXFA7"       # 13:30 收盤：帳本歸 0、換到下個月（不是週契約、不是連續代號）
    assert st.extra.get("refill") and not st.established and st.settle["state"] == "refill"
    assert rig.grid(gid)["expiry"]["state"] == "refill"
    rig.feed("TXFA7", 23050)
    rig.step(6)                                               # 13:30～13:45 遠月日盤還開著：不在這裡補
    assert not [o for o in rig.placed() if o.code == "TXFA7"]
    rig.clock.set(at(14, 59, 10))
    rig.step(3)                                               # 夜盤準備（試撮不送單）
    assert not [o for o in rig.placed() if o.code == "TXFA7"]
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23050)
    rig.step(4)
    inits = [o for o in rig.placed("initial") if o.code == "TXFA7"]
    assert inits and all(o.session == "2026-12-16_FN" for o in inits)
    want = q_target(rig, gid, 23050)
    assert rig.q(gid) == want == (4 if direction == "long" else 5)   # 補到新月份現價那一格
    assert abs(rig.net("TXFA7")) == want and rig.st(gid).established
    assert not rig.st(gid).extra.get("refill") and rig.st(gid).settle["state"] == "done"
    rig.step(2)
    assert live_on(rig, gid, "TXFA7", ("grid",))              # 新月份照常掛格子單
    assert rig.list_calls == ["TXF"]                          # 下個月合約是從券商列的（一天一次）


@pytest.mark.parametrize("direction", DIRS)
def test_settle_shift_spread_moves_bounds_stop_and_x(tmp_path, direction):
    sp = "21800" if direction == "long" else "24200"
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction, shift_on_roll="spread", stop_on=True, stop_price=sp))
    assert "TXFA7" in rig.broker.subscribed_codes()           # 結算日要平移：時段準備就訂遠月
    rig.clock.set(at(13, 25, 2))
    rig.book("TXFL6", 23000)                                  # 近月中價 23000
    rig.book("TXFA7", 23050, spread=2)                        # 遠月中價 23050
    rig.step(1)
    assert rig.st(gid).settle["shift"] == "50"
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    spec = rig.eng._grids[gid]
    assert (spec.lower, spec.upper, spec.stop_price) == (D("22050"), D("24050"), D(sp) + 50)
    assert rig.st(gid).shift["amount"] == "50" and rig.st(gid).shift["to"] == "TXFA7"
    saved = rig.call("state")["grids"][0]["spec"]
    assert saved["lower"] == "22050" and saved["upper"] == "24050"


@pytest.mark.parametrize("direction", DIRS)
def test_settle_without_shift_keeps_levels(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))
    rig.clock.set(at(13, 25, 2))
    rig.step(1)
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    spec = rig.eng._grids[gid]
    assert (spec.lower, spec.upper) == (D("22000"), D("24000")) and rig.st(gid).shift is None


@pytest.mark.parametrize("direction", DIRS)
def test_settle_after_restart_next_day(tmp_path, direction):
    """結算日沒開著（隔天才開）：帳本記的持有月份最後交易日認出已經到期 → 歸 0、換月、日盤一開始補回。"""
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction, day_only=True))
    rig.eng.stop()
    settle_books(rig, "TXFL6")
    rig.broker.roll_day()
    rig.clock.set(dt.datetime(2026, 12, 17, 8, 40, 0))
    rig.eng = rig._new_engine()
    rig.login()
    rig.step(3)
    st = rig.st(gid)
    assert rig.q(gid) == 0 and st.held_code == "TXFA7" and st.extra.get("refill")
    rig.clock.set(dt.datetime(2026, 12, 17, 8, 45, 5))
    rig.feed("TXFA7", 23000)
    rig.step(4)
    assert rig.q(gid) == 5 and abs(rig.net("TXFA7")) == 5


@pytest.mark.parametrize("direction", DIRS)
def test_settle_keeps_the_keep_and_refills_it(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction, keep=2, px_buy="mkp", px_sell="mkp"))
    assert rig.q(gid) == 7
    rig.clock.set(at(13, 25, 2))
    rig.step(1)
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    assert rig.q(gid) == 0 and rig.st(gid).settle["q"] == 7    # 保留的也跟著結算
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23000)
    rig.step(4)
    assert rig.q(gid) == 7                                      # 補回時保留量一起補


def test_stopped_grid_still_zeroes_at_expiry(tmp_path):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec("long"))
    rig.call("stop_grid", id=gid)
    rig.step(3)
    assert rig.q(gid) == 5 and not rig.st(gid).active
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    st = rig.st(gid)
    assert rig.q(gid) == 0 and st.held_code == ""                # 沒在跑：帳本歸 0、下次開始重新找合約
    assert not st.extra.get("refill")
    rig.clock.set(at(15, 0, 5))
    rig.step(3)
    assert not [o for o in rig.placed() if o.code == "TXFA7"]


# ── 提醒（remind） ────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_remind_each_session_then_stops_at_1325_and_zeroes(tmp_path, direction):
    rig = erig(tmp_path, at(9, 0, day=14))
    rig.login()
    gid = run_on(rig, fut_spec(direction, expiry="remind", remind_days=1))
    assert not any("結算" in a["text"] for a in rig.snap()["alerts"])   # 12/14 還不到（結算日前 1 個交易日起）
    rig.broker.end_session()
    rig.clock.set(at(14, 59, 10, day=14))
    rig.step(2)                                                       # 12/14 夜盤算 12/15 的交易日
    al = [a for a in rig.snap()["alerts"] if a["grid"] == gid and "12/16 結算" in a["text"]]
    assert len(al) == 1
    first_ts = al[0]["ts"]
    rig.broker.end_session()
    rig.clock.set(at(8, 44, 10, day=15))
    rig.step(2)
    al = [a for a in rig.snap()["alerts"] if a["grid"] == gid and "12/16 結算" in a["text"]]
    assert len(al) == 1 and al[0]["ts"] != first_ts                  # 每個時段開始提醒一次（同一則更新）
    rig.broker.end_session()
    rig.clock.set(at(13, 0, 0))
    rig.feed("TXFL6", 23000)
    rig.step(3)
    assert rig.st(gid).active
    rig.clock.set(at(13, 25, 1))
    rig.step(3)
    st = rig.st(gid)
    assert not st.active and st.extra.get("expired")
    assert rig.working("TXFL6") == []
    g = rig.grid(gid)
    assert g["status"] == "expired" and "到期停止" in g["status_text"]
    assert g["expiry"]["state"] == "expired"
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    assert rig.q(gid) == 0 and rig.st(gid).held_code == ""
    rig.clock.set(at(15, 0, 5))
    rig.step(3)
    assert not [o for o in rig.placed() if o.code == "TXFA7"]           # 不會自己換月
    r = rig.call("start_grid", id=gid)                                # 要繼續做：按開始（照 §6 補）
    if "need_confirm" in r:
        r = rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"] and not rig.st(gid).extra.get("expired")


def test_snapshot_expiry_text_for_each_mode(tmp_path):
    rig = erig(tmp_path, at(9, 0, day=2))
    rig.login()
    g1 = rig.save(fut_spec("long"))
    g2 = rig.save(fut_spec("long", expiry="roll", roll_days=2))
    g3 = rig.save(fut_spec("short", expiry="remind"))
    rig.feed("TXFL6", 23000)
    for g in (g1, g2, g3):
        rig.start(g)
    rig.step(3)
    ex = {g["id"]: g["expiry"] for g in rig.snap()["grids"]}
    assert ex[g1]["text"].startswith("12/16 結算：照結算價結算")
    assert ex[g2]["roll_start"] == "2026-12-14T09:00:00" and "12/14 09:00 起轉倉" in ex[g2]["text"]
    assert ex[g3]["mode"] == "remind" and ex[g3]["state"] == "idle"
    assert all(set(x) == {"mode", "settle_date", "roll_start", "state", "text"} for x in ex.values())


def test_next_month_comes_from_the_broker_list_not_letters(tmp_path):
    """下個月合約照券商列的交割月份排（例：TXFA7 不在清單、只有 TXFB7 → 換到 TXFB7）；列不出來就等、不猜。"""
    from engine_rig import fut_info
    rig = erig(tmp_path, at(13, 0))
    rig.broker.add_contract(fut_info("TXF", "TXFB7", ref="23100", ltd=dt.date(2027, 2, 17), month="202702",
                                     query="TXFB7"))
    rows = [r for r in FUT_ROWS if r["code"] != "TXFA7"]
    rig.broker.futures_contracts = lambda root: [dict(r) for r in rows]
    rig.login()
    gid = run_on(rig, fut_spec("long"))
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    assert rig.st(gid).held_code == "TXFB7"


def test_list_failure_waits_instead_of_guessing(tmp_path):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec("long"))

    def boom(root):
        raise RuntimeError("列不出來")
    rig.broker.futures_contracts = boom
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(3)
    st = rig.st(gid)
    assert rig.q(gid) == 0 and st.held_code == "TXFL6" and st.settle["state"] == "settled"   # 歸 0 了，換月先等
    assert not [o for o in rig.placed() if o.code != "TXFL6"]


def test_positions_in_other_grids_month_are_not_touched(tmp_path):
    """帳上原本就有遠月部位（別人的）：換月補回只補網格自己的量。"""
    rig = erig(tmp_path, at(13, 0), positions=[pos("TXFA7", 3, "Buy")])
    rig.login()
    gid = run_on(rig, fut_spec("long", px_buy="mkp", px_sell="mkp"))
    rig.clock.set(at(13, 25, 2))
    rig.step(1)
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23000)
    rig.step(4)
    assert rig.q(gid) == 5 and rig.net("TXFA7", KIND_FUTURE) == 8
