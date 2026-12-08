"""網頁版主機（webhost.py）接真的引擎（glite/engine.py 的 Engine）：tests/test_webhost.py 用假引擎測的每一項，這裡用真的引擎再測一次
（權杖、Host、Origin、本文上限、Connection: close、只收 WebApi 的方法與參數名稱、方法轉給引擎、state＝引擎的快照＋網頁版登入、
看網頁版登入交給引擎、引擎逾時＝結果不明、引擎沒裝好、結果都能變 JSON、/health、畫面與主題、畫面檔白名單、/gridlite 前綴、
同一個資料夾只准一份），另外：方法表的每個方法經 HTTP 打一次（帶權杖）回傳格式對、主機＋引擎＋broker_http＋假伺服器整條接起來、
webhost.main() 帶真的引擎跑起來再用 /api/__shutdown 關掉。

引擎用紙上撮合（tests/engine_rig.py）或假伺服器（tests/fake_sidecar.py）；伺服器一律綁 127.0.0.1 的隨機埠。不連外網、不連正式埠。
"""
from __future__ import annotations

import copy
import http.client
import inspect
import json
import socket
import threading
import time
import zipfile
from decimal import Decimal
from pathlib import Path

import pytest

import webhost
from engine_rig import Clock, Rig, fut_spec, stock_spec, trading_day
from fake_sidecar import FUT_ACCT, STOCK_ACCT, FakeSidecar
from glite import engine as engmod
from glite.engine import Engine, EngineError
from integration_rig import T0, prepare

TEST_PORT = 39447          # 只當成 Host 標頭的字（伺服器一律綁隨機埠）
METHODS_13 = {"state", "search", "months", "preview", "save_grid", "delete_grid", "start_grid", "stop_grid", "resume_grid",
              "exit_grid", "reset_grid", "calibrate", "alert_action", "read_positions", "query_margin", "get_settings",
              "set_settings", "confirm_prod", "export_log"}


class FakeClient:
    """假的網頁版伺服器用戶端（webhost.SidecarProbe 的介面）。"""

    def __init__(self) -> None:
        self.simulation = True
        self.accounts = [dict(FUT_ACCT), dict(STOCK_ACCT)]
        self.fail: Exception | None = None
        self.instance = "inst-1"

    def request(self, method, path, *, timeout=5.0):
        if self.fail is not None:
            raise self.fail
        if path == "/api/v1/info":
            return {"name": "fake", "simulation": self.simulation, "instance_id": self.instance}
        if path == "/api/v1/auth/accounts":
            return [dict(a) for a in self.accounts]
        raise webhost.ProbeError("沒有這個網址", status=404)


def record(eng: Engine) -> Engine:
    """記下主機轉給引擎的每一個 call 與 web_state（照樣交給真的引擎）；raise_on[方法]＝那個方法丟這個例外。"""
    eng.calls = []
    eng.web = []
    eng.raise_on = {}
    real_call, real_web = eng.call, eng.web_state

    def call(name, **kw):
        eng.calls.append((name, copy.deepcopy(kw)))
        if name in eng.raise_on:
            raise eng.raise_on[name]
        return real_call(name, **kw)

    def web_state(info):
        eng.web.append(copy.deepcopy(info))
        real_web(info)

    eng.call = call
    eng.web_state = web_state
    return eng


@pytest.fixture()
def rig(tmp_path):
    client = FakeClient()
    r = Rig(tmp_path)
    eng = record(r.eng)
    host = webhost.WebHost(tmp_path / "host", "http://127.0.0.1:1", token="tok", port=TEST_PORT,
                           allow_hosts=("127.0.0.1:5173",), client=client, ui_dir=tmp_path / "ui")
    host.engine = eng
    host.api = webhost.WebApi(host)
    yield host, r, client
    r.eng.stop()


def write_ui(ui: Path) -> None:
    ui.mkdir(parents=True, exist_ok=True)
    (ui / "index.html").write_text('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                                   "</head><body></body></html>", encoding="utf-8")
    (ui / "app.js").write_text("console.log(1)", encoding="utf-8")
    (ui / "web-theme.js").write_text("window.__theme = 1;", encoding="utf-8")
    (ui / "secret.txt").write_text("no", encoding="utf-8")


@pytest.fixture()
def server(rig, tmp_path):
    host, r, client = rig
    write_ui(tmp_path / "ui")
    shut = threading.Event()
    srv = webhost.WebServer(("127.0.0.1", 0), webhost.make_handler(host, webhost.api_methods(), shut.set))
    host.set_port(srv.server_address[1])
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    yield host, r, client, shut
    srv.shutdown()
    srv.server_close()


def call(host, method, path, body=None, headers=None, raw=None, port=None):
    c = http.client.HTTPConnection("127.0.0.1", port or host.port, timeout=10)
    h = {"Host": f"127.0.0.1:{port or host.port}", "Content-Type": "application/json", **(headers or {})}
    data = raw if raw is not None else (None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8"))
    c.request(method, path, body=data, headers=h)
    r = c.getresponse()
    out = r.read()
    c.close()
    return r.status, dict(r.getheaders()), out


def api(host, name, params=None, headers=None, token="tok", port=None):
    st, _hd, body = call(host, "POST", f"/api/{name}", {} if params is None else params,
                         {"X-GL-Token": token, **(headers or {})}, port=port)
    return st, json.loads(body)


def raw_http(port: int, payload: bytes) -> bytes:
    s = socket.create_connection(("127.0.0.1", port), timeout=3)
    s.sendall(payload)
    out = b""
    try:
        while True:
            got = s.recv(65536)
            if not got:
                break
            out += got
    except OSError:
        pass
    s.close()
    return out


def login(host, r):
    info = host.watch_once()
    r.eng.step()
    return info


def two_grids(host, r):
    """主機的方法建兩個網格（期貨做空執行中、股票做多執行中）。"""
    login(host, r)
    g1 = host.api.save_grid(spec=fut_spec("short", per_side=2))["id"]
    g2 = host.api.save_grid(spec=stock_spec(per_side=2))["id"]
    r.feed("TXFL6", 23000)
    r.feed("2317", "180")
    for gid in (g1, g2):
        x = host.api.start_grid(id=gid)
        if "need_confirm" in x:
            x = host.api.start_grid(id=gid, confirm=x["need_confirm"]["token"])
        assert x["ok"], x
    r.step(4)
    return g1, g2


# ── 畫面、/health、靜態檔 ───────────────────────────────────────────────────

def test_page_has_the_token_bridge_csp_and_theme(server):
    host, _r, _c, _s = server
    for path in ("/", "/gridlite/", "/gridlite", "/index.html"):
        st, hd, body = call(host, "GET", path)
        html = body.decode("utf-8")
        assert st == 200, path
        csp = hd.get("Content-Security-Policy", "")
        assert "frame-ancestors 'self'" in csp and "http://127.0.0.1:5173" in csp
        assert "window.GL_WEB" in html and '"tok"' in html and "X-GL-Token" in html
        assert "disclaimer_short:" in html and "risk_short:" in html
        assert html.index("window.__theme") < html.index('rel="stylesheet"')
        assert html.index("window.GL_WEB") < html.index('rel="stylesheet"')


def test_health_says_who_it_is(server):
    host, _r, _c, _s = server
    for path in ("/health", "/gridlite/health"):
        st, _hd, body = call(host, "GET", path)
        got = json.loads(body)
        assert st == 200 and got["app"] == "gridlite-web" and got["ok"] is True and got["version"] == engmod.VERSION


def test_static_files_are_whitelisted(server):
    host, _r, _c, _s = server
    st, hd, body = call(host, "GET", "/app.js")
    assert st == 200 and body == b"console.log(1)" and hd["Content-Type"].startswith("text/javascript")
    assert call(host, "GET", "/gridlite/ui/app.js")[0] == 200
    for bad in ("/secret.txt", "/../webhost.py", "/ui/..%2Fwebhost.py", "/webhost.py", "/ui/../webhost.py", "/.env"):
        assert call(host, "GET", bad)[0] == 404, bad


# ── 安全 ───────────────────────────────────────────────────────────────────

def test_api_needs_the_token(server):
    host, r, _c, _s = server
    two_grids(host, r)
    r.eng.calls.clear()
    assert call(host, "POST", "/api/state", {})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-GL-Token": "bad"})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-CT-Token": "tok"})[0] == 403
    st, body = api(host, "state")
    assert st == 200 and body["ok"] is True and len(body["grids"]) == 2 and body["connected"] is True
    assert r.eng.calls == []                                                  # state 直接讀快照、不排隊


def test_non_ascii_token_is_just_rejected(server):
    host, _r, _c, _s = server
    req = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\n").encode("ascii") \
        + "X-GL-Token: 權杖\r\n".encode("utf-8") + b"Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
    assert b" 403 " in raw_http(host.port, req).split(b"\r\n", 1)[0]


def test_host_header_must_be_local(server):
    host, _r, _c, _s = server
    assert call(host, "GET", "/", headers={"Host": "evil.example"})[0] == 403
    assert call(host, "GET", "/health", headers={"Host": "127.0.0.1:9"})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-GL-Token": "tok", "Host": "evil.example:80"})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-GL-Token": "tok", "Host": "127.0.0.1:5173"})[0] == 200


def test_origin_must_be_local(server):
    host, _r, _c, _s = server
    for bad in ("http://evil.example", "null", "file://", "http://127.0.0.1:9"):
        assert api(host, "state", headers={"Origin": bad})[0] == 403, bad
    assert api(host, "state", headers={"Origin": "http://127.0.0.1:5173"})[0] == 200
    assert api(host, "state", headers={"Origin": f"http://localhost:{host.port}"})[0] == 200


def test_too_big_body_is_refused_and_closed(server):
    host, r, _c, _s = server
    for n in (webhost.MAX_BODY + 1, "abc", -5):
        req = (f"POST /api/save_grid HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
               f"Content-Type: application/json\r\nContent-Length: {n}\r\n\r\n{{}}").encode("ascii")
        head = raw_http(host.port, req).split(b"\r\n\r\n", 1)[0].decode("latin-1")
        assert " 413 " in head.splitlines()[0] and "Connection: close" in head, n
    assert r.eng.calls == []


def test_chunked_body_is_refused_and_closed(server):
    host, _r, _c, _s = server
    req = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
           "Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n").encode("ascii")
    head = raw_http(host.port, req).split(b"\r\n\r\n", 1)[0].decode("latin-1")
    assert " 411 " in head.splitlines()[0] and "Connection: close" in head


def test_rejected_request_closes_the_connection(server):
    host, _r, _c, _s = server
    bad = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: bad\r\n"
           "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}").encode("ascii")
    good = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
            "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}").encode("ascii")
    out = raw_http(host.port, bad + good)
    head = out.split(b"\r\n\r\n", 1)[0].decode("latin-1")
    assert " 403 " in head.splitlines()[0] and "Connection: close" in head
    assert out.count(b"HTTP/1.1 ") == 1


def test_server_socket_does_not_share_the_port():
    assert webhost.WebServer.allow_reuse_address is False


# ── 方法 ───────────────────────────────────────────────────────────────────

def test_api_methods_match_the_design_table_and_the_engine():
    m = webhost.api_methods()
    assert set(m) == METHODS_13
    assert set(engmod.API_NAMES) | {"state"} == METHODS_13
    for name in engmod.API_NAMES:                                              # 主機的參數名稱＝引擎的參數名稱
        host_params = [p for p in inspect.signature(getattr(webhost.WebApi, name)).parameters if p != "self"]
        eng_params = [p for p in inspect.signature(getattr(Engine, "api_" + name)).parameters if p != "self"]
        assert host_params == eng_params, name


def test_only_webapi_methods_can_be_called(server):
    host, r, _c, _s = server
    for name in ("nope", "_call", "__init__", "__class__", "engine", "web_state", "snapshot", "call", "%5Fcall", "step",
                 "_place", "api_start_grid"):
        st, body = api(host, name)
        assert st == 404 and body["ok"] is False, name
    assert r.eng.calls == []
    assert call(host, "POST", "/state", {}, {"X-GL-Token": "tok"})[0] == 404


def test_every_method_over_http_with_the_real_engine(server):
    """方法表的每個方法經 HTTP 打一次（帶權杖）：轉給真的引擎的參數原樣、回傳的格式照 DESIGN §13。"""
    host, r, _c, _s = server
    eng = r.eng
    login(host, r)

    def go(name, params):
        st, body = api(host, name, params)
        assert st == 200, (name, body)
        assert eng.calls[-1] == (name, params), name
        json.dumps(body, ensure_ascii=False, allow_nan=False)
        return body

    found = go("search", {"q": "TXF"})
    assert isinstance(found, list) and found and found[0]["kind"] == "future" and found[0]["root"] == "TXF"
    assert {"code", "name", "kind", "label"} <= set(found[0])
    stocks = go("search", {"q": "2317", "kind": "stock"})
    assert stocks and all(x["kind"] == "stock" for x in stocks) and stocks[0]["code"] == "2317"
    months = go("months", {"root": "TXF"})
    assert months and {"code", "month", "label", "last_trading_date"} <= set(months[0])
    r.feed("TXFL6", 23000)
    r.feed("2317", "180")
    pv = go("preview", {"spec": fut_spec("short")})
    for k in ("ok", "errors", "warnings", "levels", "step", "step_money", "price", "cell", "target", "q_max", "need",
              "per_grid_money", "notional_max"):
        assert k in pv, k
    assert pv["ok"] is True and pv["levels"][0] == {"k": 0, "price": "22000", "target": 0}
    bad = go("preview", {"spec": fut_spec("short", lower="25000")})
    assert bad["ok"] is False and bad["errors"]
    s1 = go("save_grid", {"spec": fut_spec("short", per_side=2)})
    assert s1["ok"] is True and s1["id"] == "0001" and s1["errors"] == []
    s2 = go("save_grid", {"spec": stock_spec(per_side=2)})
    assert s2["id"] == "0002"
    s3 = go("save_grid", {"spec": fut_spec("long", code="TMF")})
    assert s3["id"] == "0003"
    need = go("start_grid", {"id": "0001"})["need_confirm"]
    assert set(need) == {"token", "title", "lines"} and need["title"].startswith("開始 LG0001")
    assert go("start_grid", {"id": "0001", "confirm": need["token"]})["ok"] is True
    r.step(4)
    g = api(host, "state")[1]["grids"][0]
    assert g["status"] == "running" and g["q"] == 5 and g["working"]
    assert go("stop_grid", {"id": "0001"})["ok"] is True
    rs = go("resume_grid", {"id": "0002"})
    assert rs["ok"] is True and "msg" in rs
    need2 = go("start_grid", {"id": "0002"})
    if "need_confirm" in need2:
        assert go("start_grid", {"id": "0002", "confirm": need2["need_confirm"]["token"]})["ok"] is True
    r.step(4)
    ex = go("exit_grid", {"id": "0002"})["need_confirm"]
    assert ex["lines"][0].startswith("出場 5 張")
    assert go("exit_grid", {"id": "0002", "confirm": ex["token"]})["ok"] is True
    r.step(6)
    rs = go("reset_grid", {"id": "0001"})
    assert "need_confirm" in rs and any("帳上的部位不會動" in x for x in rs["need_confirm"]["lines"])
    cal = go("calibrate", {"id": "0001", "q": 5})
    assert cal["ok"] is True and "5" in cal["msg"]
    assert go("alert_action", {"alert_id": "nope", "action": "ok"})["ok"] is False
    a = eng._alert("測試提醒", "info")
    assert go("alert_action", {"alert_id": a["id"], "action": "ok"})["ok"] is True
    rp = go("read_positions", {"kind": "future"})
    assert rp["ok"] is True and isinstance(rp["lines"], list) and rp["lines"]
    qm = go("query_margin", {})
    assert qm["ok"] is True and isinstance(qm["lines"], list)
    gs = go("get_settings", {})
    assert gs["settings"] == {"order_cap": 1000, "acct_cap": 300, "acct_total_stop": 2000, "subs_total_cap": 185}
    ss = go("set_settings", {"settings": {"order_cap": 800}})
    assert ss["ok"] is True and ss["settings"]["order_cap"] == 800
    assert go("confirm_prod", {})["ok"] is True
    el = go("export_log", {})
    assert el["ok"] is True and Path(el["path"]).is_file() and zipfile.is_zipfile(el["path"])
    assert go("delete_grid", {"id": "0003"})["ok"] is True
    called = {n for n, _p in eng.calls}
    assert called == METHODS_13 - {"state"}                                    # 每個方法都打過


def test_parameters_not_given_are_not_forwarded(rig):
    host, r, _c = rig
    host.api.search(q="23")
    assert r.eng.calls[-1] == ("search", {"q": "23"})
    host.api.start_grid(id="0001", confirm=None)
    assert r.eng.calls[-1] == ("start_grid", {"id": "0001", "confirm": None})
    assert host.api.start_grid(id="0001", confirm=None)["ok"] is False        # 真的引擎：沒有這個網格


def test_bad_parameters_are_refused_in_plain_words(server):
    host, r, _c, _s = server
    st, body = api(host, "stop_grid", {"id": "0001", "force": True})
    assert st == 200 and body["ok"] is False and "參數不對" in body["error"] and "force" in body["error"]
    st, body = api(host, "query_margin", {"kind": "stock"})
    assert body["ok"] is False and "不用參數" in body["error"]
    assert r.eng.calls == []
    for raw in (b"[1, 2]", b'"abc"', b"12"):
        st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=raw)
        assert st == 400 and "物件" in json.loads(out)["error"], raw
    st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=b"{not json")
    assert st == 400 and "JSON" in json.loads(out)["error"]
    for raw in (b"", b"[]", b"null"):
        st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=raw)
        assert st == 200 and json.loads(out)["ok"] is True, raw
    # 引擎那邊也照自己的參數擋（主機以外的呼叫）
    assert r.eng.call("start_grid", idd="1")["ok"] is False


def test_state_is_the_engine_snapshot_plus_the_web_login(rig):
    host, r, _c = rig
    g1, g2 = two_grids(host, r)
    s = host.api.state()
    assert [g["id"] for g in s["grids"]] == [g1, g2] and s["grids"][1]["spec"]["kind"] == "stock"
    assert s["web"] == {"reachable": True, "logged_in": True, "env": "sim",
                        "accounts": {"stock": "98***02", "future": "91***98"}, "error": ""}
    assert "ident" not in json.dumps(s["web"]) and s["ver"] == engmod.VERSION
    snap = r.eng.snapshot()
    for k in snap:
        assert s[k] == snap[k], k                                             # 其他欄位＝引擎的快照
    s["grids"][0]["status"] = "x"                                             # 快照是複本
    assert r.eng.snapshot()["grids"][0]["status"] == "running"


def test_engine_timeout_means_unknown_result(rig):
    host, r, _c = rig
    eng = r.eng
    eng.CALL_TIMEOUT_S = 0.3
    eng.start()
    try:
        got = threading.Event()
        release = threading.Event()

        def hold():
            with eng._step_lock:
                got.set()
                release.wait(3)
        t = threading.Thread(target=hold)
        t.start()
        assert got.wait(2)
        res = host.api.start_grid(id="0001")
        release.set()
        t.join()
        assert res["ok"] is False and res["timeout"] is True and "結果不明" in res["error"] and "不要連按" in res["error"]
        assert eng.call("get_settings")["ok"] is True                         # 引擎執行緒照常
        eng.raise_on["resume_grid"] = ValueError("壞了")
        assert host.api.resume_grid(id="0002") == {"ok": False, "error": "壞了"}
        eng.raise_on["stop_grid"] = EngineError("等太久")
        assert host.api.stop_grid(id="0001")["timeout"] is True
    finally:
        eng.stop()


def test_engine_missing_reports_why_and_sends_nothing(tmp_path):
    host = webhost.WebHost(tmp_path, "http://127.0.0.1:1", token="t", port=TEST_PORT, client=FakeClient())
    host.engine_error = "程式核心還沒裝好或載入失敗（ModuleNotFoundError：x）"
    host.api = webhost.WebApi(host)
    s = host.api.state()
    assert s["ok"] is False and "還沒裝好" in s["error"] and "grids" not in s
    assert host.api.start_grid(id="0001") == {"ok": False, "error": host.engine_error}


def test_results_are_made_json_safe(rig):
    host, r, _c = rig
    g1, g2 = two_grids(host, r)
    outs = [host.api.state(), host.api.search(q="TX"), host.api.months(root="TXF"),
            host.api.preview(spec=fut_spec("short")), host.api.read_positions(kind="future"), host.api.query_margin(),
            host.api.get_settings(), host.api.exit_grid(id=g2), host.api.reset_grid(id=g1), host.api.export_log()]
    for o in outs:
        text = json.dumps(o, ensure_ascii=False, allow_nan=False)
        assert "Decimal(" not in text
    assert webhost.jsonable({"v": Decimal("1.50")}) == {"v": "1.50"}


# ── 看網頁版的登入：每次都交給引擎 ─────────────────────────────────────────────

def test_watch_hands_the_web_login_to_the_engine(rig):
    host, r, client = rig
    info = host.watch_once()
    assert len(r.eng.web) == 1 and r.eng.web[0] == info
    assert info["logged_in"] is True and info["env"] == "sim" and len(info["ident"]) == 16
    assert r.eng.snapshot()["connected"] is False                             # 引擎下一輪才連
    r.eng.step()
    s = r.eng.snapshot()
    assert s["connected"] is True and s["env"] == "sim"
    dump = json.dumps(r.eng.web) + json.dumps(s, ensure_ascii=False)
    assert "9800002" not in dump and "9100098" not in dump and "A123456789" not in dump
    host.watch_once()
    r.eng.step()
    assert len(r.eng.web) == 2 and r.factory_calls == ["sim"]                 # 同一個登入：不重連
    assert r.eng.calls == []
    saved = json.loads((r.data / "last_ctx.json").read_text("utf-8"))
    assert saved == {"env": "sim", "acct": info["ident"]}                     # 資料夾＝登入身分的雜湊


def test_watch_reports_env_account_and_login_changes(rig):
    host, r, client = rig
    g1, _g2 = two_grids(host, r)
    n_live = len(r.working("TXFL6"))
    client.simulation = False                                                 # 網頁版換成正式環境
    host.watch_once()
    r.eng.step()
    s = r.eng.snapshot()
    assert s["connected"] is False and s["need_prod_confirm"] is True and s["env"] == "prod"
    assert any("換了環境" in a["text"] and f"LG{g1}" in a["text"] for a in s["alerts"])
    assert len(r.working("TXFL6")) == n_live                                  # 委託不刪
    client.simulation = True
    client.accounts = [dict(STOCK_ACCT, account_id="9800777"), dict(FUT_ACCT)]   # 換了金鑰（別的帳戶）
    changed = host.watch_once()
    r.eng.step()
    s = r.eng.snapshot()
    assert s["connected"] is True and s["grids"] == [] and changed["ident"] != r.eng.web[0]["ident"]
    client.accounts = []                                                      # 登出
    host.watch_once()
    r.eng.step()
    host.watch_once()
    r.eng.step()
    s = r.eng.snapshot()
    assert s["connected"] is False and "還沒登入" in s["conn_text"]
    client.fail = webhost.ProbeError("連不上網頁版的伺服器")
    out = host.watch_once()
    r.eng.step()
    assert out["reachable"] is False and "啟動器" in r.eng.snapshot()["conn_text"]


def test_watch_survives_an_engine_error(rig):
    host, r, _c = rig

    def boom(info):
        raise RuntimeError("引擎壞了")

    r.eng.web_state = boom
    assert host.watch_once()["logged_in"] is True


# ── 整條接起來：主機＋引擎＋broker_http＋假伺服器 ───────────────────────────────

def test_full_stack_host_engine_broker_and_fake_sidecar(tmp_path):
    fs = FakeSidecar().start()
    clock = Clock(T0)
    prepare(fs, clock)
    eng = Engine(tmp_path / "data", fs.base, log=lambda m, l="info": None, clock=clock, calendar=trading_day)
    eng.RATE_1S, eng.RATE_10S = 1000, 10000
    host = webhost.WebHost(tmp_path / "host", fs.base, token="tok", port=TEST_PORT, ui_dir=tmp_path / "ui")
    host.engine = eng
    host.api = webhost.WebApi(host)
    write_ui(tmp_path / "ui")
    srv = webhost.WebServer(("127.0.0.1", 0), webhost.make_handler(host, webhost.api_methods(), lambda: None))
    host.set_port(srv.server_address[1])
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    try:
        info = host.watch_once()                                              # 主機問假伺服器的登入（不算帳務查詢）
        assert info["logged_in"] and info["env"] == "sim" and info["ident"]
        probe = [r for r in fs.requests if r["headers"].get("user-agent") == "gridlite-web"]
        assert [r["path"] for r in probe][:2] == ["/api/v1/info", "/api/v1/auth/accounts"]
        with pytest.raises(webhost.ProbeError) as err:
            webhost.SidecarProbe(fs.base).request("GET", "/api/v1/other")
        assert err.value.status == 404
        eng.step()                                                            # 引擎自己連（broker_http → 同一個假伺服器）
        st, s = api(host, "state")
        assert st == 200 and s["connected"] is True and s["web"]["logged_in"] is True
        st, r1 = api(host, "save_grid", {"spec": fut_spec("short", per_side=2)})
        assert r1["ok"] and r1["id"] == "0001"
        st, r2 = api(host, "start_grid", {"id": "0001"})
        st, r3 = api(host, "start_grid", {"id": "0001", "confirm": r2["need_confirm"]["token"]})
        assert r3["ok"] is True
        clock.advance(0.5)
        eng.step()
        bodies = fs.bodies("/api/v1/order/place_order")
        assert len(bodies) == 1 and bodies[0]["futures_order"]["custom_field"] == "LG0001"
        st, s = api(host, "state")
        g = s["grids"][0]
        assert g["status"] == "running" and g["working"][0]["role"] == "initial" and g["label"] == "大台 12月 做空"
        st, r4 = api(host, "stop_grid", {"id": "0001"})
        assert r4["ok"] is True
        clock.advance(0.5)
        eng.step()
        assert len(fs.bodies("/api/v1/order/cancel_order")) == 1
        assert not [r for r in fs.requests if r["path"].startswith("/api/v1/portfolio/margin")]
    finally:
        srv.shutdown()
        srv.server_close()
        eng.stop()
        fs.stop()


def test_main_runs_the_real_engine_until_shutdown(tmp_path, monkeypatch):
    """webhost.main() 帶真的引擎（預設的 broker_http）跑起來：/health、帶權杖的 state、看網頁版登入後引擎連上假伺服器，
    POST /api/__shutdown 之後 main 正常結束（結束碼 0），引擎與券商連線都關掉。"""
    fs = FakeSidecar().start()
    prepare(fs, Clock(T0))
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    monkeypatch.setenv("GRIDLITE_TOKEN", "tok-main")
    monkeypatch.setattr(webhost, "WATCH_EVERY_S", 0.1)
    data = tmp_path / "data"
    out: dict = {}

    def run():
        out["code"] = webhost.main(["--port", str(port), "--data", str(data), "--sidecar", fs.base, "--quiet"])

    t = threading.Thread(target=run, daemon=True)
    t.start()
    try:
        ok = False
        for _ in range(100):
            try:
                st, _hd, body = call(None, "GET", "/health", port=port)
                ok = st == 200
                break
            except OSError:
                time.sleep(0.05)
        assert ok
        assert api(None, "state", token="bad", port=port)[0] == 403
        connected = False
        for _ in range(100):
            st, snap = api(None, "state", token="tok-main", port=port)
            if snap.get("connected"):
                connected = True
                break
            time.sleep(0.05)
        assert connected, snap
        assert snap["env"] == "sim" and snap["web"]["logged_in"] is True
        st, r = api(None, "get_settings", token="tok-main", port=port)
        assert r["settings"]["order_cap"] == 1000
        assert fs.wait_connected("order_event")
        st, r = api(None, "__shutdown", token="tok-main", port=port)
        assert r["ok"] is True
        t.join(8)
        assert not t.is_alive() and out.get("code") == 0
        assert not [x for x in threading.enumerate() if x.name == "glite-engine" and x.is_alive()]
        assert list((data / "logs").glob("*.log"))                            # main 的日誌寫在資料夾裡
    finally:
        fs.stop()
        from glite import log as glog
        glog.setup(None)                                                      # 日誌不再寫到這個暫存資料夾


# ── 結束、啟動 ─────────────────────────────────────────────────────────────

def test_shutdown_needs_the_token(server):
    host, _r, _c, shut = server
    assert call(host, "POST", "/api/__shutdown", {})[0] == 403
    assert not shut.is_set()
    st, body = api(host, "__shutdown")
    assert st == 200 and body["ok"] is True
    assert shut.wait(2)


def test_make_engine_builds_and_starts_the_real_engine(tmp_path, monkeypatch):
    eng, err = webhost.make_engine(tmp_path, "http://127.0.0.1:1")
    try:
        assert err == "" and isinstance(eng, Engine)
        assert eng._thread is not None and eng._thread.is_alive()
        assert eng.call("get_settings")["ok"] is True                         # 走佇列、在引擎執行緒上跑
        assert eng.snapshot()["connected"] is False                           # 沒有 web_state 就不連
    finally:
        eng.stop()
    assert not eng._thread.is_alive()

    def boom(self):
        raise RuntimeError("起不來")

    monkeypatch.setattr(Engine, "start", boom)
    eng2, err2 = webhost.make_engine(tmp_path / "b", "x")
    assert eng2 is None and "啟動失敗" in err2 and "起不來" in err2


def test_second_host_on_the_same_folder_exits_with_code_3(tmp_path):
    data = tmp_path / "data"
    data.mkdir()
    inst = webhost.single_instance("web", data)
    assert inst.acquire()
    try:
        assert webhost.main(["--data", str(data), "--quiet", "--port", str(TEST_PORT)]) == 3
    finally:
        inst.release()
    assert not [x for x in threading.enumerate() if x.name == "glite-engine" and x.is_alive()]   # 沒有開引擎


def test_engine_lock_keeps_a_second_engine_off_the_same_account_folder(tmp_path):
    """同一個資料夾、同一個帳戶：第二個引擎不連（單一實例鎖），畫面寫原因。"""
    a = Rig(tmp_path)
    a.login()
    b = Rig(tmp_path, data=a.data)
    try:
        b.login()
        s = b.snap()
        assert s["connected"] is False and "另一個" in s["conn_text"]
    finally:
        b.eng.stop()
        a.eng.stop()
