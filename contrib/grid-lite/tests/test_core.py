"""網格核心（core.py）：格價對齊、間距太小、§4 四個例子、範圍外、每一輪該掛的單、對帳、補部位、試算。做多、做空各一份。"""
import random
import sys
from decimal import Decimal as D
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import core, spec  # noqa: E402
from glite.ticks import STOCK_RULE, TickRule  # noqa: E402

TXF_RULE = TickRule(fixed=D("1"), name="TXF")
DIRS = ("long", "short")


def fut(direction="long", **kw):
    base = dict(upper="50000", lower="46000", grids=10, lots=1, keep=2)
    base.update(kw)
    return spec.new_spec("future", "TXF", direction, **base)


def levels_of(s, rule=TXF_RULE):
    return core.build_levels(s, rule)


def live(cid, side, price, cond, qty=1, state="working", filled=0, cancelled=0, created="", **kw):
    d = dict(cid=cid, side=side, price=D(str(price)), cond=cond, qty=qty, state=state, filled=filled,
             cancelled=cancelled, created=created)
    d.update(kw)
    return d


# ── 格價 ──────────────────────────────────────────────────────────────────

def test_levels_equal_spacing():
    lv = levels_of(fut())
    assert lv == [D(x) for x in range(46000, 50001, 400)]


def test_levels_align_nearest_band():
    s = spec.new_spec("stock", "2330", upper="11", lower="10", grids=3)
    # 10, 10.333…, 10.666…, 11 → 對齊 0.05：10.35、10.65
    assert core.build_levels(s, STOCK_RULE) == [D("10"), D("10.35"), D("10.65"), D("11")]


def test_levels_tie_goes_low():
    s = fut(upper="103", lower="100", grids=2)
    assert levels_of(s) == [D("100"), D("101"), D("103")]       # 101.5 平手取低


def test_levels_cross_stock_band():
    s = spec.new_spec("stock", "2330", upper="50.3", lower="49.9", grids=4)
    assert core.build_levels(s, STOCK_RULE) == [D("49.9"), D("50.0"), D("50.1"), D("50.2"), D("50.3")]


@pytest.mark.parametrize("direction", DIRS)
def test_spacing_too_small(direction):
    s = fut(direction, upper="46001", lower="46000", grids=2)
    with pytest.raises(core.GridError) as e:
        levels_of(s)
    assert "間距小於最小跳動單位（在 46000 附近），請減少格數或拉大上下限" in str(e.value)


def test_bad_range():
    with pytest.raises(core.GridError):
        levels_of(fut(upper="46000", lower="50000"))
    with pytest.raises(core.GridError):
        levels_of(fut(upper=None))


# ── §4 的四個例子（逐字對） ────────────────────────────────────────────────

TABLE = [("48000", 5, 7, 5, 7), ("47950", 5, 7, 4, 6), ("50100", 10, 2, 10, 12), ("45900", 0, 12, 0, 2)]


@pytest.mark.parametrize("p,lk,lq,sk,sq", TABLE)
def test_design_table_long(p, lk, lq, sk, sq):
    s = fut("long")
    lv = levels_of(s)
    k = core.cell(lv, D(p), "long")
    assert (k, core.target(s, k)) == (lk, lq)


@pytest.mark.parametrize("p,lk,lq,sk,sq", TABLE)
def test_design_table_short(p, lk, lq, sk, sq):
    s = fut("short")
    lv = levels_of(s)
    k = core.cell(lv, D(p), "short")
    assert (k, core.target(s, k)) == (sk, sq)


@pytest.mark.parametrize("direction", DIRS)
def test_q_max_and_keep_floor(direction):
    s = fut(direction)
    assert core.q_max(s) == 12
    assert min(core.target(s, k) for k in range(11)) == 2     # 保留量永遠不會被網格出掉


def test_cell_on_level_counts_that_cell():
    lv = levels_of(fut())
    assert core.cell(lv, D("46400"), "long") == 1
    assert core.cell(lv, D("46400"), "short") == 1
    assert core.cell(lv, D("46401"), "long") == 2
    assert core.cell(lv, D("46399"), "short") == 0


# ── 每一輪該掛的單 ────────────────────────────────────────────────────────

def test_plan_on_grid_long():
    s = fut("long")
    pl = core.plan(s, levels_of(s), 7, D("48000"))
    sells = [(w.price, w.qty, w.oc, w.cond, w.rank) for w in pl.orders if w.side == "Sell"]
    buys = [(w.price, w.qty, w.oc, w.cond, w.rank) for w in pl.orders if w.side == "Buy"]
    assert sells == [(D(48400 + 400 * i), 1, "close", "Cover", i) for i in range(5)]
    assert buys == [(D(46000 + 400 * i), 1, "open", "New", 4 - i) for i in range(5)]
    assert all(w.price != D("48000") for w in pl.orders)        # 現價那一格不掛單
    assert not any(w.imm for w in pl.orders)


def test_plan_on_grid_short():
    s = fut("short")
    pl = core.plan(s, levels_of(s), 7, D("48000"))
    sells = [(w.price, w.qty, w.oc, w.cond, w.rank) for w in pl.orders if w.side == "Sell"]
    buys = [(w.price, w.qty, w.oc, w.cond, w.rank) for w in pl.orders if w.side == "Buy"]
    assert sells == [(D(48400 + 400 * i), 1, "open", "New", i) for i in range(5)]
    assert buys == [(D(46000 + 400 * i), 1, "close", "Cover", 4 - i) for i in range(5)]


def test_plan_stock_uses_cash():
    s = spec.new_spec("stock", "2330", upper="110", lower="100", grids=5, lots=2, keep=1)
    lv = core.build_levels(s, STOCK_RULE)
    pl = core.plan(s, lv, 5, D("106"))
    assert {w.cond for w in pl.orders} == {"Cash"}


def test_plan_gap_up_long_imm():
    s = fut("long")
    pl = core.plan(s, levels_of(s), 7, D("49300"))          # 跳空到第 8 格（該有 4）
    sells = {w.price: w for w in pl.orders if w.side == "Sell"}
    assert [p for p, w in sorted(sells.items()) if w.imm] == [D("48400"), D("48800"), D("49200")]
    assert all(w.rank == 0 for w in sells.values() if w.imm)
    assert sells[D("49600")].rank == 0 and sells[D("50000")].rank == 1   # imm 不佔名額


def test_plan_gap_down_short_imm():
    s = fut("short")
    pl = core.plan(s, levels_of(s), 7, D("46700"))          # 做空跳空往下：買回的單變 imm
    buys = {w.price: w for w in pl.orders if w.side == "Buy"}
    assert [p for p, w in sorted(buys.items()) if w.imm] == [D("46800"), D("47200"), D("47600")]
    assert buys[D("46400")].rank == 0 and buys[D("46000")].rank == 1


@pytest.mark.parametrize("direction", DIRS)
def test_plan_skips_outside_limits(direction):
    s = fut(direction)
    pl = core.plan(s, levels_of(s), 7, D("48000"), up=D("49000"), down=D("46500"))
    assert pl.skipped_up == 3 and pl.skipped_down == 2 and pl.skipped_qty == 5
    assert all(D("46500") <= w.price <= D("49000") for w in pl.orders)
    ranks = sorted(w.rank for w in pl.orders if w.side == "Sell")
    assert ranks == [0, 1]


def test_plan_excess_not_sold_long():
    s = fut("long")
    pl = core.plan(s, levels_of(s), 15, D("48000"))
    assert pl.excess == 3
    # 只出 Qmax 以內的：最多出 Qmax − B＝10，多出來的 3 和保留的 2 都不出
    assert sum(w.qty for w in pl.orders if w.side == "Sell") == 10
    assert not [w for w in pl.orders if w.side == "Buy"]


def test_plan_out_of_range_long_above():
    s = fut("long")
    pl = core.plan(s, levels_of(s), 2, D("50100"))
    assert not [w for w in pl.orders if w.side == "Sell"]
    buys = sorted((w for w in pl.orders if w.side == "Buy"), key=lambda w: w.price)
    assert [w.price for w in buys] == [D(46000 + 400 * i) for i in range(10)]
    assert buys[-1].rank == 0 and not any(w.imm for w in buys)


def test_plan_out_of_range_short_below():
    s = fut("short")
    pl = core.plan(s, levels_of(s), 2, D("45900"))
    assert not [w for w in pl.orders if w.side == "Buy"]
    sells = sorted((w for w in pl.orders if w.side == "Sell"), key=lambda w: w.price)
    assert [w.price for w in sells] == [D(46400 + 400 * i) for i in range(10)]


@pytest.mark.parametrize("direction", DIRS)
def test_plan_random_buys_below_sells(direction):
    rnd = random.Random(7)
    for _ in range(300):
        n = rnd.randint(1, 12)
        v = rnd.randint(1, 3)
        b = rnd.randint(0, 4)
        s = fut(direction, grids=n, lots=v, keep=b, upper=str(46000 + 100 * n), lower="46000")
        lv = levels_of(s)
        q = rnd.randint(0, core.q_max(s) + 3)
        p = D(rnd.randint(45800, 46000 + 100 * n + 200))
        pl = core.plan(s, lv, q, p)
        buys = [w.price for w in pl.orders if w.side == "Buy"]
        sells = [w.price for w in pl.orders if w.side == "Sell"]
        if buys and sells:
            assert max(buys) < min(sells)
        qe = min(q, core.q_max(s))
        close = sum(w.qty for w in pl.orders if w.oc == "close")
        opn = sum(w.qty for w in pl.orders if w.oc == "open")
        assert close == max(0, qe - b)                 # 只出到剩保留量
        assert opn == max(0, core.q_max(s) - q)        # 最多補到最大部位


# ── 對帳 ──────────────────────────────────────────────────────────────────

def plan_long():
    s = fut("long")
    return s, core.plan(s, levels_of(s), 7, D("48000")).orders


def test_reconcile_k_buffer_places_nearest():
    _s, want = plan_long()
    acts = core.reconcile(want, [], 2, price=D("48000"))
    placed = sorted((a.want.side, a.want.price) for a in acts if a.kind == "place")
    assert placed == [("Buy", D("47200")), ("Buy", D("47600")), ("Sell", D("48400")), ("Sell", D("48800"))]


def test_reconcile_k_buffer_keeps_two_extra():
    _s, want = plan_long()
    have = [live("a", "Sell", 48400, "Cover"), live("b", "Sell", 48800, "Cover"),
            live("c", "Sell", 49200, "Cover"), live("d", "Sell", 49600, "Cover"), live("e", "Sell", 50000, "Cover")]
    acts = core.reconcile([w for w in want if w.side == "Sell"], have, 2, price=D("48000"))
    assert [(a.kind, a.cid) for a in acts] == [("cancel", "e")]      # rank 2、3 留著，rank 4 刪


def test_reconcile_short_mirror():
    s = fut("short")
    want = core.plan(s, levels_of(s), 7, D("48000")).orders
    acts = core.reconcile(want, [], 1, price=D("48000"))
    placed = sorted((a.want.side, a.want.price, a.want.cond) for a in acts if a.kind == "place")
    assert placed == [("Buy", D("47600"), "Cover"), ("Sell", D("48400"), "New")]


def test_reconcile_imm_not_limited():
    s = fut("long")
    want = core.plan(s, levels_of(s), 7, D("49300")).orders
    acts = core.reconcile(want, [], 1, price=D("49300"))
    sells = sorted(a.want.price for a in acts if a.kind == "place" and a.want.side == "Sell")
    assert sells == [D("48400"), D("48800"), D("49200"), D("49600")]   # 3 筆 imm ＋ 最近 1 格


def test_reconcile_busy_key_skipped():
    _s, want = plan_long()
    w = [x for x in want if x.price == D("48400")]
    for st in ("sending", "cancelling", "unknown"):
        acts = core.reconcile(w, [live("a", "Sell", 48400, "Cover", qty=1, state=st)], 5)
        assert acts == []
    acts = core.reconcile(w, [live("a", "Sell", 48400, "Cover", cancel_requested=True)], 5)
    assert acts == []
    assert core.reconcile(w, [], 5, busy_keys=[w[0].key]) == []
    assert core.reconcile(w, [], 5, frozen_keys=[w[0].key]) == []


def test_reconcile_cancel_newest_first_whole_order():
    _s, want = plan_long()
    w = [x for x in want if x.price == D("48400")]                # 想要 1
    have = [live("a1", "Sell", 48400, "Cover", qty=1, created="2026-12-02T09:00:01"),
            live("a2", "Sell", 48400, "Cover", qty=2, created="2026-12-02T09:00:05")]
    acts = core.reconcile(w, have, 5)
    assert [(a.kind, a.cid, a.qty) for a in acts] == [("cancel", "a2", 2)]   # 整筆刪，不改量


def test_reconcile_split_chunks():
    w = core.Want(side="Buy", price=D("100"), qty=250, level=0, oc="open", cond="New", imm=True)
    acts = core.reconcile([w], [], 5, kind="future")
    assert [a.qty for a in acts] == [100, 100, 50]
    ws = core.Want(side="Buy", price=D("100"), qty=1200, level=0, oc="open", cond="Cash", imm=True)
    assert [a.qty for a in core.reconcile([ws], [], 5, kind="stock")] == [499, 499, 202]


def test_reconcile_partial_have_tops_up():
    w = core.Want(side="Buy", price=D("100"), qty=3, level=0, oc="open", cond="New")
    acts = core.reconcile([w], [live("a", "Buy", 100, "New", qty=3, filled=1)], 5)
    assert [(a.kind, a.qty) for a in acts] == [("place", 1)]


def test_reconcile_no_add_while_same_side_cancelling():
    s = fut("long")
    want = core.plan(s, levels_of(s), 7, D("48000")).orders
    have = [live("x", "Sell", 47000, "Cover")]                   # 不在計畫裡的賣單 → 刪
    acts = core.reconcile(want, have, 1, price=D("48000"))
    assert [(a.kind, a.cid) for a in acts if a.kind == "cancel"] == [("cancel", "x")]
    assert not [a for a in acts if a.kind == "place" and a.want.side == "Sell"]
    assert [a.want.price for a in acts if a.kind == "place"] == [D("47600")]   # 另一邊照補


def test_reconcile_blocked_key_no_add_but_cancel_ok():
    _s, want = plan_long()
    w = [x for x in want if x.price == D("48400")]
    assert core.reconcile(w, [], 5, blocked=[w[0].key]) == []
    acts = core.reconcile([], [live("a", "Sell", 48400, "Cover")], 5, blocked=[w[0].key])
    assert [a.kind for a in acts] == ["cancel"]


def test_reconcile_order_cancel_hot_imm_near():
    imm = core.Want(side="Sell", price=D("100"), qty=1, level=1, oc="close", cond="Cover", imm=True)
    hot = core.Want(side="Buy", price=D("95"), qty=1, level=0, oc="open", cond="New", rank=0)
    near = core.Want(side="Buy", price=D("99"), qty=1, level=3, oc="open", cond="New", rank=0)
    far = core.Want(side="Buy", price=D("97"), qty=1, level=2, oc="open", cond="New", rank=1)
    acts = core.reconcile([far, near, imm, hot], [live("z", "Buy", 90, "New")], 5, hot_levels=[0],
                          price=D("101"))
    assert acts[0].kind == "cancel" and acts[0].cid == "z"
    # 買單（Buy New）有單在刪 → 這一輪不加買單；賣出那筆 imm 照補
    assert [(a.want.side, a.want.price) for a in acts[1:]] == [("Sell", D("100"))]
    acts = core.reconcile([far, near, imm, hot], [], 5, hot_levels=[0], price=D("101"))
    assert [a.want.price for a in acts] == [D("95"), D("100"), D("99"), D("97")]   # 剛成交的相鄰格 → imm → 近 → 遠


# ── 補部位（§6） ──────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_initial_now(direction):
    s = fut(direction)
    lv = levels_of(s)
    ini = core.initial_order(s, lv, TXF_RULE, 0, D("48000"))
    assert (ini.need, ini.price, ini.imm, ini.establish) == (7, None, True, False)
    assert ini.side == ("Buy" if direction == "long" else "Sell")
    assert core.initial_order(s, lv, TXF_RULE, 9, D("48000")).establish
    assert core.initial_order(s, lv, TXF_RULE, 0, None).wait


def test_initial_price_long_not_reached_then_reached():
    s = fut("long", fill_when="price", fill_price="47950.6")
    lv = levels_of(s)
    ini = core.initial_order(s, lv, TXF_RULE, 0, D("48500"))
    assert ini.price == D("47950") and not ini.reached and not ini.imm and not ini.establish
    assert ini.need == core.target(s, core.cell(lv, D("47950"), "long"))   # Q(cell(px))
    ini2 = core.initial_order(s, lv, TXF_RULE, 0, D("47100"))
    assert ini2.reached and ini2.price == D("47950") and ini2.imm          # 限價還是 px，不在 X 外側成交
    assert ini2.need == core.target(s, core.cell(lv, D("47100"), "long"))


def test_initial_price_short_mirror():
    s = fut("short", fill_when="price", fill_price="48049.2")
    lv = levels_of(s)
    ini = core.initial_order(s, lv, TXF_RULE, 0, D("47500"))
    assert ini.price == D("48050") and not ini.reached and ini.side == "Sell"
    ini2 = core.initial_order(s, lv, TXF_RULE, 0, D("49000"))
    assert ini2.reached and ini2.imm and ini2.price == D("48050")
    assert ini2.need == core.target(s, core.cell(lv, D("49000"), "short"))


def test_initial_price_limits():
    s = fut("long", fill_when="price", fill_price="47000")
    lv = levels_of(s)
    assert core.initial_order(s, lv, TXF_RULE, 0, D("46000"), up=D("46500")).price == D("46500")  # 高於漲停用漲停
    w = core.initial_order(s, lv, TXF_RULE, 0, D("48000"), down=D("47100"))
    assert w.wait and "今天不會掛" in w.note                                                  # 低於跌停今天不掛
    s2 = fut("short", fill_when="price", fill_price="49000")
    assert core.initial_order(s2, lv, TXF_RULE, 0, D("50000"), down=D("49500")).price == D("49500")
    assert core.initial_order(s2, lv, TXF_RULE, 0, D("48000"), up=D("48900")).wait


def test_initial_price_stock_round_down():
    s = spec.new_spec("stock", "2330", upper="52", lower="48", grids=4, fill_when="price", fill_price="49.97")
    lv = core.build_levels(s, STOCK_RULE)
    assert core.initial_order(s, lv, STOCK_RULE, 0, D("51")).price == D("49.95")


def test_account_take():
    assert core.account_take(5, 10, 2, 7) == 5
    assert core.account_take(None, 10, 2, 7) == 7
    assert core.account_take(9, 4, 1, 7) == 3
    assert core.account_take(3, 2, 5, 7) == 0


def test_big_start():
    s = fut("long")
    lv = levels_of(s)
    assert core.big_start(s, lv, D("45000"), 12)       # 範圍外
    assert core.big_start(s, lv, D("47000"), 6)        # need ≥ Qmax 的一半
    assert not core.big_start(s, lv, D("48000"), 5)
    assert not core.big_start(s, lv, D("51000"), 0)


# ── 試算 ──────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_preview_futures(direction):
    s = fut(direction)
    pv = core.preview(s, levels_of(s), "48000", 0)
    assert pv["step"] == D("400") and pv["step_money"] == D("80000") and pv["per_grid_money"] == D("80000")
    assert (pv["cell"], pv["target"], pv["q_max"], pv["need"]) == (5, 7, 12, 7)
    word = "買進" if direction == "long" else "賣出"
    assert pv["first_text"] == f"開始後會先{word} 7 口"
    assert pv["notional_max"] == 12 * (D("46000") if direction == "long" else D("50000")) * 200
    assert pv["money_max"] is None and len(pv["levels"]) == 11


def test_preview_need_negative_when_holding_more():
    s = fut("long")
    pv = core.preview(s, levels_of(s), "48000", 9)
    assert pv["need"] == -2 and pv["first_text"] == "開始後會先賣出 2 口"


def test_preview_stock_money():
    s = spec.new_spec("stock", "2330", upper="110", lower="100", grids=5, lots=1, keep=0)
    lv = core.build_levels(s, STOCK_RULE)       # 100 102 104 106 108 110
    pv = core.preview(s, lv, "105", 0)
    assert pv["cell"] == 3 and pv["need"] == 2
    # 先在 105 買 2 張＋往下 100、102、104 各 1 張
    assert pv["money_max"] == (2 * D("105") + D("100") + D("102") + D("104")) * 1000
    assert pv["unit"] == "張"
