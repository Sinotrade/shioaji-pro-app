"""引擎：網格的每一輪（DESIGN §16 的 2、3、5、7、8），做多、做空各一份。紙上撮合＋假時鐘。
2 隨機漫步＋回報遺失、重複、部分成交；3 送單中／刪單中跳過、逾時不重送、先寫檔再送、存檔失敗不送；
5 補部位（鎖數量、拆單續送、IOC 刪單回報先到不多補、到價才補不在外側成交、到價前不送格子單）；7 追價；8 退單。"""
from __future__ import annotations

import json
import random

import pytest

from engine_rig import D, IDENT, Rig, fut_spec
from glite import core
from glite import engine as orders_mod
from glite import spec as specmod
from glite.store import StoreError
from glite.ticks import TickRule

DIRS = ["long", "short"]


def boot(tmp_path, direction="long", price=23000, rules=None, **kw):
    rig = Rig(tmp_path, rules=rules)
    rig.login()
    gid = rig.save(fut_spec(direction, **kw))
    rig.feed("TXFL6", price)
    return rig, gid


def run_grid(tmp_path, direction="long", price=23000, rules=None, **kw):
    rig, gid = boot(tmp_path, direction, price, rules, **kw)
    rig.start(gid)
    rig.step(4)
    return rig, gid


def grid_live(rig, gid):
    return [o for o in rig.eng._grid_orders(gid, live_only=True) if o.role == "grid"]


def check_book(rig, gid, direction):
    live = grid_live(rig, gid)
    buys = [o.price for o in live if o.side == "Buy"]
    sells = [o.price for o in live if o.side == "Sell"]
    if buys and sells:
        assert max(buys) < min(sells), (buys, sells)          # 買單永遠在賣單下（做空鏡像：賣單在買單上）
    spec = rig.eng._grids[gid]
    q = rig.q(gid)
    assert 0 <= q <= core.q_max(spec) + 0
    cs = specmod.close_side(direction)
    close_live = sum(o.remaining for o in rig.eng._grid_orders(gid, live_only=True) if o.side == cs)
    assert close_live <= max(0, q - spec.keep), (close_live, q)   # 只出自己的、保留量不出
    net = rig.net("TXFL6")
    assert (net >= 0) if direction == "long" else (net <= 0)    # 帳上不會翻成反方向


def target_now(rig, gid, p):
    spec = rig.eng._grids[gid]
    levels = core.build_levels(spec, TickRule(fixed=D("1"), name="TXF"))
    return core.target(spec, core.cell(levels, D(str(p)), spec.direction))


# ── §16.2 隨機漫步 ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_random_walk_with_lost_duplicated_partial_reports(tmp_path, direction, seeds):
    for seed in seeds:
        rng = random.Random(seed * 7 + (1 if direction == "short" else 0))
        rig, gid = run_grid(tmp_path / f"s{seed}", direction, rules={"liquidity": 1}, keep=1, per_side=3)
        p = 23000
        for _ in range(90):
            p = max(21700, min(24300, p + rng.choice([-300, -200, -100, 0, 100, 200, 300])))
            r = rng.random()
            if r < 0.08:
                rig.broker.rules["drop_deals"] = 1
            elif r < 0.16:
                rig.broker.rules["dup_deals"] = 1
            rig.feed("TXFL6", p)
            rig.step(2)
            check_book(rig, gid, direction)
        for _ in range(4):
            rig.feed("TXFL6", p)
            rig.step(2)
        rig.step(36)                                       # 定時同步把遺失的成交補回來
        for _ in range(3):
            rig.feed("TXFL6", p)
            rig.step(2)
        check_book(rig, gid, direction)
        d = 1 if direction == "long" else -1
        assert rig.q(gid) == d * rig.net("TXFL6")          # 網格部位＝帳上（帳上原本沒有部位）
        assert rig.q(gid) == target_now(rig, gid, p)       # 部位一直在格上


# ── §16.3 送單中／刪單中、逾時、先寫檔再送 ──────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_timeout_is_never_resent(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    rig.broker.timeout_next(1, accept=False)               # 其實沒有送到
    p = 22790 if direction == "long" else 23210
    rig.feed("TXFL6", p)
    rig.step(2)
    unk = [o for o in rig.placed() if o.state == "unknown"]
    assert len(unk) == 1
    key = (unk[0].side, unk[0].price)
    rig.step(200)                                          # 100 秒內：兩次同步都查不到也還不到 90 秒以上的第二次 → 不重送
    same = [o for o in rig.placed("grid") if (o.side, o.price) == key]
    assert len(same) == 1 or same[0].state == "failed"
    rig.step(80)
    first = same[0]
    assert first.state == "failed" and "查不到" in first.msg
    again = [o for o in rig.placed("grid") if (o.side, o.price) == key and o.cid != first.cid]
    assert again and again[-1].state in ("working", "done")   # 確定沒送出之後才再掛


@pytest.mark.parametrize("direction", DIRS)
def test_timeout_that_reached_the_broker_is_matched_not_duplicated(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction)
    rig.broker.timeout_next(1, accept=True, events=False)  # 其實送到了，回報也沒有
    p = 22790 if direction == "long" else 23210
    rig.feed("TXFL6", p)
    rig.step(2)
    unk = [o for o in rig.placed() if o.state == "unknown"]
    assert len(unk) == 1
    key = (unk[0].side, unk[0].price)
    rig.step(10)                                           # refresh:true 同步對回
    assert unk[0].state in ("working", "done") and unk[0].broker_id
    same = [o for o in rig.placed("grid") if (o.side, o.price) == key and o.state in ("working", "unknown")]
    assert len(same) <= 1
    assert len([o for o in rig.working("TXFL6") if (o.side, o.price) == key]) <= 1


def test_journal_is_written_before_send(tmp_path):
    rig, gid = boot(tmp_path)
    real = rig.broker.place
    seen = []

    def place(o):
        jp = rig.data / "state" / "sim" / IDENT / f"journal_{o.session}.json"
        j = json.loads(jp.read_text("utf-8"))
        rec = next(x for x in j["orders"] if x["cid"] == o.cid)
        seen.append(rec["state"])
        led = json.loads((rig.data / "state" / "sim" / IDENT / "ledger.json").read_text("utf-8"))
        assert led["grids"][gid]["active"] is True
        return real(o)
    rig.broker.place = place
    rig.start(gid)
    rig.step(4)
    assert seen and all(s == "sending" for s in seen)


def test_journal_save_failure_blocks_sending(tmp_path, monkeypatch):
    rig, gid = boot(tmp_path)
    rig.start(gid)

    def boom(*a, **k):
        raise StoreError("磁碟滿了")
    monkeypatch.setattr(orders_mod, "save_journal", boom)
    n = rig.broker.stats["place_calls"]
    rig.step(4)
    assert rig.broker.stats["place_calls"] == n
    assert any("存不進去" in a["text"] for a in rig.snap()["alerts"])
    monkeypatch.undo()
    rig.step(4)
    assert rig.broker.stats["place_calls"] > n


def test_ledger_save_failure_blocks_sending(tmp_path, monkeypatch):
    rig, gid = boot(tmp_path)
    rig.start(gid)

    def boom():
        raise StoreError("磁碟滿了")
    monkeypatch.setattr(rig.eng, "_save_ledger_now", boom)
    n = rig.broker.stats["place_calls"]
    rig.step(3)
    assert rig.broker.stats["place_calls"] == n
    assert all(o.state == "failed" and o.msg.startswith(orders_mod.NOT_SENT_PREFIX) for o in rig.placed())


@pytest.mark.parametrize("direction", DIRS)
def test_cancelling_key_is_skipped(tmp_path, direction):
    rig, gid = run_grid(tmp_path, direction, per_side=5)
    assert len(grid_live(rig, gid)) == 10
    rig.broker.timeout_next_cancel(10, accept=False)       # 刪單結果不明：那幾筆一直是刪單中
    assert rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], per_side=1))["ok"]
    rig.step(1)
    canc = [o for o in rig.placed("grid") if o.state == "cancelling"]
    assert len(canc) == 4                                  # 每邊第 3、4 格（K＋2 以外）要刪
    busy = {o.cid for o in canc}
    mark = len(rig.broker.calls)
    rig.feed("TXFL6", 22790 if direction == "long" else 23210)   # 成交一格：反方向那一邊要多掛一筆
    rig.step(2)
    later = list(rig.broker.calls)[mark:]
    assert not [c for c in later if c[0] == "cancel" and c[2]["cid"] in busy]   # 刪單中的 key 不再刪
    cs = specmod.close_side(direction)
    assert not [c for c in later if c[0] == "place" and c[2]["side"] == cs and c[2]["role"] == "grid"]  # 同一邊有單在刪：不新增
    assert all(o.state == "cancelling" for o in canc)


# ── §16.5 補部位 ─────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_initial_quantity_is_locked_while_price_crosses_a_line(tmp_path, direction):
    px = {"px_buy": "bid5"} if direction == "long" else {"px_sell": "ask5"}
    rig, gid = boot(tmp_path, direction, chase="wait", **px)
    rig.start(gid)
    rig.step(2)
    inits = rig.placed("initial")
    assert len(inits) == 1 and inits[0].qty == 5 and inits[0].state == "working"
    other = 23001 if direction == "long" else 22999          # 格線兩側來回：Q 在 5、4 之間跳
    for i in range(10):
        rig.feed("TXFL6", other if i % 2 == 0 else 23000)
        rig.step(2)
    inits = rig.placed("initial")
    assert len(inits) == 1 and inits[0].qty == 5             # 只送一筆、不改量
    assert not rig.placed("grid")                            # 補完之前不送格子單


def test_initial_split_keeps_sending_the_rest(tmp_path):
    rig, gid = boot(tmp_path, lots=50)
    rig.eng.RATE_1S = 1
    rig.start(gid)
    for i in range(8):
        rig.feed("TXFL6", 23000 + (1 if i % 2 else 0))
        rig.step(2)
    inits = rig.placed("initial")
    assert [o.qty for o in inits] == [100, 100, 50]          # 250＝鎖定量，拆三筆、價格動了也照送完
    assert sum(o.filled for o in inits) == 250
    assert rig.st(gid).established is True


@pytest.mark.parametrize("direction", DIRS)
def test_ioc_cancel_report_first_does_not_overfill(tmp_path, direction):
    rules = {"defer_events": True, "market_fill": {"TXFL6": [2]}}
    rig, gid = boot(tmp_path, direction, rules=rules, px_buy="mkp", px_sell="mkp")
    rig.start(gid)
    rig.step(1)
    first = rig.placed("initial")
    assert len(first) == 1 and first[0].price_type == "MKP" and first[0].qty == 5
    rig.broker.flush(reverse=True)                           # 刪單回報先到、成交回報後到
    rig.step(1)
    assert first[0].cancelled == 3
    rig.step(1)
    rig.broker.flush()
    rig.step(14)
    rig.broker.flush()
    rig.step(4)
    rig.broker.flush()
    rig.step(2)
    inits = rig.placed("initial")
    assert sum(o.filled for o in inits) == 5                 # 鎖定 5，不多補
    assert [o.qty for o in inits][:2] == [5, 3]
    assert abs(rig.net("TXFL6")) >= 5 and rig.st(gid).established


@pytest.mark.parametrize("direction", DIRS)
def test_fill_at_price_never_trades_beyond_x(tmp_path, direction):
    x = "22500" if direction == "long" else "23500"
    rig, gid = boot(tmp_path, direction, fill_when="price", fill_price=x)
    rig.start(gid)
    rig.step(3)
    inits = rig.placed("initial")
    assert len(inits) == 1 and inits[0].price == D(x) and inits[0].qty == 7 and inits[0].price_type == "LMT"
    assert not rig.placed("grid")                            # 到價前不送格子單
    for p in (22900, 23100, 22800) if direction == "long" else (23100, 22900, 23200):
        rig.feed("TXFL6", p)
        rig.step(2)
    assert not rig.placed("grid") and rig.q(gid) == 0
    gap = 22300 if direction == "long" else 23700            # 跳空到 X 外側：照 X 成交（不在外側成交）
    rig.feed("TXFL6", gap)
    rig.step(3)
    fills = [f for j in rig.eng._journals.values() for f in j.fills if f["role"] == "initial"]
    assert fills and all(D(f["price"]) == D(x) for f in fills)
    assert rig.st(gid).established
    assert all(o.price <= D(x) if direction == "long" else o.price >= D(x) for o in rig.placed("initial"))


# ── §16.7 追價 ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_chase_cancels_reposts_and_stops_after_k(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, chase_secs=5, chase_max=2)
    bids, asks = ([22980], [22990]) if direction == "long" else ([23010], [23020])   # 掛出去碰不到成交價
    rig.book_at("TXFL6", bids, asks)
    rig.start(gid)
    rig.step(1)
    assert len(rig.placed("initial")) == 1
    for _ in range(40):
        rig.book_at("TXFL6", bids, asks)
        rig.step(1)
    inits = rig.placed("initial")
    assert len(inits) == 3                                   # 第一次＋追 2 次
    assert [o.chase for o in inits] == [0, 1, 2]
    assert inits[0].state == "done" and inits[1].state == "done" and inits[2].state == "working"   # 最後一筆照舊掛著
    assert any("追價 2 次還沒成交完" in a["text"] for a in rig.snap()["alerts"])
    for o in inits[:2]:
        assert o.cancel_requested


def test_chase_waits_for_cancel_report_before_reposting(tmp_path):
    rig, gid = boot(tmp_path, chase_secs=5, chase_max=3, rules={"defer_events": True})
    rig.book_at("TXFL6", [22980], [22990])
    rig.start(gid)
    rig.step(2)
    rig.broker.flush()
    rig.step(12)
    first = rig.placed("initial")
    assert len(first) == 1 and first[0].state == "cancelling"
    rig.step(10)
    assert len(rig.placed("initial")) == 1                   # 刪單回報還沒到：不重掛
    rig.broker.flush()
    rig.book_at("TXFL6", [22980], [22990])
    rig.step(2)
    assert len(rig.placed("initial")) == 2


def test_wait_mode_alerts_after_minutes(tmp_path):
    rig, gid = boot(tmp_path, chase="wait", wait_alert_min=1)
    rig.book_at("TXFL6", [22980], [22990])
    rig.start(gid)
    rig.step(2)
    rig.step(122)
    assert len(rig.placed("initial")) == 1
    assert any("掛著 1 分鐘還沒全部成交" in a["text"] for a in rig.snap()["alerts"])


# ── §16.8 退單 ───────────────────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_temporary_reject_is_retried_with_backoff(tmp_path, direction):
    rig, gid = boot(tmp_path, direction, per_side=2)
    p = "22800" if direction == "long" else "23200"
    side = "Buy" if direction == "long" else "Sell"
    rig.broker.reject_per_key("MMA前筆委託扣款未完成，請稍後再委託!", n=2, role="grid", price=p, side=side)
    rig.start(gid)
    rig.step(4)
    tries = [o for o in rig.placed("grid") if o.price == D(p)]
    assert len(tries) == 1 and tries[0].state == "failed"
    rig.step(5)                                              # 3 秒後重送
    tries = [o for o in rig.placed("grid") if o.price == D(p)]
    assert len(tries) == 2
    rig.step(13)                                             # 再 6 秒
    tries = [o for o in rig.placed("grid") if o.price == D(p)]
    assert len(tries) == 3 and tries[-1].state == "working" and tries[-1].attempt == 2
    assert key_not_blocked(rig, gid, p)


def key_not_blocked(rig, gid, p):
    return not any(k.split("|")[1] == p for k in rig.st(gid).blocked)


def test_sixth_temporary_reject_blocks_the_key(tmp_path):
    rig, gid = boot(tmp_path, per_side=2)
    rig.broker.reject_per_key("系統忙碌，請稍後再試", n=99, role="grid", price="22800", side="Buy")
    rig.start(gid)
    rig.step(240)                                            # 3＋6＋12＋24＋48 秒
    tries = [o for o in rig.placed("grid") if o.price == D("22800")]
    assert len(tries) == 6
    assert not key_not_blocked(rig, gid, "22800")
    rig.step(40)
    assert len([o for o in rig.placed("grid") if o.price == D("22800")]) == 6
    assert any("22800" in a["text"] and "不再掛" in a["text"] for a in rig.snap()["alerts"])


@pytest.mark.parametrize("direction", DIRS)
def test_funds_reject_blocks_level_and_cuts_one(tmp_path, direction):
    p = "22800" if direction == "long" else "23200"
    rig, gid = boot(tmp_path, direction)
    rig.broker.reject_match("保證金不足", n=1, role="grid", price=p)
    rig.start(gid)
    rig.step(6)
    st = rig.st(gid)
    assert st.cut == 1 and not key_not_blocked(rig, gid, p)
    assert len([o for o in rig.placed("grid") if o.price == D(p)]) == 1
    assert any("保證金" in a["text"] and "少一格" in a["text"] for a in rig.snap()["alerts"])


@pytest.mark.parametrize("direction", DIRS)
def test_price_reject_switches_order_type_for_initial(tmp_path, direction):
    rig, gid = boot(tmp_path, direction)
    rig.broker.reject_match("價格超過漲跌幅範圍", n=1, role="initial")
    rig.start(gid)
    rig.step(4)
    inits = rig.placed("initial")
    assert inits[0].state == "failed" and inits[0].price_type == "LMT"
    assert inits[1].price_type == "MKP"                      # 限價被退換範圍市價，不封鎖
    assert rig.st(gid).established
