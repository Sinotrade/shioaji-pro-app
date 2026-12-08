"""送單價格與追價（pricing.py）：委買委賣第 N 檔、深度不夠、鎖漲跌停、再讓 N 檔跨級距、夾漲跌停、試撮不送、股票市價時段、
期貨市價口數上限拆單、一定成交的送法、追價狀態、退單分類。做多（買進）、做空（賣出）兩邊都測。"""
import datetime as dt
import sys
from decimal import Decimal as D
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import pricing, sessions  # noqa: E402
from glite.ticks import STOCK_RULE, TickRule  # noqa: E402

TXF = TickRule(fixed=D("1"), name="TXF")
NOW = dt.datetime(2026, 12, 2, 10, 0, 0)


def trading(d):
    return d.weekday() < 5


def book(bids=("100", "99.5", "99", "98.5", "98"), asks=("100.5", "101", "101.5", "102", "102.5"), age=0.0,
         simtrade=False):
    return pricing.make_book(bids, asks, ts=NOW - dt.timedelta(seconds=age), simtrade=simtrade)


# ── 價格參照 ──────────────────────────────────────────────────────────────

def test_bid_ask_nth_level():
    b = book()
    px = pricing.price_for("ask3", "Buy", b, STOCK_RULE, "110", "90", 0, "stock")
    assert (px.ok, px.price_type, px.order_type, px.price) == (True, "LMT", "ROD", D("101.5"))
    px = pricing.price_for("bid2", "Sell", b, STOCK_RULE, "110", "90", 0, "stock")
    assert px.price == D("99.5")


def test_depth_not_enough_uses_deepest():
    b = book(asks=("100.5", "101"))
    px = pricing.price_for("ask5", "Buy", b, STOCK_RULE, "110", "90", 0, "stock")
    assert px.price == D("101") and "第 2 檔" in px.note


def test_locked_side_uses_limit():
    b = book(asks=())                                   # 鎖漲停：沒有人賣
    px = pricing.price_for("ask1", "Buy", b, STOCK_RULE, "110", "90", 0, "stock")
    assert (px.ok, px.price, px.order_type) == (True, D("110"), "ROD") and "沒有掛單" in px.note
    b = book(bids=())                                   # 鎖跌停：沒有人買
    px = pricing.price_for("bid1", "Sell", b, STOCK_RULE, "110", "90", 0, "stock")
    assert px.price == D("90")
    px = pricing.price_for("bid1", "Sell", book(bids=()), STOCK_RULE, None, None, 0, "stock")
    assert not px.ok


def test_ticks_cross_band():
    b = book(bids=("50.1",), asks=("49.95",))
    px = pricing.price_for("ask1", "Buy", b, STOCK_RULE, "55", "45", 2, "stock")
    assert px.price == D("50.1")                        # 49.95 → 50.0 → 50.1（跨過 50 元級距）
    px = pricing.price_for("bid1", "Sell", b, STOCK_RULE, "55", "45", 2, "stock")
    assert px.price == D("49.95")                       # 50.1 → 50.0 → 49.95


def test_ticks_clamped_to_limits():
    b = book(bids=("90.5",), asks=("109.5",))
    assert pricing.price_for("ask1", "Buy", b, STOCK_RULE, "110", "90", 3, "stock").price == D("110")
    assert pricing.price_for("bid1", "Sell", b, STOCK_RULE, "110", "90", 5, "stock").price == D("90")


def test_futures_ticks():
    b = pricing.make_book(["48000"], ["48001"], ts=NOW)
    assert pricing.price_for("ask1", "Buy", b, TXF, "52000", "43000", 3, "future").price == D("48004")
    assert pricing.price_for("bid1", "Sell", b, TXF, "52000", "43000", 3, "future").price == D("47997")


def test_limit_ref():
    px = pricing.price_for("limit", "Buy", None, TXF, "52000", "43000", 0, "future")
    assert (px.price_type, px.order_type, px.price) == ("LMT", "ROD", D("52000"))
    assert pricing.price_for("limit", "Sell", None, TXF, "52000", "43000", 0, "future").price == D("43000")
    assert not pricing.price_for("limit", "Sell", None, TXF, None, None, 0, "future").ok


def test_market_refs():
    px = pricing.price_for("mkp", "Buy", None, TXF, None, None, 0, "future")
    assert (px.ok, px.price_type, px.order_type, px.price) == (True, "MKP", "IOC", None)
    assert not pricing.price_for("mkp", "Buy", None, STOCK_RULE, None, None, 0, "stock").ok   # 股票不能 mkp
    px = pricing.price_for("mkt", "Sell", None, TXF, None, None, 0, "future")
    assert (px.price_type, px.order_type) == ("MKT", "IOC")
    assert not pricing.price_for("bid9", "Buy", book(), TXF, None, None).ok


def test_stock_market_time_rules():
    cont = sessions.phase(dt.datetime(2026, 12, 2, 10, 0), "stock", "", trading)
    auct = sessions.phase(dt.datetime(2026, 12, 2, 13, 27), "stock", "", trading)
    px = pricing.price_for("mkt", "Buy", None, STOCK_RULE, "110", "90", 0, "stock", phase=cont)
    assert (px.price_type, px.order_type) == ("MKT", "IOC")
    px = pricing.price_for("mkt", "Buy", None, STOCK_RULE, "110", "90", 0, "stock", phase=auct)
    assert (px.price_type, px.order_type, px.price) == ("LMT", "ROD", D("110")) and "漲停" in px.note
    px = pricing.price_for("mkt", "Sell", None, STOCK_RULE, "110", "90", 0, "stock", phase=cont, no_market=True)
    assert (px.price_type, px.price) == ("LMT", D("90")) and "不能用市價" in px.note


def test_no_book():
    px = pricing.price_for("bid1", "Buy", None, TXF, "52000", "43000", 0, "future")
    assert not px.ok and "不送" in px.reason


def test_choose_book():
    fresh, stale, sim = book(age=1), book(age=6), book(age=0, simtrade=True)
    snap = pricing.make_book(["99"], ["100"], ts=NOW - dt.timedelta(seconds=40), source="snapshot")
    assert pricing.choose_book(fresh, snap, NOW)[0] is fresh
    b, why = pricing.choose_book(stale, snap, NOW)
    assert b.source == "snapshot" and b.bids == (D("99"),) and "快照" in why
    assert pricing.choose_book(sim, snap, NOW)[0].source == "snapshot"
    b, why = pricing.choose_book(stale, None, NOW)
    assert b is None and "不送" in why
    # 快照只有一檔：第 2～5 檔也用它
    px = pricing.price_for("bid3", "Sell", pricing.choose_book(None, snap, NOW)[0], STOCK_RULE, "110", "90", 0, "stock")
    assert px.price == D("99")


# ── 各時段能送的單 ────────────────────────────────────────────────────────

def test_allowed_by_phase():
    f_trial = sessions.phase(dt.datetime(2026, 12, 2, 8, 35), "future", "TXF", trading)
    f_cont = sessions.phase(dt.datetime(2026, 12, 2, 9, 0), "future", "TXF", trading)
    s_trial = sessions.phase(dt.datetime(2026, 12, 2, 8, 50), "stock", "", trading)
    s_auct = sessions.phase(dt.datetime(2026, 12, 2, 13, 26), "stock", "", trading)
    closed = sessions.phase(dt.datetime(2026, 12, 2, 14, 0), "future", "TXF", trading)
    assert pricing.allowed(f_trial, "LMT", "ROD") == "試撮時段不送單"
    assert pricing.allowed(s_trial, "LMT", "ROD") == "試撮時段不送單"
    assert pricing.allowed(closed, "LMT", "ROD") == "現在不是交易時段"
    for pt, ot in (("LMT", "ROD"), ("LMT", "IOC"), ("MKT", "IOC"), ("MKP", "IOC")):
        assert pricing.allowed(f_cont, pt, ot) == ""
    assert pricing.allowed(f_cont, "MKT", "ROD") == "市價、範圍市價只能用 IOC"
    assert pricing.allowed(s_auct, "MKT", "IOC") == "收盤集合競價只收限價 ROD"
    assert pricing.allowed(s_auct, "LMT", "ROD") == ""
    assert pricing.allowed(s_auct, "MKP", "IOC", "stock") == "股票不能用範圍市價"


def test_can_cancel_windows():
    assert pricing.can_cancel(sessions.phase(dt.datetime(2026, 12, 2, 8, 40), "future", "TXF", trading))
    assert not pricing.can_cancel(sessions.phase(dt.datetime(2026, 12, 2, 8, 44), "future", "TXF", trading))
    assert not pricing.can_cancel(sessions.phase(dt.datetime(2026, 12, 2, 14, 59), "future", "TXF", trading))
    assert not pricing.can_cancel(sessions.phase(dt.datetime(2026, 12, 2, 17, 24), "future", "CDF", trading))
    assert not pricing.can_cancel(None)


def test_split_qty():
    assert pricing.split_qty(25, "future", "MKT", night=False) == [10, 10, 5]
    assert pricing.split_qty(25, "future", "MKT", night=True) == [5, 5, 5, 5, 5]
    assert pricing.split_qty(250, "future", "LMT") == [100, 100, 50]
    assert pricing.split_qty(150, "future", "MKP") == [100, 50]
    assert pricing.split_qty(1000, "stock", "LMT") == [499, 499, 2]
    assert pricing.split_qty(25, "future", "MKP", chunk=10) == [10, 10, 5]
    assert pricing.split_qty(0, "future", "LMT") == []


# ── 一定成交的送法 ────────────────────────────────────────────────────────

def test_sure_steps_futures_sell():
    seq = pricing.sure_steps("future", "Sell", "52000", "43000")
    assert [(p.price_type, p.order_type, p.price) for p in seq] == [
        ("MKP", "IOC", None), ("LMT", "IOC", D("43000")), ("LMT", "ROD", D("43000"))]
    assert seq[0].chunk == 10


def test_sure_steps_short_buy_back_uses_limit_up():
    seq = pricing.sure_steps("future", "Buy", "52000", "43000")
    assert [p.price for p in seq] == [None, D("52000"), D("52000")]


def test_sure_step_rules():
    up, dn = "52000", "43000"
    assert pricing.sure_step("future", "Sell", up, dn, rounds=3, mkp_bad=True).order_type == "ROD"
    p = pricing.sure_step("future", "Sell", up, dn, rounds=5, lmt_bad=True)
    assert p.price_type == "MKP"                        # 限價因價格被退之後只用範圍市價
    assert not pricing.sure_step("future", "Sell", up, dn, mkp_bad=True, lmt_bad=True).ok
    p = pricing.sure_step("future", "Sell", up, dn, continuous=False)
    assert not p.ok and "連續交易" in p.reason            # 試撮時段等連續交易
    p = pricing.sure_step("stock", "Sell", "110", "90")
    assert (p.price_type, p.order_type, p.price) == ("LMT", "ROD", D("90"))


# ── 追價 ──────────────────────────────────────────────────────────────────

T0 = dt.datetime(2026, 12, 2, 9, 30, 0)
CFG = pricing.ChaseCfg("chase", 5, 2, 5)


def o(cid, qty, state="working", filled=0, cancelled=0):
    return {"cid": cid, "qty": qty, "state": state, "filled": filled, "cancelled": cancelled}


def test_chase_limit_cycle():
    st = pricing.chase_start(5)
    step = pricing.chase_next(st, [], T0, CFG)
    assert step.action == "send" and step.qtys == (5,)
    st = pricing.chase_sent(st, 5, T0)
    assert pricing.chase_next(st, [o("a", 5)], T0 + dt.timedelta(seconds=4), CFG).action == "wait"
    step = pricing.chase_next(st, [o("a", 5)], T0 + dt.timedelta(seconds=5), CFG)
    assert step.action == "cancel" and step.cids == ("a",)
    assert pricing.chase_next(st, [o("a", 5, "cancelling")], T0 + dt.timedelta(seconds=6), CFG).action == "wait"
    # 刪單回報到了、成交回報還沒到（刪 3、成交只記到 1）→ 等，不重掛
    st = pricing.ChaseState(**{**st.__dict__, "filled": 1})
    step = pricing.chase_next(st, [o("a", 5, "done", filled=1, cancelled=3)], T0 + dt.timedelta(seconds=7), CFG)
    assert step.action == "wait"
    st = pricing.ChaseState(**{**st.__dict__, "filled": 2})
    step = pricing.chase_next(st, [o("a", 5, "done", filled=2, cancelled=3)], T0 + dt.timedelta(seconds=7), CFG)
    assert step.action == "send" and step.qtys == (3,) and step.state.tries == 1   # 鎖定量 − 已成交
    st = pricing.chase_sent(step.state, 3, T0 + dt.timedelta(seconds=8))
    step = pricing.chase_next(st, [o("b", 3)], T0 + dt.timedelta(seconds=13), CFG)
    assert step.action == "cancel"
    st = pricing.ChaseState(**{**st.__dict__, "tries": 2})
    step = pricing.chase_next(st, [o("b", 3)], T0 + dt.timedelta(seconds=13), CFG)
    assert step.action == "stop" and step.state.stopped and step.state.alerted   # 最後一筆照舊掛著
    assert pricing.chase_next(step.state, [o("b", 3)], T0 + dt.timedelta(seconds=30), CFG).action == "wait"


def test_chase_locked_qty_not_changed_by_price():
    st = pricing.chase_sent(pricing.chase_start(7), 7, T0)
    # 現價在格線兩側來回、現在「該有」的量變了也不影響：掛著的單不刪不補
    assert pricing.chase_next(st, [o("a", 7)], T0 + dt.timedelta(seconds=1), CFG).action == "wait"
    assert st.locked == 7


def test_chase_split_continues():
    st = pricing.chase_start(250)
    step = pricing.chase_next(st, [], T0, CFG, kind="future", price_type="LMT")
    assert step.qtys == (100, 100, 50)
    st = pricing.chase_sent(st, 100, T0)
    assert pricing.chase_next(st, [o("a", 100, "sending")], T0, CFG).action == "wait"
    step = pricing.chase_next(st, [o("a", 100)], T0 + dt.timedelta(seconds=1), CFG)
    assert step.action == "send" and step.qtys == (100, 50)        # 拆單中還沒送完的照常續送


def test_chase_ioc_resend_after_secs():
    st = pricing.chase_sent(pricing.chase_start(5), 5, T0)
    done = [o("a", 5, "done", filled=3, cancelled=2)]
    st = pricing.ChaseState(**{**st.__dict__, "filled": 3})
    assert pricing.chase_next(st, done, T0 + dt.timedelta(seconds=2), CFG, ioc=True).action == "wait"
    step = pricing.chase_next(st, done, T0 + dt.timedelta(seconds=5), CFG, ioc=True)
    assert step.action == "send" and step.qtys == (2,) and step.state.tries == 1
    st = pricing.ChaseState(**{**step.state.__dict__, "tries": 2, "sent_at": T0, "attempt_sent": 2})
    step = pricing.chase_next(st, [o("b", 2, "done", filled=0, cancelled=2)], T0 + dt.timedelta(seconds=9), CFG,
                              ioc=True)
    assert step.action == "stop"


def test_chase_wait_mode_alerts_once():
    cfg = pricing.ChaseCfg("wait", 5, 5, 5)
    st = pricing.chase_sent(pricing.chase_start(4), 4, T0)
    assert pricing.chase_next(st, [o("a", 4)], T0 + dt.timedelta(minutes=4), cfg).action == "wait"
    step = pricing.chase_next(st, [o("a", 4)], T0 + dt.timedelta(minutes=5), cfg)
    assert step.action == "alert" and step.state.alerted
    assert pricing.chase_next(step.state, [o("a", 4)], T0 + dt.timedelta(minutes=9), cfg).action == "wait"
    st2 = pricing.ChaseState(**{**step.state.__dict__, "filled": 1})
    step = pricing.chase_next(st2, [o("a", 4, "done", filled=1, cancelled=3)], T0 + dt.timedelta(minutes=10), cfg)
    assert step.action == "stop" and "還差 3" in step.reason


def test_chase_no_cancel_window_and_unknown():
    st = pricing.chase_sent(pricing.chase_start(2), 2, T0)
    assert pricing.chase_next(st, [o("a", 2)], T0 + dt.timedelta(seconds=9), CFG, can_cancel=False).action == "wait"
    assert pricing.chase_next(st, [o("a", 2, "unknown")], T0 + dt.timedelta(seconds=60), CFG).action == "wait"


def test_chase_rejected_then_unsent():
    st = pricing.chase_sent(pricing.chase_start(3), 3, T0)
    step = pricing.chase_next(st, [o("a", 3, "failed")], T0, CFG)
    assert step.action == "rejected" and step.cids == ("a",)
    st = pricing.chase_unsent(st, 3)
    assert pricing.chase_next(st, [], T0 + dt.timedelta(seconds=3), CFG).qtys == (3,)


def test_chase_done():
    st = pricing.ChaseState(locked=3, filled=3, attempt_qty=3, attempt_sent=3, sent_at=T0)
    assert pricing.chase_next(st, [o("a", 3, "done", filled=3)], T0, CFG).action == "done"


# ── 退單分類 ──────────────────────────────────────────────────────────────

def test_classify_reject():
    assert pricing.classify_reject("MMA前筆委託扣款未完成，請稍後再委託!") == "temporary"
    assert pricing.classify_reject("系統忙碌中") == "temporary"
    assert pricing.classify_reject("Request timeout") == "temporary"
    assert pricing.classify_reject("保證金不足") == "funds"
    assert pricing.classify_reject("可賣數量不足") == "funds"
    assert pricing.classify_reject("委託價格超過漲跌幅範圍") == "price"
    assert pricing.classify_reject("價格不合理") == "price"
    assert pricing.classify_reject("帳號錯誤") == "other"
    assert pricing.classify_reject(None) == "other"


def test_retry_after():
    assert [pricing.retry_after(n) for n in range(1, 7)] == [3, 6, 12, 24, 48, None]
