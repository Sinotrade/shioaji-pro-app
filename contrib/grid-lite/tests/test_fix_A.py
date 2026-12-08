"""引擎甲（A）：開始、帳上部位、確認框、存檔保護、停止按鈕、狀態文字。

- 建立過的網格停止再開始：不重算帳上、不再等 X，照現價補（orders-05、states-10）
- 帳上原有的可以算幾口：扣掉本模組其他網格的帳本部位（含保留量、停止中的也算）（orders-01）
- 到 X 時讀帳上部位失敗：60 秒後才再讀；額度用完提醒一次、這個時段不再讀（orders-03、host-04）
- 開始時要先平倉（need＜0）一律確認，寫口數、立即成交幾口、約略金額（orders-04）
- 確認權杖綁環境／帳戶、網格設定與口數（host-05）
- 網格還有部位時不能換商品、月份、方向；開始時再檢查一次（ui-06）
- 在跑的網格存檔後會馬上停損：先確認（ui-07）
- 範圍外提醒的口數扣掉帳本部位；在跑的網格不寫「開始後會先…」（ui-08）
- 委託紀錄讀不到：停止解不掉、不能開始；重設帳本後新委託照常寫進紀錄（states-02）
- 停損出場中、出清中按停止要確認（ui-05）
- 停損出完後改了設定：狀態「已停止，可以按開始」、停損提醒收掉（ui-04）
- 跌到 X 才補、還沒到 X：「補部位中（差 N）」用 X 那一格算
"""
from __future__ import annotations

import datetime as dt

import pytest

from engine_rig import IDENT, IDENT2, Rig, fut_spec, pos, stock_spec
from glite import spec as specmod
from glite.broker_base import BrokerError
from glite.broker_http import AcctBudgetError
from glite.engine import JOURNAL_BAD_TEXT
from glite.models import KIND_STOCK
from glite.store import load_journal

DIRS = ["long", "short"]
T930 = dt.datetime(2026, 12, 2, 9, 0, 30)


def _sdir(rig):
    return rig.data / "state" / "sim" / IDENT


def _live(rig, gid, role=None):
    return [o for o in rig.eng._grid_orders(gid, live_only=True) if role is None or o.role == role]


def _filled_to_max(rig, gid, direction):
    """做多一路跌破下界／做空一路漲過上界：網格補到最多部位。回最後的價格。"""
    path = (22600, 22200, 21900) if direction == "long" else (23400, 23800, 24100)
    for px in path:
        rig.feed("TXFL6", px)
        rig.step(4)
    return path[-1]


# ── 1. 建立過的網格停止再開始（orders-05、states-10） ─────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_account_price_grid_restart_keeps_count_and_does_not_wait_x(tmp_path, direction):
    long = direction == "long"
    x, away = ("22800", 23000) if long else ("23200", 23000)
    rig = Rig(tmp_path, positions=[pos("TXFL6", 10, "Buy" if long else "Sell")])   # 5 口不是網格的
    rig.login()
    gid = rig.save(fut_spec(direction, source="account", source_qty=5, fill_when="price", fill_price=x))
    rig.feed("TXFL6", away)
    rig.start(gid)
    rig.step(3)
    rig.feed("TXFL6", x)                                   # 到 X：算進 5 口、再補 1 口
    rig.step(6)
    st = rig.st(gid)
    assert st.established and st.counted == 5 and rig.q(gid) == 6 and st.extra.get("counted_done") is True
    rig.call("stop_grid", id=gid)
    rig.step(3)
    rig.feed("TXFL6", away)
    r = rig.call("start_grid", id=gid)
    lines = r["need_confirm"]["lines"]
    assert not any("帳上同方向" in s or "那一刻才算進網格" in s for s in lines), lines   # 不再算帳上
    assert lines[0].startswith(f"開始後會先{'賣出' if long else '買回'} 1 口"), lines   # need＝Q(cell(p))−q＝5−6
    assert rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    st = rig.st(gid)
    assert st.extra.get("counted_done") is True and st.extra.get("built") is True
    rig.step(3)
    assert st.established, "建立過的網格重新開始還在等 X"
    assert _live(rig, gid, "grid"), "重新開始後沒有掛格子單"
    rig.feed("TXFL6", x)
    rig.step(6)
    assert st.counted == 5
    assert rig.q(gid) == abs(rig.net("TXFL6")) - 5, "網格記的部位把不屬於網格的 5 口算進來了"


def test_stock_account_price_grid_restart_does_not_sell_users_inventory(tmp_path):
    rig = Rig(tmp_path, now=T930, positions=[pos("2317", 10, "Buy", kind=KIND_STOCK)])
    rig.login()
    gid = rig.save(stock_spec(source="account", source_qty=3, fill_when="price", fill_price="179"))
    rig.feed("2317", 180)
    rig.start(gid)
    rig.step(4)
    rig.feed("2317", 179)
    rig.step(6)
    assert rig.q(gid) == 5 and rig.net("2317", KIND_STOCK) == 12
    rig.call("stop_grid", id=gid)
    rig.step(4)
    rig.start(gid)
    rig.feed("2317", 179)
    rig.step(6)
    assert rig.q(gid) == 5 and rig.st(gid).counted == 3
    assert rig.net("2317", KIND_STOCK) == 12, "停止再開始後賣到使用者自己的庫存"


@pytest.mark.parametrize("direction", DIRS)
def test_built_price_grid_restart_fills_at_current_price(tmp_path, direction):
    long = direction == "long"
    x = "22600" if long else "23400"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, fill_when="price", fill_price=x))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    assert not rig.st(gid).established                     # 第一次：還沒到 X 先等
    rig.feed("TXFL6", x)
    rig.step(6)
    st = rig.st(gid)
    assert st.established and st.extra.get("built") is True and rig.q(gid) == 7
    rig.call("stop_grid", id=gid)
    rig.step(3)
    rig.feed("TXFL6", 23000)                               # 現價那一格 5 口：開始後先平 2 口（1 口立即成交）
    r = rig.call("start_grid", id=gid)
    lines = r["need_confirm"]["lines"]
    word = "賣出" if long else "買回"
    assert lines[0] == f"開始後會先{word} 2 口（其中 1 口會立即成交；價格參照：格價限價）", lines
    assert rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    rig.step(4)
    assert rig.st(gid).established, "建立過的網格重新開始還在等 X"
    assert rig.q(gid) in (5, 6)                             # 立即成交的 1 口出掉了（現價那一格的單可能也成交）


@pytest.mark.parametrize("direction", DIRS)
def test_reset_clears_built_marks_and_next_start_waits_for_x_again(tmp_path, direction):
    long = direction == "long"
    x = "22600" if long else "23400"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, fill_when="price", fill_price=x))
    rig.feed("TXFL6", x)
    rig.start(gid)
    rig.step(6)
    assert rig.st(gid).extra.get("built") is True
    rig.call("stop_grid", id=gid)
    rig.step(3)
    r = rig.call("reset_grid", id=gid)
    assert rig.call("reset_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    st = rig.st(gid)
    assert "built" not in st.extra and "counted_done" not in st.extra
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    assert not rig.st(gid).established                     # 重設以後照設定：還沒到 X 先等
    init = _live(rig, gid, "initial")
    assert init and str(init[0].price) == x


# ── 2. 帳上原有的可以算幾口（orders-01） ──────────────────────────────────────

@pytest.mark.parametrize("a_running", [True, False])
@pytest.mark.parametrize("direction", DIRS)
def test_account_start_subtracts_other_grids_ledger(tmp_path, direction, a_running):
    long = direction == "long"
    rig = Rig(tmp_path)
    rig.login()
    ga = rig.save(fut_spec(direction, keep=2))
    gb = rig.save(fut_spec(direction, upper="23600", lower="22600", grids=5, source="account"))
    rig.feed("TXFL6", 23000)
    rig.start(ga)
    rig.step(4)
    assert rig.q(ga) == 7 and abs(rig.net("TXFL6")) == 7   # 帳上 7 口全是 A 自己買的（含保留 2）
    if not a_running:
        rig.call("stop_grid", id=ga)                       # 停止中的網格的部位也不能被別的網格算走
        rig.step(3)
    r = rig.call("start_grid", id=gb)
    lines = r["need_confirm"]["lines"]
    word = "多單" if long else "空單"
    assert f"帳上同方向的{word}有 7 口，本模組其他網格占 7 口，算進網格 0 口；多的不碰" in lines, lines
    assert rig.call("start_grid", id=gb, confirm=r["need_confirm"]["token"])["ok"]
    assert rig.st(gb).counted == 0


@pytest.mark.parametrize("direction", DIRS)
def test_account_take_at_x_uses_the_same_room(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, positions=[pos("TXFL6", 3, "Buy" if long else "Sell")])   # 使用者自己的 3 口
    rig.login()
    ga = rig.save(fut_spec(direction, keep=2))
    gb = rig.save(fut_spec(direction, upper="23600", lower="22600", grids=5, lots=2, source="account",
                           source_qty=5, fill_when="price", fill_price="23100" if long else "22900"))
    rig.feed("TXFL6", 23000)
    rig.start(ga)
    rig.step(4)
    assert rig.q(ga) == 7 and abs(rig.net("TXFL6")) == 10
    rig.start(gb)                                          # 已經到 X：這一刻算帳上原有的
    rig.step(4)
    assert rig.st(gb).counted == 3, "到 X 那一刻把別的網格的部位算成帳上原有的"


# ── 3. 到 X 時讀帳上部位失敗（orders-03、host-04） ────────────────────────────

def _account_x_rig(tmp_path, direction):
    long = direction == "long"
    x = "22900" if long else "23100"
    rig = Rig(tmp_path, positions=[pos("TXFL6", 3, "Buy" if long else "Sell")])
    rig.login()
    gid = rig.save(fut_spec(direction, source="account", fill_when="price", fill_price=x))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    return rig, gid, x


@pytest.mark.parametrize("direction", DIRS)
def test_account_read_failure_at_x_retries_after_60s_not_every_round(tmp_path, direction):
    rig, gid, x = _account_x_rig(tmp_path, direction)
    real = rig.broker.positions
    calls = []

    def failing(kind, manual=False):
        calls.append(kind)
        raise BrokerError("查期貨庫存失敗：伺服器忙碌")

    rig.broker.positions = failing
    rig.feed("TXFL6", x)
    rig.step(60)                                           # 30 秒
    assert len(calls) == 1, f"讀失敗後 30 秒讀了 {len(calls)} 次"
    assert rig.st(gid).extra.get("pos_retry_at")
    rig.step(62)                                           # 過了 60 秒：再讀一次
    assert len(calls) == 2
    rig.broker.positions = real
    rig.step(122)
    st = rig.st(gid)
    assert st.extra.get("counted_done") is True and st.counted == 3
    assert "pos_retry_at" not in st.extra and "pos_fail_at" not in st.extra


@pytest.mark.parametrize("direction", DIRS)
def test_account_read_budget_error_alerts_once_and_waits_for_a_manual_read(tmp_path, direction):
    rig, gid, x = _account_x_rig(tmp_path, direction)
    real = rig.broker.positions
    calls = []

    def over(kind, manual=False):
        calls.append(kind)
        raise AcctBudgetError("本模組今天的帳務查詢到上限")

    rig.broker.positions = over
    rig.feed("TXFL6", x)
    rig.step(130)                                          # 65 秒：這個時段不再自動讀
    assert len(calls) == 1
    alerts = [a for a in rig.snap()["alerts"] if a.get("grid") == gid and "帳務查詢到上限" in a["text"]]
    assert len(alerts) == 1
    assert rig.st(gid).extra.get("pos_budget_sid") == rig.st(gid).sod_sid
    rig.broker.positions = real
    assert rig.call("read_positions", kind="future")["ok"] is True   # 使用者按「重新讀帳上部位」
    rig.step(3)
    st = rig.st(gid)
    assert st.extra.get("counted_done") is True and st.counted == 3
    assert len(calls) == 1
    assert not [a for a in rig.snap()["alerts"] if a.get("grid") == gid and "帳務查詢到上限" in a["text"]]


# ── 4. 開始時要先平倉一律確認（orders-04） ────────────────────────────────────

@pytest.mark.parametrize("source", ["own", "account"])
@pytest.mark.parametrize("direction", DIRS)
def test_restart_that_closes_first_asks_with_qty_and_money(tmp_path, direction, source):
    long = direction == "long"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, source=source))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(6)
    assert rig.q(gid) == 5
    rig.call("stop_grid", id=gid)
    rig.step(4)
    narrow = {"upper": "23000", "lower": "22000"} if long else {"upper": "24000", "lower": "23000"}
    sp = dict(fut_spec(direction, source=source, **narrow), id=gid)
    assert rig.call("save_grid", spec=sp)["ok"]
    word = "賣出" if long else "買回"
    pv = rig.call("preview", spec=sp)
    assert pv["need"] == -5 and pv["first_text"] == f"開始後會先{word} 5 口"     # 試算跟確認框同一個說法
    mark = len(rig.broker.calls)
    r = rig.call("start_grid", id=gid)
    lines = r["need_confirm"]["lines"]
    assert lines[0] == f"開始後會先{word} 5 口（其中 4 口會立即成交；價格參照：格價限價）", lines
    assert lines[1] == "約 23,000,000 元（未扣手續費與稅）"
    assert not any("不用先買賣" in s for s in lines)
    assert not [c for c in list(rig.broker.calls)[mark:] if c[0] == "place"]
    assert rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    rig.step(4)
    assert rig.q(gid) <= 1                                  # 立即成交的 4 口出掉了（現價那一格的單可能也成交）


# ── 5. 確認權杖（host-05） ────────────────────────────────────────────────────

def test_confirm_token_is_bound_to_env_and_account(tmp_path):
    rig = Rig(tmp_path)
    rig.login("sim", IDENT)
    gid = rig.save(fut_spec(source="account"))
    rig.feed("TXFL6", 23300)
    tok = rig.call("start_grid", id=gid)["need_confirm"]["token"]
    rig.web("prod", IDENT2)
    rig.eng.step()
    assert rig.call("confirm_prod")["ok"] is True
    rig.step(2)
    gid2 = rig.save(fut_spec(lots=3))
    assert gid2 == gid
    rig.feed("TXFL6", 23300)
    r = rig.call("start_grid", id=gid2, confirm=tok)
    assert "need_confirm" in r and any("正式環境" in s for s in r["need_confirm"]["lines"])
    assert rig.st(gid2).active is False and rig.st(gid2).prod_ok is False


def test_confirm_token_is_void_after_save(tmp_path):
    rig = Rig(tmp_path)
    rig.login("prod", IDENT)
    rig.call("confirm_prod")
    rig.step()
    gid = rig.save(fut_spec(per_side=2))
    rig.feed("TXFL6", 23300)
    tok = rig.call("start_grid", id=gid)["need_confirm"]["token"]
    assert rig.call("save_grid", spec=fut_spec(id=gid, per_side=2, lots=5))["ok"]
    r = rig.call("start_grid", id=gid, confirm=tok)
    assert "need_confirm" in r and r["need_confirm"]["lines"][0].startswith("開始後會先買進 15 口")
    assert rig.placed("initial") == []


@pytest.mark.parametrize("direction", DIRS)
def test_confirm_token_is_void_when_need_changes(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path)
    rig.login("prod", IDENT)
    rig.call("confirm_prod")
    rig.step()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23300)
    r = rig.call("start_grid", id=gid)
    word = "賣出" if not long else "買進"
    first = 6 if not long else 3
    assert r["need_confirm"]["lines"][0].startswith(f"開始後會先{word} {first} 口")
    rig.feed("TXFL6", 22700 if long else 23700)            # 確認框開著時價格跨了幾格：要補的量變了
    r2 = rig.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert "need_confirm" in r2, r2
    assert r2["need_confirm"]["lines"][0].startswith(f"開始後會先{word} {6 if long else 8} 口")
    assert rig.call("start_grid", id=gid, confirm=r2["need_confirm"]["token"])["ok"]


@pytest.mark.parametrize("direction", DIRS)
def test_exit_token_is_void_after_save(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    tok = rig.call("exit_grid", id=gid)["need_confirm"]["token"]
    assert rig.call("save_grid", spec=fut_spec(direction, id=gid, per_side=3))["ok"]
    r = rig.call("exit_grid", id=gid, confirm=tok)
    assert "need_confirm" in r and rig.st(gid).exit is None


# ── 6. 還有部位時不能換商品、月份、方向（ui-06） ─────────────────────────────

@pytest.mark.parametrize("field", ["code", "month", "direction"])
@pytest.mark.parametrize("direction", DIRS)
def test_cannot_change_product_month_or_direction_while_holding(tmp_path, direction, field):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    rig.call("stop_grid", id=gid)
    rig.step(4)
    sp = dict(rig.grid(gid)["spec"])
    sp[field] = {"code": "TMF", "month": "R2", "direction": "short" if direction == "long" else "long"}[field]
    sv = rig.call("save_grid", spec=sp)
    assert sv["ok"] is False
    assert "網格還有 5 口部位：先出清或重設帳本，才能換商品、月份或方向" in sv["errors"], sv
    assert rig.grid(gid)["spec"][field] == fut_spec(direction)[field]


def test_change_product_allowed_after_reset(tmp_path):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec("long", per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.call("stop_grid", id=gid)
    rig.step(4)
    r = rig.call("reset_grid", id=gid)
    assert rig.call("reset_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    sp = dict(rig.grid(gid)["spec"], code="TMF", px_buy="mkp", px_sell="mkp")
    assert rig.call("save_grid", spec=sp)["ok"] is True


@pytest.mark.parametrize("direction", DIRS)
def test_cannot_change_product_while_orders_are_live(tmp_path, direction):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    x = "22600" if direction == "long" else "23400"
    gid = rig.save(fut_spec(direction, fill_when="price", fill_price=x))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    assert rig.q(gid) == 0 and _live(rig, gid)
    rig.call("stop_grid", id=gid)                          # 刪單下一輪才送：這時候單還在
    sv = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], code="TMF", px_buy="mkp", px_sell="mkp"))
    assert sv["ok"] is False
    assert "網格還有掛著或在路上的單：等它們結束（或先停止網格）再換商品、月份或方向" in sv["errors"]


@pytest.mark.parametrize("direction", DIRS)
def test_start_refuses_when_ledger_holds_another_product(tmp_path, direction):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.call("stop_grid", id=gid)
    rig.step(4)
    # 舊版存進去的「換了商品」設定（現在存檔會擋）：開始時還要再擋一次
    rig.eng._grids[gid] = specmod.from_dict(dict(rig.grid(gid)["spec"], code="TMF", px_buy="mkp", px_sell="mkp"))
    rig.feed("TMFL6", 23000)
    n0 = len(rig.placed())
    r = rig.call("start_grid", id=gid)
    assert r["ok"] is False and "TXFL6" in r["error"] and "重設帳本" in r["error"], r
    rig.step(3)
    assert len(rig.placed()) == n0 and rig.st(gid).active is False


def test_stock_code_change_blocked_while_holding(tmp_path):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(stock_spec(per_side=2))
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    rig.call("stop_grid", id=gid)
    rig.step(4)
    sv = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], code="2330", upper="650", lower="550"))
    assert sv["ok"] is False and "網格還有 5 張部位：先出清或重設帳本，才能換商品、月份或方向" in sv["errors"]


# ── 7. 在跑的網格存檔後會馬上停損（ui-07） ───────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_running_grid_save_with_stop_already_hit_asks_first(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    _filled_to_max(rig, gid, direction)
    q0 = rig.q(gid)
    assert q0 == 10 and rig.grid(gid)["status"] == "running"
    sp = dict(rig.grid(gid)["spec"], stop_on=True, stop_price="21950" if long else "24050")
    pv = rig.call("preview", spec=sp)
    assert "現價已經在停損價外側：存檔後會馬上停損出場" in pv["warnings"], pv["warnings"]
    assert not any("現在不能開始" in w or "開始後會先" in w for w in pv["warnings"]), pv["warnings"]
    assert pv["first_text"] == "網格在跑：存檔後照新設定掛單"
    sv = rig.call("save_grid", spec=sp)
    lines = sv["need_confirm"]["lines"]
    assert lines[0] == f"存檔後會馬上停損出場 {q0} 口（送法：一定成交的送法）", lines
    assert rig.grid(gid)["spec"]["stop_on"] is False         # 還沒存
    placed = len(rig.placed())
    rig.step(3)
    assert not [o for o in rig.placed()[placed:] if o.role == "stop"]
    assert rig.call("save_grid", spec=sp, confirm=sv["need_confirm"]["token"])["ok"] is True
    rig.step(3)
    stops = [o for o in rig.placed()[placed:] if o.role == "stop"]
    assert stops and sum(o.qty for o in stops) == q0


@pytest.mark.parametrize("direction", DIRS)
def test_running_grid_save_with_stop_not_hit_saves_directly(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    sv = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], stop_on=True, stop_price="21900" if long else "24100"))
    assert sv["ok"] is True and "need_confirm" not in sv


# ── 8. 範圍外提醒的口數（ui-08） ─────────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_out_of_range_warning_uses_need_not_target(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    p = _filled_to_max(rig, gid, direction)
    assert rig.q(gid) == 10
    rig.call("stop_grid", id=gid)
    rig.step(4)
    sp = dict(rig.grid(gid)["spec"])
    pv = rig.call("preview", spec=sp)
    assert pv["need"] == 0 and pv["first_text"] == "開始後不用先買賣"
    assert f"現價 {p} 在網格範圍外" in pv["warnings"], pv["warnings"]
    assert not any("開始後會先" in w for w in pv["warnings"])
    assert rig.call("calibrate", id=gid, q=4)["ok"]
    pv = rig.call("preview", spec=sp)
    word = "買進" if long else "賣出"
    assert f"現價 {p} 在網格範圍外，開始後會先{word} 6 口" in pv["warnings"], pv["warnings"]
    sv = rig.call("save_grid", spec=dict(sp, per_side=3))
    assert f"現價 {p} 在網格範圍外，開始後會先{word} 6 口" in sv["warnings"], sv


@pytest.mark.parametrize("direction", DIRS)
def test_out_of_range_warning_for_running_grid(tmp_path, direction):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, per_side=2))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    p = _filled_to_max(rig, gid, direction)
    sv = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], per_side=3))
    assert sv["ok"] is True
    assert f"現價 {p} 在網格範圍外；網格在跑：存檔後照新設定掛單" in sv["warnings"], sv["warnings"]
    assert not any("開始後會先" in w for w in sv["warnings"])


# ── 9. 委託紀錄讀不到（states-02） ───────────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_journal_pause_survives_stop_and_reset_writes_new_journal(tmp_path, direction):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 5
    sid = rig.st(gid).sod_sid
    rig.eng.stop()
    jp = _sdir(rig) / f"journal_{sid}.json"
    jp.write_bytes(b"[[[")
    rig.eng = rig._new_engine()
    rig.login()
    rig.step(2)
    assert rig.st(gid).paused["kind"] == "journal"
    g = rig.grid(gid)
    assert g["actions"] == ["stop_grid"]
    pa = [a for a in rig.snap()["alerts"] if a.get("grid") == gid]
    assert pa and all([b["id"] for b in a["actions"]] == ["ok"] for a in pa)   # 沒有「繼續」
    assert rig.call("resume_grid", id=gid)["ok"] is False
    assert rig.call("stop_grid", id=gid)["ok"] is True
    rig.step(2)
    assert rig.st(gid).paused["kind"] == "journal", "停止把委託紀錄讀不到的暫停解掉了"
    g = rig.grid(gid)
    assert g["status"] == "stuck" and g["actions"] == ["reset_grid"] and JOURNAL_BAD_TEXT in g["status_text"]
    n0 = rig.broker.stats["place_calls"]
    r = rig.call("start_grid", id=gid)
    assert r == {"ok": False, "error": JOURNAL_BAD_TEXT}
    rig.step(4)
    assert rig.broker.stats["place_calls"] == n0
    rr = rig.call("reset_grid", id=gid)
    assert rr["need_confirm"]["lines"][0] == "讀不到的委託紀錄裡可能還有掛在券商的單，請先到下單畫面核對、刪掉"
    assert rig.call("reset_grid", id=gid, confirm=rr["need_confirm"]["token"])["ok"] is True
    assert rig.st(gid).paused is None
    saved = list(_sdir(rig).glob(f"journal_{sid}.json.unread-*"))
    assert len(saved) == 1 and saved[0].read_bytes() == b"[[[" and not jp.exists()
    rig.start(gid)
    rig.feed("TXFL6", 23000)                               # 新的五檔（重開後時間過了）
    rig.step(4)
    assert rig.broker.stats["place_calls"] > n0
    raw = load_journal(rig.data, "sim", sid, acct=IDENT)                 # 新委託寫進新的紀錄
    assert raw is not None and raw["orders"] and all(o.get("grid_id") == gid for o in raw["orders"])
    rig.restart()
    rig.login()
    rig.step(2)
    assert rig.st(gid).paused is None


# ── 10. 停損出場中、出清中按停止（ui-05） ────────────────────────────────────

def test_stock_stop_button_during_stop_exit_asks_first(tmp_path):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(stock_spec(per_side=2, stop_on=True, stop_price="168", stop_how="price", px_sell="ask5",
                              chase="wait"))
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(4)
    rig.feed("2317", "167")
    for _ in range(4):
        rig.step(6)
    g = rig.grid(gid)
    assert g["status"] == "stopped_loss" and "出場中" in g["status_text"]
    q = rig.q(gid)
    res = rig.call("stop_grid", id=gid)
    assert res["need_confirm"]["lines"][0] == f"停損出場還沒做完：剩 {q} 張不會出，要自己處理"
    rig.step(2)
    assert "出場中" in rig.grid(gid)["status_text"]
    assert rig.call("stop_grid", id=gid, confirm=res["need_confirm"]["token"])["ok"] is True
    rig.step(2)
    assert rig.grid(gid)["status"] == "stuck"


@pytest.mark.parametrize("direction", DIRS)
def test_future_stop_button_during_stop_exit_asks_first(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, now=T930)
    rig.login()
    px = {"px_sell": "ask5"} if long else {"px_buy": "bid5"}            # 出場的單掛著不會成交
    gid = rig.save(fut_spec(direction, stop_on=True, stop_price="21900" if long else "24100", stop_how="price",
                            chase="wait", **px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFL6", 21850 if long else 24150)
    for _ in range(4):
        rig.step(6)
    assert rig.st(gid).stop["state"] in ("cancel", "exit")
    q = rig.q(gid)
    res = rig.call("stop_grid", id=gid)
    assert res["need_confirm"]["lines"][0] == f"停損出場還沒做完：剩 {q} 口不會出，要自己處理"
    assert rig.st(gid).stop["state"] in ("cancel", "exit")


@pytest.mark.parametrize("direction", DIRS)
def test_stop_button_during_exit_asks_first(tmp_path, direction):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    px = {"px_sell": "ask5"} if direction == "long" else {"px_buy": "bid5"}   # 出清的單掛著不會成交
    gid = rig.save(fut_spec(direction, keep=1, chase="wait", **px))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    assert rig.q(gid) == 6
    r = rig.call("exit_grid", id=gid)
    assert rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])["ok"]
    rig.step(6)
    assert rig.st(gid).exit is not None
    res = rig.call("stop_grid", id=gid)
    assert res["need_confirm"]["lines"][0] == "出清還沒做完：剩 5 口不會出，要自己處理"
    assert rig.st(gid).exit is not None
    assert rig.call("stop_grid", id=gid, confirm=res["need_confirm"]["token"])["ok"] is True
    assert rig.st(gid).exit is None and rig.st(gid).active is False


# ── 11. 停損出完後改了設定（ui-04） ──────────────────────────────────────────

@pytest.mark.parametrize("change", ["off", "price", "none"])
def test_stock_status_after_stop_done_follows_current_spec(tmp_path, change):
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(stock_spec(per_side=2, stop_on=True, stop_price="168"))
    rig.feed("2317", "180")
    rig.start(gid)
    rig.step(4)
    rig.feed("2317", "167")
    rig.step(6)
    rig.step(6)
    assert rig.grid(gid)["status"] == "stopped_loss"
    sp = dict(rig.grid(gid)["spec"])
    if change == "off":
        sp.update(stop_on=False, stop_price=None)
    elif change == "price":
        sp.update(stop_price="160")
    assert rig.call("save_grid", spec=sp)["ok"] is True
    rig.step(2)
    g = rig.grid(gid)
    mine = [a["text"] for a in rig.snap()["alerts"] if a.get("grid") == gid]
    if change == "none":
        assert g["status"] == "stopped_loss"
        return
    assert g["status"] == "stopped" and g["status_text"] == "已停止，可以按開始"
    assert "start_grid" in g["actions"]
    assert not [t for t in mine if "停損" in t], mine


@pytest.mark.parametrize("direction", DIRS)
def test_future_status_after_stop_done_and_stop_switched_off(tmp_path, direction):
    long = direction == "long"
    rig = Rig(tmp_path, now=T930)
    rig.login()
    gid = rig.save(fut_spec(direction, stop_on=True, stop_price="21900" if long else "24100"))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    rig.feed("TXFL6", 21850 if long else 24150)
    for _ in range(4):
        rig.step(6)
    assert rig.st(gid).stop["state"] == "done"
    sp = dict(rig.grid(gid)["spec"], stop_on=False, stop_price=None)
    assert rig.call("save_grid", spec=sp)["ok"] is True
    g = rig.grid(gid)
    assert g["status"] == "stopped" and g["status_text"] == "已停止，可以按開始"
    assert not [a for a in rig.snap()["alerts"] if a.get("grid") == gid and str(a["text"]).find("停損") >= 0]


# ── 12. 跌到 X 才補、還沒到 X 的「差 N」 ─────────────────────────────────────

@pytest.mark.parametrize("direction", DIRS)
def test_need_text_before_x_uses_the_x_cell(tmp_path, direction):
    long = direction == "long"
    x = "22600" if long else "23400"
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, fill_when="price", fill_price=x))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    g = rig.grid(gid)
    init = _live(rig, gid, "initial")
    assert init and init[0].qty == 7
    assert g["status_text"] == "執行中：補部位中（差 7 口）", g["status_text"]
