"""修正組 D（畫面、規格、工具）的正式測試：ui-01、ui-02、ui-T1、ui-03、ui-T2、ui-05（畫面）、ui-06（畫面）、host-08、
每天委託上限的說明、鎖住說明與月份標籤等附帶的修正。畫面的部分用 node 載入 ui/app.js 算出畫面（沒有 node 就跳過）。
做多、做空都會發生的兩種都測。啟動器的重開退避在我們自己的網頁版（不在這個資料夾）。"""
from __future__ import annotations

import copy
import itertools
import json
import shutil
import subprocess
import sys
import datetime as dt
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
MOD = HERE.parent
for p in (str(MOD), str(HERE), str(MOD / "tools")):
    if p not in sys.path:
        sys.path.insert(0, p)

from engine_rig import Rig, fut_spec  # noqa: E402
from fake_engine import fake_snapshot  # noqa: E402
from glite import spec as specmod  # noqa: E402

NODE = shutil.which("node")
needs_node = pytest.mark.skipif(NODE is None, reason="沒有 node")
T930 = dt.datetime(2026, 12, 2, 9, 0, 30)
GUIDE = (MOD / "USER_GUIDE.md").read_text("utf-8")
DESIGN = (MOD / "DESIGN.md").read_text("utf-8")

# node：載入 ui/app.js，把每個運算式（可以用 app、D(覆寫)、ctx(d, meta)、V＝傳進來的資料）的結果用 JSON 傳回來
RUNNER = """
const fs = require('fs');
const mod = { exports: {} };
new Function('module', fs.readFileSync(process.argv[2], 'utf8'))(mod);
const app = mod.exports;
const D = (o) => Object.assign({}, app.DEFAULTS, o);
const ctx = (d, m) => app.ctxOf(d, m || {});
const data = JSON.parse(fs.readFileSync(process.argv[3], 'utf8'));
const out = {};
for (const [k, expr] of Object.entries(data.exprs)) {
    out[k] = new Function('app', 'D', 'ctx', 'V', 'return (' + expr + ');')(app, D, ctx, data.vars);
}
process.stdout.write(JSON.stringify(out));
"""


def js(tmp_path: Path, exprs: dict, **vars_) -> dict:
    run = tmp_path / "runner.cjs"
    run.write_bytes(RUNNER.encode("utf-8"))
    inp = tmp_path / "in.json"
    inp.write_bytes(json.dumps({"exprs": exprs, "vars": vars_}, ensure_ascii=False).encode("utf-8"))
    r = subprocess.run([NODE, str(run), str(MOD / "ui" / "app.js"), str(inp)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=60)
    assert r.returncode == 0, r.stderr[-3000:]
    return json.loads(r.stdout)


FUT = {"kind": "future", "code": "TXF", "month": "R1", "px_buy": "mkp", "px_sell": "mkp"}
STOCK = {"kind": "stock", "code": "2330"}


# ── ui-01：試算照主機的 first_text 寫（跌到 X 才補） ─────────────────────────────

@needs_node
@pytest.mark.parametrize("direction,x,word", [("long", "22500", "跌到"), ("short", "23500", "漲到")])
def test_ui01_preview_uses_first_text_wait_for_x(tmp_path, direction, x, word):
    rig = Rig(tmp_path / "eng", now=T930)
    rig.login()
    spec = fut_spec(direction, fill_when="price", fill_price=x)
    now_spec = fut_spec(direction)
    pv = rig.call("preview", spec=spec)
    # 現價 23000 在範圍外、最多部位那一邊（做多在下界下面、做空在上界上面）
    pv_now = rig.call("preview", spec=dict(now_spec, upper="25000", lower="23100") if direction == "long"
                      else dict(now_spec, upper="22900", lower="21000"))
    rig.eng.stop()
    assert pv["first_text"].startswith(f"{word} {x} 才")
    out = js(tmp_path, {"h": "app.previewHtml(V.pv, D(V.spec), ctx(D(V.spec)))",
                        "now": "app.previewHtml(V.pv_now, D(V.now_spec), ctx(D(V.now_spec)))"},
             pv=pv, spec=spec, pv_now=pv_now, now_spec=now_spec)
    assert f'<span class="k">一開始</span><span class="v">{pv["first_text"]}</span>' in out["h"]
    assert f"{word} {x}" in out["h"] and "開始後會先" not in out["h"]
    # 現價在範圍外、啟動就補：主機寫「開始後會先買進／賣出 N 口」，畫面照寫
    assert pv_now["first_text"].startswith("開始後會先" + ("買進" if direction == "long" else "賣出"))
    assert pv_now["first_text"] in out["now"]


@needs_node
@pytest.mark.parametrize("direction,word", [("long", "買"), ("short", "賣")])
def test_ui01_preview_without_first_text_falls_back_to_need(tmp_path, direction, word):
    pv = {"ok": True, "errors": [], "warnings": [], "need": 3, "target": 3, "q_max": 10}
    d = dict(FUT, direction=direction)
    out = js(tmp_path, {"h": "app.previewHtml(V.pv, D(V.d), ctx(D(V.d)))",
                        "blank": "app.previewHtml(Object.assign({}, V.pv, { first_text: '  ' }), D(V.d), ctx(D(V.d)))"}, pv=pv, d=d)
    for h in (out["h"], out["blank"]):
        assert "開始後會先" in h and f"{word} 3 口" in h and "一開始" not in h


# ── ui-02：指定日期用過被清空，只警告、不擋 ───────────────────────────────────

@pytest.mark.parametrize("direction", ["long", "short"])
def test_ui02_used_roll_date_is_a_warning_not_an_error(direction):
    sp = specmod.from_dict(dict(fut_spec(direction), expiry="roll", roll_from="date", roll_date=""))
    errs, warns = specmod.validate(sp)
    assert errs == [] and warns.count(specmod.ROLL_DATE_EMPTY) == 1
    assert specmod.ROLL_DATE_EMPTY.startswith("指定日期已經用過") and "要轉請填新日期" in specmod.ROLL_DATE_EMPTY
    bad = specmod.from_dict(dict(fut_spec(direction), expiry="roll", roll_from="date", roll_date="2026/12/14"))
    assert "轉倉日期要寫成 YYYY-MM-DD" in specmod.validate(bad)[0]                      # 打錯的照樣擋
    days = specmod.from_dict(dict(fut_spec(direction), expiry="roll", roll_from="days", roll_date=""))
    assert specmod.ROLL_DATE_EMPTY not in specmod.validate(days)[1]                    # 選結算日前幾天：不提醒


@pytest.mark.parametrize("direction,stop", [("long", "21900"), ("short", "24100")])
def test_ui02_live_edit_and_restart_after_date_roll(tmp_path, direction, stop):
    from test_engine_expiry import at
    from test_engine_expiry_roll import boot, drive, roll_state
    rig, gid = boot(tmp_path, direction, roll_from="date", roll_date="2026-12-14", roll_lots=5)
    try:
        rig.clock.set(at(10, 0, 1, day=14))
        assert drive(rig, gid, lambda r: roll_state(r, gid) == "rolled")
        rig.step(2)
        g = rig.grid(gid)
        assert g["held_code"] == "TXFA7" and g["spec"]["roll_date"] == ""
        r = rig.call("save_grid", spec=dict(g["spec"], stop_on=True, stop_price=stop))   # 在跑時打開停損
        assert r.get("ok") is True, r
        assert specmod.ROLL_DATE_EMPTY in (r.get("warnings") or [specmod.ROLL_DATE_EMPTY])
        assert rig.call("stop_grid", id=gid)["ok"] is True
        rig.step(4)
        rig.feed("TXFA7", 23050)
        st = rig.call("start_grid", id=gid)
        if "need_confirm" in st:
            st = rig.call("start_grid", id=gid, confirm=st["need_confirm"]["token"])
        assert st.get("ok") is True, st
    finally:
        rig.eng.stop()


# ── ui-T1：同一個帳戶的提醒 ─────────────────────────────────────────────────

WANT_NO_OTHER = "套利程式不要跟網格用同一個帳戶；別的自動下單程式也不要做同一檔（部位會對不起來）。程式之間不會互相協調。"


@needs_node
def test_uiT1_same_account_text_everywhere(tmp_path):
    s = fake_snapshot("trading")
    out = js(tmp_path, {"c": "app.NO_OTHER_PROGRAM", "home": "app.homeHtml(V.s)",
                        "form": "app.formHtml(D(V.f), ctx(D(V.f)), {})", "set": "app.settingsHtml({}, V.s, [])"},
             s=s, f=FUT)
    assert out["c"] == WANT_NO_OTHER
    for k in ("home", "form", "set"):
        assert WANT_NO_OTHER in out[k], k
    assert "套利程式不要跟網格用同一個帳戶；別的自動下單程式也不要做同一檔" in GUIDE
    assert "分開帳戶或商品" not in GUIDE and "或商品" not in out["home"]
    assert "套利程式不要跟網格用同一個帳戶" in DESIGN


# ── ui-03：表單欄位出現的規則跟 spec.visible_fields 一樣 ─────────────────────────

def _spec_fields(d: dict) -> list:
    v = specmod.visible_fields(specmod.from_dict(d))
    return sorted(set(v["main"] + v["roll"] + v["advanced"]) - {"name", "code"})


@needs_node
def test_ui03_form_fields_match_spec_visible_fields(tmp_path):
    cases = []
    for direction, expiry, chase, roll_chase, stop_on, deadline in itertools.product(
            ("long", "short"), ("settle", "roll", "remind"), ("chase", "wait"), ("chase", "wait"), (False, True),
            ("settle", "force")):
        cases.append(dict(FUT, direction=direction, expiry=expiry, chase=chase, roll_chase=roll_chase, stop_on=stop_on,
                          roll_deadline=deadline, upper="24000", lower="22000"))
    for chase, stop_on, source, fill in itertools.product(("chase", "wait"), (False, True), ("own", "account"), ("now", "price")):
        cases.append(dict(STOCK, direction="long", chase=chase, stop_on=stop_on, source=source, fill_when=fill,
                          upper="1100", lower="1000"))
    out = js(tmp_path, {"k": "V.cases.map((d) => app.fieldsOf(D(d), ctx(D(d))).map((f) => f.k).sort())"}, cases=cases)
    for d, ui in zip(cases, out["k"]):
        assert ui == _spec_fields(d), d
    # 指名的兩種：轉倉不追（一般追價）要能改提醒分鐘數；只提醒沒有換月後格價
    one = js(tmp_path, {"w": "app.fieldsOf(D(V.a), ctx(D(V.a))).map((f) => f.k)", "r": "app.fieldsOf(D(V.b), ctx(D(V.b))).map((f) => f.k)",
                        "hint": "app.formHtml(D(V.a), ctx(D(V.a)), { adv: true })"},
             a=dict(FUT, expiry="roll", chase="chase", roll_chase="wait"), b=dict(FUT, expiry="remind"))
    assert "wait_alert_min" in one["w"] and "shift_on_roll" not in one["r"]
    assert "轉倉選不追時用這個" in one["hint"]


# ── ui-T2：跌到（漲到）多少才補的說明 ─────────────────────────────────────────

WANT_FILL = "開始就先在這個價掛限價單，價格到了才成交；部位來源選帳上原有的，要等價格到了才算帳上、才掛單"


@needs_node
@pytest.mark.parametrize("direction,label", [("long", "跌到多少才補"), ("short", "漲到多少才補")])
def test_uiT2_fill_price_hint(tmp_path, direction, label):
    d = dict(FUT, direction=direction, fill_when="price")
    out = js(tmp_path, {"h": "app.formHtml(D(V.d), ctx(D(V.d)), { adv: true })"}, d=d)
    assert WANT_FILL in out["h"] and label in out["h"] and "到了這個價才開始補" not in out["h"]
    assert WANT_FILL in GUIDE and "到了才在那個價掛限價補" not in GUIDE


# ── ui-05（畫面）：停損出場中、出清中，「停止」不當主要按鈕，收在「更多」用危險樣式 ─────────────

def _exiting_grids() -> dict:
    s = fake_snapshot("trading")
    txf = next(g for g in s["grids"] if g["id"] == "0001")         # 期貨做空、停損關著
    stk = next(g for g in s["grids"] if g["id"] == "0002")         # 股票做多、停損開著
    stop_exit = dict(copy.deepcopy(stk), status="stopped_loss", status_text="停損出場中（停損價 950）", actions=["stop_grid"],
                     stop=dict(stk["stop"], state="exit", text="停損觸發了，出場中"))
    exit_run = dict(copy.deepcopy(txf), status="running", status_text="出清中", actions=["stop_grid"])
    exit_stopped = dict(copy.deepcopy(txf), status="stopped", status_text="出清中", actions=["stop_grid"])
    exit_long = dict(copy.deepcopy(stk), status="running", status_text="出清中", actions=["stop_grid"])
    return {"stop_exit": stop_exit, "exit_run": exit_run, "exit_stopped": exit_stopped, "exit_long": exit_long,
            "run": txf, "pause": stk, "snap": s}


@needs_node
def test_ui05_stop_is_not_the_main_button_while_exiting(tmp_path):
    g = _exiting_grids()
    keys = ["stop_exit", "exit_run", "exit_stopped", "exit_long"]
    exprs = {}
    for k in keys:
        exprs[k + "_main"] = f"app.mainAction(V.{k})"
        exprs[k + "_kind"] = f"app.exitingOf(V.{k})"
        exprs[k + "_card"] = f"app.cardHtml(V.{k})"
        exprs[k + "_closed"] = f"app.detailActs(V.{k}, {{ more: false }})"
        exprs[k + "_open"] = f"app.detailActs(V.{k}, {{ more: true }})"
        exprs[k + "_detail"] = f"app.detailHtml(V.{k}, V.snap, {{ tab: 'levels', more: true }})"
    exprs.update({"run_main": "app.mainAction(V.run)", "pause_main": "app.mainAction(V.pause)", "run_kind": "app.exitingOf(V.run)",
                  "pause_open": "app.detailActs(V.pause, { more: true })"})
    out = js(tmp_path, exprs, **g)
    for k in keys:
        assert out[k + "_main"] is None, k                                               # 卡片、頂列沒有主要按鈕
        assert 'data-act="stop_grid"' not in out[k + "_card"], k
        assert 'data-act="stop_grid"' not in out[k + "_closed"], k                       # 按鈕列沒有「停止」
        assert '<button type="button" class="mi danger" data-act="stop_grid"' in out[k + "_open"], k   # 收在「更多」、危險樣式
        assert "在「更多」裡" in out[k + "_detail"], k
    assert out["stop_exit_kind"] == "stop" and "停止停損出場" in out["stop_exit_open"]
    for k in ("exit_run", "exit_stopped", "exit_long"):
        assert out[k + "_kind"] == "exit" and "停止出清" in out[k + "_open"]
    for k in ("exit_run", "exit_stopped"):                                               # 停損關著：出清中也找不到「停損」
        assert "停損" not in out[k + "_open"] and "停損" not in out[k + "_detail"] and "停損" not in out[k + "_card"]
    # 平常：執行中＝停止、暫停＝繼續；暫停時按鈕列另外有「停止」（不是危險樣式）
    assert out["run_main"]["act"] == "stop_grid" and out["pause_main"]["act"] == "resume_grid" and out["run_kind"] == ""
    assert 'class="btn" data-act="stop_grid" data-id="0002">停止' in out["pause_open"]
    assert 'class="mi danger" data-act="stop_grid"' not in out["pause_open"]


# ── ui-06（畫面）：網格還有部位，不能換商品、月份、方向 ────────────────────────────

@needs_node
@pytest.mark.parametrize("which", ["0001", "0002"])                 # 期貨做空、股票做多
def test_ui06_position_locks_product_month_direction(tmp_path, which):
    s = fake_snapshot("trading")
    g = dict(next(x for x in s["grids"] if x["id"] == which), status="stopped",
             actions=["start_grid", "save_grid", "calibrate", "reset_grid", "delete_grid"])
    flat = dict(g, q=0)
    form = ("(function (g) { const d = D(g.spec); const c = ctx(d, { locked: app.lockedKeys(g), pos: app.hasPos(g), label: g.label });"
            " return app.formHtml(d, c, { adv: true }); })")
    out = js(tmp_path, {"locked": "app.lockedKeys(V.g)", "flat": "app.lockedKeys(V.flat)",
                        "h": form + "(V.g)", "hf": form + "(V.flat)", "note": "app.POS_NOTE"}, g=g, flat=flat)
    assert out["locked"] == ["code", "month", "direction"] and out["flat"] == []
    assert out["note"] == "還有部位：先出清或重設帳本，才能換商品、月份或方向"
    h, hf = out["h"], out["hf"]
    assert out["note"] in h and 'data-act="reprod"' not in h                         # 「換商品」按鈕藏起來
    assert 'data-k="direction" data-v="long" disabled' in h
    if which == "0001":
        assert 'data-k="month" disabled' in h
    assert 'data-k="upper" value=' in h and 'data-k="upper" value="24400" inputmode="decimal" disabled' not in h   # 其他欄位照常能改
    assert "要先按「停止」才能改" not in h                                               # 停著：不寫「網格在跑」
    assert out["note"] not in hf and 'data-act="reprod">換商品</button>' in hf and " disabled" not in hf
    if which == "0001":
        assert "停損" not in h                                                           # 停損關著的網格：鎖住說明也沒有停損字


# ── host-08：檢查工具不碰有網格的資料夾、刪單不送、帳務次數含引擎 ─────────────────────

def _grids_folder(tmp_path: Path) -> Path:
    data = tmp_path / "copied"
    f = data / "state" / "sim" / "acct1" / "grids.json"
    f.parent.mkdir(parents=True)
    f.write_bytes(b'{"grids": []}')
    return data


def test_host08_data_folder_with_grids_is_refused_before_anything(tmp_path):
    import sim_check
    from fake_sidecar import FakeSidecar
    data = _grids_folder(tmp_path)
    assert sim_check.grids_in(data) == [data / "state" / "sim" / "acct1" / "grids.json"]
    assert sim_check.grids_in(tmp_path / "empty") == []
    fs = FakeSidecar().start()
    try:
        lines: list[str] = []
        code = sim_check.main(["--sidecar", fs.base, "--port", "0", "--data", str(data)], out=lines.append)
        assert code == 2 and fs.calls == []                                             # 連網頁版都沒有
        assert any("有網格的設定" in x and "grids.json" in x for x in lines)
        ck = sim_check.Checker(sim_check.parse_args(["--sidecar", fs.base, "--port", "0", "--data", str(data)]),
                               sim_check.Report(lambda s: None))
        try:
            assert ck.start_host() is False and ck.engine is None
            assert ck.rep.items[-1].result == sim_check.FAIL and "有網格的設定" in ck.rep.items[-1].summary
        finally:
            ck.close()
        assert fs.calls == []
    finally:
        fs.stop()


def test_host08_no_cancel_without_orders_flag_and_engine_budget_is_reported(tmp_path):
    import sim_check
    from fake_sidecar import FakeSidecar
    from glite.engine import Engine
    from glite.models import KIND_FUTURE, LiveOrder
    fs = FakeSidecar().start()
    ck = sim_check.Checker(sim_check.parse_args(["--sidecar", fs.base, "--port", "0"]), sim_check.Report(lambda s: None))
    ck.engine = Engine(tmp_path / "d", fs.base, log=lambda m, lv="info": None)
    try:
        b = ck._factory()("sim", {})
        o = LiveOrder(cid="x", grid_id="0001", side="Buy", qty=1, cond="New", kind=KIND_FUTURE, code="TXFL6", broker_id="b1")
        r = b.cancel(o)
        assert r.ok is False and r.not_sent is True and "--orders" in r.msg
        assert fs.bodies("/api/v1/order/cancel_order") == [] and not [c for c in fs.calls if "trades" in c[1]]
        ck.engine_budget0 = ck.engine._budget.mine_today()
        assert ck.acct_used() == 0
        ck.engine._budget.count("/api/v1/portfolio/position_unit")                    # 引擎自己用掉一次
        ck.budget.count("/api/v1/portfolio/position_unit")                            # 檢查用的連線一次
        assert ck.acct_used() == 2
        ck.allow_orders = True
        assert ck._factory()("sim", {}).cancel.__name__ != "no_cancel"                  # 帶 --orders：刪單照原本的送
    finally:
        ck.engine.stop()
        fs.stop()


# ── 每天委託上限的說明 ────────────────────────────────────────────────────

@needs_node
def test_order_cap_hint_and_guide(tmp_path):
    s = fake_snapshot("limits")
    out = js(tmp_path, {"set": "app.settingsHtml({ order_cap: 1000 }, V.s, [])", "ban": "app.bannerHtml(V.s, {})"}, s=s)
    want = "刪單不算。到了就停止掛新的網格單、也不補部位，並提醒，隔天自動恢復；出場、轉倉的單照送（最多再多 50 筆或上限的 10%"
    assert want in out["set"]
    assert "也不補部位" in out["ban"]
    assert "到了就停止掛新的網格單、也不補部位，並提醒，隔天自動恢復；出場、轉倉的單照送" in GUIDE
    assert "最多再多 50 筆或上限的 10%" in GUIDE


# ── 附帶：鎖住說明、月份標籤、範圍市價、繼續的字 ─────────────────────────────────

@needs_node
def test_extras_lock_note_months_market_label_resume(tmp_path):
    s = fake_snapshot("trading")
    run = next(g for g in s["grids"] if g["id"] == "0001")
    pause = next(g for g in s["grids"] if g["id"] == "0002")
    months = [{"month": "R1", "label": "微台 12月（近月）"}, {"month": "R2", "label": "微台 1月（次月）"},
              {"month": "202612", "label": "微台 12月"}]
    working = [{"side": "Sell", "price": None, "qty": 2, "filled": 0, "role": "initial", "state": "working"},
               {"side": "Buy", "price": None, "qty": 1, "filled": 0, "role": "stop", "state": "working"},
               {"side": "Buy", "price": None, "qty": 1, "filled": 0, "role": "initial", "state": "working", "price_type": "MKT"},
               {"side": "Buy", "price": "23200", "qty": 1, "filled": 0, "role": "grid", "state": "working"}]
    out = js(tmp_path, {
        "long": "app.lockNote(ctx(D(V.f)))", "short": "app.lockNote(ctx(D(Object.assign({}, V.f, { direction: 'short' }))))",
        "run_form": "app.formHtml(D(V.run.spec), ctx(D(V.run.spec), { locked: app.lockedKeys(V.run), pos: app.hasPos(V.run) }), {})",
        "roll_form": "app.formHtml(D(V.run.spec), ctx(D(V.run.spec), { locked: app.lockedKeys(Object.assign({}, V.run, { status: 'stopped', q: 0, expiry: { state: 'rolling' } })) }), {})",
        "months": "app.monthOpts(D(V.f), ctx(D(V.f), { months: V.months }))",
        "mkt": "app.workingTable(V.working, Object.assign({}, V.run.spec, { px_buy: 'mkp', px_sell: 'mkp', stop_how: 'sure' }))",
        "mkt_ask": "app.workingTable(V.working.slice(0, 1), Object.assign({}, V.run.spec, { px_sell: 'bid1' }))",
        "mkt_stock": "app.workingTable(V.working.slice(0, 1), V.pause.spec)",
        "resume_plain": "app.mainAction(V.pause).label",
        "resume_g3": "app.mainAction(Object.assign({}, V.pause, { pause_kind: 'g3' })).label",
        "resume_exr": "app.mainAction(Object.assign({}, V.pause, { pause_kind: 'exr' })).label",
        "resume_exr_keep": "app.mainAction(Object.assign({}, V.pause, { pause_kind: 'exr', spec: Object.assign({}, V.pause.spec, { exr_mode: 'keep' }) })).label",
    }, f=FUT, run=run, pause=pause, months=months, working=working)
    for w in ("月份", "帳上原有的算幾", "什麼時候補", "要先按「停止」才能改"):
        assert w in out["long"] and w in out["short"], w
    assert "跌到多少才補" in out["long"] and "漲到多少才補" in out["short"]
    assert out["short"] in out["run_form"] and "停損" not in out["run_form"]           # 做空在跑：鎖住說明鏡像、停損關著沒有停損字
    assert "轉倉中：到期與轉倉的設定要等轉完才能改" in out["roll_form"] and "要先按「停止」才能改" not in out["roll_form"]
    assert out["months"][:3] == [["R1", "微台 12月（近月）"], ["R2", "微台 1月（次月）"], ["202612", "微台 12月"]]
    mkt = out["mkt"]
    assert mkt.count("範圍市價") == 2 and "<td>市價</td>" in mkt and "<td>23200</td>" in mkt
    assert "<td>市價</td>" in out["mkt_ask"] and "<td>市價</td>" in out["mkt_stock"]
    assert out["resume_plain"] == "繼續" and out["resume_g3"] == "接受差距並繼續"
    assert out["resume_exr"] == "照更正後格價繼續" and out["resume_exr_keep"] == "照原格價繼續"
