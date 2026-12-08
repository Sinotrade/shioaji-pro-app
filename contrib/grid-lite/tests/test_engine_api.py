"""引擎：連線（模擬自動連、正式要確認、換環境／換帳戶 drop、登出）、WebApi 每個方法、快照欄位齊全、call 逾時。
紙上撮合＋假時鐘（tests/engine_rig.py），不連網。"""
from __future__ import annotations

import json
import threading
import zipfile

import pytest

from engine_rig import IDENT, IDENT2, T0, Rig, fut_spec, stock_spec
from fake_engine import fake_snapshot
from glite.engine import Engine, EngineError


def started(tmp_path, direction="long", **kw):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(direction, **kw))
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(4)
    return rig, gid


# ── 連線 ──────────────────────────────────────────────────────────────────

def test_sim_connects_by_itself(tmp_path):
    rig = Rig(tmp_path)
    s = rig.snap()
    assert s["connected"] is False and s["env"] is None
    rig.login()
    s = rig.snap()
    assert s["connected"] is True and s["env"] == "sim" and "模擬" in s["conn_text"]
    assert rig.factory_calls == ["sim"]
    assert s["need_prod_confirm"] is False


def test_prod_waits_for_confirm(tmp_path):
    rig = Rig(tmp_path)
    rig.login("prod")
    s = rig.snap()
    assert s["connected"] is False and s["need_prod_confirm"] is True and rig.factory_calls == []
    assert "確認連正式環境" in s["conn_text"]
    rig.step(3)
    assert rig.factory_calls == []
    assert rig.call("confirm_prod")["ok"] is True
    rig.step()
    s = rig.snap()
    assert s["connected"] is True and s["env"] == "prod" and s["need_prod_confirm"] is False
    assert rig.factory_calls == ["prod"]


@pytest.mark.parametrize("change", ["env", "account"])
def test_env_or_account_change_drops_without_cancelling(tmp_path, change):
    rig, gid = started(tmp_path)
    live_before = len(rig.working("TXFL6"))
    assert live_before > 0
    if change == "env":
        rig.web("prod", IDENT)
    else:
        rig.web("sim", IDENT2)
    rig.eng.step()
    s = rig.snap()
    assert len(rig.working("TXFL6")) == live_before          # 委託不刪
    assert any("網格停止自動" in a["text"] and "LG0001" in a["text"] for a in s["alerts"])
    assert not rig.broker.is_connected() or change == "account"
    # 原本帳戶的網格標了暫停（換回來要按繼續）
    led = json.loads((rig.data / "state" / "sim" / IDENT / "ledger.json").read_text("utf-8"))
    assert led["grids"][gid]["paused"]["kind"] == "dropped"
    assert all(g["id"] != gid for g in s["grids"]) or change == "env"


def test_logout_closes_softly_and_keeps_orders(tmp_path):
    rig, gid = started(tmp_path)
    n = len(rig.working("TXFL6"))
    rig.web(logged_in=False)
    rig.eng.step()
    rig.web(logged_in=False)
    rig.eng.step()
    s = rig.snap()
    assert s["connected"] is False
    assert len(rig.working("TXFL6")) == n
    assert rig.broker.stats["cancel_calls"] == 0


def test_connect_learns_orders_and_syncs_refresh_true(tmp_path):
    rig = Rig(tmp_path)
    calls = []
    real_sync = rig.broker.sync_orders
    rig.broker.learn_orders = lambda orders: calls.append(("learn", len(list(orders))))

    def sync(kinds=None, refresh=False, *, manual=False):
        calls.append(("sync", refresh))
        return real_sync(kinds, refresh, manual=manual)
    rig.broker.sync_orders = sync
    rig.login()
    assert calls[0] == ("learn", 0)                          # 空的也交
    gid = rig.save(fut_spec())
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    rig.broker.disconnect()
    rig.step()
    rig.broker.reconnect()
    calls.clear()
    rig.step()
    assert ("sync", True) in calls                           # 接回來先 refresh:true 同步
    calls.clear()
    rig.step(40)                                             # 平常每 15 秒只讀快取
    assert calls and all(c == ("sync", False) for c in calls)


def test_reconnect_blocks_sending_until_synced(tmp_path):
    rig, gid = started(tmp_path)
    rig.eng._need_resync = True
    rig.broker.sync_orders = lambda *a, **k: (_ for _ in ()).throw(__import__("glite.broker_base").broker_base.BrokerError("x"))
    n = rig.broker.stats["place_calls"]
    rig.feed("TXFL6", 22790)
    rig.step(3)
    assert rig.broker.stats["place_calls"] == n                # 沒同步成功就不送


# ── 快照 ──────────────────────────────────────────────────────────────────

def test_snapshot_has_every_field_the_screen_reads(tmp_path):
    rig, gid = started(tmp_path)
    s = rig.snap()
    ref = fake_snapshot()
    assert set(ref) - set(s) == set()
    g = rig.grid(gid)
    ref_g = ref["grids"][0]
    assert set(ref_g) - set(g) == set()
    assert set(ref_g["price"]) - set(g["price"]) == set()
    assert set(ref["budget"]) - set(s["budget"]) == set()
    assert set(ref["subs"]) == set(s["subs"])
    lv = g["levels"][0]
    assert set(ref_g["levels"][0]) - set(lv) == set()
    w = g["working"][0]
    assert set(ref_g["working"][0]) - set(w) == set()
    assert g["status"] == "running" and g["established"] is True
    assert g["expiry"] and g["expiry"]["settle_date"] == "2026-12-16"
    json.dumps(s, ensure_ascii=False)                        # JSON 可以直接序列化（Decimal 都轉字串）
    assert s["accounts"]["stock"] is None or "*" in s["accounts"]["stock"]
    assert "*" in s["accounts"]["future"]


def test_snapshot_status_and_actions(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec())
    g = rig.grid(gid)
    assert g["status"] == "draft" and "start_grid" in g["actions"] and "delete_grid" in g["actions"]
    rig.feed("TXFL6", 23000)
    rig.start(gid)
    rig.step(3)
    g = rig.grid(gid)
    assert g["status"] == "running" and g["actions"][0] == "stop_grid"
    rig.call("stop_grid", id=gid)
    rig.step(3)
    g = rig.grid(gid)
    assert g["status"] == "stopped" and "start_grid" in g["actions"] and "exit_grid" in g["actions"]
    assert "delete_grid" not in g["actions"]                 # 還有部位不能刪


# ── WebApi 方法 ───────────────────────────────────────────────────────────

def test_search_and_months(tmp_path):
    rig = Rig(tmp_path)
    r = rig.call("search", q="TXF")
    assert r and r[0]["kind"] == "future" and r[0]["root"] == "TXF" and r[0]["night"] is True
    r = rig.call("search", q="2317")
    assert r[0]["code"] == "2317" and r[0]["kind"] == "stock"
    assert rig.call("search", q="") == []
    m = rig.call("months", root="TXF")
    assert m and m[0]["month"] == "R1" and m[0]["code"] == "TXFR1"
    assert rig.call("months", root="ZZZ") == []


def test_preview_merges_validation(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    r = rig.call("preview", spec=fut_spec())
    assert r["ok"] is True and r["errors"] == []
    assert len(r["levels"]) == 11 and r["step"] == "200" and r["q_max"] == 10
    assert r["cell"] == 5 and r["target"] == 5 and r["need"] == 5
    assert r["step_money"] == 40000 and r["per_grid_money"] == 40000
    bad = rig.call("preview", spec=fut_spec(lower="25000"))
    assert bad["ok"] is False and any("下界要小於上界" in e for e in bad["errors"])
    st = rig.call("preview", spec=stock_spec(direction="short"))
    assert st["ok"] is False and "股票只能做多" in st["errors"]
    tight = rig.call("preview", spec=stock_spec(upper="171", lower="170", grids=10))
    assert tight["ok"] is False and any("最小跳動單位" in e for e in tight["errors"])


def test_save_edit_and_delete(tmp_path):
    rig, gid = started(tmp_path)
    r = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], upper="24400"))
    assert r["ok"] is False and any("要先停止網格" in e for e in r["errors"])
    r = rig.call("save_grid", spec=dict(rig.grid(gid)["spec"], per_side=3, name="測試"))
    assert r["ok"] is True and rig.eng._grids[gid].per_side == 3
    assert rig.call("delete_grid", id=gid)["ok"] is False
    gid2 = rig.save(fut_spec(code="TMF"))
    assert gid2 == "0002"
    assert rig.call("delete_grid", id=gid2)["ok"] is True
    assert rig.call("delete_grid", id="9999")["ok"] is False
    gid3 = rig.save(fut_spec())
    assert gid3 == "0003"                                    # 編號只增不回收
    saved = json.loads((rig.data / "state" / "sim" / IDENT / "grids.json").read_text("utf-8"))
    assert [g["id"] for g in saved["grids"]] == ["0001", "0003"]


def test_save_needs_a_login(tmp_path):
    rig = Rig(tmp_path)
    r = rig.call("save_grid", spec=fut_spec())
    assert r["ok"] is False and "登入" in r["errors"][0]


def test_start_confirm_token_flow(tmp_path):
    rig = Rig(tmp_path)
    rig.login("prod")
    rig.call("confirm_prod")
    rig.step()
    gid = rig.save(fut_spec(per_side=2))
    rig.feed("TXFL6", 23300)
    r = rig.call("start_grid", id=gid)
    nc = r["need_confirm"]
    assert nc["title"].startswith("開始 LG0001") and any("正式環境" in x for x in nc["lines"])
    assert any("約" in x and "元" in x for x in nc["lines"])
    r2 = rig.call("start_grid", id=gid, confirm="wrong")
    assert "need_confirm" in r2                               # 錯的 token 不算
    assert rig.call("start_grid", id=gid, confirm=nc["token"])["ok"] is True
    rig.call("stop_grid", id=gid)
    rig.step(3)
    r3 = rig.call("start_grid", id=gid)                       # 正式環境第一次之後不用再問（範圍內、量不大）
    assert r3.get("ok") is True, r3


def test_start_refuses_when_not_connected_or_beyond_stop(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    gid = rig.save(fut_spec(stop_on=True, stop_price="21800"))
    rig.broker.close()
    rig.eng._connected = False
    assert rig.call("start_grid", id=gid)["ok"] is False
    rig.eng._connected = True
    rig.broker.connect()
    rig.feed("TXFL6", 21700)
    r = rig.call("start_grid", id=gid)
    assert r["ok"] is False and "停損價外側" in r["error"]


def test_stop_resume_exit_reset_calibrate(tmp_path):
    rig, gid = started(tmp_path, keep=1)
    assert rig.q(gid) == 6
    rig.eng._pause(gid, "manual", "測試暫停", rig.clock())
    rig.eng._publish(rig.clock())
    assert rig.grid(gid)["status"] == "paused"
    r = rig.call("resume_grid", id=gid)
    assert r["ok"] is True and rig.grid(gid)["status"] == "running"
    r = rig.call("calibrate", id=gid, q="x")
    assert r["ok"] is False
    assert rig.call("calibrate", id=gid, q=6)["ok"] is True
    r = rig.call("exit_grid", id=gid)
    lines = r["need_confirm"]["lines"]
    assert lines[0].startswith("出場 5 口（保留的 1 口留著）")
    r = rig.call("exit_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"] is True
    rig.step(6)
    rig.step(30)
    assert rig.q(gid) == 1 and rig.grid(gid)["status"] == "stopped"
    assert rig.net("TXFL6") == 1
    r = rig.call("reset_grid", id=gid)
    assert "need_confirm" in r and any("帳上的部位不會動" in x for x in r["need_confirm"]["lines"])
    r = rig.call("reset_grid", id=gid, confirm=r["need_confirm"]["token"])
    assert r["ok"] is True and rig.q(gid) == 0 and rig.net("TXFL6") == 1
    assert rig.call("delete_grid", id=gid)["ok"] is True


def test_stop_grid_cancels_orders_keeps_position(tmp_path):
    rig, gid = started(tmp_path)
    assert rig.working("TXFL6")
    r = rig.call("stop_grid", id=gid)
    assert r["ok"] is True
    rig.step(3)
    assert rig.working("TXFL6") == []
    assert rig.q(gid) == 5 and rig.net("TXFL6") == 5


def test_alert_action_unknown_and_ok(tmp_path):
    rig = Rig(tmp_path)
    rig.login()
    assert rig.call("alert_action", alert_id="nope", action="ok")["ok"] is False
    a = rig.eng._alert("測試提醒", "info")
    rig.eng._publish(rig.clock())
    assert any(x["id"] == a["id"] for x in rig.snap()["alerts"])
    assert rig.call("alert_action", alert_id=a["id"], action="bad")["ok"] is False
    assert rig.call("alert_action", alert_id=a["id"], action="ok")["ok"] is True
    assert all(x["id"] != a["id"] for x in rig.snap()["alerts"])


def test_read_positions_and_query_margin(tmp_path):
    rig, gid = started(tmp_path)
    assert rig.call("read_positions", kind="x")["ok"] is False
    r = rig.call("read_positions", kind="future")
    assert r["ok"] is True and any("帳上淨 5" in x for x in r["lines"])
    r = rig.call("query_margin")
    assert r["ok"] is True and r["lines"]


def test_settings_get_set(tmp_path):
    rig = Rig(tmp_path)
    r = rig.call("get_settings")
    assert r["settings"] == {"order_cap": 1000, "acct_cap": 300, "acct_total_stop": 2000, "subs_total_cap": 185}
    assert rig.call("set_settings", settings={"order_cap": 0})["ok"] is False
    assert rig.call("set_settings", settings={"order_cap": "abc"})["ok"] is False
    r = rig.call("set_settings", settings={"order_cap": 50, "acct_cap": 100})
    assert r["ok"] is True and r["settings"]["order_cap"] == 50
    saved = json.loads((rig.data / "settings.json").read_text("utf-8"))
    assert saved["order_cap"] == 50 and saved["acct_cap"] == 100
    assert rig.eng._budget.snapshot()["mine_cap"] == 100
    assert rig.snap()["order_cap"] == 50


def test_export_log_zip_has_no_secrets(tmp_path):
    rig, gid = started(tmp_path)
    (rig.data / "credentials.json").write_text("{}", "utf-8")
    (rig.data / "蛛網.txt").write_text("x", "utf-8")
    r = rig.call("export_log")
    assert r["ok"] is True
    with zipfile.ZipFile(r["path"]) as z:
        names = z.namelist()
    assert "state/ledger.json" in names and "state/grids.json" in names
    assert any(n.startswith("state/journal_") for n in names)
    assert not any("credentials" in n or n.endswith("蛛網.txt") or n.endswith(".pfx") for n in names)


def test_unknown_method_and_bad_params(tmp_path):
    rig = Rig(tmp_path)
    assert rig.call("nope")["ok"] is False
    r = rig.call("start_grid", idd="1")
    assert r["ok"] is False and "參數不對" in r["error"]
    assert rig.call("start_grid", id="9999")["ok"] is False


def test_call_timeout_raises_engine_error(tmp_path):
    rig = Rig(tmp_path)
    eng = rig.eng
    eng.CALL_TIMEOUT_S = 0.3
    eng.start()
    try:
        got = threading.Event()

        def hold():
            with eng._step_lock:
                got.set()
                threading.Event().wait(1.0)
        t = threading.Thread(target=hold)
        t.start()
        got.wait(2)
        with pytest.raises(EngineError):
            eng.call("get_settings")
        t.join()
        assert eng.call("get_settings")["ok"] is True       # 引擎執行緒照常
    finally:
        eng.stop()


def test_host_and_real_engine_fit_together(tmp_path):
    """主機（webhost.WebHost／WebApi，不開 HTTP）接真的 Engine：看登入 → 引擎連線；畫面的方法照轉；回傳都能變 JSON。"""
    import webhost
    from fake_sidecar import FUT_ACCT, STOCK_ACCT

    class Client:
        instance = "inst-1"

        def request(self, method, path, *, timeout=5.0):
            if path == "/api/v1/info":
                return {"simulation": True, "instance_id": "inst-1"}
            if path == "/api/v1/auth/accounts":
                return [dict(FUT_ACCT), dict(STOCK_ACCT)]
            raise webhost.ProbeError("x", status=404)

    rig = Rig(tmp_path)
    host = webhost.WebHost(tmp_path / "host", "http://127.0.0.1:1", token="t", port=29999, client=Client())
    host.engine = rig.eng
    host.api = webhost.WebApi(host)
    info = host.watch_once()
    assert info["logged_in"] and info["ident"]
    rig.eng.step()
    s = host.api.state()
    assert s["ok"] is True and s["connected"] is True and s["web"]["logged_in"] is True
    json.dumps(s, ensure_ascii=False)
    r = host.api.save_grid(spec=fut_spec())
    assert r["ok"] and r["id"] == "0001"
    rig.feed("TXFL6", 23000)
    pv = host.api.preview(spec=fut_spec())
    assert pv["ok"] is True and pv["levels"][0]["price"] == "22000"
    r = host.api.start_grid(id="0001")
    assert "need_confirm" in r
    r = host.api.start_grid(id="0001", confirm=r["need_confirm"]["token"])
    assert r["ok"] is True
    rig.step(4)
    g = host.api.state()["grids"][0]
    assert g["status"] == "running" and g["q"] == 5
    assert host.api.search(q="TMF")[0]["root"] == "TMF"
    assert host.api.get_settings()["settings"]["order_cap"] == 1000


def test_engine_threaded_runs_rounds(tmp_path):
    rig = Rig(tmp_path)
    eng = rig.eng
    eng.start()
    try:
        rig.web()
        for _ in range(40):
            if eng.snapshot().get("connected"):
                break
            threading.Event().wait(0.05)
        assert eng.snapshot()["connected"] is True
        assert eng.call("save_grid", spec=fut_spec())["ok"] is True
    finally:
        eng.stop()
    assert isinstance(eng, Engine)
