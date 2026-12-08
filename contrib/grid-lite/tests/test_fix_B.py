"""引擎乙（委託同步、結果不明、帳務查詢、行情訂閱）的修正：orders-02、orders-06、host-01、host-02、host-03、host-06、host-07。
做多、做空都會發生的兩種都測。"""
from __future__ import annotations

import datetime as dt
from decimal import Decimal

import pytest

from engine_rig import Rig, fut_spec
from integration_rig import E2E, short_fut, web
from glite.budget import Budget
from glite.engine import REFRESH_MIN_S, Intent
from glite.models import KIND_FUTURE, OrderEvent, OrderSnapshot, PlaceResult, PositionRow, SessionEvent
from glite.spec import CLOSE, OPEN, cond_for

DIRS = ["long", "short"]


def _accept_gap(rig, gid, direction, acct=3):
    """帳上只剩 acct 口（G3 跳出來）→ 按「接受差距」。"""
    fake = [PositionRow(kind=KIND_FUTURE, code="TXFL6", direction="Buy" if direction == "long" else "Sell", qty=acct)]
    rig.broker.positions = lambda kind, manual=False: list(fake)
    rig.call("read_positions", kind="future")
    rig.call("read_positions", kind="future")
    a = next(x for x in rig.snap()["alerts"] if x["grid"] == gid and any(b["id"] == "accept" for b in x["actions"]))
    assert rig.call("alert_action", alert_id=a["id"], action="accept")["ok"]


def _stopped_grid(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.call("stop_grid", id=gid)["ok"]
    rig.step(4)
    return rig, gid


def _unknown(rig, gid, *, price, qty=1, pt="LMT", ot="ROD", side="Buy"):
    """直接造一筆送單逾時（結果不明）的委託：沒有送到紙上撮合，回報、同步都不會有它。"""
    eng = rig.eng
    now = rig.clock()
    o = eng._new_order(gid, rig.st(gid).sod_sid, role="grid", side=side, qty=qty, cond=cond_for(KIND_FUTURE, OPEN),
                       code="TXFL6", kind=KIND_FUTURE, price=Decimal(str(price)) if pt == "LMT" else None,
                       price_type=pt, order_type=ot, now=now)
    saved = rig.broker.place
    rig.broker.place = lambda _o: PlaceResult(ok=False, timeout=True, msg="送單逾時")
    try:
        eng._place(o, now)
    finally:
        rig.broker.place = saved
    assert o.state == "unknown"
    return o


# ── orders-02：同一輪一樣的單同時結果不明 ─────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_twin_unknown_initial_orders_are_matched_not_resent(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    px = {"px_buy": "mkt"} if direction == "long" else {"px_sell": "mkt"}
    gid = rig.save(fut_spec(direction, lots=5, **px))           # 補 25 口，市價每筆 10 口：10、10、5
    rig.feed("TXFL6", 23000)
    rig.broker.timeout_next(2)                                 # 頭兩筆逾時（其實送到了、也成交了）
    rig.start(gid)
    for _ in range(200):
        rig.step(1)
    ini = rig.placed("initial")
    assert len(ini) == 3 and not [o for o in ini if o.msg.startswith("沒有送出")]
    assert all(o.broker_id for o in ini)
    assert rig.q(gid) == 25 and abs(rig.net("TXFL6")) == 25    # 沒有再補一次
    st = rig.st(gid)
    assert not (st.paused and st.paused.get("kind") == "foreign")
    assert not [a for a in rig.snap()["alerts"] if a["grid"] == gid and "不是本模組送的" in a["text"]]


@pytest.mark.parametrize("direction", DIRS)
def test_twin_unknown_stop_orders_are_matched(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, lots=4, stop_on=True, stop_price="21800" if long else "24200", stop_how="sure",
                            stop_keep="all"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    for k in (200, 400, 600, 800, 1000):
        rig.feed("TXFL6", 23000 - k if long else 23000 + k)
        rig.step(3)
    rig.step(40)
    assert rig.q(gid) == 40 and abs(rig.net("TXFL6")) == 40
    rig.broker.timeout_next(2)
    rig.feed("TXFL6", 21700 if long else 24300)
    for _ in range(260):
        rig.step(1)
    stops = rig.placed("stop")
    assert not [o for o in stops if o.msg.startswith("沒有送出")]
    assert rig.q(gid) == 0 and rig.net("TXFL6") == 0
    assert rig.st(gid).stop["state"] == "done"


def test_swappable_twins_go_to_the_oldest_and_others_are_ambiguous(tmp_path):
    rig, gid = _stopped_grid(tmp_path)
    now = rig.clock()
    a = _unknown(rig, gid, price=22990)
    b = _unknown(rig, gid, price=22990)
    m = rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("22990"), 1, "", now, "x1")
    assert m is a and a.broker_id == "x1" and a.state == "working"
    m = rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("22990"), 1, "", now, "x2")
    assert m is b and b.broker_id == "x2"
    # 單別不一樣（ROD／IOC）：分不出是哪一筆 → 不對，候選交給呼叫端（不能當成別人的）
    c = _unknown(rig, gid, price=22980, ot="ROD")
    d = _unknown(rig, gid, price=22980, ot="IOC")
    amb = []
    assert rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("22980"), 1, "", now, "x3", out_cands=amb) is None
    assert {o.cid for o in amb} == {c.cid, d.cid} and not c.broker_id and not d.broker_id


def test_ambiguous_report_is_not_foreign_and_counts_as_seen(tmp_path):
    rig, gid = _stopped_grid(tmp_path)
    now = rig.clock()
    c = _unknown(rig, gid, price=22980, ot="ROD")
    d = _unknown(rig, gid, price=22980, ot="IOC")
    ev = OrderEvent(broker_id="y1", seqno="900001", ordno="Z0001", op="New", ok=True, kind=KIND_FUTURE, code="TXFL6",
                    side="Buy", price=Decimal("22980"), order_qty=1, ts=now)
    rig.eng._on_order_event(ev, now)
    st = rig.st(gid)
    assert not (st.paused and st.paused.get("kind") == "foreign")
    snap = OrderSnapshot(broker_id="y1", seqno="900001", ordno="Z0001", kind=KIND_FUTURE, code="TXFL6", side="Buy",
                         price=Decimal("22980"), qty=1, status="Submitted", order_datetime=now)
    for k in range(3):                                         # 三次 refresh 都只模糊對到：不會定案成沒有送出
        t = now + dt.timedelta(seconds=70 * (k + 1))
        rig.eng._apply_sync([snap], {KIND_FUTURE}, True, t)
    assert c.state == "unknown" and d.state == "unknown"
    assert not rig.eng._jx(c).get("unk_n") and not rig.eng._jx(d).get("unk_n")
    assert not (st.paused and st.paused.get("kind") == "foreign")
    # 一直分不出來（送出 10 分鐘後）：不再為它們 refresh、提醒核對（絕不重送）
    rig.eng._apply_sync([snap], {KIND_FUTURE}, True, now + dt.timedelta(seconds=700))
    assert rig.eng._jx(c).get("unk_hold") and rig.eng._jx(d).get("unk_hold")
    assert any("對不回來" in str(a.get("text")) for a in rig.eng._alerts)
    assert c.state == "unknown" and d.state == "unknown"


def test_price_type_must_be_compatible(tmp_path):
    rig, gid = _stopped_grid(tmp_path)
    now = rig.clock()
    lmt = _unknown(rig, gid, price=22990)
    amb = []
    assert rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("0"), 1, "", now, "m1", out_cands=amb) is None
    assert amb == [] and not lmt.broker_id                      # 市價回報（價格 0）不對限價的單
    mkt = _unknown(rig, gid, price=None, pt="MKT", ot="IOC")
    assert rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("22995"), 1, "", now, "m2") is None
    assert not mkt.broker_id                                    # 限價回報不對市價的單
    assert rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("0"), 1, "", now, "m3") is mkt
    assert rig.eng._match_unknown(KIND_FUTURE, "TXFL6", "Buy", Decimal("22990"), 1, "", now, "m4") is lmt


def test_timeout_with_only_seqno_is_stored_and_matched(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long"))
    rig.feed("TXFL6", 23000)
    real = rig.broker.place
    got = []

    def place(o):
        r = real(o)
        if not got:
            got.append(r)                                      # 伺服器剛重開：只回序號、委託書號
            return PlaceResult(ok=False, timeout=True, seqno=r.seqno, ordno=r.ordno, msg="結果不明：伺服器剛重開")
        return r

    rig.broker.place = place
    rig.start(gid)
    rig.step(2)
    o = next(x for x in rig.placed() if x.seqno == got[0].seqno)
    assert o.ordno == got[0].ordno
    assert o.broker_id == got[0].broker_id and o.state in ("working", "done")   # 用序號對回
    assert len([x for x in rig.placed() if (x.side, x.price) == (o.side, o.price)]) == 1


def test_place_returning_none_is_unknown(tmp_path):
    rig, gid = _stopped_grid(tmp_path)
    now = rig.clock()
    o = rig.eng._new_order(gid, rig.st(gid).sod_sid, role="grid", side="Buy", qty=1, cond=cond_for(KIND_FUTURE, OPEN),
                           code="TXFL6", kind=KIND_FUTURE, price=Decimal("22990"), price_type="LMT", order_type="ROD",
                           now=now)
    rig.broker.place = lambda _o: None
    rig.eng._place(o, now)
    assert o.state == "unknown" and "結果不明" in o.msg
    assert rig.eng._unk_due is not None                        # 排了同步（不重送）


# ── orders-06：停損、出清、轉倉平近月被 G1 夾量 ──────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_stop_is_clamped_to_account_room_then_stuck(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, stop_on=True, stop_price="21800" if long else "24200", stop_how="sure",
                            stop_keep="all"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(40)
    assert rig.q(gid) == 5
    _accept_gap(rig, gid, direction)
    mark = len(rig.broker.calls)
    for k in (500, 1000, 1300, 1500, 1700):
        rig.feed("TXFL6", 23000 - k if long else 23000 + k)
        rig.step(30)
    stops = [c[2] for c in list(rig.broker.calls)[mark:] if c[0] == "place" and c[2]["role"] == "stop"]
    st = rig.st(gid)
    assert stops and sum(int(c["qty"]) for c in stops) >= 3     # 夾到帳上可以平的量送出（不是整筆不送）
    assert st.stop["state"] == "stuck"
    assert "帳上這個月份已經沒有可以平的部位" in st.stop["why"] and "校正部位" in st.stop["why"]
    assert any("停損卡住" in a["text"] for a in rig.snap()["alerts"] if a["grid"] == gid)


@pytest.mark.parametrize("direction", DIRS)
def test_exit_is_clamped_to_account_room(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(40)
    assert rig.q(gid) == 5
    _accept_gap(rig, gid, direction)
    mark = len(rig.broker.calls)
    r = rig.call("exit_grid", id=gid)
    if "need_confirm" in r:
        r = rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r.get("ok"), r
    rig.feed("TXFL6", 23000)                                   # 五檔要新的才送
    rig.step(10)
    exits = [c[2] for c in list(rig.broker.calls)[mark:] if c[0] == "place" and c[2]["role"] == "exit"]
    assert exits and int(exits[0]["qty"]) == 3                 # 網格記 5 口、帳上 3 口：先送 3 口


@pytest.mark.parametrize("direction", DIRS)
def test_roll_out_is_clamped_and_the_leg_stops(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(40)
    _accept_gap(rig, gid, direction)
    assert rig.call("stop_grid", id=gid)["ok"]                 # 掛著的平倉格子單先刪掉（不佔可平量）
    rig.step(6)
    got = []
    side = "Sell" if direction == "long" else "Buy"
    it = Intent("place", 4, gid=gid, role="roll_out", side=side, qty=5, oc=CLOSE, keep_left=0, code="TXFL6",
                short=got.append)
    assert rig.eng._intent_ok(it, rig.clock()) is True
    assert it.qty == 3 and got == [3]
    run = {}
    rig.eng._roll_short(run)(3)
    assert run["stopped"] is True                              # 這一腳送完就停，之後照第 1 腳只成交一部分處理
    grid = Intent("place", 6, gid=gid, role="grid", side=side, qty=5, oc=CLOSE, keep_left=0, code="TXFL6")
    assert rig.eng._intent_ok(grid, rig.clock()) is False and grid.qty == 5   # 格子單照舊整筆不送


# ── host-01：重新連線後重新訂行情 ───────────────────────────────────────────────

@pytest.fixture
def e(tmp_path):
    rig = E2E(tmp_path)
    yield rig
    rig.close()


def _fut(direction, **kw):
    return short_fut(**kw) if direction == "short" else fut_spec("long", per_side=2, **kw)


@pytest.mark.parametrize("direction", DIRS)
def test_quotes_and_stop_after_web_relogin(e, direction):
    long = direction == "long"
    e.login()
    gid = e.save(_fut(direction, stop_on=True, stop_price="21900" if long else "24100"))
    e.start(gid)
    e.step(2)
    b1 = e.eng._broker
    e.eng.web_state(web(logged_in=False))
    e.step(3)
    assert e.eng._broker is None
    e.eng.web_state(web())
    e.step(1)
    b2 = e.eng._broker
    assert b2 is not None and b2 is not b1
    assert "TXFL6" in b2._subscribed and ("TXFL6", "Tick") in b2._want
    e.step(6)
    for px in ((21850, 21800, 21700) if long else (24150, 24200, 24300)):
        e.tick("TXFL6", px)
        e.step(2)
    assert e.st(gid).stop is not None, "再登入後價格穿過停損價，停損要觸發"


@pytest.mark.parametrize("direction", DIRS)
def test_quotes_after_engine_reconnect_same_object(e, direction):
    e.login()
    gid = e.save(_fut(direction))
    e.start(gid)
    e.step(2)
    b = e.eng._broker
    b._order_up = False                                        # 回報串流斷了
    e.step(45)                                                 # 超過 20 秒 → 引擎自己重連（同一個物件）
    assert e.eng._broker is b and b.is_connected()
    assert "TXFL6" in b._subscribed
    e.tick("TXFL6", 23123)
    assert e.eng._mkt["TXFL6"].last == Decimal("23123")


# ── host-07：不需要的訂閱放掉 ──────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_delete_releases_quotes(e, direction):
    e.login()
    gid = e.save(_fut(direction))
    e.start(gid)
    e.step(2)
    assert ("TXFL6", "Tick") in e.broker._want and e.snap()["subs"]["mine"] == 2
    assert e.call("stop_grid", id=gid)["ok"]
    e.step(2)
    e.ex.ack_cancels()
    e.deliver()
    e.step(4)
    assert e.call("delete_grid", id=gid).get("ok")
    e.step(4)
    assert not [k for k in e.broker._want if k[0] == "TXFL6"] and "TXFL6" not in e.eng._subs
    assert e.snap()["subs"]["mine"] == 0


@pytest.mark.parametrize("direction", DIRS)
def test_stop_releases_quotes_and_start_subscribes_again(e, direction):
    e.login()
    gid = e.save(_fut(direction))
    e.start(gid)
    e.step(2)
    assert e.call("stop_grid", id=gid)["ok"]
    e.step(2)
    assert ("TXFL6", "Tick") not in e.broker._want and e.snap()["subs"]["mine"] == 0
    e.ex.ack_cancels()
    e.deliver()
    e.step(4)
    e.start(gid)
    e.step(2)
    assert ("TXFL6", "Tick") in e.broker._want and ("TXFL6", "BidAsk") in e.broker._want
    assert e.snap()["subs"]["mine"] == 2
    e.tick("TXFL6", 23007)
    assert e.eng._mkt["TXFL6"].last == Decimal("23007")


# ── host-02：整台數字只增不減、讀不到保留上次的 ───────────────────────────────────

class _Clock:
    def __init__(self) -> None:
        self.t = dt.datetime(2026, 12, 2, 10, 0, 0)

    def __call__(self) -> dt.datetime:
        return self.t


def test_unreadable_total_keeps_the_last_reading():
    c = _Clock()
    b = Budget(None, clock=c)
    b.set_total(812)
    c.t += dt.timedelta(minutes=5)
    b.set_total(None)
    assert b.total_today() == (812, False) and b.total_stale()
    assert b.text() == "今天帳務查詢：本模組 0、整台 812／3000（上次讀到 10:00）"
    s = b.snapshot()
    assert s["total"] == 812 and s["total_stale"] is True and s["total_at"].startswith("2026-12-02T10:00")
    b.set_total(900)
    assert not b.total_stale() and "上次讀到" not in b.text()


def test_total_only_grows_and_the_stop_holds_until_the_next_day(tmp_path):
    c = _Clock()
    b = Budget(tmp_path, clock=c)
    b.set_total(2100)
    assert b.allow_auto()[0] is False
    b.set_total(None)                                          # 讀不到：照停
    assert b.allow_auto()[0] is False and b.total_today()[0] == 2100
    b.set_total(40, partial=True)                              # 伺服器重開、統計有缺口：比較小的不蓋掉
    assert b.allow_auto()[0] is False and b.total_today()[0] == 2100
    assert "2100" in b.snapshot()["text"]
    b2 = Budget(tmp_path, clock=c)                             # 主機重開：從 budget.json 接著停
    b2.set_total(40, partial=True)
    assert b2.allow_auto()[0] is False and b2.total_today()[0] == 2100
    b2.configure({"acct_total_stop": 2500})                    # 今天到過停止線：停到換日
    assert b2.allow_auto()[0] is False
    c.t += dt.timedelta(days=1)
    assert b2.allow_auto()[0] is True and b2.total_today() == (None, False)


def test_only_needed_queries_until_the_total_is_read(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long"))
    rig.feed("TXFL6", 23000)
    reads = []
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: (reads.append(rig.clock()), real(kind, manual=manual))[1]
    rig.start(gid)
    rig.step(40)
    assert rig.eng._budget.total_today()[0] is None            # 紙上撮合讀不到整台的次數
    assert reads, "開始網格讀部位是必要的：照讀"
    n = len(reads)
    rig.eng._schedule_reads(KIND_FUTURE, rig.clock())          # 別人的成交：10、16 秒後讀部位（不是必要的）
    rig.step(40)
    assert len(reads) == n
    rig.eng._budget.set_total(100)                             # 讀到整台的次數之後照常
    rig.eng._schedule_reads(KIND_FUTURE, rig.clock())
    rig.step(40)
    assert len(reads) == n + 2


# ── host-03／host-06：refresh:true 最短間隔與退避 ───────────────────────────────

def _rt_calls(e, at="F"):
    return [b for _m, p, b in e.fs.calls if p == "/api/v1/order/trades" and isinstance(b, dict)
            and b.get("account_type") == at and b.get("refresh") is not False]


def test_resync_failure_backs_off_and_retries_the_cache_only(e):
    e.login()
    gid = e.save(short_fut())
    e.start(gid)
    e.step(4)
    e.fs.trades_status["F"] = 500                              # refresh true、false 都回錯
    n0 = len(_rt_calls(e))
    e.broker.emit(SessionEvent(kind="reconnected", info="委託回報串流接回來了"))
    e.deliver()
    assert len(_rt_calls(e)) - n0 == 1                         # 接回：之前沒送過 refresh:true，馬上送一次（失敗）
    nall0 = e.n_calls("/api/v1/order/trades")
    e.step(60)                                                 # 30 秒：失敗後 60 秒內不再送 refresh:true
    assert len(_rt_calls(e)) - n0 == 1
    assert e.n_calls("/api/v1/order/trades") - nall0 >= 3      # 中間只重試讀快取（不算次數）
    assert e.eng._need_resync is True
    e.step(240)                                                # 到 150 秒：60 秒後再一次（又失敗 → 下一次等 120 秒）
    assert len(_rt_calls(e)) - n0 == 2
    e.step(40)                                                 # 170 秒：還在 120 秒的退避裡
    assert len(_rt_calls(e)) - n0 == 2
    e.fs.trades_status.pop("F", None)
    e.step(40)                                                 # 190 秒：退避到了，再試就成功
    assert len(_rt_calls(e)) - n0 == 3
    assert e.eng._need_resync is False


def test_resync_waits_while_the_broker_is_down(e):
    e.login()
    gid = e.save(short_fut())
    e.start(gid)
    e.step(4)
    e.eng._need_resync = True
    e.broker._order_up = False                                 # 券商那邊斷著（is_connected() 是 False）
    n0 = e.n_calls("/api/v1/order/trades")
    e.step(16)                                                 # 8 秒（還不到自己重連的 20 秒、也不到定時讀快取）
    assert e.n_calls("/api/v1/order/trades") == n0


class _RefreshTrueFails(dict):
    def __init__(self, fs):
        super().__init__()
        self.fs = fs

    def get(self, k, d=None):
        _m, p, b = self.fs.calls[-1]
        if p == "/api/v1/order/trades" and not (isinstance(b, dict) and b.get("refresh") is False):
            return 500
        return d


def test_unhealthy_cache_refresh_has_min_gap_and_backs_off(e):
    e.login()
    gid = e.save(short_fut())
    e.start(gid)
    e.step(4)
    e.fs.health_override["F"] = {"state": "Degraded", "reasons": [{"reason": "SessionRecovering"}]}
    e.fs.trades_status = _RefreshTrueFails(e.fs)
    times = []
    n = len(_rt_calls(e))
    for _ in range(480):                                       # 4 分鐘
        e.step(1)
        m = len(_rt_calls(e))
        if m > n:
            times.append(e.clock())
            n = m
    assert 1 <= len(times) <= 4
    gaps = [(b - a).total_seconds() for a, b in zip(times, times[1:])]
    assert all(g >= REFRESH_MIN_S - 0.5 for g in gaps), gaps
    if len(gaps) >= 2:
        assert gaps[1] >= 2 * REFRESH_MIN_S - 0.5              # 連續失敗：間隔加倍


def test_cancel_timeout_refresh_first_time_is_fast_then_waits(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    eng = rig.eng
    o = next(x for x in rig.placed("grid") if x.state == "working")
    now = rig.clock()
    eng._last_refresh[KIND_FUTURE] = now                       # 剛剛才 refresh 過
    eng._refresh_due.clear()
    rig.broker.cancel = lambda _o: PlaceResult(ok=False, timeout=True, msg="刪單逾時")
    assert eng._cancel(o, now)
    d = eng._refresh_due[KIND_FUTURE]
    assert d["force"] and d["ess"] and d["at"] == now + dt.timedelta(seconds=3)   # 同一筆單第一次：3 秒後就查
    eng._refresh_due.clear()
    o.state = "working"
    assert eng._cancel(o, now)                                 # 同一筆單第二次：照最短間隔
    d = eng._refresh_due[KIND_FUTURE]
    assert not d["force"] and d["at"] >= now + dt.timedelta(seconds=REFRESH_MIN_S)


def test_unknown_order_refresh_waits_for_the_min_gap(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    calls = []
    real = rig.broker.sync_orders

    def so(kinds=None, refresh=False, *, manual=False):
        if refresh:
            calls.append(rig.clock())
            return real(kinds, refresh, manual=manual)
        real(kinds, refresh, manual=manual)
        return []                                              # 伺服器的快取還沒有這筆（只有向券商更新才看得到）

    rig.broker.sync_orders = so
    t0 = rig.clock()
    rig.eng._last_refresh[KIND_FUTURE] = t0                    # 剛剛才 refresh 過
    rig.broker.timeout_next(1, accept=True, events=False)      # 其實送到了，回報也沒有
    rig.feed("TXFL6", 22790)
    rig.step(2)
    unk = [o for o in rig.placed() if o.state == "unknown"]
    assert len(unk) == 1
    rig.step(100)                                              # 50 秒：還在最短間隔裡
    assert not calls and unk[0].state == "unknown"
    rig.step(40)
    assert calls and (calls[0] - t0).total_seconds() >= REFRESH_MIN_S
    assert unk[0].state in ("working", "done") and unk[0].broker_id   # 對回來了，沒有重送


@pytest.mark.parametrize("direction", DIRS)
def test_roll_done_releases_the_near_month(tmp_path, direction):
    from test_engine_expiry_roll import at, boot, drive, roll_state
    rig, gid = boot(tmp_path, direction, roll_lots=5)
    rig.clock.set(at(10, 0, 1, day=14))
    assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
    rig.step(2)
    assert rig.st(gid).held_code == "TXFA7"
    assert "TXFL6" not in rig.eng._subs and "TXFA7" in rig.eng._subs      # 近月沒有網格要了：放掉
    assert "TXFL6" not in rig.broker.subscribed_codes()
    assert rig.snap()["subs"]["mine"] == 2
