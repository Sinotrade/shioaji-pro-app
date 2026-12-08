"""引擎：保護與停損（DESIGN §16 的 9、10、13、14），做多、做空各一份。紙上撮合＋假時鐘。
9 G1～G3（帳上反方向部位、手動平倉、券商回報慢不誤判、兩個網格同月份）；10 停損（跌破又彈回、開盤跳空、鎖死排隊、
重開不重複出場、保留量照設定、q≤留量只停網格、停損後要重設才准開始）；13 別人的委託成交；14 帳務計數。"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import D, IDENT, Rig, fut_spec, pos
from glite.broker_http import AcctBudgetError
from glite.broker_paper import BrokerPaper
from glite.models import KIND_FUTURE, LiveOrder, PositionRow

DIRS = ["long", "short"]


def boot(tmp_path, direction="long", price=23000, rules=None, positions=None, **kw):
    rig = Rig(tmp_path, rules=rules, positions=positions)
    rig.login()
    gid = rig.save(fut_spec(direction, **kw))
    rig.feed("TXFL6", price)
    return rig, gid


def run_grid(tmp_path, direction="long", price=23000, **kw):
    rig, gid = boot(tmp_path, direction, price, **kw)
    rig.start(gid)
    rig.step(4)
    return rig, gid


def manual(rig, side, qty, price, oc_new=True):
    """別的程式／手動下的單（期貨新倉單會跟網格的部位沖銷，等於手動平倉）。"""
    o = LiveOrder(cid="m", grid_id="", side=side, price=D(str(price)), qty=qty, cond="New" if oc_new else "Cover",
                  kind=KIND_FUTURE, code="TXFL6", price_type="LMT", order_type="ROD")
    return rig.broker.manual_place(o)


def alert_of(rig, gid):
    return next((a for a in rig.snap()["alerts"] if a["grid"] == gid and a["actions"] and
                 a["actions"][0]["id"] != "ok"), None)


# ── §16.9 G1～G3 ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_g2_opposite_position_pauses_until_it_is_gone(tmp_path, direction):
    opp = pos("TXFL6", 3, "Sell" if direction == "long" else "Buy")
    rig, gid = boot(tmp_path, direction, positions=[opp])
    rig.start(gid)
    rig.step(4)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "g2"
    assert rig.placed() == []                                # 反方向部位：不補、不掛
    r = rig.call("resume_grid", id=gid)
    assert r["ok"] is False and "反方向" in r["error"]
    rig.broker._books[(KIND_FUTURE, "TXFL6", "")].yd = 0    # 反方向部位在別處平掉了
    rig.call("read_positions", kind="future")
    assert rig.st(gid).paused is None                        # 讀到消失才自動恢復
    rig.step(4)
    assert rig.placed("initial")


@pytest.mark.parametrize("direction", DIRS)
def test_g3_manual_close_pauses_then_calibrate(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    assert rig.q(gid) == 5
    rig.eng._budget.set_total(100)                           # 整台讀得到（讀不到時別人成交後的讀部位不是必要的、不讀）
    rig.step(40)                                             # 離最後一筆成交 15 秒以上
    reads = []
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: (reads.append(rig.clock()), real(kind, manual=manual))[1]
    close = "Sell" if direction == "long" else "Buy"
    manual(rig, close, 2, 22000 if direction == "long" else 24000)   # 手動平掉 2 口（馬上成交）
    rig.step(2)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "foreign"
    a = alert_of(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["mine", "ignore"] and "扣掉 2" in a["actions"][0]["label"]
    rig.step(36)                                             # 10 秒、16 秒後各讀一次部位
    assert len(reads) == 2
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "g3" and st.paused["avail"] == 3
    a = alert_of(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["calibrate", "accept"]
    r = rig.call("alert_action", alert_id=a["id"], action="calibrate")
    assert r["ok"] and rig.q(gid) == 3 and rig.st(gid).paused is None


def test_g3_not_judged_right_after_own_fill(tmp_path):
    rig, gid = run_grid(tmp_path)
    rig.feed("TXFL6", 22790)                                 # 網格自己成交一口
    rig.step(2)
    assert rig.q(gid) == 6
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: [PositionRow(kind=kind, code="TXFL6", direction="Buy", qty=5)]
    rig.call("read_positions", kind="future")                # 券商部位還沒跟上（5 秒內）：不判定
    assert rig.st(gid).paused is None
    rig.step(40)
    rig.call("read_positions", kind="future")                # 15 秒後還是少：判定
    assert rig.st(gid).paused and rig.st(gid).paused["kind"] == "g3"
    rig.broker.positions = real


def test_two_grids_on_the_same_month(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    g1 = rig.save(fut_spec("long", upper="24000", lower="22000"))
    g2 = rig.save(fut_spec("long", upper="23600", lower="22600", grids=5))
    rig.feed("TXFL6", 23000)
    rig.start(g1)
    rig.start(g2)
    rig.step(6)
    q1, q2 = rig.q(g1), rig.q(g2)
    assert q1 == 5 and q2 == 3 and rig.net("TXFL6") == 8
    rig.step(40)
    rig.call("read_positions", kind="future")
    assert rig.st(g1).paused is None and rig.st(g2).paused is None   # 別的網格的部位扣掉後對得起來
    assert rig.eng._g1_room(g1) == 8 - sum(o.remaining for o in rig.eng._orders.values()
                                            if rig.eng._is_live(o) and o.side == "Sell")


@pytest.mark.parametrize("direction", DIRS)
def test_g1_never_closes_more_than_the_net(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction, per_side=5)
    rig.step(40)
    d = 1 if direction == "long" else -1
    fake = [PositionRow(kind=KIND_FUTURE, code="TXFL6", direction="Buy" if d > 0 else "Sell", qty=2)]
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: list(fake)
    rig.call("read_positions", kind="future")
    rig.call("read_positions", kind="future")                # 連續兩次一樣：帳上只剩 2 口算數
    room = rig.eng._g1_room(gid)
    cs = "Sell" if direction == "long" else "Buy"
    working = sum(o.remaining for o in rig.eng._orders.values() if rig.eng._is_live(o) and o.side == cs)
    assert room == 2 - working
    rig.broker.positions = real
    rig.call("resume_grid", id=gid)                          # 接受差距（G3）
    mark = len(rig.broker.calls)
    rig.feed("TXFL6", 23700 if direction == "long" else 22300)
    rig.step(6)
    later = [c for c in list(rig.broker.calls)[mark:] if c[0] == "place" and c[2]["cond"] == "Cover"]
    assert sum(c[2]["qty"] for c in later) <= max(0, 2)     # 平倉單不超過帳上淨部位


# ── §16.10 停損 ─────────────────────────────────────────────────────────

def stop_kw(direction, **kw):
    sp = "21800" if direction == "long" else "24200"
    d = {"stop_on": True, "stop_price": sp}
    d.update(kw)
    return d


@pytest.mark.parametrize("direction", DIRS)
def test_stop_touch_then_bounce(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction, **stop_kw(direction), px_buy="mkp", px_sell="mkp")
    q0 = rig.q(gid)
    assert q0 == 5
    hit, back = (21790, 22100) if direction == "long" else (24210, 23900)
    rig.broker.feed_price("TXFL6", str(hit))                 # 碰到停損價又彈回來（同一輪）
    rig.broker.feed_price("TXFL6", str(back))
    rig.step(1)
    st = rig.st(gid)
    assert st.stop and st.stop["state"] in ("cancel", "exit")
    rig.step(10)
    st = rig.st(gid)
    assert st.stop["state"] == "done" and not st.active
    assert rig.q(gid) == 0 and rig.net("TXFL6") == 0
    g = rig.grid(gid)
    assert g["status"] == "stopped_loss"
    assert rig.working("TXFL6") == []
    stops = rig.placed("stop")
    assert stops and all(o.price_type == "MKP" for o in stops)
    r = rig.call("start_grid", id=gid)
    assert r["ok"] is False and "重設" in r["error"]         # 停損後要改設定或重設


@pytest.mark.parametrize("direction", DIRS)
def test_stop_on_gap_open_next_session(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction, **stop_kw(direction), px_buy="mkp", px_sell="mkp", day_only=True)
    rig.broker.end_session()
    rig.clock.set(dt.datetime(2026, 12, 3, 8, 44, 10))      # 隔天日盤準備
    rig.step(2)
    assert rig.st(gid).stop is None
    rig.clock.set(dt.datetime(2026, 12, 3, 8, 45, 5))
    rig.feed("TXFL6", 21500 if direction == "long" else 24500)   # 開盤跳空過停損價
    rig.step(10)
    st = rig.st(gid)
    assert st.stop and st.stop["state"] == "done" and rig.q(gid) == 0


@pytest.mark.parametrize("direction", DIRS)
def test_stop_locked_market_escalates_to_limit_rod(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction, **stop_kw(direction), px_buy="mkp", px_sell="mkp")
    rig.broker.rules["market_fill"] = {"TXFL6": 0}            # 範圍市價一口都成交不了（鎖死）
    rig.feed("TXFL6", 21700 if direction == "long" else 24300)
    rig.step(12)
    stops = rig.placed("stop")
    kinds = [(o.price_type, o.order_type) for o in stops]
    assert kinds[:3] == [("MKP", "IOC")] * 3
    assert kinds[3] == ("LMT", "ROD")                         # 3 輪沒做完改漲跌停價 ROD 排隊
    info = rig.broker.resolve_contract("TXFL6")
    assert stops[3].price == (info.limit_down if direction == "long" else info.limit_up)


@pytest.mark.parametrize("direction", DIRS)
def test_stop_exit_is_not_sent_twice_after_restart(tmp_path, direction):
    px = {"px_sell": "ask5"} if direction == "long" else {"px_buy": "bid5"}
    rig, gid = run_grid(tmp_path, direction, **stop_kw(direction, stop_how="price"), chase="wait", **px)
    rig.feed("TXFL6", 21790 if direction == "long" else 24210)
    rig.step(4)
    stops = rig.placed("stop")
    assert len(stops) == 1 and stops[0].state == "working"   # 掛在委賣5（做空：委買5），不會馬上成交
    rig.restart()
    rig.login()
    rig.step(10)
    stops = rig.placed("stop")
    assert len(stops) == 1                                   # 重開不重複出場
    assert rig.st(gid).stop["state"] == "exit"


@pytest.mark.parametrize("direction,keep,how,left", [("long", 2, "keep", 2), ("long", 2, "all", 0),
                                                     ("short", 2, "all", 0), ("short", 2, "keep", 2)])
def test_stop_respects_keep_setting(tmp_path, direction, keep, how, left):
    rig, gid = run_grid(tmp_path, direction, keep=keep, **stop_kw(direction, stop_keep=how),
                        px_buy="mkp", px_sell="mkp")
    assert rig.q(gid) == 5 + keep
    rig.feed("TXFL6", 21700 if direction == "long" else 24300)
    rig.step(10)
    assert rig.st(gid).stop["state"] == "done"
    assert rig.q(gid) == left and abs(rig.net("TXFL6")) == left


@pytest.mark.parametrize("direction", DIRS)
def test_stop_with_q_within_keep_only_stops_the_grid(tmp_path, direction):
    x = "21000" if direction == "long" else "25000"          # 到價才補：價格到停損價之前不會成交
    rig, gid = boot(tmp_path, direction, keep=2, fill_when="price", fill_price=x,
                    **stop_kw(direction, stop_keep="keep"))
    rig.start(gid)
    rig.step(2)
    assert rig.q(gid) == 0 and rig.placed("initial")         # 還在補部位（q 0 ≤ 留量 2）
    rig.broker.feed_price("TXFL6", "21790" if direction == "long" else "24210")
    rig.step(6)
    assert rig.st(gid).stop["state"] == "done"
    assert rig.placed("stop") == []                          # 只停網格、不出場
    assert rig.working("TXFL6") == []                        # 補部位的單刪掉了


# ── §16.13 別人的委託成交 ─────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_foreign_fill_mine_deducts_from_grid(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    close = "Sell" if direction == "long" else "Buy"
    manual(rig, close, 1, 22000 if direction == "long" else 24000)
    rig.step(2)
    a = alert_of(rig, gid)
    assert a and "不是本模組" in a["text"]
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)
    rig.step(2)
    assert rig.broker.stats["place_calls"] == n              # 暫停：停送新單
    r = rig.call("alert_action", alert_id=a["id"], action="mine")
    assert r["ok"] and rig.q(gid) == 4 + 1 and rig.st(gid).paused is None   # 扣掉 1（之前格子成交多 1）


@pytest.mark.parametrize("direction", DIRS)
def test_foreign_order_ignore_resumes(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    side = "Buy" if direction == "long" else "Sell"
    manual(rig, side, 1, 21000 if direction == "long" else 25000, oc_new=True)   # 別人掛的單（沒成交）
    rig.step(2)
    a = alert_of(rig, gid)
    assert a and [x["id"] for x in a["actions"]] == ["ignore"]
    q = rig.q(gid)
    r = rig.call("alert_action", alert_id=a["id"], action="ignore")
    assert r["ok"] and rig.st(gid).paused is None and rig.q(gid) == q


def test_manual_cancel_pauses_with_two_buttons(tmp_path):
    rig, gid = run_grid(tmp_path)
    o = next(o for o in rig.placed("grid") if o.state == "working")
    rig.broker.manual_cancel(o.broker_id)
    rig.step(2)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "manual"
    a = alert_of(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["resume", "stop"] and "手動刪掉" in a["text"]
    assert rig.call("alert_action", alert_id=a["id"], action="resume")["ok"]
    assert rig.st(gid).paused is None


# ── §16.14 帳務計數 ───────────────────────────────────────────────────────

class BudgetPaper(BrokerPaper):
    """像 broker_http 一樣把帳務查詢記進 budget、自動的超過上限丟 AcctBudgetError。"""

    def __init__(self, *a, **k):
        super().__init__(*a, **k)
        self.budget = None
        self.total = None
        self.pos_calls = []
        self.refresh_calls = []

    def _acct(self, path, manual):
        if self.budget is None:
            return
        if not manual:
            ok, why = self.budget.allow_auto()
            if not ok:
                raise AcctBudgetError(why)
        self.budget.count(path, manual=manual)

    def positions(self, kind, *, manual=False):
        self._acct("/api/v1/portfolio/position_unit", manual)
        self.pos_calls.append((self._now(), kind, manual))       # 真的送出去的才記
        return super().positions(kind, manual=manual)

    def sync_orders(self, kinds=None, refresh=False, *, manual=False):
        if refresh:
            self._acct("/api/v1/order/trades", manual)
            self.refresh_calls.append(self._now())
        return super().sync_orders(kinds, refresh, manual=manual)

    def acct_total_today(self, now=None):
        return self.total


def budget_rig(tmp_path, **rules):
    from engine_rig import Clock, T0, fut_info
    clock = Clock(T0)
    b = BudgetPaper(contracts={"TXFR1": fut_info()}, clock=clock, rules={"daytrade_ok": True, **rules})
    rig = Rig(tmp_path, broker=b, clock=clock)
    b.budget = rig.eng._budget
    return rig, b


def test_account_queries_only_when_designed(tmp_path):
    rig, b = budget_rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    p = 23000
    for i in range(600):                                     # 5 分鐘：價格來回、網格成交
        p = 23000 + (200 if (i // 20) % 2 else -200)
        if i % 10 == 0:
            rig.feed("TXFL6", p)
        rig.step(1)
    assert len(b.pos_calls) == 1                             # 只有開始網格那一次（沒有定時讀部位）
    assert len(b.refresh_calls) <= 1                         # refresh:true 只有連上時（沒有網格時不用）
    assert rig.eng._budget.mine_today() == len(b.pos_calls) + len(b.refresh_calls)


def test_budget_cap_stops_auto_queries_but_manual_still_works(tmp_path):
    rig, b = budget_rig(tmp_path)
    rig.call("set_settings", settings={"acct_cap": 10, "acct_total_stop": 100})
    for _ in range(10):
        rig.eng._budget.count("/api/v1/portfolio/margin")
    rig.login()
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert all(m for _t, _k, m in b.pos_calls)               # 自動的一次都沒送出去（都被擋）
    assert rig.st(gid).established                           # 只靠成交回報照常交易
    s = rig.snap()
    assert s["budget"]["auto_off"] is True
    r = rig.call("read_positions", kind="future")            # 手動照查
    assert r["ok"] is True and b.pos_calls[-1][2] is True


def test_total_unreadable_and_known(tmp_path):
    rig, b = budget_rig(tmp_path)
    rig.login()
    rig.step(2)
    s = rig.snap()
    assert s["budget"]["total"] is None and "整台讀不到" in s["budget"]["text"]
    b.total = (2100, False)
    rig.step(601)
    s = rig.snap()
    assert s["budget"]["total"] == 2100 and s["budget"]["auto_off"] is True   # 整台到 2000 停自動查詢


def test_daily_order_cap_stops_sending(tmp_path):
    rig, gid = boot(tmp_path)
    rig.call("set_settings", settings={"order_cap": 3})
    rig.start(gid)
    rig.step(6)
    assert rig.broker.stats["place_calls"] == 3
    assert rig.snap()["orders_today"] == 3
    assert any("委託到上限" in a["text"] for a in rig.snap()["alerts"])


def _exit_at_cap(tmp_path):
    rig, gid = run_grid(tmp_path)                                  # 補部位成交、網格單掛好
    assert rig.q(gid) == 5
    rig.call("set_settings", settings={"order_cap": rig.snap()["orders_today"]})   # 剛好到上限
    r = rig.call("exit_grid", id=gid)
    assert rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"] is True
    return rig, gid


def test_daily_order_cap_still_lets_exit_orders_out(tmp_path):
    """到上限只擋新掛的網格單；出清（出場）的單照送，部位不會卡著出不去。"""
    rig, gid = _exit_at_cap(tmp_path)
    before = rig.broker.stats["place_calls"]
    rig.step(6)
    rig.step(30)
    assert rig.broker.stats["place_calls"] > before
    assert rig.q(gid) == 0 and rig.net("TXFL6") == 0
    assert any("委託到上限" in a["text"] and "出場、轉倉的單照送" in a["text"] for a in rig.snap()["alerts"])


def test_daily_order_cap_exit_orders_have_a_hard_ceiling(tmp_path, monkeypatch):
    """出場的單也有天花板（上限再多 order_cap_extra 筆）：把多出來的額度設成 0 → 一筆都不送。"""
    from glite import guard
    monkeypatch.setattr(guard, "order_cap_extra", lambda cap: 0)
    rig, gid = _exit_at_cap(tmp_path)
    before = rig.broker.stats["place_calls"]
    rig.step(6)
    rig.step(30)
    assert rig.broker.stats["place_calls"] == before and rig.q(gid) == 5
