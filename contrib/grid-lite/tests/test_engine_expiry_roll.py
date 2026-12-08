"""引擎：自動轉倉（DESIGN §8.2、§16 的 11 與 10 裡的「轉倉中停損」），做多、做空各一份。紙上撮合＋假時鐘。
近月 TXFL6（12/16 結算）→ 遠月 TXFA7。轉倉從 12/14（結算日前 2 個交易日）10:00 起。
涵蓋：條件四種、once／each、兩種順序、只建真的平掉的口數、成交後隔 roll_gap_secs 送下一筆、自己的送單價格與追價、截止三種
（settle／force／stop）、轉倉中停損、重開續轉、送出後當機不重送、帳上沒有的不轉、兩個網格同月份、prepare 只讀一次帳上部位、
遠月合約每個時段重查、指定日期用過就清。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import D, fut_spec
from glite.models import KIND_FUTURE, PositionRow
from test_engine_expiry import at, erig, settle_books

DIRS = ["long", "short"]


def roll_spec(direction, **kw):
    d = dict(expiry="roll", roll_days=2, roll_time="10:00", roll_lots=2, roll_gap_secs=5)
    d.update(kw)
    return fut_spec(direction, **d)


def boot(tmp_path, direction, near=23000, far=23050, **kw):
    rig = erig(tmp_path, at(9, 30, day=14))
    rig.login()
    gid = rig.save(roll_spec(direction, **kw))
    rig.feed("TXFL6", near)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFA7", far)
    return rig, gid


def both(rig, near=23000, far=23050):
    rig.feed("TXFL6", near)
    rig.feed("TXFA7", far)


def roll_state(rig, gid):
    return (rig.st(gid).roll or {}).get("state")


def drive(rig, gid, until, n=120, near=23000, far=23050):
    """一直餵兩個月份的價格、跑一輪，直到 until(rig) 成立（最多 n 輪）。"""
    for _ in range(n):
        if until(rig):
            return True
        both(rig, near, far)
        rig.step(1)
    return until(rig)


def legs(rig, gid):
    return [o for o in rig.placed() if o.grid_id == gid and o.role in ("roll_out", "roll_in")]


def sides(direction):
    return ("Sell", "Buy") if direction == "long" else ("Buy", "Sell")   # (平近月, 建遠月)


def d_of(direction):
    return 1 if direction == "long" else -1


# ── 基本流程、順序、間隔 ───────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_roll_close_first_moves_all_lots_with_gap(tmp_path, direction):
    rig, gid = boot(tmp_path, direction)
    assert rig.q(gid) == 5
    rig.clock.set(at(9, 59, 50, day=14))
    both(rig)
    rig.step(2)
    assert roll_state(rig, gid) == "idle" and not legs(rig, gid)          # 還沒到開始時間
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    out_side, in_side = sides(direction)
    ls = legs(rig, gid)
    outs = [o for o in ls if o.role == "roll_out"]
    ins = [o for o in ls if o.role == "roll_in"]
    assert [o.qty for o in outs] == [2, 2, 1] and [o.qty for o in ins] == [2, 2, 1]
    assert all(o.code == "TXFL6" and o.side == out_side and o.cond == "Cover" for o in outs)
    assert all(o.code == "TXFA7" and o.side == in_side and o.cond == "New" for o in ins)
    for a, b in zip(outs, ins):
        assert a.created <= b.created                                     # 先平近月再建遠月
    t = [dt.datetime.fromisoformat(o.created) for o in outs]
    assert all((t[i + 1] - t[i]).total_seconds() >= 5 for i in range(2))  # 兩腳都成交後隔 5 秒才送下一筆
    st = rig.st(gid)
    assert st.held_code == "TXFA7" and st.established and st.active
    d = d_of(direction)
    assert rig.net("TXFL6") == 0 and d * rig.net("TXFA7") == 5 and rig.q(gid) == 5
    assert any("轉倉完成" in a["text"] for a in rig.snap()["alerts"])
    rig.step(4)
    assert [o for o in rig.eng._grid_orders(gid, live_only=True) if o.role == "grid" and o.code == "TXFA7"]   # 遠月照常交易
    assert rig.grid(gid)["expiry"]["state"] == "idle"                     # 下一個月份的轉倉從頭等
    assert "已轉倉到 TXFA7" in rig.grid(gid)["expiry"]["text"]


@pytest.mark.parametrize("direction", DIRS)
def test_roll_open_first_builds_far_before_closing_near(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, roll_order="open_first", roll_lots=5)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    ls = legs(rig, gid)
    assert [o.role for o in ls] == ["roll_in", "roll_out"]
    assert ls[0].code == "TXFA7" and ls[1].code == "TXFL6" and ls[0].qty == ls[1].qty == 5
    assert rig.net("TXFL6") == 0 and d_of(direction) * rig.net("TXFA7") == 5


@pytest.mark.parametrize("direction", DIRS)
def test_roll_only_builds_what_was_actually_closed(tmp_path, direction):
    """第 1 腳只成交 1 口（範圍市價、不追）：第 2 腳只建 1 口；第 1 腳沒做完 → 轉倉停下來（網格停、提醒）。"""
    px = {"roll_px_sell": "mkp"} if direction == "long" else {"roll_px_buy": "mkp"}
    rig, gid = boot(tmp_path, direction, roll_chase="wait", **px)
    rig.broker.rules["market_fill"] = {"TXFL6": [1]}
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "stuck")
    ls = legs(rig, gid)
    outs = [o for o in ls if o.role == "roll_out"]
    ins = [o for o in ls if o.role == "roll_in"]
    assert sum(o.filled for o in outs) == 1 and [o.qty for o in ins] == [1]
    d = d_of(direction)
    assert d * rig.net("TXFL6") == 4 and d * rig.net("TXFA7") == 1         # 兩個月份的口數對得起來
    st = rig.st(gid)
    assert not st.active and rig.grid(gid)["status"] == "stuck"
    assert any("第 1 腳只成交" in a["text"] for a in rig.snap()["alerts"])


@pytest.mark.parametrize("direction", DIRS)
def test_roll_uses_its_own_price_settings_and_chase(tmp_path, direction):
    """轉倉兩腳用自己的送單價格（委買2／委賣2 碰不到成交價）與追價（5 秒刪單、照新的五檔重掛）。"""
    px = ({"roll_px_sell": "ask2"} if direction == "long" else {"roll_px_buy": "bid2"})
    rig, gid = boot(tmp_path, direction, roll_chase_secs=5, roll_chase_max=1, roll_lots=5, **px)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: bool([o for o in legs(r, gid) if o.role == "roll_out"]), n=40)
    first = [o for o in legs(rig, gid) if o.role == "roll_out"][0]
    assert first.price == (D("23002") if direction == "long" else D("22998")) and first.state == "working"
    for _ in range(14):                                                    # 5 秒後刪單、重掛（追 1 次）
        both(rig)
        rig.step(1)
    outs = [o for o in legs(rig, gid) if o.role == "roll_out"]
    assert len(outs) == 2 and outs[0].cancel_requested and outs[1].chase == 1
    assert not [o for o in legs(rig, gid) if o.role == "roll_in"]          # 第 1 腳沒成交：還沒建遠月


# ── 條件四種、once／each ──────────────────────────────────────────────────

def cond_case(cond, direction, ok):
    """(近月價, 遠月價)：條件不成立／成立。book 的委買1＝價−1、委賣1＝價+1。"""
    if cond == "cost":            # 做多：遠月委賣1 − 近月委買1；做空：近月委賣1 − 遠月委買1；N＝20
        if direction == "long":
            return (23000, 23010) if ok else (23000, 23080)
        return (23000, 22990) if ok else (23000, 22950)
    if cond == "diff":            # 遠月成交價 − 近月成交價 ≤ 20
        return (23000, 23010) if ok else (23000, 23080)
    return (23000, 23015) if ok else (23000, 22900)    # abs：相差 ≤ 20


@pytest.mark.parametrize("cond", ["cost", "diff", "abs"])
@pytest.mark.parametrize("direction", DIRS)
def test_roll_condition_waits_until_it_holds(tmp_path, direction, cond):
    rig, gid = boot(tmp_path, direction, roll_cond=cond, roll_n="20", roll_lots=5)
    n0, f0 = cond_case(cond, direction, False)
    rig.clock.set(at(10, 0, 1, day=14))
    for _ in range(20):
        both(rig, n0, f0)
        rig.step(1)
    assert roll_state(rig, gid) == "watch" and not legs(rig, gid)          # 條件不成立：只看不轉
    g = rig.grid(gid)["expiry"]
    assert g["state"] == "watch" and "還沒到" in g["text"]
    assert [o for o in rig.eng._grid_orders(gid, live_only=True) if o.role == "grid"]   # 等條件時網格照常
    n1, f1 = cond_case(cond, direction, True)
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", near=n1, far=f1)
    assert rig.net("TXFL6") == 0


def test_roll_none_starts_right_away(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_cond="none")
    rig.clock.set(at(10, 0, 1, day=14))
    both(rig, 23000, 23500)                                                # 價差多大都轉
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", far=23500)


@pytest.mark.parametrize("direction", DIRS)
def test_roll_each_rechecks_before_every_batch(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, roll_cond="diff", roll_n="20", roll_check="each", roll_lots=2)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: len([o for o in legs(r, gid) if o.role == "roll_in" and o.filled]) == 1,
                 near=23000, far=23010)
    for _ in range(30):                                                    # 價差變大：停在一半等
        both(rig, 23000, 23100)
        rig.step(1)
    assert len([o for o in legs(rig, gid) if o.role == "roll_in"]) == 1 and roll_state(rig, gid) == "rolling"
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", near=23000, far=23010)
    assert [o.qty for o in legs(rig, gid) if o.role == "roll_in"] == [2, 2, 1]


def test_roll_once_does_not_recheck(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_cond="diff", roll_n="20", roll_check="once", roll_lots=2)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolling", near=23000, far=23010)
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", near=23000, far=23100)   # 開始後照拆單轉完


# ── 帳上部位、重開、兩個網格 ───────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_roll_moves_only_what_the_account_has(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, roll_lots=5)
    reads = []
    real = rig.broker.positions

    def fake(kind, manual=False):
        reads.append(rig.clock())
        rows = [r for r in real(kind, manual=manual) if r.code != "TXFL6"]
        return rows + [PositionRow(kind=KIND_FUTURE, code="TXFL6", direction="Buy" if direction == "long" else "Sell",
                                   qty=3)]
    rig.broker.positions = fake
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: bool(r.st(gid).paused), n=40)
    for _ in range(4):
        both(rig)
        rig.step(1)
    st = rig.st(gid)
    assert st.paused["kind"] == "g3" and st.roll["total"] == 3 and not legs(rig, gid)   # 帳本比帳上多：先暫停問人
    assert len(reads) == 1                                                  # prepare 讀一次帳上部位
    a = next(a for a in rig.snap()["alerts"] if a["grid"] == gid and a["actions"][0]["id"] == "calibrate")
    assert rig.call("alert_action", alert_id=a["id"], action="accept")["ok"]   # 接受差距：轉倉照帳上的量轉
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    ins = [o for o in legs(rig, gid) if o.role == "roll_in"]
    outs = [o for o in legs(rig, gid) if o.role == "roll_out"]
    assert sum(o.qty for o in ins) == 3 and sum(o.qty for o in outs) == 3     # 帳上只有 3 口：只轉 3 口
    assert len(reads) == 1


@pytest.mark.parametrize("direction", DIRS)
def test_roll_stuck_when_account_has_nothing(tmp_path, direction):
    rig, gid = boot(tmp_path, direction)
    rig.broker.positions = lambda kind, manual=False: []
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "stuck")
    assert not legs(rig, gid) and not rig.st(gid).active
    assert any("帳上沒有可以轉的部位" in a["text"] for a in rig.snap()["alerts"])


@pytest.mark.parametrize("direction", DIRS)
def test_roll_restart_continues_from_done(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, roll_lots=1, roll_gap_secs=10)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: (r.st(gid).roll or {}).get("done") == 2)
    rig.restart()
    rig.login()
    assert roll_state(rig, gid) == "rolling" and rig.st(gid).roll["done"] == 2
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    ins = [o for o in legs(rig, gid) if o.role == "roll_in"]
    outs = [o for o in legs(rig, gid) if o.role == "roll_out"]
    assert [o.qty for o in ins] == [1] * 5 and [o.qty for o in outs] == [1] * 5   # 重開不重送、照 done 續轉
    assert rig.net("TXFL6") == 0 and d_of(direction) * rig.net("TXFA7") == 5


@pytest.mark.parametrize("direction", DIRS)
def test_roll_order_sent_before_crash_is_not_resent(tmp_path, direction):
    """第 1 腳送出後結果不明（其實送到、成交了，回報也沒有）就重開：不重送，同步對回後只建真的平掉的口數。"""
    rig, gid = boot(tmp_path, direction, roll_lots=5)
    n = rig.broker.stats["place_calls"]
    rig.broker.timeout_next(1, accept=True, events=False)                  # 下一筆送單（轉倉第 1 腳）：其實送到了
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: bool(legs(r, gid)), n=30)
    assert rig.broker.stats["place_calls"] == n + 1
    first = legs(rig, gid)[0]
    assert first.state == "unknown" and first.role == "roll_out"
    rig.restart()
    rig.login()
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    outs = [o for o in legs(rig, gid) if o.role == "roll_out"]
    ins = [o for o in legs(rig, gid) if o.role == "roll_in"]
    assert len(outs) == 1 and outs[0].broker_id and outs[0].filled == 5    # 對回來了，沒有重送
    assert sum(o.qty for o in ins) == 5
    assert rig.net("TXFL6") == 0 and d_of(direction) * rig.net("TXFA7") == 5


@pytest.mark.parametrize("direction", DIRS)
def test_two_grids_on_the_same_month_both_roll(tmp_path, direction):
    rig = erig(tmp_path, at(9, 30, day=14))
    rig.login()
    g1 = rig.save(roll_spec(direction, roll_lots=5))
    g2 = rig.save(roll_spec(direction, upper="23600", lower="22600", grids=5, roll_lots=5))
    rig.feed("TXFL6", 23000)
    rig.start(g1)
    rig.start(g2)
    rig.step(6)
    q2 = 3 if direction == "long" else 2
    d = d_of(direction)
    assert rig.q(g1) == 5 and rig.q(g2) == q2 and d * rig.net("TXFL6") == 5 + q2
    rig.feed("TXFA7", 23050)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, g1, lambda r: roll_state(r, g1) == "rolled" and roll_state(r, g2) == "rolled", n=200)
    assert rig.net("TXFL6") == 0 and d * rig.net("TXFA7") == 5 + q2
    assert rig.st(g1).held_code == rig.st(g2).held_code == "TXFA7"
    assert rig.q(g1) == 5 and rig.q(g2) == q2


# ── 截止三種 ──────────────────────────────────────────────────────────────

def watch_until_deadline(direction, tmp_path, **kw):
    """條件一直不成立（遠月貴 80 點）：等到結算日。"""
    rig = erig(tmp_path, at(13, 0))
    rig.login()
    gid = rig.save(roll_spec(direction, roll_cond="diff", roll_n="20", roll_days=0, roll_time="13:00", **kw))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFA7", 23080)
    return rig, gid


@pytest.mark.parametrize("direction", DIRS)
def test_deadline_settle_lets_rest_settle_and_refills(tmp_path, direction):
    rig, gid = watch_until_deadline(direction, tmp_path, roll_deadline="settle")
    for _ in range(10):
        both(rig, 23000, 23080)
        rig.step(1)
    assert roll_state(rig, gid) == "watch"
    rig.clock.set(at(13, 25, 1))
    both(rig, 23000, 23080)
    rig.step(2)
    assert rig.working("TXFL6") == []                                       # 13:25 刪近月網格單
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    both(rig, 23000, 23080)
    rig.step(3)
    st = rig.st(gid)
    assert rig.q(gid) == 0 and st.held_code == "TXFA7" and st.extra.get("refill")
    assert any("讓它結算" in a["text"] for a in rig.snap()["alerts"])
    rig.clock.set(at(15, 0, 5))
    rig.feed("TXFA7", 23080)
    rig.step(4)
    assert rig.q(gid) == (4 if direction == "long" else 5) and rig.st(gid).established


@pytest.mark.parametrize("direction", DIRS)
def test_deadline_force_uses_sure_orders_from_force_time(tmp_path, direction):
    rig, gid = watch_until_deadline(direction, tmp_path, roll_deadline="force", roll_force_time="13:20", roll_lots=5)
    for _ in range(10):
        both(rig, 23000, 23080)
        rig.step(1)
    assert roll_state(rig, gid) == "watch" and not legs(rig, gid)
    rig.clock.set(at(13, 20, 1))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", far=23080)
    ls = legs(rig, gid)
    assert ls and all(o.price_type == "MKP" and o.order_type == "IOC" for o in ls)   # 一定成交的送法
    assert rig.net("TXFL6") == 0 and d_of(direction) * rig.net("TXFA7") == 5


@pytest.mark.parametrize("direction", DIRS)
def test_deadline_stop_stops_at_1325(tmp_path, direction):
    rig, gid = watch_until_deadline(direction, tmp_path, roll_deadline="stop")
    rig.clock.set(at(13, 25, 1))
    both(rig, 23000, 23080)
    rig.step(3)
    st = rig.st(gid)
    assert roll_state(rig, gid) == "stopped" and not st.active and st.extra.get("expired")
    assert rig.working("TXFL6") == [] and rig.grid(gid)["status"] == "expired"
    settle_books(rig, "TXFL6")
    rig.clock.set(at(13, 30, 5))
    rig.step(2)
    assert rig.q(gid) == 0 and rig.st(gid).held_code == ""


# ── 轉倉中停損 ────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_stop_loss_during_roll_exits_both_months(tmp_path, direction):
    sp = "21800" if direction == "long" else "24200"
    rig, gid = boot(tmp_path, direction, roll_lots=2, roll_gap_secs=30, stop_on=True, stop_price=sp,
                    px_buy="mkp", px_sell="mkp")
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: (r.st(gid).roll or {}).get("done") == 2)
    sp_ = rig.eng._split_of(gid)
    assert sp_ == {"TXFL6": 3, "TXFA7": 2}
    hit = 21790 if direction == "long" else 24210
    rig.broker.feed_price("TXFA7", str(hit))                               # 遠月碰到停損價（兩個月份各自看）
    rig.step(1)
    st = rig.st(gid)
    assert st.stop and st.stop["state"] in ("cancel", "exit")
    assert roll_state(rig, gid) == "stuck"                                  # 轉倉中止
    for _ in range(10):
        rig.feed("TXFL6", 23000)
        rig.feed("TXFA7", hit)
        rig.step(1)
    assert rig.st(gid).stop["state"] == "done" and rig.q(gid) == 0
    assert rig.net("TXFL6") == 0 and rig.net("TXFA7") == 0                  # 兩個月份各自出場
    stops = rig.placed("stop")
    assert {o.code for o in stops} == {"TXFL6", "TXFA7"}


@pytest.mark.parametrize("direction", DIRS)
def test_exit_during_roll_closes_each_month_and_g3_counts_per_month(tmp_path, direction):
    """轉到一半：讀帳上部位時兩個月份各自跟帳上比（不會誤判 G3）；出清時轉倉中止、兩個月份各自出（保留的留著）。"""
    rig, gid = boot(tmp_path, direction, keep=1, roll_lots=2, roll_gap_secs=60, px_buy="mkp", px_sell="mkp")
    assert rig.q(gid) == 6
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: (r.st(gid).roll or {}).get("done") == 2)
    assert rig.eng._split_of(gid) == {"TXFL6": 4, "TXFA7": 2}
    for _ in range(40):                                                    # 最後一筆成交 15 秒以後再讀
        both(rig)
        rig.step(1)
    assert rig.call("read_positions", kind="future")["ok"]
    assert rig.st(gid).paused is None                                      # 近月 4＝帳上 4、遠月 2 不算進近月
    r = rig.call("exit_grid", id=gid)
    r = rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"] and roll_state(rig, gid) == "stuck"
    for _ in range(16):
        both(rig)
        rig.step(1)
    exits = rig.placed("exit")
    assert {o.code for o in exits} == {"TXFL6", "TXFA7"}
    assert rig.q(gid) == 1 and abs(rig.net("TXFL6")) + abs(rig.net("TXFA7")) == 1   # 保留的 1 口留著
    assert not legs(rig, gid) or all(o.state != "working" for o in legs(rig, gid))


def test_stop_grid_during_roll_marks_it_stuck_and_start_resets(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_lots=2, roll_gap_secs=60)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: (r.st(gid).roll or {}).get("done") == 2)
    assert rig.call("stop_grid", id=gid)["ok"]
    rig.step(2)
    assert roll_state(rig, gid) == "stuck" and rig.grid(gid)["status"] == "stuck"
    assert "被停止" in rig.grid(gid)["status_text"]
    r = rig.call("start_grid", id=gid)
    if "need_confirm" in r:
        r = rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"] and rig.st(gid).roll is None


# ── 其他 ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_roll_shift_spread_uses_average_fill_spread(tmp_path, direction):
    sp = "21800" if direction == "long" else "24200"
    rig, gid = boot(tmp_path, direction, roll_lots=5, shift_on_roll="spread", stop_on=True, stop_price=sp)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled", near=23000, far=23050)
    spec = rig.eng._grids[gid]
    assert (spec.lower, spec.upper, spec.stop_price) == (D("22050"), D("24050"), D(sp) + 50)   # 遠月均價 − 近月均價
    assert rig.st(gid).shift["amount"] == "50" and rig.st(gid).shift["from"] == "TXFL6"


def test_roll_date_is_cleared_after_use(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_from="date", roll_date="2026-12-14", roll_lots=5)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    assert rig.eng._grids[gid].roll_date == ""
    rig.step(2)
    assert rig.call("state")["grids"][0]["spec"]["roll_date"] == ""


def test_far_contract_is_refetched_each_session(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_cond="diff", roll_n="20")
    calls = []
    real = rig.broker.contract
    rig.broker.contract = lambda kind, code: (calls.append(code), real(kind, code))[1]
    rig.broker.end_session()
    rig.clock.set(at(14, 59, 10, day=14))
    rig.step(2)
    rig.broker.end_session()
    rig.clock.set(at(8, 44, 10, day=15))
    rig.step(2)
    assert calls.count("TXFA7") >= 2                                        # 每個時段準備都重查遠月（漲跌停用當天的）
    assert "TXFA7" in rig.broker.subscribed_codes()


def test_roll_settings_locked_only_while_rolling(tmp_path):
    rig, gid = boot(tmp_path, "long", roll_cond="diff", roll_n="20", roll_lots=1, roll_gap_secs=60)
    spec = dict(rig.grid(gid)["spec"])
    rig.clock.set(at(10, 0, 1, day=14))
    for _ in range(4):
        both(rig, 23000, 23080)
        rig.step(1)
    assert roll_state(rig, gid) == "watch"
    assert rig.call("save_grid", spec=dict(spec, roll_n="30"))["ok"]        # 等條件時可以改
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolling", near=23000, far=23010)
    spec = dict(rig.grid(gid)["spec"])
    r = rig.call("save_grid", spec=dict(spec, roll_lots=2))
    assert r["ok"] is False and "轉倉已經開始" in r["errors"][0]
    assert rig.grid(gid)["expiry"]["state"] == "rolling"
