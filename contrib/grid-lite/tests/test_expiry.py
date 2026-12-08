"""期貨到期（expiry.py）：結算日、下個月合約（BRF 月份字母對不上、週契約、調整型契約）、轉倉開始時間、
四種轉倉條件與資料太舊、平移、結算換月與提醒的時間點、轉倉狀態機（兩種順序、只建真的平掉的口數、截止三種、重開續轉）。"""
import datetime as dt
import sys
from decimal import Decimal as D
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import expiry, pricing, spec  # noqa: E402
from glite.models import ContractInfo  # noqa: E402
from glite.ticks import STOCK_FUT_RULE, TickRule  # noqa: E402

TXF = TickRule(fixed=D("1"), name="TXF")
SETTLE = dt.date(2026, 12, 16)
NOW = dt.datetime(2026, 12, 14, 10, 0, 0)


def trading(d):
    return d.weekday() < 5


def fut(direction="long", code="TXF", **kw):
    base = dict(upper="50000", lower="46000", grids=10, lots=1, keep=2, expiry="roll")
    base.update(kw)
    return spec.new_spec("future", code, direction, **base)


def row(code, month, ltd, root=None):
    d = {"code": code, "month": month, "ltd": ltd}
    if root:
        d["root"] = root
    return d


# ── 結算日與下個月 ────────────────────────────────────────────────────────

def test_settle_day():
    assert expiry.settle_day(ContractInfo(kind="future", code="TXFL6", last_trading_date=SETTLE)) == SETTLE
    assert expiry.settle_day({"ltd": "2026-12-16"}) == SETTLE
    assert expiry.settle_day(ContractInfo(kind="future", code="TXFL6")) is None
    assert expiry.settle_day(None) is None


def test_next_contract_normal_and_alias():
    rows = [row("TMFR1", "202612", "2026-12-16"), row("TMFL6", "202612", "2026-12-16"),
            row("TMFA7", "202701", "2027-01-20"), row("TMFB7", "202702", "2027-02-17"),
            row("TMFC7", "202703", "2027-03-17")]
    assert expiry.next_contract(rows, "TMFL6")["code"] == "TMFA7"
    assert expiry.next_contract(rows, "TMFA7")["code"] == "TMFB7"
    assert expiry.next_contract(rows, "TMFC7") is None


def test_next_contract_brf_letters_dont_match():
    rows = [row("BRFL6", "202610", "2026-10-30"), row("BRFB7", "202612", "2026-12-30"),
            row("BRFA7", "202611", "2026-11-30")]
    assert expiry.next_contract(rows, "BRFL6")["code"] == "BRFA7"     # 不是字母 L 加 1


def test_next_contract_skips_weekly_and_adjusted():
    rows = [row("MXFL6", "202612", "2026-12-16"), row("MX1A7", "202701", "2027-01-06", root="MXF"),
            row("MXF202701W1", "202701W1", "2027-01-06", root="MXF"), row("MXFA7", "202701", "2027-01-20")]
    assert expiry.next_contract(rows, "MXFL6")["code"] == "MXFA7"
    rows = [row("DCFL6", "202612", "2026-12-16"), row("DC1A7", "202701", "2027-01-20"),
            row("DCFA7", "202701", "2027-01-20")]
    assert expiry.next_contract(rows, "DCFL6")["code"] == "DCFA7"


def test_next_contract_current_as_object():
    cur = ContractInfo(kind="future", code="TXFL6", root="TXF", delivery_month="202612",
                       last_trading_date=SETTLE)
    rows = [ContractInfo(kind="future", code="TXFA7", root="TXF", delivery_month="202701",
                         last_trading_date=dt.date(2027, 1, 20)), cur]
    assert expiry.next_contract(rows, cur).code == "TXFA7"


# ── 轉倉開始時間 ──────────────────────────────────────────────────────────

def test_roll_start_days_and_date():
    assert expiry.roll_start(fut(roll_days=2), SETTLE, trading) == dt.datetime(2026, 12, 14, 9, 0)
    assert expiry.roll_start(fut(roll_days=0, roll_time="10:30"), SETTLE, trading) == dt.datetime(2026, 12, 16, 10, 30)
    assert expiry.roll_start(fut(roll_days=3), SETTLE, trading) == dt.datetime(2026, 12, 11, 9, 0)   # 跨週末
    s = fut(roll_from="date", roll_date="2026-12-10", roll_time="20:00")
    assert expiry.roll_start(s, SETTLE, trading) == dt.datetime(2026, 12, 10, 20, 0)
    assert expiry.roll_start(fut(roll_from="date", roll_date="2026-12-16"), SETTLE, trading) is None
    assert expiry.roll_start(fut(), None, trading) is None
    assert expiry.roll_start(fut(), SETTLE, lambda d: None) is None
    assert expiry.roll_force_at(fut(roll_deadline="force"), SETTLE) == dt.datetime(2026, 12, 16, 13, 20)
    assert expiry.roll_force_at(fut(), SETTLE) is None


# ── 轉倉條件 ──────────────────────────────────────────────────────────────

def bk(bid, ask, age=0.0, sim=False):
    return pricing.make_book([bid], [ask], ts=NOW - dt.timedelta(seconds=age), simtrade=sim)


def test_roll_value_none():
    assert expiry.roll_value(fut(), "long", None, None, None, None, NOW) == (True, None, "")


def test_roll_value_cost_long_and_short():
    near, far = bk("48000", "48001"), bk("48029", "48030")
    ok, v, why = expiry.roll_value(fut(roll_cond="cost", roll_n="20"), "long", near, far, None, None, NOW)
    assert (ok, v) == (False, D("30")) and "30 點" in why                   # 遠月委賣1 − 近月委買1
    assert expiry.roll_value(fut(roll_cond="cost", roll_n="40"), "long", near, far, None, None, NOW)[:2] == (True, D("30"))
    ok, v, _ = expiry.roll_value(fut("short", roll_cond="cost", roll_n="0"), "short", near, far, None, None, NOW)
    assert (ok, v) == (True, D("-28"))                                      # 近月委賣1 − 遠月委買1 = 48001 − 48029
    ok, v, _ = expiry.roll_value(fut("short", roll_cond="cost", roll_n="-30"), "short", near, far, None, None, NOW)
    assert not ok and v == D("-28")


def test_roll_value_cost_stale_or_out_of_sync():
    s = fut(roll_cond="cost", roll_n="100")
    ok, v, why = expiry.roll_value(s, "long", bk("48000", "48001", age=6), bk("48029", "48030"), None, None, NOW)
    assert not ok and v is None and "超過 5 秒" in why
    ok, _v, why = expiry.roll_value(s, "long", bk("48000", "48001", age=1.5), bk("48029", "48030"), None, None, NOW)
    assert not ok and "時間差超過 1 秒" in why
    ok, _v, why = expiry.roll_value(s, "long", bk("48000", "48001", sim=True), bk("48029", "48030"), None, None, NOW)
    assert not ok and "試撮" in why
    assert not expiry.roll_value(s, "long", None, bk("1", "2"), None, None, NOW)[0]


def test_roll_value_diff_and_abs():
    near = (D("48000"), NOW - dt.timedelta(seconds=10))
    far = {"price": "47950", "ts": NOW - dt.timedelta(seconds=30)}
    ok, v, _ = expiry.roll_value(fut(roll_cond="diff", roll_n="0"), "long", None, None, near, far, NOW)
    assert (ok, v) == (True, D("-50"))                                     # 遠月 − 近月
    ok, v, why = expiry.roll_value(fut(roll_cond="abs", roll_n="40"), "long", None, None, near, far, NOW)
    assert (ok, v) == (False, D("50")) and "相差 50 點" in why
    assert expiry.roll_value(fut(roll_cond="abs", roll_n="50"), "short", None, None, near, far, NOW)[0]
    stale = (D("47950"), NOW - dt.timedelta(seconds=61))
    ok, v, why = expiry.roll_value(fut(roll_cond="diff", roll_n="100"), "long", None, None, near, stale, NOW)
    assert not ok and v is None and "60 秒" in why
    sim = (D("47950"), NOW, True)
    assert "試撮" in expiry.roll_value(fut(roll_cond="diff"), "long", None, None, near, sim, NOW)[2]


# ── 平移 ──────────────────────────────────────────────────────────────────

def test_shift_amount_mid_aligned():
    assert expiry.shift_amount(bk("48000", "48001"), bk("48030", "48032"), TXF) == D("31")   # 30.5 四捨五入
    assert expiry.shift_amount(bk("48000", "48001"), bk("47970", "47971"), TXF) == D("-30")
    assert expiry.shift_amount(bk("48000", "48001"), bk("47969", "47971"), TXF) == D("-31")   # −30.5 往遠離 0 進位
    assert expiry.shift_amount(bk("101", "101.5"), bk("103.5", "103.5"), STOCK_FUT_RULE) == D("2.5")
    assert expiry.shift_amount(None, bk("1", "2"), TXF) is None
    assert expiry.shift_amount_fills("48000.4", "48030.9", TXF) == D("31")


def test_shifted_spec():
    s = fut("long", stop_on=True, stop_price="45000", fill_when="price", fill_price="47000")
    t = expiry.shifted(s, D("31"))
    assert (t.upper, t.lower, t.stop_price, t.fill_price) == (D("50031"), D("46031"), D("45031"), D("47031"))
    assert expiry.shifted(s, None) == s


# ── 結算換月與提醒 ────────────────────────────────────────────────────────

def test_settle_times():
    t = expiry.settle_times(SETTLE, "TXF", False, trading)
    assert t["cancel_at"] == dt.datetime(2026, 12, 16, 13, 25) and t["close_at"] == dt.datetime(2026, 12, 16, 13, 30)
    assert t["refill_at"] == dt.datetime(2026, 12, 16, 15, 0)                     # 指數期：當晚夜盤
    assert expiry.settle_times(SETTLE, "CDF", False, trading)["refill_at"] == dt.datetime(2026, 12, 16, 17, 25)
    assert expiry.settle_times(SETTLE, "DHF", False, trading)["refill_at"] == dt.datetime(2026, 12, 17, 8, 45)
    assert expiry.settle_times(SETTLE, "TXF", True, trading)["refill_at"] == dt.datetime(2026, 12, 17, 8, 45)
    fri = dt.date(2026, 12, 18)
    assert expiry.settle_times(fri, "DHF", False, trading)["refill_at"] == dt.datetime(2026, 12, 21, 8, 45)


def test_remind():
    assert expiry.remind_start(SETTLE, 1, trading) == dt.date(2026, 12, 15)
    assert expiry.should_remind(dt.date(2026, 12, 15), SETTLE, 1, trading)
    assert expiry.should_remind(SETTLE, SETTLE, 1, trading)
    assert not expiry.should_remind(dt.date(2026, 12, 14), SETTLE, 1, trading)
    assert not expiry.should_remind(dt.date(2026, 12, 17), SETTLE, 1, trading)
    assert expiry.should_remind(SETTLE, SETTLE, 0, trading)          # 前一晚夜盤算結算日那一天
    assert not expiry.should_remind(dt.date(2026, 12, 15), SETTLE, 0, trading)


# ── 轉倉狀態機 ────────────────────────────────────────────────────────────

T = dt.datetime(2026, 12, 14, 9, 0, 0)


def st0(**kw):
    return expiry.RollState(near="TXFL6", far="TXFA7", **kw)


def cx(now=T, **kw):
    base = dict(start_at=T, continuous=True, q=5, cancel_done=True)
    base.update(kw)
    return expiry.RollCtx(now=now, **base)


def to_batch(s, sp, q=5, acct=5, others=0, now=T):
    """從 idle 走到第一筆第 1 腳送出。"""
    s, a = expiry.roll_next(s, sp, cx(now, q=q))
    assert a.kind == "watch"
    s, a = expiry.roll_next(s, sp, cx(now, q=q, cond_ok=True))
    assert a.kind == "cancel_grid" and s.phase == "rolling"
    s, a = expiry.roll_next(s, sp, cx(now, q=q, cond_ok=True))
    assert a.kind == "read_positions"
    s, a = expiry.roll_next(s, sp, cx(now, q=q, cond_ok=True, acct_same_dir=acct, others_close=others))
    return s, a


def test_idle_needs_time_continuous_not_paused():
    sp = fut()
    assert expiry.roll_next(st0(), sp, cx(T - dt.timedelta(seconds=1)))[1].kind == "none"
    assert expiry.roll_next(st0(), sp, cx(continuous=False))[1].kind == "none"
    assert expiry.roll_next(st0(), sp, cx(paused=True))[1].kind == "none"
    assert expiry.roll_next(st0(), sp, cx(start_at=None))[1].kind == "none"
    s, a = expiry.roll_next(st0(), sp, cx(T + dt.timedelta(days=1)))       # 逾期：之後照樣開始
    assert a.kind == "watch" and s.phase == "watch"


def test_watch_waits_for_condition():
    sp = fut(roll_cond="cost", roll_n="10")
    s, _ = expiry.roll_next(st0(), sp, cx())
    s, a = expiry.roll_next(s, sp, cx(cond_ok=False, cond_text="轉倉多付 30 點"))
    assert a.kind == "wait" and a.text == "轉倉多付 30 點" and s.phase == "watch"
    s, a = expiry.roll_next(s, sp, cx(cond_ok=True))
    assert a.kind == "cancel_grid"


def test_cancel_wait_max_30s_and_prepare_quiet():
    sp = fut()
    s, _ = expiry.roll_next(st0(), sp, cx())
    s, _ = expiry.roll_next(s, sp, cx())
    s, a = expiry.roll_next(s, sp, cx(T + dt.timedelta(seconds=10), cancel_done=False))
    assert a.kind == "cancel_grid"
    s, a = expiry.roll_next(s, sp, cx(T + dt.timedelta(seconds=30), cancel_done=False, in_flight=True))
    assert a.kind == "wait" and s.step == "prepare"                       # 刪不掉最多等 30 秒；路上有單先等
    s, a = expiry.roll_next(s, sp, cx(T + dt.timedelta(seconds=31), last_fill_at=T + dt.timedelta(seconds=29)))
    assert a.kind == "wait"                                               # 最後一筆成交未滿 3 秒
    s, a = expiry.roll_next(s, sp, cx(T + dt.timedelta(seconds=32), last_fill_at=T + dt.timedelta(seconds=29)))
    assert a.kind == "read_positions"
    s, a = expiry.roll_next(s, sp, cx(T + dt.timedelta(seconds=33)))
    assert a.kind == "wait"                                               # 只讀一次


def test_full_roll_close_first_long():
    sp = fut("long", roll_lots=2, roll_gap_secs=5)
    s, a = to_batch(st0(), sp)
    assert s.total == 5
    sent = []
    now = T
    while True:
        assert a.kind == "send" and a.leg == 1
        assert (a.code, a.side, a.oc) == ("TXFL6", "Sell", "close")
        sent.append(a.qty)
        s, b = expiry.roll_next(s, sp, cx(now))
        assert b.kind == "wait"                                            # 第 1 腳還沒結果
        s, b = expiry.roll_next(s, sp, cx(now, leg_final=True, leg_filled=a.qty))
        assert b.kind == "send" and b.leg == 2 and (b.code, b.side, b.oc, b.qty) == ("TXFA7", "Buy", "open", a.qty)
        s, b = expiry.roll_next(s, sp, cx(now, leg_final=True, leg_filled=a.qty))
        if s.phase == "rolled":
            assert b.kind == "rolled"
            break
        assert b.kind == "wait" and s.gap_until == now + dt.timedelta(seconds=5)
        assert expiry.roll_next(s, sp, cx(now + dt.timedelta(seconds=4)))[1].kind == "wait"
        now = now + dt.timedelta(seconds=5)
        s, a = expiry.roll_next(s, sp, cx(now))
    assert sent == [2, 2, 1] and s.done == 5


def test_open_first_short_leg_order():
    sp = fut("short", roll_lots=5, roll_order="open_first")
    s, a = to_batch(st0(), sp)
    assert (a.code, a.side, a.oc) == ("TXFA7", "Sell", "open")             # 先建遠月（做空＝賣）
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=5))
    assert (b.code, b.side, b.oc) == ("TXFL6", "Buy", "close")             # 再平近月（買回）


def test_leg2_only_what_leg1_filled_then_stuck():
    sp = fut(roll_lots=2)
    s, a = to_batch(st0(), sp)
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=1, leg_failed=True))
    assert b.kind == "send" and b.leg == 2 and b.qty == 1                  # 只建真的平掉的口數
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=1))
    assert b.kind == "stuck" and s.done == 1 and "1／2" in s.reason


def test_leg1_nothing_filled_is_stuck():
    sp = fut(roll_lots=2)
    s, a = to_batch(st0(), sp)
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=0, leg_failed=True))
    assert b.kind == "stuck" and s.phase == "stuck" and s.done == 0


def test_leg2_partial_is_stuck():
    sp = fut(roll_lots=2)
    s, a = to_batch(st0(), sp)
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=2))
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=1, leg_failed=True))
    assert b.kind == "stuck" and s.done == 1 and "對不起來" in s.reason


def test_total_limited_by_account_and_others():
    sp = fut(roll_lots=10)
    s, a = to_batch(st0(), sp, q=3, acct=4, others=2)                       # 兩個網格同月份：別人掛著的 CLOSE 扣掉
    assert s.total == 2 and a.qty == 2
    s, a = to_batch(st0(), sp, q=5, acct=3)                                # 帳上沒有的不轉
    assert s.total == 3


def test_nothing_in_account():
    sp = fut()
    s, a = to_batch(st0(), sp, q=3, acct=0)
    assert a.kind == "stuck" and "帳上沒有可以轉的部位" in s.reason
    s, a = to_batch(st0(), sp, q=0, acct=0)
    assert a.kind == "rolled"


def test_check_each_vs_once():
    sp_each = fut(roll_cond="diff", roll_n="10", roll_check="each", roll_lots=1)
    s, a = to_batch(st0(), sp_each, q=2, acct=2)
    s, _ = expiry.roll_next(s, sp_each, cx(leg_final=True, leg_filled=1))
    s, _ = expiry.roll_next(s, sp_each, cx(leg_final=True, leg_filled=1))
    later = T + dt.timedelta(seconds=10)
    s2, b = expiry.roll_next(s, sp_each, cx(later, cond_ok=False))
    assert b.kind == "wait"                                               # each：每一筆前重看
    s2, b = expiry.roll_next(s2, sp_each, cx(later, cond_ok=True))
    assert b.kind == "send"
    sp_once = fut(roll_cond="diff", roll_n="10", roll_check="once", roll_lots=1)
    s, a = to_batch(st0(), sp_once, q=2, acct=2)
    s, _ = expiry.roll_next(s, sp_once, cx(leg_final=True, leg_filled=1))
    s, _ = expiry.roll_next(s, sp_once, cx(leg_final=True, leg_filled=1))
    assert expiry.roll_next(s, sp_once, cx(later, cond_ok=False))[1].kind == "send"   # once：不再看


def test_deadline_settle_from_watch():
    sp = fut(roll_cond="cost")
    s, _ = expiry.roll_next(st0(), sp, cx())
    s, a = expiry.roll_next(s, sp, cx(near_closed=True))
    assert a.kind == "settle" and a.qty == 5 and s.phase == "settle"


def test_deadline_settle_mid_batch_close_first():
    sp = fut(roll_lots=2)
    s, a = to_batch(st0(), sp)
    s, b = expiry.roll_next(s, sp, cx(near_closed=True, leg_filled=1))      # 近月收了：平掉的 1 口照樣建遠月
    assert b.kind == "send" and b.leg == 2 and b.code == "TXFA7" and b.qty == 1
    s, b = expiry.roll_next(s, sp, cx(near_closed=True, leg_final=False))
    assert b.kind == "wait"
    s, b = expiry.roll_next(s, sp, cx(near_closed=True, leg_final=True, leg_filled=1))
    assert b.kind == "settle" and s.done == 1 and s.rest == 4


def test_deadline_settle_open_first_near_leg_dead():
    sp = fut(roll_lots=2, roll_order="open_first")
    s, a = to_batch(st0(), sp)
    s, b = expiry.roll_next(s, sp, cx(leg_final=True, leg_filled=2))        # 遠月建好 2 口，要平近月
    s, b = expiry.roll_next(s, sp, cx(near_closed=True))
    assert b.kind == "settle" and s.done == 2 and s.rest == 3              # 近月那 2 口讓它結算


def test_deadline_force_uses_sure_and_skips_condition():
    sp = fut(roll_cond="cost", roll_deadline="force")
    force_at = dt.datetime(2026, 12, 16, 13, 20)
    s, _ = expiry.roll_next(st0(), sp, cx())
    s, a = expiry.roll_next(s, sp, cx(force_at, cond_ok=False, force_at=force_at))
    assert a.kind == "cancel_grid" and s.forced
    s, a = expiry.roll_next(s, sp, cx(force_at, force_at=force_at))
    s, a = expiry.roll_next(s, sp, cx(force_at, force_at=force_at, acct_same_dir=5))
    assert a.kind == "send" and a.sure


def test_deadline_stop():
    sp = fut(roll_deadline="stop")
    stop_at = dt.datetime(2026, 12, 16, 13, 25)
    s, a = to_batch(st0(), sp)
    # 13:25 卡在第 1 腳（平近月）中間：這一腳先停（刪掉還掛著的），等結果；沒有成交 → 直接停
    s, b = expiry.roll_next(s, sp, cx(stop_at, stop_at=stop_at))
    assert b.kind == "stop_leg" and b.leg == 1 and s.phase == "rolling"
    s, b = expiry.roll_next(s, sp, cx(stop_at, stop_at=stop_at, leg_final=True, leg_filled=0))
    assert b.kind == "stopped" and s.phase == "stopped" and "已轉 0 口" in b.text and "近月剩 5 口會結算" in b.text
    assert expiry.roll_next(s, sp, cx(stop_at))[1].kind == "none"


def test_restart_resumes_without_resend():
    sp = fut(roll_lots=2)
    s, a = to_batch(st0(), sp)
    saved = s.to_dict()
    s2 = expiry.RollState.from_dict(saved)
    assert s2 == s
    s3, b = expiry.roll_next(s2, sp, cx(leg_final=False))                 # 送出後當機：等那一腳有結果，不重送
    assert b.kind == "wait"
    s3, b = expiry.roll_next(s3, sp, cx(leg_final=True, leg_filled=2))
    assert b.kind == "send" and b.leg == 2
    t = expiry.RollState(gap_until=T, cancel_since=T)
    assert expiry.RollState.from_dict(t.to_dict()) == t


def test_deadlines_when_never_started():
    sp = fut(roll_days=0, roll_time="13:28")
    late = cx(dt.datetime(2026, 12, 16, 13, 31), start_at=dt.datetime(2026, 12, 16, 13, 28), near_closed=True,
              continuous=False)
    s, a = expiry.roll_next(st0(), sp, late)
    assert a.kind == "settle" and a.qty == 5                            # 沒轉到的整個交給到期結算換月
    stop_at = dt.datetime(2026, 12, 16, 13, 25)
    s, a = expiry.roll_next(st0(), fut(roll_deadline="stop"), cx(stop_at, start_at=stop_at + dt.timedelta(hours=1),
                                                                    stop_at=stop_at))
    assert a.kind == "stopped"
    s, a = expiry.roll_next(st0(), sp, cx(near_closed=True, q=0))
    assert a.kind == "rolled" and s.phase == "rolled"


def test_end_phases_do_nothing():
    for ph in ("rolled", "stuck", "settle", "stopped"):
        assert expiry.roll_next(st0(phase=ph), fut(), cx())[1].kind == "none"


@pytest.mark.parametrize("ph,text", [("watch", "等轉倉條件"), ("rolled", "已轉倉到 TXFA7")])
def test_roll_text(ph, text):
    assert expiry.roll_text(st0(phase=ph)) == text
