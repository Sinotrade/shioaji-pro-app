"""快照與畫面相容：真的引擎（紙上撮合、假伺服器）產生幾種狀態的快照，交給 ui/app.js 的 node 測試（tests/ui_engine_node.mjs，
照 tests/ui_app_node.mjs 的寫法）畫首頁、卡片、明細、頂列、橫幅、提醒、設定頁、編輯表單；另外檢查 tests/fake_engine.py 的快照格式
（欄位與型別）跟真的引擎一樣。這台電腦沒有 node 就只跑 Python 的部分。不連網、不碰正式埠。"""
from __future__ import annotations

import datetime as dt
import json
import os
import shutil
import subprocess
from pathlib import Path

import pytest

from engine_rig import D, Rig, fut_spec, stock_spec
from fake_engine import KINDS, fake_snapshot
from glite.models import KIND_STOCK, LiveOrder
from integration_rig import E2E, long_stock, short_fut

HERE = Path(__file__).resolve().parent
NODE = shutil.which("node")
T930 = dt.datetime(2026, 12, 2, 9, 0, 30)


def manual(rig, kind, code, side, qty, price, cond):
    o = LiveOrder(cid="m", grid_id="", side=side, price=D(str(price)), qty=qty, cond=cond, kind=kind, code=code,
                  price_type="LMT", order_type="ROD")
    return rig.broker.manual_place(o)


def running_rig(path):
    """期貨做空（停損關）＋股票做多（停損開、保留 1 張），兩個都在跑、都有成交。"""
    r = Rig(path, now=T930)
    r.login()
    g1 = r.save(fut_spec("short", per_side=2))
    g2 = r.save(stock_spec(per_side=2, keep=1, stop_on=True, stop_price="168", name="鴻海長抱"))
    r.feed("TXFL6", 23000)
    r.feed("2317", "180")
    r.start(g1)
    r.start(g2)
    r.step(4)
    r.feed("TXFL6", 23200)
    r.feed("2317", "178")
    r.step(3)
    return r, g1, g2


def build_states(tmp: Path) -> dict:
    """幾種狀態的真引擎快照（每一種一個資料夾）＋真引擎的試算、月份回覆（編輯表單用）。"""
    snaps: dict[str, dict] = {}
    extra: dict = {}

    a = Rig(tmp / "empty")
    snaps["empty"] = a.snap()
    a.eng.stop()

    b = Rig(tmp / "prod")
    b.login("prod")
    snaps["prod"] = b.snap()
    b.eng.stop()

    c = Rig(tmp / "draft", now=T930)
    c.login()
    c.save(fut_spec("long", per_side=2))
    c.save(stock_spec())
    snaps["draft"] = c.snap()
    c.eng.stop()

    d = Rig(tmp / "initial", now=T930)
    d.login()
    gid = d.save(fut_spec("short", per_side=2, chase="wait", px_sell="ask5"))
    d.feed("TXFL6", 23000)
    d.start(gid)
    d.step(2)
    snaps["initial"] = d.snap()                                   # 補部位中（掛著還沒成交）
    d.eng.stop()

    r, g1, g2 = running_rig(tmp / "running")
    snaps["running"] = r.snap()
    extra["preview"] = {g["id"]: r.call("preview", spec=g["spec"]) for g in snaps["running"]["grids"]}
    extra["months"] = r.call("months", root="TXF")
    extra["search"] = r.call("search", q="TX")
    r.broker.timeout_next(1, accept=False)                        # 下一筆送單結果不明
    r.feed("TXFL6", 23000)
    r.step(2)
    snaps["unknown"] = r.snap()
    r.eng.stop()

    p, g1, g2 = running_rig(tmp / "paused")
    manual(p, KIND_STOCK, "2317", "Sell", 1, "170", "Cash")       # 別人在同一個帳戶賣掉 1 張
    p.step(2)
    snaps["paused"] = p.snap()
    p.eng.stop()

    s, g1, g2 = running_rig(tmp / "stopped")
    s.call("stop_grid", id=g1)
    s.step(3)
    s.feed("2317", "167")                                         # 股票跌破停損價
    s.step(6)
    s.step(6)
    snaps["stopped"] = s.snap()                                   # 期貨停止（有部位）、股票已停損
    s.eng.stop()

    k = Rig(tmp / "stuck", now=T930)
    k.login()
    g = k.save(fut_spec("long", per_side=2, stop_on=True, stop_price="21800"))
    k.feed("TXFL6", 23000)
    k.start(g)
    k.step(3)
    k.eng._stop_stuck(g, "停損單被退單（測試）", k.clock())
    g2 = k.save(fut_spec("short", code="TMF", per_side=2))
    k.eng._led[g2].extra.update(expired=True, expired_text="到期停止：要繼續請改月份再按開始")
    k.eng._led[g2].ever_started = True
    k.eng._publish(k.clock())
    snaps["stuck_expired"] = k.snap()
    k.eng.stop()

    lim, g1, g2 = running_rig(tmp / "limits")
    assert lim.call("set_settings", settings={"order_cap": 5})["ok"] is True   # 今天已經送了 5 筆以上：到上限
    lim.eng._budget.set_total(2600)                                           # 整台到 2000 以上：自動查詢停了
    lim.step(1)
    snaps["limits"] = lim.snap()
    lim.eng.stop()

    from test_engine_expiry_roll import boot, drive
    ro, gid = boot(tmp / "rolling", "long", roll_lots=1, roll_gap_secs=10)
    from test_engine_expiry import at
    ro.clock.set(at(10, 0, 1, day=14))
    assert drive(ro, gid, lambda x: (x.st(gid).roll or {}).get("state") == "rolling")
    snaps["rolling"] = ro.snap()
    ro.eng.stop()

    e = E2E(tmp / "http")
    try:
        e.login()
        for spec in (short_fut(), long_stock()):
            g = e.save(spec)
            e.start(g)
            e.step(1)
            code = "TXFL6" if spec["kind"] == "future" else "2330"
            e.ex.fill(e.ex.live(code)[0])
            assert e.deliver()
        snaps["http"] = e.snap()
    finally:
        e.close()
    return {"snapshots": snaps, **extra}


@pytest.fixture(scope="module")
def states(tmp_path_factory):
    return build_states(tmp_path_factory.mktemp("ui_states"))


# ── 快照的內容（Python） ────────────────────────────────────────────────────

def test_every_state_is_what_it_says(states):
    s = states["snapshots"]
    assert s["empty"]["connected"] is False and s["empty"]["grids"] == [] and s["empty"]["env"] is None
    assert s["prod"]["need_prod_confirm"] is True and s["prod"]["env"] == "prod"
    assert [g["status"] for g in s["draft"]["grids"]] == ["draft", "draft"]
    g = s["initial"]["grids"][0]
    assert g["status"] == "running" and g["established"] is False and g["need"] == 5
    assert [w["role"] for w in g["working"]] == ["initial"]
    assert [g["status"] for g in s["running"]["grids"]] == ["running", "running"]
    assert any(w["state"] == "unknown" for g in s["unknown"]["grids"] for w in g["working"])
    assert [g["status"] for g in s["paused"]["grids"]] == ["running", "paused"]
    assert [g["status"] for g in s["stopped"]["grids"]] == ["stopped", "stopped_loss"]
    assert [g["status"] for g in s["stuck_expired"]["grids"]] == ["stuck", "expired"]
    assert s["limits"]["budget"]["auto_off"] is True and s["limits"]["orders_today"] >= s["limits"]["order_cap"]
    assert s["rolling"]["grids"][0]["expiry"]["state"] == "rolling"
    assert [g["label"] for g in s["http"]["grids"]] == ["大台 12月 做空", "2330 台積電 做多"]
    for name, snap in s.items():
        json.dumps(snap, ensure_ascii=False, allow_nan=False)
        for g in snap["grids"]:
            assert g["actions"] and isinstance(g["actions"], list), (name, g["id"])
            if not g["spec"]["stop_on"]:
                text = json.dumps(g, ensure_ascii=False)
                assert "停損" not in text, (name, g["id"])          # 停損關著：網格的資料裡一個「停損」都沒有


def _shape(v):
    if v is None:
        return None
    if isinstance(v, bool):
        return "bool"
    if isinstance(v, int):
        return "int"
    if isinstance(v, float):
        return "num"
    if isinstance(v, str):
        return "str"
    if isinstance(v, list):
        return "list"
    if isinstance(v, dict):
        return "dict"
    return type(v).__name__


def _compatible(a, b) -> bool:
    """型別相容：一樣，或其中一邊是 None（可以沒有值的欄位），或 int／num 都是數字。"""
    sa, sb = _shape(a), _shape(b)
    return sa == sb or sa is None or sb is None or {sa, sb} <= {"int", "num"}


def test_fake_engine_snapshot_has_the_same_format_as_the_real_engine(states):
    real = states["snapshots"]
    fake = {k: fake_snapshot(k) for k in KINDS}
    for k in KINDS:
        assert set(fake[k]) == set(real["running"]), k                      # 最上層的欄位一樣
    r, f = real["running"], fake["trading"]
    for key in ("budget", "subs", "sessions", "accounts", "settings"):
        assert set(f[key]) == set(r[key]), key
        for kk in f[key]:
            assert _compatible(f[key][kk], r[key][kk]), (key, kk)
    for key in r:
        assert _compatible(f[key], r[key]), key
    real_grids = {g["spec"]["kind"]: g for g in r["grids"]}
    for fg in f["grids"]:
        rg = real_grids[fg["spec"]["kind"]]
        assert set(fg) == set(rg), fg["id"]
        assert set(fg["spec"]) == set(rg["spec"]), fg["id"]                 # 設定也是完整的一份（每個欄位都有）
        assert set(fg["price"]) == set(rg["price"])
        for kk in fg:
            assert _compatible(fg[kk], rg[kk]), (fg["id"], kk)
        assert set(fg["levels"][0]) == set(rg["levels"][0])
        if fg["working"] and rg["working"]:
            assert set(fg["working"][0]) == set(rg["working"][0])
        if fg["fills"] and rg["fills"]:
            assert set(fg["fills"][0]) == set(rg["fills"][0])
        if fg["stop"] and rg["stop"]:
            assert set(fg["stop"]) == set(rg["stop"])
        if fg["expiry"] and rg["expiry"]:
            assert set(fg["expiry"]) == set(rg["expiry"])
    for a in f["alerts"]:
        ra = next(x for x in r["alerts"] + real["paused"]["alerts"])
        assert set(a) == set(ra)
        assert set(a["actions"][0]) == set(ra["actions"][0])


# ── 畫面（node） ────────────────────────────────────────────────────────────

@pytest.mark.skipif(NODE is None, reason="這台電腦沒有 node：畫面的測試另外跑 node --test tests/ui_engine_node.mjs")
def test_ui_draws_every_real_engine_snapshot(states, tmp_path):
    fx = tmp_path / "ui_engine.json"
    fx.write_bytes(json.dumps(states, ensure_ascii=False).encode("utf-8"))
    env = dict(os.environ, GL_UI_ENGINE_FIXTURE=str(fx))
    r = subprocess.run([NODE, "--test", str(HERE / "ui_engine_node.mjs")], capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=80, cwd=str(HERE.parent), env=env)
    assert r.returncode == 0, (r.stdout or "")[-8000:] + (r.stderr or "")[-2000:]
