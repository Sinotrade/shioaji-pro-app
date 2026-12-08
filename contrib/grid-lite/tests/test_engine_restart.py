"""引擎：重開後讀回 grids／ledger／journal 接續（DESIGN §12「重開」），做多、做空各一份。紙上撮合＋假時鐘。
重開＝同一個資料夾、同一個券商（交易所那邊的委託都還在）、新的 Engine 物件。"""
from __future__ import annotations

import json

import pytest

from engine_rig import D, IDENT, Rig, fut_spec

DIRS = ["long", "short"]


def sdir(rig):
    return rig.data / "state" / "sim" / IDENT


def run_grid(tmp_path, direction="long", **kw):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, **kw))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    return rig, gid


@pytest.mark.parametrize("direction", DIRS)
def test_restart_reads_back_and_keeps_trading(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)
    rig.step(3)
    q = rig.q(gid)
    assert q == 6
    live = len(rig.working("TXFL6"))
    placed = rig.broker.stats["place_calls"]
    rig.restart()
    s = rig.snap()
    assert [g["id"] for g in s["grids"]] == [gid] and rig.q(gid) == q   # 還沒連上就讀回來給畫面看
    rig.login()
    rig.step(4)
    assert rig.q(gid) == q and rig.st(gid).established
    assert len(rig.working("TXFL6")) == live                 # 掛著的單都認得，沒有重複送
    assert rig.broker.stats["place_calls"] == placed
    rig.feed("TXFL6", 23000)
    rig.step(3)
    assert rig.q(gid) == 5                                   # 照常交易
    assert rig.q(gid) == (1 if direction == "long" else -1) * rig.net("TXFL6")


@pytest.mark.parametrize("direction", DIRS)
def test_restart_during_initial_fill_does_not_resend(tmp_path, direction):
    px = {"px_buy": "bid5"} if direction == "long" else {"px_sell": "ask5"}
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, chase="wait", **px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(2)
    assert len(rig.placed("initial")) == 1 and rig.st(gid).initial["locked"] == 5
    rig.restart()
    rig.login()
    rig.step(6)
    inits = rig.placed("initial")
    assert len(inits) == 1 and inits[0].state == "working"   # 補部位中：接續，不重送
    rig.feed("TXFL6", 22990 if direction == "long" else 23010)   # 碰到那一筆的價格就成交
    rig.step(3)
    assert rig.st(gid).established and rig.q(gid) == 5
    assert rig.placed("grid")


def test_restart_matches_the_unknown_order(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(chase="wait", px_buy="bid5"))
    rig.feed("TXFL6", 23000)
    rig.broker.timeout_next(1, accept=True, events=False)    # 送到了，但這邊只知道逾時
    rig.start(gid)
    rig.step(1)
    unk = rig.placed("initial")
    assert len(unk) == 1 and unk[0].state == "unknown"
    rig.restart()                                            # 還沒來得及同步就重開
    rig.login()                                              # 連上先 refresh:true 同步、對回結果不明的單
    rig.step(4)
    inits = rig.placed("initial")
    assert len(inits) == 1 and inits[0].state == "working" and inits[0].broker_id
    assert len(rig.working("TXFL6")) == 1


def test_order_left_in_sending_becomes_unknown_and_is_not_resent(tmp_path):
    rig, gid = run_grid(tmp_path)
    sid = rig.st(gid).sod_sid
    rig.eng.stop()
    jp = sdir(rig) / f"journal_{sid}.json"
    j = json.loads(jp.read_text("utf-8"))
    ghost = dict(j["orders"][-1])
    ghost.update(cid=f"{sid}#99", state="sending", broker_id="", seqno="", ordno="", filled=0, cancelled=0,
                 price="21000", side="Buy", level=-1, role="grid", created=rig.clock().isoformat(timespec="seconds"))
    j["orders"].append(ghost)
    j["seq"] = 99
    jp.write_bytes(json.dumps(j, ensure_ascii=False).encode("utf-8"))
    rig.eng = rig._new_engine()
    o = rig.eng._orders[f"{sid}#99"]
    assert o.state == "unknown"                              # 送出前就當機：結果不明，絕不重送
    rig.login()
    rig.step(20)
    assert rig.eng._orders[f"{sid}#99"].state == "unknown"
    assert not [x for x in rig.placed() if x.price == D("21000") and x.cid != f"{sid}#99"]


@pytest.mark.parametrize("direction", DIRS)
def test_corrupt_ledger_falls_back_to_bak_and_pauses(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    q = rig.q(gid)
    rig.eng.stop()
    lp = sdir(rig) / "ledger.json"
    assert (sdir(rig) / "ledger.json.bak").exists()
    lp.write_bytes(b"{ broken")
    rig.eng = rig._new_engine()
    rig.login()
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)
    rig.step(4)
    st = rig.st(gid)
    assert st.from_bak and st.paused and st.paused["kind"] == "from_bak"
    assert rig.broker.stats["place_calls"] == n              # 請人核對前不送單
    assert any("備份" in a["text"] for a in rig.snap()["alerts"])
    assert rig.call("resume_grid", id=gid)["ok"]
    rig.step(4)
    assert rig.q(gid) >= q - 1


def test_corrupt_journal_fails_closed(tmp_path):
    rig, gid = run_grid(tmp_path)
    sid = rig.st(gid).sod_sid
    rig.eng.stop()
    (sdir(rig) / f"journal_{sid}.json").write_bytes(b"[[[")
    rig.eng = rig._new_engine()
    rig.login()
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790)
    rig.step(4)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "journal"
    assert rig.broker.stats["place_calls"] == n
    assert rig.call("resume_grid", id=gid)["ok"] is False


@pytest.mark.parametrize("direction", DIRS)
def test_restart_during_stop_exit_continues_once(tmp_path, direction):
    sp = "21800" if direction == "long" else "24200"
    rig, gid = run_grid(tmp_path, direction, stop_on=True, stop_price=sp, px_buy="mkp", px_sell="mkp")
    rig.broker.rules["market_fill"] = {"TXFL6": [2]}          # 第一筆只成交 2 口
    rig.feed("TXFL6", 21700 if direction == "long" else 24300)   # 一路掛著的格子單先成交（q 10），再觸發停損
    rig.step(3)
    assert rig.st(gid).stop["state"] == "exit"
    left = rig.q(gid)
    assert 0 < left <= 8 and rig.placed("stop")
    rig.restart()                                            # 停損單可能已經送出、回報還沒處理就重開
    rig.login()
    rig.step(10)
    assert rig.st(gid).stop["state"] == "done" and rig.q(gid) == 0
    assert rig.net("TXFL6") == 0                             # 不多出、不重複出
    assert sum(o.filled for o in rig.placed("stop")) == 10
