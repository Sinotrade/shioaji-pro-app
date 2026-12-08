"""交易時段（sessions.py）：試撮、不能刪改單的兩分鐘、13:25 收盤集合競價、到期月份 13:30、夜盤跨日、個股期 17:25、休市、行事曆讀不到。"""
import datetime as dt
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import sessions  # noqa: E402

HOLIDAYS = {dt.date(2026, 12, 25)}       # 測試用的假休市日（星期五）


def trading(d):
    return d.weekday() < 5 and d not in HOLIDAYS


def at(day, h, m, s=0):
    return dt.datetime(2026, 12, day, h, m, s)


def ph(t, kind="future", root="TXF", **kw):
    return sessions.phase(t, kind, root, trading, **kw)


# ── 股票 ──────────────────────────────────────────────────────────────────

def test_stock_boundaries():
    assert ph(at(2, 8, 29, 59), "stock", "").state == "closed"
    p = ph(at(2, 8, 30), "stock", "")
    assert p.state == "trial" and not p.can_limit and not p.can_market and p.next_start == at(2, 9, 0)
    assert ph(at(2, 8, 59, 59), "stock", "").state == "trial"
    p = ph(at(2, 9, 0), "stock", "")
    assert p.state == "continuous" and p.can_market and p.can_ioc and not p.can_mkp and p.sid == "2026-12-02_S"
    assert ph(at(2, 13, 24, 59), "stock", "").can_market
    p = ph(at(2, 13, 25), "stock", "")
    assert p.state == "auction" and p.can_limit and not p.can_market and not p.can_ioc and p.can_cancel
    assert ph(at(2, 13, 29, 59), "stock", "").state == "auction"
    p = ph(at(2, 13, 30), "stock", "")
    assert p.state == "closed" and p.next_start == at(3, 9, 0)


def test_stock_secs_to_close():
    assert ph(at(2, 13, 29, 0), "stock", "").secs_to_close == 60


# ── 期貨日盤 ──────────────────────────────────────────────────────────────

def test_futures_day_boundaries():
    p = ph(at(2, 8, 30))
    assert p.state == "trial" and p.can_cancel and not p.can_limit and p.next_start == at(2, 8, 45)
    assert not ph(at(2, 8, 43)).can_cancel                 # 不能刪改單的兩分鐘
    assert not ph(at(2, 8, 44, 59)).can_cancel
    p = ph(at(2, 8, 45))
    assert p.state == "continuous" and p.can_limit and p.can_cancel and p.sid == "2026-12-02_FD"
    assert p.opening and not p.can_mkp and not p.can_market        # 開盤那幾秒交易所還在撮合開盤價（會退範圍市價、IOC）
    assert not p.night and p.trade_date == dt.date(2026, 12, 2)
    p = ph(at(2, 8, 45, 5))
    assert not p.opening and p.can_mkp and p.can_market and p.can_ioc
    assert ph(at(2, 13, 44, 59)).state == "continuous"
    p = ph(at(2, 13, 45))
    assert p.state == "closed" and p.next_start == at(2, 15, 0)


def test_futures_night_crosses_midnight():
    p = ph(at(2, 14, 50))
    assert p.state == "trial" and p.can_cancel and p.night
    assert not ph(at(2, 14, 58)).can_cancel
    p = ph(at(2, 15, 0))
    assert p.state == "continuous" and p.sid == "2026-12-02_FN" and p.trade_date == dt.date(2026, 12, 3)
    p = ph(at(3, 2, 0))
    assert p.state == "continuous" and p.sid == "2026-12-02_FN" and p.trade_date == dt.date(2026, 12, 3)
    p = ph(at(3, 5, 0))
    assert p.state == "closed" and p.next_start == at(3, 8, 45)


def test_market_order_night_flag():
    assert ph(at(2, 20, 0)).night and not ph(at(2, 10, 0)).night


def test_expiring_month_closes_1330_and_no_night():
    ltd = dt.date(2026, 12, 16)
    p = ph(at(16, 13, 29, 59), last_trading_date=ltd)
    assert p.state == "continuous" and p.expiring and p.secs_to_close == 1
    p = ph(at(16, 13, 30), last_trading_date=ltd)
    assert p.state == "closed" and p.next_start is None        # 這個合約沒有下一盤了
    assert ph(at(16, 15, 30), last_trading_date=ltd).state == "closed"
    p = ph(at(15, 20, 0), last_trading_date=ltd)                # 結算日前一晚的夜盤照常
    assert p.state == "continuous" and p.trade_date == ltd


def test_stock_futures_night_1725():
    p = ph(at(2, 15, 0), root="CDF")
    assert p.state == "closed" and p.next_start == at(2, 17, 25)
    p = ph(at(2, 17, 15), root="CDF")
    assert p.state == "trial" and p.can_cancel
    assert not ph(at(2, 17, 23), root="CDF").can_cancel
    p = ph(at(2, 17, 25), root="CDF")
    assert p.state == "continuous" and p.night and p.window.prep == at(2, 17, 24)


def test_no_night_products_and_day_only():
    p = ph(at(2, 15, 0), root="DHF")
    assert p.state == "closed" and p.next_start == at(3, 8, 45)
    assert ph(at(2, 20, 0), root="GTF").state == "closed"      # 不確定的一律不做夜盤
    p = ph(at(2, 15, 0), day_only=True)
    assert p.state == "closed" and p.next_start == at(3, 8, 45)
    assert sessions.has_night("TXFL6") and sessions.has_night("rzf") and not sessions.has_night("ZEF")


def test_friday_night_into_saturday_and_weekend():
    p = ph(at(4, 23, 0))
    assert p.state == "continuous" and p.trade_date == dt.date(2026, 12, 7)
    p = ph(at(5, 2, 0))
    assert p.state == "continuous" and p.sid == "2026-12-04_FN" and p.trade_date == dt.date(2026, 12, 7)
    p = ph(at(5, 10, 0))
    assert p.state == "closed" and p.next_start == at(7, 8, 45)


def test_holiday():
    assert ph(at(25, 10, 0)).state == "closed"
    p = ph(at(24, 15, 0))                                       # 休市前一天的夜盤算下一個交易日
    assert p.state == "continuous" and p.trade_date == dt.date(2026, 12, 28)


def test_calendar_unknown_means_closed():
    p = sessions.phase(at(2, 10, 0), "future", "TXF", lambda d: None)
    assert p.state == "closed" and not p.calendar_ok
    assert "行事曆讀不到" in sessions.session_text(p)


def test_prep_times():
    assert ph(at(2, 10, 0), "stock", "").window.prep == at(2, 8, 59)
    assert ph(at(2, 10, 0)).window.prep == at(2, 8, 44)
    assert ph(at(2, 16, 0)).window.prep == at(2, 14, 59)        # 夜盤不早於 14:45


def test_trade_date_of_late_fill():
    assert sessions.trade_date_of(at(2, 13, 50), "future", "TXF", trading) == dt.date(2026, 12, 2)
    assert sessions.trade_date_of(at(3, 1, 0), "future", "TXF", trading) == dt.date(2026, 12, 3)


def test_trading_day_shifts():
    assert sessions.shift_trading_days(dt.date(2026, 12, 16), -2, trading) == dt.date(2026, 12, 14)
    assert sessions.shift_trading_days(dt.date(2026, 12, 7), -1, trading) == dt.date(2026, 12, 4)
    assert sessions.shift_trading_days(dt.date(2026, 12, 16), 0, trading) == dt.date(2026, 12, 16)
    assert sessions.next_trading_day(dt.date(2026, 12, 24), trading) == dt.date(2026, 12, 28)
    assert sessions.next_trading_day(dt.date(2026, 12, 24), lambda d: None) is None
    days = {dt.date(2026, 12, 14), dt.date(2026, 12, 15), dt.date(2026, 12, 16)}
    assert sessions.shift_trading_days(dt.date(2026, 12, 16), -1, days) == dt.date(2026, 12, 15)


def test_session_text():
    assert sessions.session_text(ph(at(2, 10, 0))) == "期貨日盤 交易中 08:45～13:45"
    assert sessions.session_text(ph(at(2, 10, 0), "stock", "")) == "股票 交易中 09:00～13:30"
    assert sessions.session_text(ph(at(2, 8, 35))) == "期貨日盤 試撮中（08:45 開始）"
    assert sessions.session_text(ph(at(2, 14, 0))) == "期貨 休息中（下一盤 12/2 15:00）"
    assert sessions.session_text(ph(at(2, 20, 0))) == "期貨夜盤 交易中 15:00～05:00"
