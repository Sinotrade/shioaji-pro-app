"""C 組修正（時段、到期、除權息、重開後的別人成交）的正式測試；做多、做空都會發生的兩種都測。
- 提醒模式：13:25～13:30 沒開著也不會自己換月補回；13:25～13:30 中間改成提醒也會停（states-01）
- 結算日颱風休市：先不結算、提醒一次；重查合約換成順延後的最後交易日，時段跟著改；行事曆讀不到也先不結算（states-08）
- 結算歸 0 要等連上、同步、向券商更新過；近月還掛著的單等收盤後更新過才算失效；下個月合約只用券商列的（states-05）
- 夜盤過午夜：合約資料日期接受開盤那天或夜盤的交易日（states-04）
- 夜盤中打開只做日盤：這個夜盤的網格單刪掉、停損照夜盤檢查並出場（states-03）
- 除權息照原格價等確認：停損照換算後的價格，按「繼續（照原格價）」才回到原本的（states-06）
- 轉倉截止選停止：做到一半的這一筆先做完才停、提醒的口數對（states-09）
- 別人的成交：扣幾口存進帳本，重開後照樣扣、同一筆不重算；讀不到不當成 0（states-07）
- 換月、轉倉完成清掉 G3 接受過的差距；帳本退回備份時出清中的網格也暫停；G2／G3 自動解除時恢復底下的暫停（附帶）
"""
from __future__ import annotations

import dataclasses
import datetime as dt

import pytest

import engine_rig
from engine_rig import D, Rig, fut_spec, pos
from glite import expiry, exrights
from test_engine_expiry import at, erig, run_on, settle_books
from test_engine_expiry_roll import d_of, drive, legs, roll_spec, roll_state
from test_engine_exr import DAY2_OPEN, FakeLookup, ev, exr_alert, next_day, stock_rig
from test_engine_guard import alert_of, manual
from test_expiry import cx, fut, st0, to_batch

DIRS = ["long", "short"]
STOP_AT = dt.datetime(2026, 12, 16, 13, 25)


def far_orders(rig):
    return [(o.role, o.side, o.qty) for o in rig.placed() if o.code == "TXFA7"]


# ── states-01：提醒模式 ───────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_remind_restart_after_close_stops_settles_and_never_refills(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction, expiry="remind", remind_days=1))
    assert rig.q(gid) == 5
    rig.eng.stop()                                   # 13:25～13:30 程式沒開著
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 40))
    rig.eng = rig._new_engine()
    rig.login()
    rig.step(4)
    st = rig.st(gid)
    assert not st.active and st.extra.get("expired") and rig.q(gid) == 0
    assert not st.extra.get("refill") and rig.grid(gid)["status"] == "expired"
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23050)
    rig.step(4)
    assert far_orders(rig) == []


@pytest.mark.parametrize("direction", DIRS)
def test_switching_to_remind_between_1325_and_1330_stops_the_grid(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))           # 原本是結算換月
    rig.clock.set(at(13, 25, 1))
    rig.feed("TXFL6", 23000)
    rig.step(2)
    assert rig.st(gid).active and rig.st(gid).settle["state"] == "cancel"
    rig.clock.set(at(13, 27))
    spec = dict(rig.call("state")["grids"][0]["spec"])
    spec["expiry"] = "remind"
    assert rig.call("save_grid", spec=spec).get("ok")
    rig.step(2)
    st = rig.st(gid)
    assert not st.active and st.extra.get("expired")
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(3)
    assert rig.q(gid) == 0 and not rig.st(gid).extra.get("refill")
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23050)
    rig.step(4)
    assert far_orders(rig) == []


# ── states-08：結算日休市 ─────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_typhoon_settle_day_waits_for_the_new_last_trading_day(tmp_path, direction, monkeypatch):
    rig = erig(tmp_path, dt.datetime(2026, 12, 15, 13, 0, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction, day_only=True))
    assert rig.q(gid) == 5
    monkeypatch.setattr(engine_rig, "HOLIDAYS", engine_rig.HOLIDAYS | {dt.date(2026, 12, 16)})   # 12/16 颱風休市
    rig.broker.end_session()
    rig.clock.set(dt.datetime(2026, 12, 16, 13, 31, 0))
    rig.step(3)
    st = rig.st(gid)
    assert st.held_code == "TXFL6" and rig.q(gid) == 5 and not st.extra.get("refill")

    def closed_alerts():
        return [a for a in rig.snap()["alerts"] if a["grid"] == gid and "休市" in a["text"]]
    assert len(closed_alerts()) == 1
    rig.step(4)
    assert len(closed_alerts()) == 1                 # 只提醒一次
    rig.broker.roll_day()
    info = rig.broker._contracts["TXFL6"]            # 交易所公告：最後交易日順延到 12/17
    rig.broker._contracts["TXFL6"] = dataclasses.replace(info, last_trading_date=dt.date(2026, 12, 17))
    rig.clock.set(dt.datetime(2026, 12, 17, 8, 44, 10))
    rig.step(3)                                      # 休市後第一次時段準備：重查合約
    st = rig.st(gid)
    assert st.extra.get("held_ltd") == "2026-12-17"
    w = rig.eng._ph[gid].window
    assert w is not None and w.sid == "2026-12-17_FD" and w.end == dt.datetime(2026, 12, 17, 13, 30)
    settle_books(rig, "TXFL6")
    rig.clock.set(dt.datetime(2026, 12, 17, 13, 31, 0))
    rig.step(4)
    assert rig.q(gid) == 0 and rig.st(gid).held_code == "TXFA7"


def test_unreadable_calendar_on_settle_day_does_not_settle(tmp_path):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec("long"))
    rig.eng._cal = lambda d: None if d == dt.date(2026, 12, 16) else engine_rig.trading_day(d)
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 31))
    rig.step(4)
    assert rig.q(gid) == 5 and rig.st(gid).held_code == "TXFL6"


# ── states-05：結算歸 0 前要等的 ──────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_settle_waits_for_connection_and_refresh_after_restart(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))
    rig.eng.stop()
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 40))
    rig.eng = rig._new_engine()
    rig.step(3)                                      # 還沒連上：不結算、不換月
    st = rig.st(gid)
    assert rig.q(gid) == 5 and st.held_code == "TXFL6" and not st.extra.get("refill")
    assert rig.eng._next_code(gid, "TXFL6", rig.clock()) == ""   # 沒連上不拿商品表猜下個月
    rig.login()
    rig.step(2)
    assert rig.q(gid) == 0 and rig.st(gid).held_code == "TXFA7"


@pytest.mark.parametrize("direction", DIRS)
def test_working_near_order_waits_for_a_refresh_after_the_close(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))
    rig.clock.set(at(13, 25, 1))
    rig.feed("TXFL6", 23000)
    rig.step(3)
    o = next(x for x in rig.placed("grid") if x.code == "TXFL6" and x.cancelled > 0 and x.filled == 0)
    o.state, o.cancelled = "working", 0              # 刪單回報沒到：引擎還當它掛著，券商那邊同步也看不到它
    rig.broker.sync_orders = lambda kinds, refresh=False, manual=False: []
    rig.eng._sync(rig.clock(), refresh=True, kinds=["future"], why="測試", force=True)   # 收盤前向券商更新過一次
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(1)
    assert rig.q(gid) == 5 and rig.st(gid).held_code == "TXFL6"
    assert any("向券商更新" in n for n in rig.grid(gid)["notes"])
    rig.step(4)
    assert o.state == "done" and rig.q(gid) == 0 and rig.st(gid).held_code == "TXFA7"


def test_next_month_only_from_the_broker_list(tmp_path):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec("long"))
    rig.broker.futures_contracts = lambda root: []   # 列不出來：等，不用商品表
    rig.eng._clist.clear()
    assert rig.eng._next_code(gid, "TXFL6", rig.clock()) == ""
    del rig.broker.futures_contracts                 # 券商根本沒有列合約的功能（紙上撮合）：才用商品表
    rig.eng._clist.clear()
    assert rig.eng._next_code(gid, "TXFL6", rig.clock()) != ""


# ── states-04：夜盤的合約資料日期 ──────────────────────────────────────────

def test_contract_days_follow_the_session(tmp_path):
    e = Rig(tmp_path).eng
    d2, d3 = dt.date(2026, 12, 2), dt.date(2026, 12, 3)
    assert e._contract_days("TXF", dt.datetime(2026, 12, 2, 10, 0)) == {d2}
    assert e._contract_days("TXF", dt.datetime(2026, 12, 2, 20, 0)) == {d2, d3}
    assert e._contract_days("TXF", dt.datetime(2026, 12, 3, 0, 30)) == {d2, d3}
    assert e._contract_days("TXF", dt.datetime(2026, 12, 5, 1, 0)) == {dt.date(2026, 12, 4), dt.date(2026, 12, 7)}


@pytest.mark.parametrize("direction", DIRS)
@pytest.mark.parametrize("upd,ok", [(dt.date(2026, 12, 2), True), (dt.date(2026, 12, 3), True),
                                    (dt.date(2026, 12, 1), False)])
def test_night_prep_after_midnight_accepts_open_day_or_trade_day(tmp_path, direction, upd, ok):
    rig = Rig(tmp_path, now=dt.datetime(2026, 12, 3, 0, 30, 0))
    rig.broker.set_update_date(upd)
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.eng._prepped.get(gid) == ("2026-12-02_FN" if ok else None)
    far = rig.eng._code_info("TXFA7", rig.clock())
    assert (far is not None) == ok


# ── states-03：夜盤中打開只做日盤 ─────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_day_only_at_night_cancels_night_orders_and_keeps_the_stop(tmp_path, direction):
    sp = "21800" if direction == "long" else "24200"
    rig = Rig(tmp_path, now=dt.datetime(2026, 12, 2, 15, 0, 5))
    rig.login()
    gid = rig.save(fut_spec(direction, stop_on=True, stop_price=sp))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(6)
    assert rig.working("TXFL6") and rig.q(gid) == 5
    rig.clock.set(dt.datetime(2026, 12, 2, 20, 0, 0))
    rig.feed("TXFL6", 23000)
    rig.step(2)
    spec = dict(rig.call("state")["grids"][0]["spec"])
    spec["day_only"] = True
    assert rig.call("save_grid", spec=spec).get("ok")
    rig.step(4)
    assert rig.working("TXFL6") == [] and rig.st(gid).active and rig.q(gid) == 5
    rig.feed("TXFL6", 21700 if direction == "long" else 24300)   # 夜盤剩下的時間跌破（漲破）停損價
    rig.step(10)
    st = rig.st(gid)
    stops = rig.placed("stop")
    assert st.stop is not None and stops and all(o.session == "2026-12-02_FN" for o in stops)
    assert rig.net("TXFL6") == 0 and rig.q(gid) == 0


# ── states-06：除權息照原格價等確認時的停損 ───────────────────────────────

def test_keep_mode_stop_uses_the_converted_price_while_waiting(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("12")]))           # 現金股利 12：180 → 168
    rig, gid = stock_rig(tmp_path, lk, exr_mode="keep", stop_on=True, stop_price="169")
    next_day(rig, "168")
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "keep" and rig.eng._grids[gid].stop_price == D("169")
    adj = rig.eng._eff_stop(gid)
    assert adj is not None and adj < D("168")
    rig.clock.set(DAY2_OPEN)
    rig.feed("2317", "168")
    rig.step(4)
    assert rig.st(gid).stop is None and rig.placed("stop") == []   # 除息跳空不是虧損
    rig.feed("2317", str(adj - 1))
    rig.step(4)
    assert rig.st(gid).stop is not None                            # 跌破換算後的停損價照樣觸發（暫停中也一樣）


def test_keep_mode_resume_goes_back_to_the_original_stop(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("12")]))
    rig, gid = stock_rig(tmp_path, lk, exr_mode="keep", stop_on=True, stop_price="169")
    next_day(rig, "168")
    rig.step(2)
    assert rig.eng._eff_stop(gid) < D("169")
    a = exr_alert(rig, gid)
    assert a is not None and a["actions"][0]["id"] == "resume"
    assert rig.call("alert_action", alert_id=a["id"], action="resume")["ok"]
    assert rig.eng._eff_stop(gid) == D("169")


# ── states-09：轉倉截止選停止 ─────────────────────────────────────────────

def test_roll_stop_close_first_builds_the_far_leg_for_what_was_closed():
    sp = fut(roll_deadline="stop", roll_lots=5)
    s, a = to_batch(st0(), sp)
    assert a.kind == "send" and a.leg == 1 and a.qty == 5
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_filled=3))
    assert b.kind == "stop_leg" and b.leg == 1                       # 平近月這一腳先停
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_final=True, leg_filled=3, q=2))
    assert b.kind == "send" and b.leg == 2 and b.qty == 3 and b.sure and b.code == "TXFA7"
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, q=2))
    assert b.kind == "wait" and s.phase == "rolling"
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_final=True, leg_filled=3, q=2))
    assert b.kind == "stopped" and s.done == 3
    assert "已轉 3 口" in b.text and "近月剩 2 口會結算" in b.text


def test_roll_stop_open_first_counts_the_far_lots_and_lets_near_settle():
    sp = fut(roll_deadline="stop", roll_lots=5, roll_order="open_first")
    s, a = to_batch(st0(), sp)
    assert a.leg == 1 and a.code == "TXFA7"
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_filled=2))
    assert b.kind == "stop_leg"
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_final=True, leg_filled=2, q=5))
    assert b.kind == "stopped" and s.done == 2 and "已轉 2 口" in b.text and "近月剩 5 口會結算" in b.text


def test_roll_stop_far_leg_short_is_reported():
    sp = fut(roll_deadline="stop", roll_lots=5)
    s, a = to_batch(st0(), sp)
    s, a = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=5))
    assert a.kind == "send" and a.leg == 2
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, q=0))
    assert b.kind == "wait" and s.forced                              # 遠月這一腳改一定成交的送法，做完才停
    s, b = expiry.roll_next(s, sp, cx(STOP_AT, stop_at=STOP_AT, leg_final=True, leg_filled=4, q=0))
    assert b.kind == "stopped" and s.done == 4
    assert "遠月少建 1 口" in b.text and "近月沒有剩下的部位" in b.text


@pytest.mark.parametrize("direction", DIRS)
def test_roll_stop_mid_batch_finishes_the_far_leg_then_stops(tmp_path, direction):
    far_px = {"roll_px_buy": "bid2"} if direction == "long" else {"roll_px_sell": "ask2"}   # 建遠月那一腳碰不到
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = rig.save(roll_spec(direction, roll_days=0, roll_time="13:24", roll_deadline="stop", roll_lots=5,
                             roll_chase="wait", **far_px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFA7", 23050)
    rig.clock.set(at(13, 24, 1))
    assert drive(rig, gid, lambda r: any(o.role == "roll_in" for o in legs(r, gid)), n=60)
    rig.clock.set(at(13, 25, 1))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "stopped", n=20)
    d = d_of(direction)
    assert d * rig.net("TXFL6") == 0 and d * rig.net("TXFA7") == 5
    ins = [o for o in legs(rig, gid) if o.role == "roll_in" and o.filled]
    assert ins and ins[-1].price_type == "MKP" and ins[-1].order_type == "IOC"   # 改一定成交的送法
    st = rig.st(gid)
    assert not st.active and st.extra.get("expired")
    texts = [a["text"] for a in rig.snap()["alerts"] if a["grid"] == gid]
    assert any("已轉 5 口" in t and "近月沒有剩下的部位" in t for t in texts)


@pytest.mark.parametrize("direction", DIRS)
def test_roll_finishing_after_the_near_close_keeps_the_far_lots(tmp_path, direction):
    """近月收盤後遠月那一腳才成交、這一輪轉完換到遠月：同一輪不能再拿近月的結算日把遠月的口數歸 0。"""
    far_px = {"roll_px_buy": "bid2"} if direction == "long" else {"roll_px_sell": "ask2"}
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = rig.save(roll_spec(direction, roll_days=0, roll_time="13:29", roll_lots=5, roll_chase="wait", **far_px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFA7", 23050)
    rig.clock.set(at(13, 29, 1))
    assert drive(rig, gid, lambda r: any(o.role == "roll_in" for o in legs(r, gid)), n=60)
    far_in = next(o for o in legs(rig, gid) if o.role == "roll_in")
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    assert roll_state(rig, gid) == "rolling"                     # 遠月那一腳還掛著
    rig.eng._sync(rig.clock(), refresh=True, kinds=["future"], why="測試", force=True)   # 收盤後向券商更新過
    rig.feed("TXFA7", far_in.price)                              # 收盤後遠月那一腳成交
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", n=20, far=int(far_in.price))
    rig.step(4)
    d = d_of(direction)
    st = rig.st(gid)
    assert st.held_code == "TXFA7" and rig.q(gid) == 5 and d * rig.net("TXFA7") == 5


# ── states-07：別人的成交扣幾口存進帳本 ───────────────────────────────────

def foreign_paused(tmp_path, direction, n=2):
    long = direction == "long"
    rig = Rig(tmp_path, positions=[pos("TXFL6", 3, "Buy" if long else "Sell")])   # 帳上另外有 3 口別的部位
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    manual(rig, "Sell" if long else "Buy", n, 22000 if long else 24000)   # 使用者自己平掉網格的 n 口
    rig.step(2)
    p = rig.st(gid).paused
    assert p and p["kind"] == "foreign" and p["close"] == n
    return rig, gid


@pytest.mark.parametrize("direction", DIRS)
def test_foreign_lots_survive_a_restart_and_keep_adding(tmp_path, direction):
    long = direction == "long"
    rig, gid = foreign_paused(tmp_path, direction)
    rig.restart()                                    # 同一天重開：同步又看到那一筆，不能再算一次
    rig.login()
    rig.step(3)
    assert rig.st(gid).paused["close"] == 2
    manual(rig, "Sell" if long else "Buy", 1, 22000 if long else 24000)
    rig.step(2)
    a = alert_of(rig, gid)
    assert "扣掉 3" in next(x["label"] for x in a["actions"] if x["id"] == "mine")
    q0 = rig.q(gid)
    r = rig.call("alert_action", alert_id=a["id"], action="mine")
    assert r["ok"] and rig.q(gid) == q0 - 3 and rig.st(gid).paused is None


@pytest.mark.parametrize("direction", DIRS)
def test_foreign_mine_without_a_saved_count_is_refused(tmp_path, direction):
    rig, gid = foreign_paused(tmp_path, direction)
    rig.eng._foreign.clear()
    rig.st(gid).paused.pop("close")                  # 舊版帳本：沒有存扣幾口
    a = alert_of(rig, gid)
    q0 = rig.q(gid)
    r = rig.call("alert_action", alert_id=a["id"], action="mine")
    assert not r["ok"] and "校正部位" in r["error"]
    assert rig.q(gid) == q0 and rig.st(gid).paused["kind"] == "foreign"


# ── 附帶：G3 差距、帳本備份、暫停輕重 ─────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_switch_month_clears_the_accepted_g3_gap(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = run_on(rig, fut_spec(direction))
    rig.st(gid).acct_ack = 2
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(3)
    assert rig.st(gid).held_code == "TXFA7" and rig.st(gid).acct_ack == 0


@pytest.mark.parametrize("direction", DIRS)
def test_roll_done_clears_the_accepted_g3_gap(tmp_path, direction):
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = rig.save(roll_spec(direction, roll_days=0, roll_time="13:10", roll_lots=5))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.st(gid).acct_ack = 2
    rig.clock.set(at(13, 10, 1))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", n=120)
    assert rig.st(gid).held_code == "TXFA7" and rig.st(gid).acct_ack == 0


@pytest.mark.parametrize("direction", DIRS)
def test_corrupt_ledger_pauses_a_stopped_grid_that_is_still_exiting(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    st = rig.st(gid)
    st.active = False
    st.exit = {"state": "cancel", "at": "2026-12-02T09:00:05", "run": None}
    rig.eng._save_ledger_now()
    rig.eng._save_ledger_now()                       # 備份也是出清中
    rig.eng.stop()
    (rig.eng._sdir() / "ledger.json").write_bytes(b"{ broken")
    rig.eng = rig._new_engine()
    rig.login()
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)
    rig.step(4)
    st = rig.st(gid)
    assert st.from_bak and st.exit is not None and st.paused and st.paused["kind"] == "from_bak"
    assert rig.broker.stats["place_calls"] == n      # 請人核對前不照備份的部位出清


@pytest.mark.parametrize("heavy", ["g2", "g3"])
@pytest.mark.parametrize("direction", DIRS)
def test_auto_unpause_restores_the_foreign_pause_under_it(tmp_path, direction, heavy):
    rig, gid = foreign_paused(tmp_path, direction)
    data = {"avail": 3, "gap": 2} if heavy == "g3" else None
    rig.eng._pause(gid, heavy, "比較重的暫停", rig.clock(), data=data)
    p = rig.st(gid).paused
    assert p["kind"] == heavy and p["under"]["kind"] == "foreign" and p["under"]["close"] == 2
    rig.eng._unpause(gid, "自動恢復", restore=True)  # G2／G3 讀到部位對了
    rig.step(1)                                      # 快照（提醒）是每一輪結束才更新
    p = rig.st(gid).paused
    assert p and p["kind"] == "foreign" and p["close"] == 2
    a = alert_of(rig, gid)
    assert any(x["id"] == "mine" and "扣掉 2" in x["label"] for x in a["actions"])
    q0 = rig.q(gid)
    assert rig.call("alert_action", alert_id=a["id"], action="mine")["ok"] and rig.q(gid) == q0 - 2


@pytest.mark.parametrize("direction", DIRS)
def test_foreign_fill_during_a_g2_pause_is_kept_under_it(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, positions=[pos("TXFL6", 3, "Buy" if long else "Sell")])
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.eng._pause(gid, "g2", "反方向部位", rig.clock())
    manual(rig, "Sell" if long else "Buy", 2, 22000 if long else 24000)
    rig.step(2)
    p = rig.st(gid).paused
    assert p["kind"] == "g2" and p["under"]["kind"] == "foreign" and p["under"]["close"] == 2
    rig.eng._unpause(gid, "", restore=True)
    assert rig.st(gid).paused["kind"] == "foreign" and rig.st(gid).paused["close"] == 2
