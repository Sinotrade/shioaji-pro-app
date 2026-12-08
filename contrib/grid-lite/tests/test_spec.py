"""網格設定（spec.py）：讀寫、預設值、驗證、執行中可改的欄位、名稱、畫面欄位顯示規則。做多、做空各一份。"""
import datetime as dt
import sys
from dataclasses import fields
from decimal import Decimal as D
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import spec  # noqa: E402
from glite.models import ContractInfo  # noqa: E402

DIRS = ("long", "short")


def fut(direction="long", code="TXF", **kw):
    base = dict(upper="50000", lower="46000", grids=10, lots=1, keep=2)
    base.update(kw)
    return spec.new_spec("future", code, direction, **base)


def txf_info(**kw):
    d = dict(kind="future", code="TXFL6", root="TXF", underlying_kind="I", limit_up=D("52000"),
             limit_down=D("43000"), last_trading_date=dt.date(2026, 12, 16), multiplier=D("200"))
    d.update(kw)
    return ContractInfo(**d)


def errs_of(s, info=None, price=None):
    return spec.validate(s, info, price)[0]


def warns_of(s, info=None, price=None):
    return spec.validate(s, info, price)[1]


# ── 讀寫與預設值 ──────────────────────────────────────────────────────────

def test_roundtrip_decimal_as_string():
    s = fut("short", stop_on=True, stop_price="50100.5", name="測試")
    d = spec.to_dict(s)
    assert d["upper"] == "50000" and d["stop_price"] == "50100.5" and d["fill_price"] is None
    s2 = spec.from_dict(d)
    assert s2 == s and isinstance(s2.upper, D)


def test_from_dict_lenient_and_parse_errors():
    s = spec.from_dict({"kind": "future", "code": "txf", "upper": "abc", "grids": "12", "stop_on": "true",
                        "lots": 2.0, "keep": "1.5", "unknown": 1})
    assert s.code == "TXF" and s.grids == 12 and s.stop_on is True and s.lots == 2
    assert set(s.parse_errors) == {"upper", "keep"}
    errs = errs_of(s)
    assert "上界的值看不懂" in errs and "保留口數的值看不懂" in errs


def test_defaults_px():
    for root in ("TXF", "MXF", "TMF"):
        d = spec.defaults_for("future", root)
        assert (d["px_buy"], d["px_sell"], d["px_ticks"]) == ("mkp", "mkp", 0)
    d = spec.defaults_for("future", "CDF")
    assert (d["px_buy"], d["px_sell"]) == ("ask1", "bid1")
    d = spec.defaults_for("stock", "2330")
    assert (d["px_buy"], d["px_sell"]) == ("ask1", "bid1")


def test_defaults_stop_keep_by_direction():
    assert spec.defaults_for("future", "TXF", "long")["stop_keep"] == "keep"
    assert spec.defaults_for("future", "TXF", "short")["stop_keep"] == "all"


def test_day_only_fixed_without_night():
    assert spec.new_spec("future", "DHF").day_only is True          # 鴻海期沒有夜盤
    assert spec.new_spec("future", "TXF").day_only is False
    assert spec.eff_day_only(spec.new_spec("stock", "2330"))


def test_defaults_match_design():
    s = spec.new_spec("future", "TXF")
    assert (s.month, s.direction, s.grids, s.lots, s.keep, s.stop_on, s.stop_how, s.expiry) == \
        ("R1", "long", 10, 1, 0, False, "sure", "settle")
    assert (s.source, s.fill_when, s.chase, s.chase_secs, s.chase_max, s.wait_alert_min, s.per_side) == \
        ("own", "now", "chase", 5, 5, 5, 5)
    assert (s.roll_from, s.roll_days, s.roll_time, s.roll_cond, s.roll_n, s.roll_check) == \
        ("days", 2, "09:00", "none", D("20"), "once")
    assert (s.roll_px_buy, s.roll_px_sell, s.roll_px_ticks, s.roll_lots, s.roll_gap_secs) == ("ask1", "bid1", 0, 1, 5)
    assert (s.roll_order, s.roll_deadline, s.roll_force_time, s.remind_days) == ("close_first", "settle", "13:20", 1)


# ── 驗證 ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_valid_spec_no_errors(direction):
    assert errs_of(fut(direction), txf_info(), "48000") == []


def test_stock_rules():
    s = spec.new_spec("stock", "2330", "short", upper="110", lower="100")
    assert "股票只能做多" in errs_of(s)
    s = spec.new_spec("stock", "2330", upper="110", lower="100", px_buy="mkp")
    assert "股票不能選範圍市價" in errs_of(s)
    assert errs_of(spec.new_spec("stock", "2330", upper="110", lower="100", lots=499)) == []
    assert any("每格張數" in e for e in errs_of(spec.new_spec("stock", "2330", upper="110", lower="100", lots=500)))


def test_lots_keep_ranges():
    assert any("每格口數要是 1～100" in e for e in errs_of(fut(lots=101)))
    assert any("保留口數" in e for e in errs_of(fut(keep=10000)))
    assert errs_of(fut(keep=9999)) == []
    assert any("格數" in e for e in errs_of(fut(grids=201)))


@pytest.mark.parametrize("direction", DIRS)
def test_spacing_message(direction):
    s = fut(direction, upper="46001", lower="46000", grids=2)
    assert "間距小於最小跳動單位（在 46000 附近），請減少格數或拉大上下限" in errs_of(s, txf_info())


def test_range_errors():
    assert "下界要小於上界" in errs_of(fut(upper="46000", lower="50000"))
    assert "請填上界" in errs_of(fut(upper=None))


def test_stop_rules_long():
    assert "停損開著，請填停損價" in errs_of(fut("long", stop_on=True))
    assert "做多的停損價要小於或等於下界" in errs_of(fut("long", stop_on=True, stop_price="46001"))
    assert errs_of(fut("long", stop_on=True, stop_price="46000")) == []


def test_stop_rules_short():
    assert "做空的停損價要大於或等於上界" in errs_of(fut("short", stop_on=True, stop_price="49999"))
    assert errs_of(fut("short", stop_on=True, stop_price="50000")) == []


def test_stop_breached_warning():
    w = warns_of(fut("long", stop_on=True, stop_price="45000"), txf_info(), "44900")
    assert "現價已經在停損價外側，現在不能開始" in w
    w = warns_of(fut("short", stop_on=True, stop_price="51000"), txf_info(), "51000")
    assert "現價已經在停損價外側，現在不能開始" in w


def test_fill_price_rules():
    assert "請填跌到多少才補" in errs_of(fut("long", fill_when="price"))
    assert "請填漲到多少才補" in errs_of(fut("short", fill_when="price"))
    w = warns_of(fut("long", fill_when="price", fill_price="42000"), txf_info())
    assert any("今天不會掛" in x for x in w)                      # 低於跌停：警告不擋
    assert errs_of(fut("long", fill_when="price", fill_price="42000"), txf_info()) == []
    w = warns_of(fut("short", fill_when="price", fill_price="53000"), txf_info())
    assert any("今天不會掛" in x for x in w)
    w = warns_of(fut("long", fill_when="price", fill_price="53000"), txf_info())
    assert any("等於馬上補" in x for x in w)


def test_out_of_range_and_chunk_warnings():
    w = warns_of(fut("long"), txf_info(), "45000")
    assert any("網格範圍外，開始後會先買進 12 口" in x for x in w)
    w = warns_of(fut("short"), txf_info(), "51000")
    assert any("網格範圍外，開始後會先賣出 12 口" in x for x in w)
    w = warns_of(fut("long", grids=50, lots=3), txf_info())
    assert any("每筆上限 100 口" in x for x in w)


def test_month_and_px_errors():
    assert any("月份" in e for e in errs_of(fut(month="2026-12")))
    assert errs_of(fut(month="202612")) == [] and errs_of(fut(month="R2")) == []
    assert any("送單價格" in e for e in errs_of(fut(px_buy="bid9")))
    assert any("再讓幾檔" in e for e in errs_of(fut(px_ticks=11)))
    assert any("每幾秒重掛" in e for e in errs_of(fut(chase_secs=2)))


def test_roll_validation():
    info = txf_info()
    base = dict(expiry="roll")
    assert errs_of(fut(**base), info) == []
    assert "轉倉日期要早於結算日（12/16）" in errs_of(fut(roll_from="date", roll_date="2026-12-16", **base), info)
    assert errs_of(fut(roll_from="date", roll_date="2026-12-15", roll_time="20:00", **base), info) == []
    # 指定日期只用一次：轉完或到期被清成空的，只提醒、不擋（執行中改別的欄位、停止後再開始都要能過）
    for d in DIRS:
        used = fut(d, roll_from="date", roll_date="", **base)
        assert errs_of(used, info) == [] and spec.ROLL_DATE_EMPTY in warns_of(used, info)
        assert "指定日期已經用過" in spec.ROLL_DATE_EMPTY
    assert "轉倉日期要寫成 YYYY-MM-DD" in errs_of(fut(roll_from="date", roll_date="12/14", **base), info)   # 打錯的照擋
    assert spec.ROLL_DATE_EMPTY not in warns_of(fut(roll_from="date", roll_date="2026-12-15", **base), info)
    assert any("日盤 08:45～13:45 或夜盤 15:00～23:59" in e for e in errs_of(fut(roll_time="14:00", **base), info))
    assert "結算日當天的轉倉時間要早於 13:30" in errs_of(fut(roll_days=0, roll_time="13:40", **base), info)
    assert any("08:45 之後、13:30 之前" in e
               for e in errs_of(fut(roll_deadline="force", roll_force_time="13:30", **base), info))
    assert "兩個月份相差的 N 點不能是負的" in errs_of(fut(roll_cond="abs", roll_n="-1", **base), info)
    assert errs_of(fut(roll_cond="diff", roll_n="-5", **base), info) == []
    # 沒有夜盤的商品：夜盤時間不行
    dhf = ContractInfo(kind="future", code="DHFL6", root="DHF", underlying_kind="S",
                       last_trading_date=dt.date(2026, 12, 16))
    s = spec.new_spec("future", "DHF", upper="250", lower="200", expiry="roll", roll_time="20:00")
    assert "轉倉幾點起要在日盤 08:45～13:45 之內" in errs_of(s, dhf)


def test_roll_not_checked_when_not_roll():
    assert errs_of(fut(roll_time="99:99"), txf_info()) == []


def test_name_length():
    assert any("名稱最多" in e for e in errs_of(fut(name="一" * 21)))


def test_no_info_warning_for_unknown_tick():
    s = spec.new_spec("future", "GTF", upper="300", lower="200")
    assert "還沒有合約資料，跳動單位沒有檢查" in warns_of(s)


# ── 執行中可改的欄位 ──────────────────────────────────────────────────────

def test_live_and_structural_cover_all_fields():
    names = {f.name for f in fields(spec.GridSpec)}
    assert not (spec.LIVE_EDITABLE & spec.STRUCTURAL)
    assert spec.LIVE_EDITABLE | spec.STRUCTURAL == names
    assert {"code", "month", "direction", "upper", "lower", "grids", "lots", "keep", "source", "source_qty",
            "fill_when", "fill_price"} <= spec.STRUCTURAL
    assert {"name", "px_buy", "chase", "per_side", "stop_on", "stop_price", "day_only", "expiry", "roll_cond",
            "remind_days", "exr_mode", "shift_on_roll"} <= spec.LIVE_EDITABLE


def test_diff_needs_stop_and_messages():
    a = fut()
    assert spec.diff_needs_stop(a, fut(upper="50400")) == ["upper"]
    assert spec.diff_needs_stop(a, fut(px_buy="ask2")) == []
    assert spec.diff_needs_stop(a, fut(upper="50000.0")) == []        # 數值一樣不算改
    msgs = spec.edit_problems(a, fut(upper="50400", expiry="roll"), running=True, rolling=True)
    assert msgs == ["要先停止網格才能改：上界", "轉倉已經開始，不能改：到期"]
    assert spec.edit_problems(a, fut(px_buy="ask2"), running=True, rolling=True) == []


# ── 名稱 ──────────────────────────────────────────────────────────────────

def test_label():
    assert spec.label(spec.new_spec("future", "TMF", "long"), month_text="12月") == "微台 12月 做多"
    assert spec.label(spec.new_spec("future", "TMF", "long")) == "微台 近月 做多"
    assert spec.label(spec.new_spec("future", "TXF", "short", month="R2")) == "大台 次月 做空"
    assert spec.label(spec.new_spec("future", "MXF", month="202703")) == "小台 3月 做多"
    assert spec.label(spec.new_spec("stock", "2330"), product_name="台積電") == "2330 台積電 做多"
    assert spec.label(spec.new_spec("future", "CDF"), product_name="台積電期", month_text="1月") == "台積電期 1月 做多"
    assert spec.label(spec.new_spec("future", "TMF", name="我的微台")) == "我的微台 近月 做多"


# ── 畫面欄位 ──────────────────────────────────────────────────────────────

def all_shown(v):
    return v["main"] + v["roll"] + v["advanced"]


@pytest.mark.parametrize("direction", DIRS)
def test_visible_stop_off_has_no_stop_text(direction):
    v = spec.visible_fields(fut(direction))
    shown = all_shown(v)
    assert [k for k in shown if k.startswith("stop_")] == ["stop_on"]
    texts = [str(t) for k, t in v["labels"].items() if not k.startswith("stop_on")]
    assert not any("停損" in t for t in texts)


@pytest.mark.parametrize("direction", DIRS)
def test_visible_stop_on(direction):
    v = spec.visible_fields(fut(direction, stop_on=True, stop_price="1"))
    assert "stop_price" in v["main"] and {"stop_keep", "stop_how"} <= set(v["advanced"])


def test_visible_expiry_variants():
    v = spec.visible_fields(fut())
    assert v["roll"] == [] and "remind_days" not in all_shown(v) and "shift_on_roll" in v["advanced"]
    v = spec.visible_fields(fut(expiry="roll"))
    assert v["roll"][:4] == ["roll_from", "roll_days", "roll_time", "roll_cond"]
    assert "roll_n" not in v["roll"] and "roll_force_time" not in v["roll"]
    v = spec.visible_fields(fut(expiry="roll", roll_from="date", roll_cond="cost", roll_deadline="force",
                                roll_chase="wait"))
    assert {"roll_date", "roll_n", "roll_check", "roll_force_time"} <= set(v["roll"])
    assert "roll_days" not in v["roll"] and "roll_chase_secs" not in v["roll"]
    assert "wait_alert_min" in v["advanced"]
    v = spec.visible_fields(fut(expiry="remind"))
    assert "remind_days" in v["main"] and v["roll"] == [] and "shift_on_roll" not in v["advanced"]


def test_visible_day_only_only_for_night_futures():
    assert "day_only" in spec.visible_fields(fut(code="TXF"))["main"]
    assert "day_only" in spec.visible_fields(spec.new_spec("future", "CDF"))["main"]
    assert "day_only" not in spec.visible_fields(spec.new_spec("future", "DHF"))["main"]
    assert "day_only" not in all_shown(spec.visible_fields(spec.new_spec("stock", "2330")))


def test_visible_source_fill_chase():
    v = spec.visible_fields(fut())
    assert "source_qty" not in v["advanced"] and "fill_price" not in v["advanced"]
    assert "chase_secs" in v["advanced"] and "wait_alert_min" not in v["advanced"]
    v = spec.visible_fields(fut(source="account", fill_when="price", chase="wait"))
    assert {"source_qty", "fill_price", "wait_alert_min"} <= set(v["advanced"])
    assert "chase_secs" not in v["advanced"]


def test_visible_stock_no_short_no_mkp():
    v = spec.visible_fields(spec.new_spec("stock", "2330"))
    assert v["choices"]["direction"] == ["long"]
    assert not any("mkp" in c for c in v["choices"].values())
    assert not any("short" in c for c in v["choices"].values())
    assert "month" not in v["main"] and "expiry" not in v["main"] and "exr_mode" in v["advanced"]
    assert v["labels"]["keep"] == "保留張數" and v["labels"]["lots"] == "每格張數"


def test_visible_future_labels():
    v = spec.visible_fields(fut("short", fill_when="price"))
    assert v["choices"]["direction"] == ["long", "short"] and "mkp" in v["choices"]["px_buy"]
    assert v["labels"]["keep"] == "保留口數" and v["labels"]["fill_price"] == "漲到多少才補"
    assert v["labels"]["px_buy"] == "送單價格：買進用" and v["labels"]["chase:choices"] == {"chase": "追價", "wait": "不追"}
    v = spec.visible_fields(fut("long", fill_when="price"))
    assert v["labels"]["fill_price"] == "跌到多少才補"


# ── 模組設定 ──────────────────────────────────────────────────────────────

def test_settings():
    s = spec.Settings()
    assert spec.settings_to_dict(s) == {"order_cap": 1000, "acct_cap": 300, "acct_total_stop": 2000,
                                        "subs_total_cap": 185}
    assert spec.validate_settings(s) == []
    s2 = spec.settings_from_dict({"order_cap": "500", "acct_cap": "x"})
    assert s2.order_cap == 500 and s2.acct_cap == 300
    assert spec.validate_settings(spec.Settings(acct_total_stop=3000))
    assert spec.validate_settings(spec.Settings(acct_cap=2500, acct_total_stop=2000))
