"""引擎：股票除權息與股期（DESIGN §11 的 4、5，§16 的 12）。紙上撮合＋假時鐘＋假的除權息查詢（不連網）。
股票只做多（除權息的測試只有做多）；股期做多、做空各一份。
12/02（三）開始網格、12/03（四）除息：roll_day() 換日（參考價＝昨收），set_reference() 改成除息後的參考價。"""
from __future__ import annotations

import datetime as dt
import threading
from decimal import Decimal

import pytest

from engine_rig import D, Rig, fut_spec, stock_spec
from glite import exrights
from glite.models import KIND_FUTURE, ContractInfo, PositionRow
from glite.ticks import STOCK_FUT_RULE

DIRS = ["long", "short"]
DAY1 = dt.datetime(2026, 12, 2, 9, 0, 30)
DAY2_PREP = dt.datetime(2026, 12, 3, 8, 59, 10)
DAY2_OPEN = dt.datetime(2026, 12, 3, 9, 0, 5)


def ev(cash="4", date=dt.date(2026, 12, 3), prev="180", ref=None, stock="0", code="2317"):
    p = Decimal(prev)
    r = Decimal(ref) if ref is not None else (p - Decimal(cash)) / (1 + Decimal(stock) / 1000)
    return exrights.ExEvent(date=date, code=code, name="鴻海", market="twse", kind="息", prev_close=p, ref=r,
                            div_ref=r, open_ref=r, cash=Decimal(cash), stock_per_k=Decimal(stock), exact=True)


class FakeLookup:
    """假的除權息查詢：記下每次呼叫；result 是 Lookup、例外、或 'block'（卡住，測 90 秒逾時、查詢中）。"""

    def __init__(self, result=None):
        self.result = result if result is not None else exrights.Lookup()
        self.calls = []
        self.gate = threading.Event()

    def __call__(self, data, code, start, end, *, today, market=None):
        self.calls.append((code, start, end, market))
        if self.result == "block":
            self.gate.wait(5)
            raise exrights.ExRightsError("卡住了")
        if isinstance(self.result, Exception):
            raise self.result
        return self.result


def stock_rig(tmp_path, lookup, *, inline=True, **spec_kw):
    rig = Rig(tmp_path, now=DAY1)
    rig.eng._exr_lookup = lookup
    rig.eng._exr_inline = inline
    rig.login()
    gid = rig.save(stock_spec(**spec_kw))
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    return rig, gid


def next_day(rig, new_ref, *, code="2317", day_prep=DAY2_PREP):
    rig.broker.end_session()
    rig.broker.roll_day()                                   # 參考價＝昨收、昨收記在快照的 last
    rig.broker.set_reference(code, new_ref)
    rig.clock.set(day_prep)


def exr_alert(rig, gid):
    return next((a for a in rig.snap()["alerts"] if a["grid"] == gid and a["actions"]
                 and a["actions"][0]["id"] != "ok"), None)


def grid_prices(rig, gid):
    return sorted({o.price for o in rig.eng._grid_orders(gid, live_only=True) if o.role == "grid"})


# ── 股票除權息 ────────────────────────────────────────────────────────────

def test_auto_correct_then_confirm(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "176")
    rig.step(2)
    assert len(lk.calls) == 1 and lk.calls[0][0] == "2317" and lk.calls[0][3] == "twse"
    st = rig.st(gid)
    assert st.exr["state"] == "confirm"
    spec = rig.eng._grids[gid]
    assert (spec.lower, spec.upper) == (D("166"), D("186"))          # (p − 4)：上下界一起往下移
    assert st.paused and st.paused["kind"] == "exr"
    a = exr_alert(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["exr_accept", "exr_revert"] and "已自動更正" in a["text"]
    saved = rig.call("state")["grids"][0]["spec"]
    assert saved["lower"] == "166" and saved["upper"] == "186"        # 存檔的設定也改了
    rig.clock.set(DAY2_OPEN)
    rig.feed("2317", "176")
    n = rig.broker.stats["place_calls"]
    rig.step(3)
    assert rig.broker.stats["place_calls"] == n                       # 確認前不交易
    r = rig.call("alert_action", alert_id=a["id"], action="exr_accept")
    assert r["ok"] and rig.st(gid).paused is None and rig.st(gid).exr["state"] == "ok"
    rig.step(3)
    prices = grid_prices(rig, gid)
    assert prices and all((p - D("166")) % 2 == 0 for p in prices)    # 照更正後的格價掛
    assert "2317:2026-12-03" in rig.st(gid).exr["done"]


def test_revert_restores_the_original_levels(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk, stop_on=True, stop_price="168")
    next_day(rig, "176")
    rig.step(2)
    spec = rig.eng._grids[gid]
    assert spec.stop_price == D("164")                                # 停損價一起移
    a = exr_alert(rig, gid)
    r = rig.call("alert_action", alert_id=a["id"], action="exr_revert")
    assert r["ok"] and "改回" in r["msg"]
    spec = rig.eng._grids[gid]
    assert (spec.lower, spec.upper, spec.stop_price) == (D("170"), D("190"), D("168"))
    assert rig.st(gid).paused is None


def test_restart_does_not_ask_again(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "176")
    rig.step(2)
    a = exr_alert(rig, gid)
    assert rig.call("alert_action", alert_id=a["id"], action="exr_accept")["ok"]
    rig.restart()
    rig.eng._exr_lookup = lk
    rig.eng._exr_inline = True
    rig.login()
    rig.step(3)
    assert len(lk.calls) == 1                                         # 同一個時段：不再查、不再問
    assert rig.st(gid).paused is None and rig.eng._grids[gid].lower == D("166")


def test_restart_while_waiting_keeps_waiting(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "176")
    rig.step(2)
    rig.restart()
    rig.eng._exr_lookup = lk
    rig.eng._exr_inline = True
    rig.login()
    rig.clock.set(DAY2_OPEN)
    rig.feed("2317", "176")
    n = rig.broker.stats["place_calls"]
    rig.step(3)
    st = rig.st(gid)
    assert st.exr["state"] == "confirm" and st.paused and st.paused["kind"] == "exr"
    assert rig.broker.stats["place_calls"] == n and len(lk.calls) == 1
    assert rig.eng._grids[gid].lower == D("166")                      # 不會再更正一次


def test_resume_button_counts_as_confirm(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "176")
    rig.step(2)
    r = rig.call("resume_grid", id=gid)
    assert r["ok"] and rig.st(gid).exr["state"] == "ok" and rig.eng._grids[gid].lower == D("166")


def test_keep_mode_only_pauses(tmp_path):
    lk = FakeLookup(exrights.Lookup(events=[ev("4")]))
    rig, gid = stock_rig(tmp_path, lk, exr_mode="keep")
    next_day(rig, "176")
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "keep" and st.paused["kind"] == "exr"
    assert rig.eng._grids[gid].lower == D("170")                      # 照原格價
    a = exr_alert(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["resume"]
    assert rig.call("alert_action", alert_id=a["id"], action="resume")["ok"]
    assert rig.st(gid).paused is None and rig.eng._grids[gid].lower == D("170")


def test_no_jump_no_gap_no_query(tmp_path):
    lk = FakeLookup()
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "180")                                              # 參考價＝昨收
    rig.step(2)
    assert lk.calls == [] and rig.st(gid).exr["state"] == "ok" and rig.st(gid).paused is None


def test_lookup_failed_and_ref_down_estimates_by_ratio(tmp_path):
    lk = FakeLookup(exrights.ExRightsError("連不上證交所"))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "171")                                              # 跌了 5%
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "confirm" and "比例推算" in st.exr["reason"]
    spec = rig.eng._grids[gid]
    assert spec.lower == D("161.5") and spec.upper == D("180.5")      # ×171/180，對齊跳動單位


def test_lookup_failed_and_ref_up_pauses_for_manual_check(tmp_path):
    lk = FakeLookup(exrights.ExRightsError("連不上證交所"))
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "185")
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "manual" and st.paused["kind"] == "exr"
    assert rig.eng._grids[gid].lower == D("170")
    a = exr_alert(rig, gid)
    assert [x["id"] for x in a["actions"]] == ["resume"]


def test_incomplete_data_with_gap_does_not_let_it_go(tmp_path):
    """中間缺天、資料不完整（complete 為假）：沒找到事件不能當成沒有 → 暫停請使用者確認。"""
    lk = FakeLookup(exrights.Lookup(missing=["證交所 2026 年"]))
    rig, gid = stock_rig(tmp_path, lk)
    rig.broker.end_session()
    rig.broker.roll_day()
    rig.clock.set(dt.datetime(2026, 12, 7, 8, 59, 10))               # 12/03、12/04 沒開（中間缺天），參考價＝昨收
    rig.step(2)
    assert lk.calls and lk.calls[0][1] == dt.date(2026, 12, 3)        # 從上次參加的隔天查到今天
    st = rig.st(gid)
    assert st.exr["state"] == "manual" and "查不到" in st.exr["reason"]


def test_complete_data_with_gap_and_no_event_trades(tmp_path):
    lk = FakeLookup(exrights.Lookup())
    rig, gid = stock_rig(tmp_path, lk)
    rig.broker.end_session()
    rig.broker.roll_day()
    rig.clock.set(dt.datetime(2026, 12, 7, 8, 59, 10))
    rig.step(2)
    assert lk.calls and rig.st(gid).exr["state"] == "ok" and rig.st(gid).paused is None


def test_jump_with_complete_data_but_no_event_pauses(tmp_path):
    lk = FakeLookup(exrights.Lookup())                                # 資料完整、沒有事件：可能是減資
    rig, gid = stock_rig(tmp_path, lk)
    next_day(rig, "171")
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "manual" and "減資" in st.exr["reason"]


def test_query_timeout_counts_as_not_found_and_stop_waits(tmp_path):
    """查詢 90 秒沒回＝查不到；查詢中停損不觸發、也不送網格單。"""
    lk = FakeLookup("block")
    rig, gid = stock_rig(tmp_path, lk, inline=False, stop_on=True, stop_price="166")
    next_day(rig, "165")                                              # 除息 15 元：參考價在停損價下面
    rig.step(1)
    assert rig.st(gid).exr["state"] == "query"
    rig.clock.set(DAY2_OPEN)
    rig.feed("2317", "165")
    n = rig.broker.stats["place_calls"]
    for _ in range(20):
        rig.feed("2317", "165")
        rig.step(1, secs=4)
    st = rig.st(gid)
    assert st.stop is None and rig.broker.stats["place_calls"] == n   # 查詢中：停損不觸發、不送單
    lk.gate.set()
    assert st.exr["state"] == "confirm" and "比例推算" in st.exr["reason"]   # 90 秒沒回：當成查不到 → 照比例推算
    assert rig.eng._grids[gid].stop_price < D("166")


def test_manual_state_uses_converted_stop_price(tmp_path):
    """沒辦法自動更正（等使用者調整）時，停損價照參考價比例換算後照常觸發。"""
    lk = FakeLookup(exrights.ExRightsError("連不上"))
    rig, gid = stock_rig(tmp_path, lk, stop_on=True, stop_price="170")
    next_day(rig, "185")                                              # 上漲：查不到 → 暫停（manual）
    rig.step(2)
    st = rig.st(gid)
    assert st.exr["state"] == "manual" and D(st.exr["stop_adj"]) > D("170")
    rig.clock.set(DAY2_OPEN)
    rig.feed("2317", "174.5")                                         # 換算後的停損價 ≈ 174.7：碰到就出場
    rig.step(2)
    assert rig.st(gid).stop is not None


# ── 股期（§11 的 5） ──────────────────────────────────────────────────────

def sfut_info(code="CDFL6", ref="1000", mult="2000"):
    dn, up = STOCK_FUT_RULE.limits(D(ref))
    return ContractInfo(kind=KIND_FUTURE, code=code, query_code="CDFR1", name="台積電期", exchange="TAIFEX",
                        reference=D(ref), limit_up=up, limit_down=dn, underlying_kind="S", root="CDF",
                        day_trade="Yes", last_trading_date=dt.date(2026, 12, 16), delivery_month="202612",
                        multiplier=D(mult))


def sfut_rig(tmp_path, direction, positions=None):
    rig = Rig(tmp_path, now=DAY1, positions=positions)
    rig.broker.add_contract(sfut_info(), "CDFR1")
    rig.login()
    gid = rig.save(fut_spec(direction, code="CDF", upper="1050", lower="950", day_only=True, px_buy="mkp",
                            px_sell="mkp"))
    rig.feed("CDFL6", "1000")
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    return rig, gid


@pytest.mark.parametrize("direction", DIRS)
def test_stock_future_ref_gap_pauses(tmp_path, direction):
    rig, gid = sfut_rig(tmp_path, direction)
    next_day(rig, "970", code="CDFL6", day_prep=dt.datetime(2026, 12, 3, 8, 44, 10))
    rig.step(2)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "sfut" and "現金股利" in st.paused["text"]
    assert rig.call("resume_grid", id=gid)["ok"] and rig.st(gid).paused is None


@pytest.mark.parametrize("direction", DIRS)
def test_stock_future_small_settle_diff_does_not_pause(tmp_path, direction):
    rig, gid = sfut_rig(tmp_path, direction)
    next_day(rig, "995", code="CDFL6", day_prep=dt.datetime(2026, 12, 3, 8, 44, 10))   # 結算價跟最後成交差一檔
    rig.step(2)
    assert rig.st(gid).paused is None


@pytest.mark.parametrize("direction", DIRS)
def test_stock_future_adjusted_contract_in_account_pauses(tmp_path, direction):
    rig, gid = sfut_rig(tmp_path, direction)
    real = rig.broker.positions
    rig.broker.positions = lambda kind, manual=False: real(kind, manual=manual) + [
        PositionRow(kind=KIND_FUTURE, code="CD1L6", direction="Buy" if direction == "long" else "Sell", qty=1)]
    rig.call("read_positions", kind="future")
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "sfut" and "調整型契約 CD1L6" in st.paused["text"]
    assert rig.call("resume_grid", id=gid)["ok"]
    rig.call("read_positions", kind="future")
    assert rig.st(gid).paused is None                                 # 同一個代號按過繼續就不再停


@pytest.mark.parametrize("direction", DIRS)
def test_stock_future_multiplier_change_pauses(tmp_path, direction):
    rig, gid = sfut_rig(tmp_path, direction)
    rig.broker.end_session()
    rig.broker.roll_day()
    rig.broker.update_contract("CDFL6", multiplier="2100")
    rig.clock.set(dt.datetime(2026, 12, 3, 8, 44, 10))
    rig.step(2)
    st = rig.st(gid)
    assert st.paused and st.paused["kind"] == "sfut" and "乘數變了" in st.paused["text"]


def test_index_future_is_not_checked_like_stock_future(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec("long", day_only=True))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    next_day(rig, "22500", code="TXFL6", day_prep=dt.datetime(2026, 12, 3, 8, 44, 10))
    rig.step(2)
    assert rig.st(gid).paused is None                                 # 指數期沒有除息
