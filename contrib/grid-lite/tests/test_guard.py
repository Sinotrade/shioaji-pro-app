"""保護（guard.py）：G1～G3（事故重現：帳上反方向部位、手動平倉、券商回報慢不誤判、兩個網格同月份）、只出自己的、
停損觸發與留量、別人的委託成交、每天委託上限。做多、做空各一份。"""
import datetime as dt
import sys
from decimal import Decimal as D
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import guard, spec  # noqa: E402
from glite.models import PositionRow  # noqa: E402

T = dt.datetime(2026, 12, 2, 10, 0, 0)


def fut(direction="long", **kw):
    base = dict(upper="50000", lower="46000", grids=10, lots=1, keep=2)
    base.update(kw)
    return spec.new_spec("future", "TXF", direction, **base)


def test_net_of_futures_and_stock():
    rows = [PositionRow("future", "TXFL6", "Buy", qty=3), PositionRow("future", "TXFL6", "Sell", qty=1),
            PositionRow("future", "TXFA7", "Buy", qty=2)]
    assert guard.net_of(rows, "TXFL6") == 2
    assert guard.net_of(rows, "TXFA7") == 2
    assert guard.net_of(rows, "MXFL6") == 0
    srows = [PositionRow("stock", "2330", "Buy", cond="Cash", qty=5),
             PositionRow("stock", "2330", "Buy", cond="MarginTrading", qty=3),
             {"code": "2330", "direction": "Sell", "cond": "ShortSelling", "qty": 1}]
    assert guard.net_of(srows, "2330", "stock") == 5           # 股票只算現股


# ── G1 ────────────────────────────────────────────────────────────────────

def test_g1_long():
    assert guard.g1_room("long", 5, 2, 0, 3) == 4             # 準備時 5、本時段買 2、掛著的 CLOSE 3
    assert guard.g1_ok(4, 4) and not guard.g1_ok(5, 4)


def test_g1_short():
    assert guard.g1_room("short", -5, -2, 0, 3) == 4          # 空 5、本時段再賣 2
    assert guard.g1_room("short", -5, 1, 0, 0) == 4           # 買回 1


def test_g1_account_opposite_position():
    # 事故重現：做多網格，帳上這個月份是空單 40 口 → 平倉賣一口都不能送
    assert guard.g1_room("long", -40, 0, 0, 0) == -40
    assert not guard.g1_ok(1, guard.g1_room("long", -40, 0, 0, 0))
    assert guard.g1_room("short", 40, 0, 0, 0) == -40


def test_g1_manual_close_confirmed_twice():
    est = 5
    assert guard.confirmed_manual([3], est) == 0              # 只讀到一次：不算
    assert guard.confirmed_manual([5, 3], est) == 0           # 券商回報慢：兩次不一樣，不誤判
    manual = guard.confirmed_manual([3, 3], est)
    assert manual == -2                                        # 手動平倉 2 口
    assert guard.g1_room("long", 5, 0, manual, 0) == 3


def test_g1_two_grids_same_month():
    # 兩個網格同月份：掛著的 CLOSE 要把兩個網格的都算進去
    room = guard.g1_room("long", 6, 0, 0, working_close=2 + 3)
    assert room == 1 and not guard.g1_ok(2, room)


# ── G2 ────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction,net,hit", [("long", -1, True), ("long", 0, False), ("long", 3, False),
                                               ("short", 1, True), ("short", -3, False)])
def test_g2(direction, net, hit):
    assert guard.g2_conflict(direction, net) is hit


# ── G3 ────────────────────────────────────────────────────────────────────

def test_g3_long_gap_and_accept():
    g = guard.g3_gap("long", 3, 0, 5)
    assert (g.pause, g.avail, g.gap) == (True, 3, 2) and "差 2" in g.text
    assert not guard.g3_gap("long", 3, 0, 5, accepted=2).pause          # 接受差距
    assert guard.g3_gap("long", 2, 0, 5, accepted=2).pause              # 差距變大才再停
    assert not guard.g3_gap("long", 5, 0, 5).pause


def test_g3_short_and_other_grids():
    g = guard.g3_gap("short", -3, 0, 5)
    assert (g.pause, g.avail) == (True, 3)
    g = guard.g3_gap("long", 6, 4, 3)                          # 別的網格算走 4，剩 2 能算給它
    assert (g.pause, g.avail, g.gap) == (True, 2, 1)
    assert guard.g3_gap("long", -2, 0, 1).avail == 0


def test_g3_waits_15s_after_last_fill():
    g = guard.g3_gap("long", 3, 0, 5, read_at=T, last_fill_at=T - dt.timedelta(seconds=10))
    assert not g.judged and not g.pause                        # 券商的部位可能還沒跟上
    g = guard.g3_gap("long", 3, 0, 5, read_at=T, last_fill_at=T - dt.timedelta(seconds=15))
    assert g.judged and g.pause


# ── 只出自己的、停損 ──────────────────────────────────────────────────────

def test_close_cap():
    assert guard.close_cap(7, 2, 3) == 2
    assert guard.close_cap(2, 2, 0) == 0
    assert guard.close_cap(1, 2, 3) == 0


@pytest.mark.parametrize("direction", ["long", "short"])
def test_stop_keep(direction):
    s = fut(direction, stop_on=True, stop_price="45000" if direction == "long" else "51000", stop_keep="keep")
    assert guard.stop_keep_left(s) == 2 and guard.stop_out_qty(s, 7, 1) == 4
    s.stop_keep = "all"
    assert guard.stop_keep_left(s) == 0 and guard.stop_out_qty(s, 7, 1) == 6
    s.stop_keep = "keep"
    assert guard.stop_out_qty(s, 2) == 0                        # q ≤ 留量：只停網格


def test_stop_keep_defaults_by_direction():
    assert guard.stop_keep_left(fut("long")) == 2               # 做多預設保留的留著
    assert guard.stop_keep_left(fut("short")) == 0              # 做空預設一起出


def test_stop_hit_long():
    assert guard.stop_hit("long", "45000", low="44999", last="45100")
    assert guard.stop_hit("long", "45000", last="45000")
    assert not guard.stop_hit("long", "45000", low="45001", last="45100", high="44000")
    assert not guard.stop_hit("long", None, last="1")


def test_stop_hit_short():
    assert guard.stop_hit("short", "51000", high="51000")
    assert guard.stop_hit("short", "51000", last=D("51200"))
    assert not guard.stop_hit("short", "51000", high="50999", low="60000")


def test_stop_blocks_start():
    assert guard.stop_blocks_start("long", "45000", "45000")
    assert not guard.stop_blocks_start("long", "45000", "45001")
    assert guard.stop_blocks_start("short", "51000", "51500")
    assert not guard.stop_blocks_start("short", "51000", "50999")
    assert not guard.stop_blocks_start("long", None, "1")


# ── 別人的委託或成交、每天上限 ────────────────────────────────────────────

def test_foreign_futures():
    known = {"b1", "S0001", "ord9"}
    assert not guard.foreign(["b1", "x"], known, kind="future")
    assert not guard.foreign(["", "ord9"], known, kind="future")
    assert guard.foreign(["zz"], known, kind="future")
    assert guard.foreign([], known, kind="future")


def test_foreign_stock_tag():
    known = {"b1"}
    assert not guard.foreign(["b1"], known, kind="stock", tag="LG0001")
    assert not guard.foreign(["b1"], known, kind="stock", tag=None)           # 沒帶標記只看編號
    assert guard.foreign(["b1"], known, kind="stock", tag="SG0501")           # 別的程式的標記
    assert guard.foreign(["b2"], known, kind="stock", tag="LG0001")           # 標記像但編號不在 journal


def test_order_cap():
    assert guard.order_cap_ok(999, 1000) and not guard.order_cap_ok(1000, 1000)
    assert guard.order_cap_left(990, 1000) == 10 and guard.order_cap_left(1200, 1000) == 0


def test_order_cap_extra_for_exits_and_rolls():
    assert guard.order_cap_extra(1000) == 100 and guard.order_cap_extra(3000) == 300
    assert guard.order_cap_extra(1) == 50 and guard.order_cap_extra(200) == 50
