"""測試一律不連網、不登入、不碰交易機上真的在跑的程式。

- 連線只放行 127.0.0.1／localhost／::1（tests/fake_sidecar.py 的假伺服器、主機的測試），而且**不准連 FORBIDDEN_PORTS**
  （shioaji server、網頁、啟動器、別的模組、本模組正式的埠）；也不准綁這些埠。
- 假伺服器一律綁 127.0.0.1 的隨機埠（埠號 0）；socketserver／http.server 的 allow_reuse_address 測試期間一律關掉
  （Windows 的 SO_REUSEADDR 會讓兩個程式共用同一個埠，可能搶到真的伺服器的連線）。
- %LOCALAPPDATA% 換成暫存資料夾（paths.data_dir() 的退路不會建到真的資料夾）；本模組的環境變數（GRIDLITE_SIDECAR＝
  broker_http 的預設伺服器、GRIDLITE_BIDASK_STREAM、GRIDLITE_TOKEN、GRIDLITE_PORT）拿掉。
- 除權息、休市表的預設連線（urllib）整個測試期間換成會丟錯的假函式：就算哪個測試留下的背景執行緒在 monkeypatch 還原之後
  才去查，也連不到證交所／櫃買中心。要測連線流程的測試自己 monkeypatch。
- 亂數壓力測試（多個種子）標 @pytest.mark.slow，設環境變數 GLITE_SLOW=1 才跑；fixture `seeds` 平常給少量種子、GLITE_SLOW=1 給很多。
"""
import http.server
import os
import socket
import socketserver
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent
for _p in (ROOT, ROOT / "tests"):
    if str(_p) not in sys.path:
        sys.path.insert(0, str(_p))

LOCAL_HOSTS = ("127.0.0.1", "localhost", "::1")
# 交易機上真的在跑的：21322 shioaji server、5173 網頁、21330 啟動器控制、21340／21342／21344 別的模組、
# 21346 本模組正式的埠、8765
FORBIDDEN_PORTS = frozenset({21322, 5173, 21330, 21340, 21342, 21344, 21346, 8765})
ENV_KEYS = ("GRIDLITE_SIDECAR", "GRIDLITE_BIDASK_STREAM", "GRIDLITE_TOKEN", "GRIDLITE_PORT")

SLOW = os.environ.get("GLITE_SLOW") == "1"


def _host_port(addr):
    if isinstance(addr, tuple) and len(addr) >= 2:
        return addr[0], addr[1]
    return addr, None


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    real_connect = socket.socket.connect
    real_connect_ex = socket.socket.connect_ex
    real_bind = socket.socket.bind

    def _check(addr):
        host, port = _host_port(addr)
        if host not in LOCAL_HOSTS:
            raise RuntimeError("測試不准連網")
        if isinstance(port, int) and port in FORBIDDEN_PORTS:
            raise RuntimeError(f"測試不准連交易機上真的在跑的程式（{host}:{port}）")

    def guard(self, addr, *a, **k):
        _check(addr)
        return real_connect(self, addr, *a, **k)

    def guard_ex(self, addr, *a, **k):
        _check(addr)
        return real_connect_ex(self, addr, *a, **k)

    def bind_guard(self, addr, *a, **k):
        _host, port = _host_port(addr)
        if isinstance(port, int) and port in FORBIDDEN_PORTS:
            raise RuntimeError(f"測試不准綁交易機在用的埠 {port}（用埠號 0＝隨機埠）")
        return real_bind(self, addr, *a, **k)

    monkeypatch.setattr(socket.socket, "connect", guard)
    monkeypatch.setattr(socket.socket, "connect_ex", guard_ex)
    monkeypatch.setattr(socket.socket, "bind", bind_guard)
    monkeypatch.setattr(socketserver.TCPServer, "allow_reuse_address", False)
    monkeypatch.setattr(http.server.HTTPServer, "allow_reuse_address", False)
    yield


@pytest.fixture(autouse=True)
def _safe_env(monkeypatch, tmp_path_factory):
    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path_factory.getbasetemp() / "localappdata"))
    for k in ENV_KEYS:
        monkeypatch.delenv(k, raising=False)
    yield


@pytest.fixture(autouse=True, scope="session")
def _no_public_data_network():
    """除權息（exrights._urllib_http）、休市表（calendar_tw._http_get_json）的連線整個測試期間都丟錯。"""
    from glite import calendar_tw, exrights

    def blocked_ex(method, url, form=None):
        raise OSError(f"測試不連網：{method} {url}")

    def blocked_cal(url, timeout):
        raise OSError(f"測試不連網：{url}")

    real_ex, real_cal = exrights._urllib_http, calendar_tw._http_get_json
    exrights._urllib_http = blocked_ex
    calendar_tw._http_get_json = blocked_cal
    yield
    exrights._urllib_http = real_ex
    calendar_tw._http_get_json = real_cal


@pytest.fixture
def seeds():
    """亂數測試的種子：平常 3 個（盤中也跑得完）、GLITE_SLOW=1 時 40 個。"""
    return list(range(40 if SLOW else 3))


def pytest_configure(config):
    config.addinivalue_line("markers", "slow: 亂數壓力測試（多個種子），設環境變數 GLITE_SLOW=1 才跑")


def pytest_collection_modifyitems(config, items):
    if SLOW:
        return
    skip = pytest.mark.skip(reason="亂數壓力測試：設環境變數 GLITE_SLOW=1 才跑")
    for it in items:
        if "slow" in it.keywords:
            it.add_marker(skip)
