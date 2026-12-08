"""共用資料結構（glite/models.py）與照搬檔的同步。

- 委託標記 LG＋網格編號（股票、期貨都帶）、完整版專用的型別拿掉了、五檔事件、not_sent、Quote 的委買1／委賣1、journal 欄位。
- 紙上撮合的介面跟網頁版券商一樣（引擎用同一種呼叫）；除權息更正（exrights.correct_spec）用簡易蛛網的欄位。
"""
from __future__ import annotations

import dataclasses
import datetime as dt
import importlib
import json
import sys
from decimal import Decimal
from pathlib import Path

import pytest

from glite import models
from glite.models import (BIDASK_DEPTH, KIND_FUTURE, KIND_STOCK, ROLE_LABEL, TAG_PREFIX, BidAskEvent, ContractInfo,
                          LiveOrder, PlaceResult, PositionRow, Quote, order_tag, tag_for)

ROOT = Path(__file__).resolve().parent.parent              # 簡易蛛網
# 照搬的檔 → 來源（相對於 shioaji-pro-web）
SOURCES = {
    "glite/broker_base.py": "蛛網下單機/sgrid/broker_base.py",
    "glite/broker_http.py": "蛛網下單機/sgrid/broker_http.py",
    "glite/broker_paper.py": "蛛網下單機/sgrid/broker_paper.py",
    "glite/broker_sj.py": "蛛網下單機/sgrid/broker_sj.py",
    "glite/calendar_tw.py": "蛛網下單機/sgrid/calendar_tw.py",
    "glite/catalog_seed.json": "蛛網下單機/sgrid/catalog_seed.json",
    "glite/exrights.py": "蛛網下單機/sgrid/exrights.py",
    "glite/log.py": "蛛網下單機/sgrid/log.py",
    "glite/models.py": "蛛網下單機/sgrid/models.py",
    "glite/ticks.py": "蛛網下單機/sgrid/ticks.py",
    "glite/store.py": "條件當沖模板/ctpl/store.py",
    "glite/paths.py": "條件當沖模板/ctpl/paths.py",
}


# ── 委託標記 ──────────────────────────────────────────────────────────────

def test_tag_is_lg_and_four_digits():
    assert TAG_PREFIX == "LG"
    assert tag_for("0001") == "LG0001" and tag_for("0042") == "LG0042" and tag_for("9999") == "LG9999"
    assert tag_for("") == "LG0000"


def test_order_tag_for_stock_and_futures():
    assert order_tag(LiveOrder(grid_id="0007", kind=KIND_STOCK)) == "LG0007"
    assert order_tag(LiveOrder(grid_id="0007", kind=KIND_FUTURE, role="stop")) == "LG0007"   # 期貨、停損單一樣
    assert len(order_tag(LiveOrder(grid_id="0123"))) == 6                                     # custom_field ≤ 6 碼


def test_full_version_names_are_gone():
    for name in ("GridSpec", "GridLedger", "MODE_CASH", "SELL_PREFS", "MOVE_UP_LABEL", "FALLBACK_TO_MARGIN_SELL",
                 "SETTLE_ROLL", "INITIAL_NOW", "LIQ_TAG", "ROLE_LIQUIDATE", "ROLE_REBUY", "DesiredOrder", "DesiredPlan",
                 "Action", "SellSource", "SellRehang"):
        assert not hasattr(models, name), name
    for name in ("ContractInfo", "Quote", "PositionRow", "OrderSnapshot", "PlaceResult", "OrderEvent", "DealEvent",
                 "TickEvent", "SessionEvent", "LiveOrder", "BidAskEvent"):
        assert hasattr(models, name), name


def test_roles_follow_the_journal_design():
    assert set(ROLE_LABEL) == {"grid", "initial", "stop", "exit", "roll_out", "roll_in"}
    assert ROLE_LABEL["exit"] == "出清"


# ── 新欄位 ────────────────────────────────────────────────────────────────

def test_bidask_event_defaults_are_five_empty_levels_per_instance():
    a, b = BidAskEvent("TMFL6"), BidAskEvent("TMFL6")
    assert BIDASK_DEPTH == 5
    assert a.bid_price == [None] * 5 and a.ask_volume == [0] * 5 and a.bid1 is None and a.ask1 is None
    a.bid_price[0] = Decimal("1")
    assert b.bid_price[0] is None                           # 每個物件自己的清單
    ev = BidAskEvent("2330", kind=KIND_STOCK, bid_price=[Decimal("10")] + [None] * 4,
                     ask_price=[Decimal("10.05")] + [None] * 4, simtrade=True)
    assert (ev.bid1, ev.ask1, ev.simtrade) == (Decimal("10"), Decimal("10.05"), True)


def test_place_result_and_quote_new_fields():
    assert PlaceResult(ok=False).not_sent is False
    assert PlaceResult(ok=False, not_sent=True).not_sent is True
    q = Quote("2330")
    assert q.bid1 is None and q.ask1 is None
    assert Quote("2330", bid1=Decimal("10"), ask1=Decimal("10.05")).ask1 == Decimal("10.05")


def test_live_order_round_trip_and_old_keys():
    o = LiveOrder(cid="L000009", grid_id="0002", role="initial", side="Sell", price=Decimal("46000.5"), qty=3,
                  kind=KIND_FUTURE, code="TMFL6", cond="New", price_type="MKP", order_type="IOC", chase=2, attempt=1)
    d = o.to_dict()
    assert d["price"] == "46000.5" and d["chase"] == 2 and d["attempt"] == 1 and "op" not in d
    assert LiveOrder.from_dict(d) == o
    old = {**d, "op": "LQ001", "chase": 0}                  # 舊檔多的鍵（完整版的出清編號）：不管
    assert LiveOrder.from_dict(old).chase == 0
    assert o.remaining == 3 and o.live and o.signed_fill == 0


def test_contract_info_serialization():
    c = ContractInfo(kind=KIND_FUTURE, code="TMFL6", reference=Decimal("46000"), last_trading_date=dt.date(2026, 12, 16))
    back = ContractInfo.from_dict(json.loads(json.dumps(c.to_dict())))
    assert back == c


# ── 紙上撮合的介面跟網頁版券商一樣 ──────────────────────────────────────────

def test_paper_broker_accepts_the_same_calls():
    from glite.broker_paper import BrokerPaper
    stock = ContractInfo(kind=KIND_STOCK, code="2330", reference=Decimal("1000"), limit_up=Decimal("1100"),
                         limit_down=Decimal("900"), multiplier=Decimal("1000"))
    fut = ContractInfo(kind=KIND_FUTURE, code="TMFL6", reference=Decimal("46000"), limit_up=Decimal("50600"),
                       limit_down=Decimal("41400"), tick=Decimal("1"), root="TMF", multiplier=Decimal("10"))
    b = BrokerPaper({"2330": stock, "TMFL6": fut}, positions=[PositionRow(kind=KIND_STOCK, code="2330", direction="Buy",
                                                                           cond="Cash", qty=2)])
    b.connect()
    b.subscribe(fut, quote_types=("Tick", "BidAsk"))
    b.subscribe(stock)
    r1 = b.place(LiveOrder(cid="L1", grid_id="0001", kind=KIND_STOCK, code="2330", side="Buy", price=Decimal("990"),
                           qty=1, cond="Cash"))
    r2 = b.place(LiveOrder(cid="L2", grid_id="0002", kind=KIND_FUTURE, code="TMFL6", side="Sell",
                           price=Decimal("46500"), qty=1, cond="New"))
    assert r1.ok and r2.ok and not r1.not_sent
    assert {s.kind for s in b.sync_orders(["future"])} == {KIND_FUTURE} and b.last_sync_kinds == {KIND_FUTURE}
    assert {s.kind for s in b.sync_orders(None, refresh=True, manual=True)} == {KIND_STOCK, KIND_FUTURE}
    assert b.last_sync_kinds is None
    assert [p.code for p in b.positions(KIND_STOCK, manual=True)] == ["2330"]
    assert b.stock_shares(manual=True) == {"2330|Cash|Buy": 2000}
    assert b.account_quotas([KIND_FUTURE], limits=False, manual=True) == {"paper": True}
    assert b.subs_total() is None and b.acct_total_today(dt.datetime(2026, 12, 2, 9)) is None


# ── 除權息更正（exrights.correct_spec 用簡易蛛網的欄位） ──────────────────────

@dataclasses.dataclass
class _Spec:
    upper: Decimal = Decimal("110")
    lower: Decimal = Decimal("90")
    fill_when: str = "now"
    fill_price: Decimal | None = Decimal("95")
    stop_on: bool = False
    stop_price: Decimal | None = Decimal("85")


def _event(cash: str):
    from glite.exrights import ExEvent
    prev = Decimal("100")
    ref = prev - Decimal(cash)
    return ExEvent(date=dt.date(2026, 7, 1), code="2330", name="台積電", market="twse", kind="息", prev_close=prev,
                   ref=ref, div_ref=ref, open_ref=None, cash=Decimal(cash), stock_per_k=Decimal("0"), exact=True)


def test_correct_spec_moves_the_bounds_and_only_the_features_that_are_on():
    from glite.exrights import FIELD_LABEL, changes_text, correct_spec, price_fields
    from glite.ticks import STOCK_RULE
    spec = _Spec()
    assert price_fields(spec) == ("upper", "lower")
    new, changes, err = correct_spec(spec, [_event("3")], STOCK_RULE)
    assert err == "" and (new.upper, new.lower) == (Decimal("107"), Decimal("87"))
    assert new.fill_price == Decimal("95") and new.stop_price == Decimal("85")       # 沒開的功能不改
    assert set(changes) == {"upper", "lower"} and spec.upper == Decimal("110")      # 不改傳進來的
    assert changes_text(changes) == "上界 110→107、下界 90→87"
    on = _Spec(fill_when="price", stop_on=True)
    assert price_fields(on) == ("upper", "lower", "fill_price", "stop_price")
    new2, changes2, err2 = correct_spec(on, [_event("3")], STOCK_RULE)
    assert err2 == "" and (new2.fill_price, new2.stop_price) == (Decimal("92"), Decimal("82"))
    assert FIELD_LABEL["fill_price"] == "補部位價" and FIELD_LABEL["stop_price"] == "停損價"


def test_correct_spec_reports_validation_errors_and_bad_prices():
    from glite.exrights import correct_spec
    from glite.ticks import STOCK_RULE
    _new, _ch, err = correct_spec(_Spec(), [_event("3")], STOCK_RULE, validate=lambda s: ["間距小於最小跳動單位"])
    assert _new is None and "更正後的網格不合規則（間距小於最小跳動單位）" in err
    _new, _ch, err = correct_spec(_Spec(lower=Decimal("2")), [_event("3")], STOCK_RULE)
    assert _new is None and "更正後下界變成" in err
    same, ch, err = correct_spec(_Spec(), [], STOCK_RULE)
    assert ch == {} and err == "" and same == _Spec()


# ── 照搬檔的同步 ──────────────────────────────────────────────────────────

def test_every_module_imports_without_the_sdk():
    """券商層與存檔的每個檔都 import 得起來（broker_sj、broker_paper 要 ticks），而且不會順便 import shioaji。"""
    mine = [Path(n).stem for n in SOURCES if n.endswith(".py")] + ["budget"]
    importlib.import_module("glite")
    for stem in sorted(mine):
        importlib.import_module(f"glite.{stem}")
    assert "shioaji" not in sys.modules


def test_no_full_version_imports_left():
    bad = []
    for name in SOURCES:
        if not name.endswith(".py"):
            continue
        text = (ROOT / name).read_text(encoding="utf-8")
        for word in ("from .gridcore", "from .planner", "import GridSpec", "from sgrid", "import sgrid"):
            if word in text:
                bad.append(f"{name}：{word}")
    assert not bad, bad
