"""網頁版主機（webhost.py）：權杖、Host、Origin、本文上限、Connection: close、只收 WebApi 的方法與參數名稱、方法轉給引擎
（engine.call）、state 回引擎的快照、每次看網頁版的登入都交給引擎（web_state，帳號遮碼、不帶身分證字號）、/health、畫面與主題、
畫面檔白名單、/gridlite 前綴、引擎逾時與沒裝好、啟動參數、同一個資料夾只准一份（結束碼 3）。

引擎一律用 tests/fake_engine.py；伺服器綁 127.0.0.1 的隨機埠；看網頁版登入用假的用戶端或綁隨機埠的假伺服器。不連外網、不連正式埠。
"""
from __future__ import annotations

import http.client
import http.server
import json
import socket
import socketserver
import sys
import threading
import types
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
for p in (ROOT, ROOT / "tests"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

import webhost  # noqa: E402
from fake_engine import FakeEngine  # noqa: E402

TEST_PORT = 39446          # 只當成 Host 標頭的字（不會綁這個埠；伺服器一律綁隨機埠）
FORBIDDEN = frozenset({21322, 5173, 21330, 21340, 21342, 21344, 21346, 8765})
STOCK_ACCT = {"account_type": "S", "person_id": "A123456789", "broker_id": "9A9i", "account_id": "9800002", "signed": True}
FUT_ACCT = {"account_type": "F", "person_id": "A123456789", "broker_id": "F002000", "account_id": "9100098", "signed": True}
METHODS_13 = {"state", "search", "months", "preview", "save_grid", "delete_grid", "start_grid", "stop_grid", "resume_grid",
              "exit_grid", "reset_grid", "calibrate", "alert_action", "read_positions", "query_margin", "get_settings",
              "set_settings", "confirm_prod", "export_log"}


@pytest.fixture(autouse=True)
def _guard(monkeypatch, tmp_path_factory):
    """conftest 還沒好之前也一樣：只准連 127.0.0.1 的非正式埠、不准綁正式埠；LOCALAPPDATA 換暫存；拿掉本模組的環境變數。"""
    real_connect, real_bind = socket.socket.connect, socket.socket.bind

    def connect(self, addr, *a, **k):
        host, port = (addr[0], addr[1]) if isinstance(addr, tuple) else (addr, None)
        if host not in ("127.0.0.1", "localhost", "::1") or port in FORBIDDEN:
            raise RuntimeError(f"測試不准連 {addr}")
        return real_connect(self, addr, *a, **k)

    def bind(self, addr, *a, **k):
        if isinstance(addr, tuple) and len(addr) >= 2 and addr[1] in FORBIDDEN:
            raise RuntimeError(f"測試不准綁 {addr}")
        return real_bind(self, addr, *a, **k)

    monkeypatch.setattr(socket.socket, "connect", connect)
    monkeypatch.setattr(socket.socket, "bind", bind)
    monkeypatch.setattr(socketserver.TCPServer, "allow_reuse_address", False)
    monkeypatch.setattr(http.server.HTTPServer, "allow_reuse_address", False)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path_factory.getbasetemp() / "localappdata"))
    for k in ("GRIDLITE_TOKEN", "GRIDLITE_PORT"):
        monkeypatch.delenv(k, raising=False)
    yield


class FakeClient:
    """假的網頁版伺服器用戶端（webhost.SidecarProbe 的介面）。"""

    def __init__(self) -> None:
        self.simulation = True
        self.accounts = [dict(FUT_ACCT), dict(STOCK_ACCT)]
        self.fail: Exception | None = None
        self.instance = "inst-1"
        self.calls: list[tuple[str, str]] = []

    def request(self, method, path, *, timeout=5.0):
        self.calls.append((method, path))
        if self.fail is not None:
            raise self.fail
        if path == "/api/v1/info":
            return {"name": "fake", "simulation": self.simulation, "instance_id": self.instance}
        if path == "/api/v1/auth/accounts":
            return [dict(a) for a in self.accounts]
        raise webhost.ProbeError("沒有這個網址", status=404)


@pytest.fixture()
def rig(tmp_path):
    client = FakeClient()
    host = webhost.WebHost(tmp_path, "http://127.0.0.1:1", token="tok", port=TEST_PORT, allow_hosts=("127.0.0.1:5173",),
                           client=client, ui_dir=tmp_path / "ui")
    eng = FakeEngine(tmp_path)
    host.engine = eng
    host.api = webhost.WebApi(host)
    return host, eng, client


@pytest.fixture()
def server(rig, tmp_path):
    host, eng, client = rig
    ui = tmp_path / "ui"
    ui.mkdir()
    (ui / "index.html").write_text('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="app.css">'
                                   "</head><body></body></html>", encoding="utf-8")
    (ui / "app.js").write_text("console.log(1)", encoding="utf-8")
    (ui / "web-theme.js").write_text("window.__theme = 1;", encoding="utf-8")
    (ui / "secret.txt").write_text("no", encoding="utf-8")
    shut = threading.Event()
    srv = webhost.WebServer(("127.0.0.1", 0), webhost.make_handler(host, webhost.api_methods(), shut.set))
    host.set_port(srv.server_address[1])
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    yield host, eng, client, shut
    srv.shutdown()
    srv.server_close()


def call(host, method, path, body=None, headers=None, raw=None):
    c = http.client.HTTPConnection("127.0.0.1", host.port, timeout=5)
    h = {"Host": f"127.0.0.1:{host.port}", "Content-Type": "application/json", **(headers or {})}
    data = raw if raw is not None else (None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8"))
    c.request(method, path, body=data, headers=h)
    r = c.getresponse()
    out = r.read()
    c.close()
    return r.status, dict(r.getheaders()), out


def api(host, name, params=None, headers=None):
    st, _hd, body = call(host, "POST", f"/api/{name}", {} if params is None else params, {"X-GL-Token": "tok", **(headers or {})})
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


# ── 畫面、/health、靜態檔 ───────────────────────────────────────────────────

def test_page_has_the_token_bridge_csp_and_theme(server):
    host, _eng, _c, _s = server
    for path in ("/", "/gridlite/", "/gridlite", "/index.html"):
        st, hd, body = call(host, "GET", path)
        html = body.decode("utf-8")
        assert st == 200, path
        csp = hd.get("Content-Security-Policy", "")
        assert "frame-ancestors 'self'" in csp and "http://127.0.0.1:5173" in csp
        assert "window.GL_WEB" in html and '"tok"' in html and "X-GL-Token" in html
        assert "disclaimer_short:" in html and "risk_short:" in html
        # 主題變數在樣式表之前設好（畫面出來時就是網頁版的配色）；權杖寫在頁面裡，不經過網頁版
        assert html.index("window.__theme") < html.index('rel="stylesheet"')
        assert html.index("window.GL_WEB") < html.index('rel="stylesheet"')


def test_page_scripts_escape_html_and_line_separators(tmp_path, monkeypatch):
    monkeypatch.setattr(webhost, "DISCLAIMER", "a</script><b>" + chr(0x2028) + "c")
    host = webhost.WebHost(tmp_path, "http://127.0.0.1:1", token="t", port=TEST_PORT, client=FakeClient(),
                           ui_dir=tmp_path / "none")
    html = host.page().decode("utf-8")
    assert "</script><b>" not in html and chr(0x2028) not in html
    assert "還沒裝好" in html and "window.GL_WEB" in html


def test_health_says_who_it_is(server):
    host, _eng, _c, _s = server
    for path in ("/health", "/gridlite/health"):
        st, _hd, body = call(host, "GET", path)
        got = json.loads(body)
        assert st == 200 and got["app"] == "gridlite-web" and got["ok"] is True
        assert isinstance(got["pid"], int) and "version" in got


def test_static_files_are_whitelisted(server):
    host, _eng, _c, _s = server
    st, hd, body = call(host, "GET", "/app.js")
    assert st == 200 and body == b"console.log(1)" and hd["Content-Type"].startswith("text/javascript")
    assert call(host, "GET", "/gridlite/ui/app.js")[0] == 200
    assert call(host, "GET", "/gridlite/app.js")[0] == 200
    for bad in ("/secret.txt", "/../webhost.py", "/ui/..%2Fwebhost.py", "/webhost.py", "/ui/../webhost.py", "/.env"):
        assert call(host, "GET", bad)[0] == 404, bad


# ── 安全 ───────────────────────────────────────────────────────────────────

def test_api_needs_the_token(server):
    host, eng, _c, _s = server
    assert call(host, "POST", "/api/state", {})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-GL-Token": "bad"})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-CT-Token": "tok"})[0] == 403          # 別的模組的標頭不算
    st, body = api(host, "state")
    assert st == 200 and body["ok"] is True and len(body["grids"]) == 2
    assert eng.calls == []                                                            # state 直接讀快照、不排隊


def test_non_ascii_token_is_just_rejected(server):
    host, _eng, _c, _s = server
    req = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\n").encode("ascii") \
        + "X-GL-Token: 權杖\r\n".encode("utf-8") + b"Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
    out = raw_http(host.port, req)
    assert b" 403 " in out.split(b"\r\n", 1)[0]


def test_host_header_must_be_local(server):
    host, _eng, _c, _s = server
    assert call(host, "GET", "/", headers={"Host": "evil.example"})[0] == 403
    assert call(host, "GET", "/health", headers={"Host": "127.0.0.1:9"})[0] == 403
    assert call(host, "POST", "/api/state", {}, {"X-GL-Token": "tok", "Host": "evil.example:80"})[0] == 403
    st, _hd, _b = call(host, "POST", "/api/state", {}, {"X-GL-Token": "tok", "Host": "127.0.0.1:5173"})
    assert st == 200                                                                  # 啟動器轉送時 Host 是網頁版的


def test_origin_must_be_local(server):
    host, _eng, _c, _s = server
    for bad in ("http://evil.example", "null", "file://", "http://127.0.0.1:9"):
        assert api(host, "state", headers={"Origin": bad})[0] == 403, bad
    assert api(host, "state", headers={"Origin": "http://127.0.0.1:5173"})[0] == 200
    assert api(host, "state", headers={"Origin": f"http://localhost:{host.port}"})[0] == 200


def test_too_big_body_is_refused_and_closed(server):
    host, _eng, _c, _s = server
    for n in (webhost.MAX_BODY + 1, "abc", -5):
        req = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
               f"Content-Type: application/json\r\nContent-Length: {n}\r\n\r\n{{}}").encode("ascii")
        out = raw_http(host.port, req)
        head = out.split(b"\r\n\r\n", 1)[0].decode("latin-1")
        assert " 413 " in head.splitlines()[0] and "Connection: close" in head, n
    assert webhost.MAX_BODY == 4 * 1024 * 1024


def test_chunked_body_is_refused_and_closed(server):
    host, _eng, _c, _s = server
    req = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
           "Content-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n2\r\n{}\r\n0\r\n\r\n").encode("ascii")
    head = raw_http(host.port, req).split(b"\r\n\r\n", 1)[0].decode("latin-1")
    assert " 411 " in head.splitlines()[0] and "Connection: close" in head


def test_rejected_request_closes_the_connection(server):
    host, _eng, _c, _s = server
    bad = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: bad\r\n"
           "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}").encode("ascii")
    good = (f"POST /api/state HTTP/1.1\r\nHost: 127.0.0.1:{host.port}\r\nX-GL-Token: tok\r\n"
            "Content-Type: application/json\r\nContent-Length: 2\r\n\r\n{}").encode("ascii")
    out = raw_http(host.port, bad + good)
    head = out.split(b"\r\n\r\n", 1)[0].decode("latin-1")
    assert " 403 " in head.splitlines()[0] and "Connection: close" in head
    assert out.count(b"HTTP/1.1 ") == 1


def test_server_socket_does_not_share_the_port(server):
    assert webhost.WebServer.allow_reuse_address is False


# ── 方法 ───────────────────────────────────────────────────────────────────

def test_api_methods_are_exactly_the_design_table():
    m = webhost.api_methods()
    assert set(m) == METHODS_13
    assert not [n for n in m if n.startswith("_")]


def test_only_webapi_methods_can_be_called(server):
    host, eng, _c, _s = server
    for name in ("nope", "_call", "__init__", "__class__", "engine", "web_state", "snapshot", "call", "%5Fcall"):
        st, body = api(host, name)
        assert st == 404 and body["ok"] is False, name
    assert eng.calls == []
    assert call(host, "POST", "/state", {}, {"X-GL-Token": "tok"})[0] == 404          # 不是 /api/ 底下


def test_methods_are_forwarded_to_the_engine(server):
    host, eng, _c, _s = server
    spec = {"kind": "future", "code": "TXF", "upper": "24400", "lower": "22400", "grids": 10, "lots": 1, "keep": 0}
    cases = [
        ("search", {"q": "台積", "kind": "stock"}), ("search", {"q": "TX"}), ("months", {"root": "TXF"}),
        ("preview", {"spec": spec}), ("save_grid", {"spec": spec}), ("start_grid", {"id": "0001"}),
        ("start_grid", {"id": "0001", "confirm": "tok-start-0001"}), ("stop_grid", {"id": "0001"}),
        ("resume_grid", {"id": "0002"}), ("exit_grid", {"id": "0002"}), ("reset_grid", {"id": "0002", "confirm": "x"}),
        ("calibrate", {"id": "0002", "q": 3}), ("alert_action", {"alert_id": "a1", "action": "ignore"}),
        ("read_positions", {"kind": "future"}), ("query_margin", {}), ("get_settings", {}),
        ("set_settings", {"settings": {"order_cap": 800}}), ("confirm_prod", {}), ("export_log", {}),
        ("delete_grid", {"id": "0003"}),
    ]
    for name, params in cases:
        st, body = api(host, name, params)
        assert st == 200, name
        assert eng.calls[-1] == (name, params), name
        assert body is not None
    # 回覆原樣給畫面：清單、need_confirm、結果
    assert isinstance(api(host, "search", {"q": "TX"})[1], list)
    need = api(host, "exit_grid", {"id": "0001"})[1]["need_confirm"]
    assert need["token"] == "tok-exit-0001" and need["lines"]
    assert api(host, "exit_grid", {"id": "0001", "confirm": need["token"]})[1]["ok"] is True


def test_parameters_not_given_are_not_forwarded(rig):
    host, eng, _c = rig
    host.api.search(q="23")
    assert eng.calls[-1] == ("search", {"q": "23"})                                 # kind 沒給：不轉（引擎用自己的預設）
    host.api.start_grid(id="0001", confirm=None)
    assert eng.calls[-1] == ("start_grid", {"id": "0001", "confirm": None})         # 給了 null：照轉


def test_bad_parameters_are_refused_in_plain_words(server):
    host, eng, _c, _s = server
    st, body = api(host, "stop_grid", {"id": "0001", "force": True})
    assert st == 200 and body["ok"] is False and "參數不對" in body["error"] and "force" in body["error"]
    st, body = api(host, "query_margin", {"kind": "stock"})
    assert body["ok"] is False and "不用參數" in body["error"]
    assert eng.calls == []
    for raw in (b"[1, 2]", b'"abc"', b"12"):
        st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=raw)
        assert st == 400 and "物件" in json.loads(out)["error"], raw
    st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=b"{not json")
    assert st == 400 and "JSON" in json.loads(out)["error"]
    for raw in (b"", b"[]", b"null"):                                                 # 空的當成沒有參數
        st, _hd, out = call(host, "POST", "/api/state", headers={"X-GL-Token": "tok"}, raw=raw)
        assert st == 200 and json.loads(out)["ok"] is True, raw


def test_state_is_the_engine_snapshot_plus_the_web_login(rig):
    host, eng, _c = rig
    host.poll_sidecar()
    s = host.api.state()
    assert s["grids"][0]["id"] == "0001" and s["grids"][1]["spec"]["kind"] == "stock"
    assert s["web"] == {"reachable": True, "logged_in": True, "env": "sim",
                        "accounts": {"stock": "98***02", "future": "91***98"}, "error": ""}
    assert "ident" not in json.dumps(s["web"])
    assert eng.snap["grids"][0]["status"] == "running"                               # 快照是複本
    s["grids"][0]["status"] = "x"
    assert eng.snap["grids"][0]["status"] == "running"


def test_engine_timeout_means_unknown_result(rig):
    host, eng, _c = rig

    class EngineError(Exception):
        pass

    eng.raise_on["start_grid"] = EngineError("等了 10 秒")
    r = host.api.start_grid(id="0001")
    assert r["ok"] is False and r["timeout"] is True and "結果不明" in r["error"] and "不要連按" in r["error"]
    eng.raise_on["stop_grid"] = TimeoutError()
    assert host.api.stop_grid(id="0001")["timeout"] is True
    eng.raise_on["resume_grid"] = ValueError("壞了")
    r = host.api.resume_grid(id="0002")
    assert r == {"ok": False, "error": "壞了"}                                       # 其他錯誤：照原因回，不丟例外


def test_engine_missing_reports_why_and_sends_nothing(tmp_path):
    host = webhost.WebHost(tmp_path, "http://127.0.0.1:1", token="t", port=TEST_PORT, client=FakeClient())
    host.engine_error = "程式核心還沒裝好或載入失敗（ModuleNotFoundError：x）"
    host.api = webhost.WebApi(host)
    s = host.api.state()
    assert s["ok"] is False and "還沒裝好" in s["error"] and "grids" not in s
    assert host.api.start_grid(id="0001") == {"ok": False, "error": host.engine_error}
    host.engine_error = ""
    assert "程式核心沒有在跑" in host.api.preview(spec={})["error"]


def test_results_are_made_json_safe(rig):
    host, eng, _c = rig
    from decimal import Decimal

    eng._c_query_margin = lambda: {"ok": True, "v": Decimal("1.50"), "bad": float("nan"), "s": {1, 2}}
    r = host.api.query_margin()
    assert r["v"] == "1.50" and r["bad"] is None and sorted(r["s"]) == [1, 2]
    json.dumps(r, allow_nan=False)


# ── 看網頁版的登入：每次都交給引擎 ─────────────────────────────────────────────

def test_watch_hands_the_web_login_to_the_engine(rig):
    host, eng, client = rig
    info = host.watch_once()
    assert len(eng.web) == 1 and eng.web[0] == info
    assert info["logged_in"] is True and info["env"] == "sim" and info["why"] == ""
    assert info["accounts"] == {"stock": "98***02", "future": "91***98"}               # 證券＋期貨兩種帳戶都看，帳號遮碼
    assert info["instance"] == "inst-1" and len(info["ident"]) == 16
    dump = json.dumps(eng.web)
    assert "9800002" not in dump and "9100098" not in dump and "A123456789" not in dump
    host.watch_once()
    assert len(eng.web) == 2                                                          # 每次看都交（換不換由引擎判斷）
    assert eng.calls == []


def test_watch_reports_env_account_and_login_changes(rig):
    host, eng, client = rig
    first = host.watch_once()
    client.simulation = False
    assert host.watch_once()["env"] == "prod"
    client.accounts = [dict(STOCK_ACCT, account_id="9800777"), dict(FUT_ACCT)]
    changed = host.watch_once()
    assert changed["ident"] != first["ident"]                                         # 換帳戶：雜湊不一樣（遮碼後可能一樣）
    client.accounts = [dict(STOCK_ACCT)]
    only = host.watch_once()
    assert only["accounts"] == {"stock": "98***02", "future": None} and only["logged_in"] is True
    client.accounts = []
    out = host.watch_once()
    assert out["logged_in"] is False and out["reachable"] is True and "還沒登入" in out["why"] and out["ident"] == ""
    client.fail = webhost.ProbeError("Unauthorized", status=401)
    out = host.watch_once()
    assert out["logged_in"] is False and out["reachable"] is True and out["why"] == "Unauthorized"
    client.fail = webhost.ProbeError("連不上網頁版的伺服器")
    out = host.watch_once()
    assert out["reachable"] is False and "啟動器" in out["why"]
    assert len(eng.web) == 7


def test_watch_survives_an_engine_error(rig):
    host, eng, _c = rig

    def boom(info):
        raise RuntimeError("引擎壞了")

    eng.web_state = boom
    assert host.watch_once()["logged_in"] is True                                     # 不讓看登入的執行緒停掉


class _FakeSidecarHandler(http.server.BaseHTTPRequestHandler):
    seen: list = []

    def log_message(self, *a):
        return

    def do_GET(self):  # noqa: N802
        type(self).seen.append((self.path, self.headers.get("User-Agent")))
        if self.path == "/api/v1/info":
            body = {"name": "fake", "simulation": True, "instance_id": "inst-9"}
        elif self.path == "/api/v1/auth/accounts":
            body = [STOCK_ACCT, FUT_ACCT]
        else:
            self.send_response(503)
            data = json.dumps({"message": "網頁版還沒登入"}).encode("utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        data = json.dumps(body).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("x-shioaji-instance", "inst-9")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def test_probe_reads_a_fake_sidecar_over_http(tmp_path):
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _FakeSidecarHandler)
    threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
    try:
        base = f"http://127.0.0.1:{srv.server_address[1]}"
        host = webhost.WebHost(tmp_path, base, token="t", port=TEST_PORT)
        eng = FakeEngine(tmp_path)
        host.engine = eng
        info = host.watch_once()
        assert info["logged_in"] is True and info["env"] == "sim" and info["instance"] == "inst-9"
        assert eng.web[-1]["accounts"] == {"stock": "98***02", "future": "91***98"}
        assert [p for p, _ua in _FakeSidecarHandler.seen] == ["/api/v1/info", "/api/v1/auth/accounts"]
        assert all(ua == "gridlite-web" for _p, ua in _FakeSidecarHandler.seen)
        with pytest.raises(webhost.ProbeError) as e:
            webhost.SidecarProbe(base).request("GET", "/api/v1/other")
        assert e.value.status == 503 and e.value.message == "網頁版還沒登入"
    finally:
        srv.shutdown()
        srv.server_close()


def test_login_ident_only_changes_with_the_login():
    a = webhost.login_ident([STOCK_ACCT, FUT_ACCT])
    assert a == webhost.login_ident([FUT_ACCT, dict(STOCK_ACCT, signed=False)])      # 順序、其他欄位不算
    assert a != webhost.login_ident([STOCK_ACCT, dict(FUT_ACCT, account_id="9100099")])
    assert a != webhost.login_ident([dict(STOCK_ACCT, person_id="B123456789"), FUT_ACCT])
    assert webhost.login_ident([]) == "" and webhost.login_ident([{"account_type": "H"}]) == ""
    assert webhost.mask_id("9800002") == "98***02" and webhost.mask_id("123") == "***"


# ── 結束、啟動 ─────────────────────────────────────────────────────────────

def test_shutdown_needs_the_token(server):
    host, _eng, _c, shut = server
    assert call(host, "POST", "/api/__shutdown", {})[0] == 403
    assert not shut.is_set()
    st, body = api(host, "__shutdown")
    assert st == 200 and body["ok"] is True
    assert shut.wait(2)


def test_default_port_sidecar_and_data_folder(monkeypatch, tmp_path):
    a = webhost.parse_args([])
    assert a.port == 21346 and a.sidecar == "http://127.0.0.1:5173" and a.allow_host == "127.0.0.1:5173,localhost:5173"
    assert a.parent_pid == 0 and a.quiet is False and a.data == ""
    monkeypatch.setenv("GRIDLITE_PORT", "23456")
    assert webhost.parse_args([]).port == 23456
    monkeypatch.setenv("GRIDLITE_PORT", "abc")
    assert webhost.parse_args([]).port == 21346
    b = webhost.parse_args(["--port", "1", "--data", "D:\\x", "--sidecar", "http://127.0.0.1:2", "--parent-pid", "9", "--quiet"])
    assert (b.port, b.data, b.sidecar, b.parent_pid, b.quiet) == (1, "D:\\x", "http://127.0.0.1:2", 9, True)
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    assert webhost.default_data_dir() == tmp_path / "shioaji-pro-web" / "custom" / "gridlite"
    assert webhost.APP_ID == "gridlite-web" and webhost.TOKEN_HEADER == "X-GL-Token" and webhost.TOKEN_ENV == "GRIDLITE_TOKEN"


def test_second_host_on_the_same_folder_exits_with_code_3(tmp_path, monkeypatch):
    data = tmp_path / "data"
    data.mkdir()
    inst = webhost.single_instance("web", data)
    assert inst.acquire()
    monkeypatch.setattr(webhost, "make_engine", lambda *a, **k: (_ for _ in ()).throw(AssertionError("不該開引擎")))
    try:
        assert webhost.main(["--data", str(data), "--quiet", "--port", str(TEST_PORT)]) == 3
    finally:
        inst.release()
    other = webhost.single_instance("web", tmp_path / "other")                        # 別的資料夾可以
    assert other.acquire()
    other.release()


def test_fallback_mutex_matches_the_store_naming(tmp_path):
    m = webhost._Mutex("web", tmp_path)
    assert m.mutex_name.startswith("Local" + chr(92) + "gridlite_") and m.mutex_name.endswith("_web")
    assert m.acquire() and m.acquire()
    other = webhost._Mutex("web", tmp_path)
    assert not other.acquire()
    m.release()
    assert other.acquire()
    other.release()


def test_make_engine_uses_the_engine_interface(monkeypatch, tmp_path):
    made = {}

    class Engine(FakeEngine):
        def __init__(self, data_dir, sidecar, *, log, broker_factory=None, clock=None):
            super().__init__(data_dir, sidecar, log=log)
            made.update(data=data_dir, sidecar=sidecar, log=log)

    mod = types.ModuleType("glite.engine")
    mod.Engine = Engine
    monkeypatch.setitem(sys.modules, "glite.engine", mod)
    eng, err = webhost.make_engine(tmp_path, "http://127.0.0.1:2")
    assert err == "" and eng.started is True
    assert made["data"] == tmp_path and made["sidecar"] == "http://127.0.0.1:2"
    log = made["log"]
    log("一行", "info")
    log.log("兩行", "warn")
    log.warn("三行")                                                                   # 函式、物件兩種叫法都通

    class Broken(FakeEngine):
        def start(self):
            raise RuntimeError("起不來")

    mod.Engine = Broken
    eng, err = webhost.make_engine(tmp_path, "x")
    assert eng is None and "啟動失敗" in err and "起不來" in err


def test_make_engine_reports_a_missing_engine(monkeypatch, tmp_path):
    monkeypatch.setitem(sys.modules, "glite.engine", None)
    eng, err = webhost.make_engine(tmp_path, "x")
    assert eng is None and "還沒裝好或載入失敗" in err


def test_names_have_defaults_without_the_package():
    assert webhost.APP_NAME == "gridlite" and webhost.APP_ZH == "簡易蛛網"
    assert webhost.DISCLAIMER and webhost.RISK_NOTE and webhost.VERSION and webhost.DISCLAIMER_SHORT and webhost.RISK_SHORT
    import glite

    if getattr(glite, "RISK_NOTICE", None):                                           # 套件有寫就用套件的（不用主機的預設）
        assert webhost.RISK_NOTE == glite.RISK_NOTICE and webhost.VERSION == glite.VERSION
