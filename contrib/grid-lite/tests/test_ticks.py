"""glite/ticks.py 的窮舉式測試（照搬網頁版蛛網的 tests/test_ticks.py）：升降單位級距、對齊（下／上／最近，平手取低）、走檔、漲跌停、規則挑選。

漲跌停的對照資料是證交所 TWT49U（除權息參考價）2026-06～09 的實際公布值，直接寫在本檔
（不連網、不讀外部檔，換一台電腦也能直接跑）。
"""
from __future__ import annotations

import bisect
import random
import sys
from decimal import Decimal
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from glite.models import KIND_FUTURE, KIND_STOCK, ContractInfo  # noqa: E402
from glite.ticks import (ETF_FUT_RULE, ETF_RULE, INDEX_FUT_TICK, STOCK_FUT_RULE, STOCK_RULE,  # noqa: E402
                         TickError, TickRule, is_etf_code, rule_for)

D = Decimal
TXF_RULE = TickRule(fixed=D("1"), name="TXF")


# ── 獨立的「答案卷」：直接照公告表列出所有合法價（不經過 ticks.py 的程式） ──────────

def _ladder(table: list[tuple[str, str, str]]) -> list[Decimal]:
    """table＝[(下界含, 上界不含, tick)]；第一段下界 0 不含（最低價＝一個 tick）。"""
    out: list[Decimal] = []
    for lo, hi, t in table:
        lo_d, hi_d, t_d = D(lo), D(hi), D(t)
        x = lo_d if lo_d > 0 else t_d
        while x < hi_d:
            out.append(x)
            x += t_d
    return out


STOCK_TABLE = [("0", "10", "0.01"), ("10", "50", "0.05"), ("50", "100", "0.1"),
               ("100", "500", "0.5"), ("500", "1000", "1"), ("1000", "3000", "5")]
ETF_TABLE = [("0", "50", "0.01"), ("50", "300", "0.05")]
STOCK_FUT_TABLE = [("0", "10", "0.01"), ("10", "50", "0.05"), ("50", "100", "0.1"),
                   ("100", "500", "0.5"), ("500", "2500", "1"), ("2500", "3500", "5")]

LADDERS = {
    "stock": (STOCK_RULE, _ladder(STOCK_TABLE), D("3000")),
    "etf": (ETF_RULE, _ladder(ETF_TABLE), D("300")),
    "stock_fut": (STOCK_FUT_RULE, _ladder(STOCK_FUT_TABLE), D("3500")),
    "etf_fut": (ETF_FUT_RULE, _ladder(ETF_TABLE), D("300")),
}


# ── 1. 級距表：每個邊界 ────────────────────────────────────────────────────

@pytest.mark.parametrize("price,tick", [
    ("0.01", "0.01"), ("5", "0.01"), ("9.99", "0.01"), ("9.999", "0.01"),
    ("10", "0.05"), ("10.00", "0.05"), ("49.95", "0.05"), ("49.99", "0.05"),
    ("50", "0.1"), ("99.9", "0.1"), ("99.95", "0.1"),
    ("100", "0.5"), ("499.5", "0.5"), ("499.9", "0.5"),
    ("500", "1"), ("999", "1"), ("999.5", "1"),
    ("1000", "5"), ("2500", "5"), ("99999", "5"),
])
def test_stock_tick_bands(price, tick):
    assert STOCK_RULE.tick_at(D(price)) == D(tick)


@pytest.mark.parametrize("price,tick", [
    ("0.01", "0.01"), ("9.99", "0.01"), ("10", "0.01"), ("49.99", "0.01"),
    ("50", "0.05"), ("99.9", "0.05"), ("100", "0.05"), ("1000", "0.05"),
])
def test_etf_tick_bands(price, tick):
    assert ETF_RULE.tick_at(D(price)) == D(tick)
    assert ETF_FUT_RULE.tick_at(D(price)) == D(tick)


@pytest.mark.parametrize("price,tick", [
    ("9.99", "0.01"), ("10", "0.05"), ("49.95", "0.05"), ("50", "0.1"), ("99.9", "0.1"),
    ("100", "0.5"), ("499.5", "0.5"), ("500", "1"), ("999", "1"),
    ("1000", "1"),           # 股票是 5，股票期貨 500–<2500 都是 1（2026-07-06 起）
    ("2499", "1"), ("2500", "5"), ("3000", "5"),
])
def test_stock_futures_tick_bands(price, tick):
    assert STOCK_FUT_RULE.tick_at(D(price)) == D(tick)


def test_fixed_tick_rule_ignores_price():
    for p in ("1", "999", "1000", "50000"):
        assert TXF_RULE.tick_at(D(p)) == D("1")
    assert TickRule(fixed=D("0.05")).tick_at(D("1234.55")) == D("0.05")


def test_index_futures_tick_table():
    assert INDEX_FUT_TICK == {"TXF": D("1"), "MXF": D("1"), "TMF": D("1"), "EXF": D("0.05"), "FXF": D("0.2")}


# ── 2. is_valid ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("price", ["0.01", "9.99", "10", "10.00", "10.05", "49.95", "50", "50.0", "50.1",
                                   "99.9", "100", "100.5", "499.5", "500", "501", "999", "1000", "1005"])
def test_stock_valid_prices(price):
    assert STOCK_RULE.is_valid(D(price))


@pytest.mark.parametrize("price", ["0", "-1", "-0.05", "0.001", "9.995", "10.01", "10.02", "49.99", "50.05",
                                   "99.95", "100.1", "100.25", "499.9", "500.5", "999.5", "1001", "1002.5"])
def test_stock_invalid_prices(price):
    assert not STOCK_RULE.is_valid(D(price))


@pytest.mark.parametrize("rule,price,ok", [
    (ETF_RULE, "49.99", True), (ETF_RULE, "50.01", False), (ETF_RULE, "50.05", True),
    (ETF_RULE, "100.05", True), (ETF_RULE, "1000.05", True), (ETF_RULE, "10.01", True),
    (STOCK_FUT_RULE, "1001", True), (STOCK_FUT_RULE, "2499", True), (STOCK_FUT_RULE, "2501", False),
    (STOCK_FUT_RULE, "2505", True), (STOCK_FUT_RULE, "1000.5", False),
    (TXF_RULE, "23456", True), (TXF_RULE, "23456.5", False),
    (TickRule(fixed=D("0.2")), "1500.2", True), (TickRule(fixed=D("0.2")), "1500.3", False),
    (TickRule(fixed=D("0.05")), "700.05", True), (TickRule(fixed=D("0.05")), "700.07", False),
])
def test_valid_other_rules(rule, price, ok):
    assert rule.is_valid(D(price)) is ok


@pytest.mark.parametrize("name", list(LADDERS))
def test_is_valid_matches_published_table(name):
    """隨機價（含所有合法價本身）：is_valid ⇔ 出現在公告表列出的合法價清單。"""
    rule, ladder, top = LADDERS[name]
    valid = set(ladder)
    for p in ladder:
        assert rule.is_valid(p), p
    rng = random.Random(20261002)
    for _ in range(4000):
        p = D(f"{rng.uniform(0.001, float(top) - 1):.3f}")
        assert rule.is_valid(p) == (p in valid), p


# ── 3. round_down／round_up／round_nearest ───────────────────────────────────

@pytest.mark.parametrize("price,down,up,nearest", [
    # 同級距內
    ("10.03", "10.00", "10.05", "10.05"),
    ("10.025", "10.00", "10.05", "10.00"),     # 平手取低
    ("10.02", "10.00", "10.05", "10.00"),
    ("123.2", "123.0", "123.5", "123.0"),
    ("123.25", "123.0", "123.5", "123.0"),     # 平手取低
    ("123.3", "123.0", "123.5", "123.5"),
    # 跨級距（往上會碰到上一級的下界，下界是兩種 tick 的公倍數）
    ("9.996", "9.99", "10.00", "10.00"),
    ("9.995", "9.99", "10.00", "9.99"),        # 平手取低
    ("49.97", "49.95", "50.00", "49.95"),
    ("49.975", "49.95", "50.00", "49.95"),     # 平手取低
    ("49.98", "49.95", "50.00", "50.00"),
    ("50.04", "50.0", "50.1", "50.0"),
    ("50.05", "50.0", "50.1", "50.0"),         # 平手取低
    ("50.06", "50.0", "50.1", "50.1"),
    ("99.95", "99.9", "100.0", "99.9"),        # 平手取低
    ("99.96", "99.9", "100.0", "100.0"),
    ("100.25", "100.0", "100.5", "100.0"),     # 平手取低
    ("100.3", "100.0", "100.5", "100.5"),
    ("499.75", "499.5", "500", "499.5"),       # 平手取低
    ("499.8", "499.5", "500", "500"),
    ("999.5", "999", "1000", "999"),           # 平手取低
    ("999.6", "999", "1000", "1000"),
    ("1002.5", "1000", "1005", "1000"),        # 平手取低
    ("1003", "1000", "1005", "1005"),
])
def test_stock_rounding_examples(price, down, up, nearest):
    p = D(price)
    assert STOCK_RULE.round_down(p) == D(down)
    assert STOCK_RULE.round_up(p) == D(up)
    assert STOCK_RULE.round_nearest(p) == D(nearest)


@pytest.mark.parametrize("rule,price,down,up,nearest", [
    (STOCK_FUT_RULE, "2499.5", "2499", "2500", "2499"),    # 平手取低
    (STOCK_FUT_RULE, "2499.6", "2499", "2500", "2500"),
    (STOCK_FUT_RULE, "2502.5", "2500", "2505", "2500"),
    (STOCK_FUT_RULE, "1000.4", "1000", "1001", "1000"),
    (ETF_RULE, "49.995", "49.99", "50.00", "49.99"),
    (ETF_RULE, "50.025", "50.00", "50.05", "50.00"),
    (ETF_RULE, "50.03", "50.00", "50.05", "50.05"),
    (TXF_RULE, "20000.5", "20000", "20001", "20000"),
    (TXF_RULE, "20000.51", "20000", "20001", "20001"),
    (TickRule(fixed=D("0.2")), "1500.1", "1500.0", "1500.2", "1500.0"),
    (TickRule(fixed=D("0.05")), "700.03", "700.00", "700.05", "700.05"),
])
def test_other_rule_rounding_examples(rule, price, down, up, nearest):
    p = D(price)
    assert rule.round_down(p) == D(down)
    assert rule.round_up(p) == D(up)
    assert rule.round_nearest(p) == D(nearest)


@pytest.mark.parametrize("name", list(LADDERS))
def test_rounding_against_published_table(name):
    """對照答案卷：down＝≤p 最大合法價、up＝≥p 最小合法價、nearest 取近、平手取低；結果都合法。"""
    rule, ladder, top = LADDERS[name]
    rng = random.Random(7)
    samples = [D(f"{rng.uniform(0.011, float(top) - 6):.4f}") for _ in range(3000)]
    samples += ladder[::7]
    samples += [(a + b) / 2 for a, b in zip(ladder[::5], ladder[1::5])]   # 剛好平手的價
    for p in samples:
        i = bisect.bisect_right(ladder, p)
        exp_down = ladder[i - 1]
        j = bisect.bisect_left(ladder, p)
        exp_up = ladder[j]
        down, up, near = rule.round_down(p), rule.round_up(p), rule.round_nearest(p)
        assert down == exp_down, p
        assert up == exp_up, p
        assert rule.is_valid(down) and rule.is_valid(up) and rule.is_valid(near)
        exp_near = exp_down if (p - exp_down) <= (exp_up - p) else exp_up
        assert near == exp_near, p


def test_round_nearest_is_monotone_across_bands():
    rng = random.Random(11)
    for rule, _, top in LADDERS.values():
        ps = sorted(D(f"{rng.uniform(0.02, float(top) - 6):.4f}") for _ in range(2000))
        outs = [rule.round_nearest(p) for p in ps]
        assert outs == sorted(outs)


def test_round_down_below_minimum_returns_minimum_tick():
    """比最小 tick 還低的價：round_down 回最小合法價（不回 0 這種不合法價）。"""
    assert STOCK_RULE.round_down(D("0.005")) == D("0.01")
    assert STOCK_RULE.round_nearest(D("0.004")) == D("0.01")
    assert TXF_RULE.round_down(D("0.4")) == D("1")


def test_rounding_keeps_exact_valid_price_unchanged():
    for rule, ladder, _ in LADDERS.values():
        for p in ladder[::11]:
            assert rule.round_down(p) == p == rule.round_up(p) == rule.round_nearest(p)


def test_float_input_is_treated_as_its_decimal_text():
    """Shioaji 合約的價格是 float；誤傳 float 進來也要照十進位字面判斷（10.05 是合法價）。"""
    assert STOCK_RULE.is_valid(10.05)
    assert STOCK_RULE.round_nearest(10.05) == D("10.05")
    assert STOCK_RULE.round_down(40.6) == D("40.60")
    assert STOCK_RULE.limits(40.6) == (D("36.55"), D("44.65"))
    assert STOCK_RULE.step(10.05, -1) == D("10.00")


# ── 4. step（走檔） ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("rule,lower,upper", [
    (STOCK_RULE, "9.99", "10.00"), (STOCK_RULE, "10.00", "10.05"),
    (STOCK_RULE, "49.95", "50.0"), (STOCK_RULE, "50.0", "50.1"),
    (STOCK_RULE, "99.9", "100.0"), (STOCK_RULE, "100.0", "100.5"),
    (STOCK_RULE, "499.5", "500"), (STOCK_RULE, "500", "501"),
    (STOCK_RULE, "999", "1000"), (STOCK_RULE, "1000", "1005"),
    (ETF_RULE, "49.99", "50.00"), (ETF_RULE, "50.00", "50.05"),
    (STOCK_FUT_RULE, "999", "1000"), (STOCK_FUT_RULE, "1000", "1001"),
    (STOCK_FUT_RULE, "2499", "2500"), (STOCK_FUT_RULE, "2500", "2505"),
    (TXF_RULE, "19999", "20000"),
])
def test_step_across_boundaries_both_directions(rule, lower, upper):
    assert rule.step(D(lower), 1) == D(upper)
    assert rule.step(D(upper), -1) == D(lower)


def test_step_multiple_ticks():
    assert STOCK_RULE.step(D("9.98"), 3) == D("10.05")       # 9.99 → 10.00 → 10.05
    assert STOCK_RULE.step(D("10.05"), -3) == D("9.98")
    assert STOCK_RULE.step(D("49.90"), 4) == D("50.2")       # 49.95 → 50.0 → 50.1 → 50.2
    assert STOCK_RULE.step(D("998"), 4) == D("1010")         # 999 → 1000 → 1005 → 1010
    assert STOCK_RULE.step(D("123.5"), 0) == D("123.5")


@pytest.mark.parametrize("name", list(LADDERS))
def test_step_walks_the_published_table(name):
    rule, ladder, _ = LADDERS[name]
    for a, b in zip(ladder, ladder[1:]):
        assert rule.step(a, 1) == b
        assert rule.step(b, -1) == a
    rng = random.Random(3)
    for _ in range(300):
        i = rng.randrange(len(ladder))
        n = rng.randint(-40, 40)
        if 0 <= i + n < len(ladder):
            assert rule.step(ladder[i], n) == ladder[i + n]


def test_step_rejects_invalid_price():
    with pytest.raises(TickError):
        STOCK_RULE.step(D("10.01"), 1)
    with pytest.raises(TickError):
        STOCK_RULE.step(D("0"), 1)


def test_step_below_minimum_price_raises():
    """走到 0 或負價不是合法價：要丟 TickError，不能回傳 0.00。"""
    with pytest.raises(TickError):
        STOCK_RULE.step(D("0.01"), -1)
    with pytest.raises(TickError):
        STOCK_RULE.step(D("0.03"), -5)
    with pytest.raises(TickError):
        TXF_RULE.step(D("1"), -1)
    assert STOCK_RULE.step(D("0.02"), -1) == D("0.01")


# ── 5. 漲跌停 limits()：要傳「參考價」（除權息參考價，不先取整），不是開盤競價基準 ──────

def test_limits_twse_official_example():
    assert STOCK_RULE.limits(D("40.60")) == (D("36.55"), D("44.65"))


def test_limits_capital_reduction_example_2380():
    """2380 減資恢復買賣（2026-06-29）：參考價 23.86、開盤競價基準 23.85 → 漲停 26.20／跌停 21.50。"""
    assert STOCK_RULE.limits(D("23.86")) == (D("21.50"), D("26.20"))
    assert STOCK_RULE.limits(D("23.85")) == (D("21.50"), D("26.20"))   # 這例兩者剛好一樣


# 證交所 TWT49U 實際公布值：(日期, 代號, 除權息參考價, 開盤競價基準, 跌停, 漲停)。
# 這幾筆用參考價算才對、用開盤競價基準算會錯，證明 limits() 必須吃「未取整的參考價」。
# 多筆的漲停、跌停落在不同級距（例：1416 漲停用 0.05、跌停用 0.01）。
TWSE_REF_ROWS = [
    ("2026-06-02", "2313", "279.20", "279.00", "251.50", "307.00"),
    ("2026-06-08", "4958", "500.57", "501.00", "451.00", "550.00"),
    ("2026-06-09", "1416", "11.08", "11.10", "9.98", "12.15"),
    ("2026-06-11", "2330", "2248.99", "2250.00", "2025.00", "2470.00"),
    ("2026-06-12", "1218", "17.88", "17.90", "16.10", "19.65"),
    ("2026-06-15", "4938", "89.09", "89.10", "80.20", "97.90"),
    ("2026-06-22", "6531", "1018.01", "1020.00", "917.00", "1115.00"),
    ("2026-06-24", "9917", "110.30", "110.50", "99.30", "121.00"),
    ("2026-06-30", "2397", "55.15", "55.20", "49.65", "60.60"),
    ("2026-07-03", "1455", "10.04", "10.05", "9.04", "11.00"),
    ("2026-07-09", "3044", "459.30", "459.50", "413.50", "505.00"),
    ("2026-07-22", "3138", "99.95", "100.00", "90.00", "109.50"),
    ("2026-07-23", "6409", "961.22", "961.00", "866.00", "1055.00"),
    ("2026-09-01", "2701", "10.37", "10.35", "9.34", "11.40"),
    ("2026-09-01", "9941A", "49.06", "49.05", "44.20", "53.90"),
]
TWSE_ETF_ROWS = [
    ("2026-06-18", "00728", "62.99", "63.00", "56.70", "69.25"),
    ("2026-07-16", "00692", "90.08", "90.10", "81.10", "99.05"),
    ("2026-08-18", "00690", "78.01", "78.00", "70.25", "85.80"),
    ("2026-09-16", "00935", "55.57", "55.55", "50.05", "61.10"),
]


@pytest.mark.parametrize("row", TWSE_REF_ROWS + TWSE_ETF_ROWS, ids=lambda r: f"{r[1]}@{r[0]}")
def test_limits_use_unrounded_reference(row):
    _date, code, ref, base, dn, up = row
    rule = ETF_RULE if code.startswith("00") else STOCK_RULE
    assert rule.limits(D(ref)) == (D(dn), D(up))
    assert rule.limits(D(base)) != (D(dn), D(up))       # 拿開盤競價基準算會算錯


@pytest.mark.parametrize("ref,dn,up", [
    ("9.90", "8.91", "10.89"),      # 01010T（2026-06-08、09-07）
    ("9.94", "8.95", "10.93"),      # 01004T（2026-09-30）
])
def test_limits_reit_uses_etf_table(ref, dn, up):
    """受益證券（REIT，T 結尾）也用 ETF 表：股票表在 10 以上是 0.05，漲停會算錯（10.85／10.90）。
    is_etf_code 只認 00 開頭；ETN（02 開頭）與受益證券要靠券商層的 is_etf（broker_sj 依 category 判斷）。"""
    assert ETF_RULE.limits(D(ref)) == (D(dn), D(up))
    assert STOCK_RULE.limits(D(ref)) != (D(dn), D(up))


def test_limits_ordinary_ex_dividend_row():
    """2612（2026-06-01）參考價 55.50 → 跌停 49.95（0.05 級距）／漲停 61.00（0.1 級距）。"""
    assert STOCK_RULE.limits(D("55.50")) == (D("49.95"), D("61.0"))


# 除權（含現金增資）的少數案例：交易所用較寬的基準算，我們的計算一定落在交易所範圍「之內」（偏保守，安全）。
TWSE_RIGHTS_ROWS = [
    ("2026-06-11", "1312", "13.40", "11.90", "14.70"),
    ("2026-07-13", "7610", "2181.01", "1965.00", "2425.00"),
    ("2026-08-18", "6225", "30.04", "27.05", "48.80"),
    ("2026-09-16", "6830", "528.83", "476.00", "585.00"),
]


@pytest.mark.parametrize("row", TWSE_RIGHTS_ROWS, ids=lambda r: f"{r[1]}@{r[0]}")
def test_limits_rights_issue_rows_are_conservative(row):
    _date, _code, ref, dn, up = row
    my_dn, my_up = STOCK_RULE.limits(D(ref))
    assert D(dn) <= my_dn and my_up <= D(up)
    assert (my_dn, my_up) != (D(dn), D(up))


def test_exchange_opening_base_is_not_round_nearest():
    """提醒：交易所的開盤競價基準在平手時取「高」（2421：154.75 → 155.00），
    round_nearest 是網格用的「平手取低」，不能拿來重建開盤競價基準。"""
    assert STOCK_RULE.round_nearest(D("154.75")) == D("154.5")


@pytest.mark.parametrize("ref,dn,up", [
    ("46066", "41460", "50672"),     # Shioaji 文件範例（TXF）
    ("40124", "36112", "44136"),     # 2026-05-20 結算日晚上 TXFR1→TXFF6
    ("20000", "18000", "22000"),
])
def test_limits_index_futures(ref, dn, up):
    assert TXF_RULE.limits(D(ref)) == (D(dn), D(up))


def test_limits_stock_futures_use_futures_bands():
    # 2300×1.1＝2530 在 ≥2500 級距（tick 5）→ 2530；2300×0.9＝2070（tick 1）
    assert STOCK_FUT_RULE.limits(D("2300")) == (D("2070"), D("2530"))
    # 同一個價格用股票表：≥1000 都是 5
    assert STOCK_RULE.limits(D("2300")) == (D("2070"), D("2530"))
    # 1003×1.1＝1103.3：股票期貨 tick 1 → 1103；股票 tick 5 → 1100
    assert STOCK_FUT_RULE.limits(D("1003"))[1] == D("1103")
    assert STOCK_RULE.limits(D("1003"))[1] == D("1100")


def test_limits_custom_percentage_for_leveraged_etf():
    assert ETF_RULE.limits(D("100"), D("0.20")) == (D("80.00"), D("120.00"))
    assert ETF_RULE.limits(D("33.33"), D("0.20")) == (D("26.67"), D("39.99"))


def test_limits_results_are_valid_and_bracket_reference():
    rng = random.Random(99)
    for rule, _, top in LADDERS.values():
        for _ in range(500):
            ref = D(f"{rng.uniform(1, float(top) / 1.2):.2f}")
            dn, up = rule.limits(ref)
            assert rule.is_valid(dn) and rule.is_valid(up)
            assert dn >= ref * D("0.9") and up <= ref * D("1.1")
            assert rule.step(dn, -1) < ref * D("0.9") and rule.step(up, 1) > ref * D("1.1")


# ── 6. rule_for ───────────────────────────────────────────────────────────

def _fut(**kw) -> ContractInfo:
    return ContractInfo(kind=KIND_FUTURE, **kw)


def test_rule_for_stock_and_etf():
    assert rule_for(ContractInfo(kind=KIND_STOCK, code="2330")) is STOCK_RULE
    assert rule_for(ContractInfo(kind=KIND_STOCK, code="0050", is_etf=True)) is ETF_RULE
    # is_etf 旗標說了算（00 開頭但沒標 ETF 就用股票表）
    assert rule_for(ContractInfo(kind=KIND_STOCK, code="0050", is_etf=False)) is STOCK_RULE


@pytest.mark.parametrize("info,tick", [
    (_fut(code="TXFJ6", root="TXF", underlying_kind="I"), "1"),
    (_fut(code="MXFJ6", root="MXF", underlying_kind="I"), "1"),
    (_fut(code="TMFJ6", root="TMF", underlying_kind="I"), "1"),
    (_fut(code="EXFJ6", root="EXF", underlying_kind="I"), "0.05"),
    (_fut(code="FXFJ6", root="FXF", underlying_kind="I"), "0.2"),
    (_fut(code="TXFJ6"), "1"),                      # 沒 root：用代號前 3 碼
    (_fut(code="txfj6"), "1"),                      # 小寫也認
    (_fut(code="TXFJ6", root="TXF", tick=D("5")), "1"),   # 已知指數期以內建表為準
])
def test_rule_for_index_futures(info, tick):
    r = rule_for(info)
    assert r.fixed == D(tick)
    assert r.tick_at(D("12345")) == D(tick)


def test_rule_for_stock_and_etf_futures():
    assert rule_for(_fut(code="CDFJ6", root="CDF", underlying_kind="S")) is STOCK_FUT_RULE
    assert rule_for(_fut(code="QFFJ6", root="QFF", underlying_kind="s")) is STOCK_FUT_RULE
    assert rule_for(_fut(code="NYFJ6", root="NYF", underlying_kind="E")) is ETF_FUT_RULE
    # 股票期貨就算 Shioaji 給了 tick（只是目前價位那一級），也要用級距表（價格會跨級距）
    assert rule_for(_fut(code="CDFJ6", root="CDF", underlying_kind="S", tick=D("1"))) is STOCK_FUT_RULE


def test_rule_for_unknown_futures_uses_contract_tick_or_raises():
    r = rule_for(_fut(code="ZEFJ6", root="ZEF", underlying_kind="I", tick=D("0.05")))
    assert r.fixed == D("0.05")
    with pytest.raises(TickError):
        rule_for(_fut(code="ZZZJ6", root="ZZZ", underlying_kind="C"))


def test_is_etf_code():
    for c in ("0050", "0056", "00878", "00631L", "00679B"):
        assert is_etf_code(c)
    for c in ("2330", "1101", "9941A", "050", ""):
        assert not is_etf_code(c)
