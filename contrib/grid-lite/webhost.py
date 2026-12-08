# -*- coding: utf-8 -*-
"""簡易蛛網 網頁版主機（網頁版 Shioaji Pro 的「簡易蛛網」面板）。

在本機開一個 HTTP 伺服器（預設 127.0.0.1:21346；環境變數 GRIDLITE_PORT 換埠）：
- GET /            畫面（ui/index.html），前面插一小段程式（window.GL_WEB：權杖、版本、聲明）；配色跟著網頁版的主題（webtheme.py）
- GET /app.js 等   ui/ 底下的畫面檔（只給白名單的檔名）
- POST /api/方法    畫面要呼叫的程式介面（WebApi 的公開方法；本文是 JSON 物件＝參數），回 JSON
- GET /health      給啟動器、面板確認活著：{ok, app: 'gridlite-web', pid, version}
網址前面多一段 /gridlite（啟動器沒拿掉的時候）也認得。

主機只管 HTTP、安全、看網頁版的登入（每 3 秒，結果交給引擎 web_state）、把畫面的方法轉給引擎（engine.call）；不碰券商。
引擎（glite/engine.py 的 Engine，DESIGN §13.1）自己決定連線、中斷、送單；正式環境要在畫面按「確認連正式環境」。
引擎還沒裝好或起不來時，主機照樣開著：畫面寫出原因，所有指令回 {ok: False}（不會有任何委託）。

安全（DESIGN §13）：只聽 127.0.0.1；/api 一定要帶 X-GL-Token（每次啟動隨機產生，只寫在給畫面的那一頁裡，別的網站拿不到）；
Host 標頭只收本機的（擋 DNS rebinding）；有 Origin 的也要是本機的；提早擋下的請求回 Connection: close 並關掉連線；
權杖用位元組比對；本文最多 4MB；畫面只能呼叫 WebApi 底線以外的方法、參數名稱要對；頁面帶 CSP frame-ancestors。
不存任何金鑰；帳號只給遮碼的；登入身分只在記憶體裡算雜湊（給引擎看有沒有換帳戶）。

用法：python webhost.py [--port 21346] [--data 資料夾] [--sidecar http://127.0.0.1:5173] [--allow-host 127.0.0.1:5173,…]
                        [--parent-pid PID]（啟動器的 PID：它不在了這支也自己結束）[--quiet]
權杖：環境變數 GRIDLITE_TOKEN（啟動器給）；沒有就自己產生一個。
"""
from __future__ import annotations

import argparse
import ctypes
import functools
import hashlib
import hmac
import http.client
import inspect
import json
import math
import os
import re
import secrets
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import webtheme  # noqa: E402

# ── 模組的名字、版本、聲明（glite/__init__.py；還沒裝好時用預設值，主機照樣起得來） ──────────────

DEFAULT_DISCLAIMER = ("本程式只是下單工具，不提供投資建議。請先用模擬環境測試；正式環境的每一筆委託都會真的成交，盈虧自負。")
DEFAULT_RISK = ("網路或電腦異常、券商或交易所系統異常、斷線、停電，都可能讓委託延遲、沒送出或刪不掉，請隨時留意委託與部位。"
                "跳空、鎖漲跌停時網格可能出不掉，虧損可能比預期大。")

try:
    import glite as _pkg  # noqa: E402
except Exception:  # noqa: BLE001  套件還沒裝好、或 __init__ 有錯：用預設值
    _pkg = None


def _pkg_text(*names: str, default: str) -> str:
    for n in names:
        v = getattr(_pkg, n, None) if _pkg is not None else None
        if isinstance(v, str) and v.strip():
            return v
    return default


APP_NAME = _pkg_text("APP_NAME", default="gridlite")
APP_ZH = _pkg_text("APP_ZH", default="簡易蛛網")
VERSION = _pkg_text("VERSION", default="0")
DISCLAIMER = _pkg_text("DISCLAIMER", default=DEFAULT_DISCLAIMER)
RISK_NOTE = _pkg_text("RISK_NOTICE", "RISK_NOTE", "RISK", default=DEFAULT_RISK)
# 畫面底部、正式環境確認框用的短版（沒有就用長版）
DISCLAIMER_SHORT = _pkg_text("DISCLAIMER_SHORT", default=DISCLAIMER)
RISK_SHORT = _pkg_text("RISK_NOTICE_SHORT", "RISK_SHORT", default=RISK_NOTE)


class _PlainLog:
    """glite/log.py 還不能用時的替身：寫到標準錯誤（啟動器會收進它的紀錄）。"""

    def setup(self, *_a: Any, **_k: Any) -> None:
        return None

    def log(self, msg: Any, level: str = "info") -> None:
        try:
            sys.stderr.write(f"[{level}] {msg}\n")
            sys.stderr.flush()
        except Exception:  # noqa: BLE001
            pass


try:
    from glite import log as xlog  # noqa: E402
except Exception:  # noqa: BLE001
    xlog = _PlainLog()  # type: ignore[assignment]

APP_ID = "gridlite-web"
DEFAULT_PORT = 21346
PORT_ENV = "GRIDLITE_PORT"
TOKEN_ENV = "GRIDLITE_TOKEN"
TOKEN_HEADER = "X-GL-Token"
PREFIX = "/gridlite"
DEFAULT_SIDECAR = "http://127.0.0.1:5173"     # 一律經啟動器的 /api 轉送（DESIGN §2），不直連伺服器
WATCH_EVERY_S = 3.0
MAX_BODY = 4 * 1024 * 1024
UI_DIR = HERE / "ui"
STATIC_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}\.(js|css|svg|png|ico|json|woff2?)$")
STATIC_TYPES = {"js": "text/javascript; charset=utf-8", "css": "text/css; charset=utf-8", "svg": "image/svg+xml",
                "png": "image/png", "ico": "image/x-icon", "json": "application/json; charset=utf-8",
                "woff": "font/woff", "woff2": "font/woff2"}
ENV_NAME = {"sim": "模擬環境", "prod": "正式環境"}
NO_ENGINE = "程式核心沒有在跑：請看網頁版啟動器（黑色視窗）的訊息"

SHIM = """<script>
(function () {
  var T = %(token)s;
  window.GL_WEB = { token: T, version: %(version)s, app: %(app)s, disclaimer: %(disclaimer)s, risk: %(risk)s,
                    disclaimer_short: %(disclaimer_short)s, risk_short: %(risk_short)s };
  window.glCall = function (name, params) {
    return fetch('api/' + encodeURIComponent(name), {
      method: 'POST', cache: 'no-store', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-GL-Token': T },
      body: JSON.stringify(params || {})
    }).then(function (r) {
      return r.json().catch(function () { return { ok: false, error: '程式的回覆看不懂（HTTP ' + r.status + '）' }; });
    }, function () {
      return { ok: false, offline: true, error: '連不上簡易蛛網的程式：網頁版的啟動器（黑色視窗）是不是關掉了？' };
    });
  };
})();
</script>
"""

PLACEHOLDER = """<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>簡易蛛網</title>
<style>body{font:15px/1.6 system-ui,sans-serif;padding:24px}</style></head>
<body><h3>簡易蛛網</h3><p>畫面的檔案還沒裝好（ui/index.html）。主機在跑，網格照常由程式管。</p></body></html>"""


def _err(e: BaseException) -> str:
    s = str(e).strip()
    return s if s else type(e).__name__


def jsonable(v: Any) -> Any:
    """轉成 JSON 可以表示的（也是一份新的複本）：Decimal → 字串、NaN／無限大 → None、集合 → 清單、其他看不懂的 → 字串。"""
    if v is None or isinstance(v, (bool, int, str)):
        return v
    if isinstance(v, float):
        return v if math.isfinite(v) else None
    if isinstance(v, Decimal):
        return str(v) if v.is_finite() else None
    if isinstance(v, dict):
        return {str(k): jsonable(x) for k, x in v.items()}
    if isinstance(v, (list, tuple, set, frozenset)):
        return [jsonable(x) for x in v]
    return str(v)


def _js(v: Any) -> str:
    """放進 <script> 的 JSON 字面值：非 ASCII 一律跳脫（含 U+2028／U+2029），「<」也跳脫（不會被當成 </script>）。"""
    return json.dumps(v, ensure_ascii=True).replace("<", chr(92) + "u003c")


def safe(fn):
    """畫面的方法絕不丟例外：錯誤包成 {'ok': False, 'error': 中文}；回傳一律 JSON 可以序列化的。"""
    @functools.wraps(fn)
    def w(*a, **k):
        try:
            r = fn(*a, **k)
            return jsonable({"ok": True} if r is None else r)
        except Exception as e:  # noqa: BLE001
            xlog.log(f"畫面指令 {fn.__name__} 出錯：{_err(e)}\n{traceback.format_exc()}", "error")
            return {"ok": False, "error": _err(e)}
    return w


def mask_id(s: Any, keep: int = 2) -> str:
    """遮蔽帳號：'9800002' → '98***02'；太短就全遮。"""
    t = "" if s is None else str(s)
    if len(t) <= keep * 2:
        return "*" * len(t)
    return t[:keep] + "*" * (len(t) - keep * 2) + t[-keep:]


def login_ident(accts: list) -> str:
    """網頁版登入的身分（身分證字號＋各帳戶）→ 一段雜湊：只在記憶體裡、只給引擎看「有沒有換帳戶」，不存、不印、不給畫面。
    不是資料夾的代碼（那個由引擎、券商層照自己的規則算）。"""
    rows = sorted((str(a.get("account_type") or ""), str(a.get("broker_id") or ""), str(a.get("account_id") or ""),
                   str(a.get("person_id") or "").strip().upper())
                  for a in accts if isinstance(a, dict) and a.get("account_type") in ("S", "F"))
    if not rows:
        return ""
    return hashlib.sha256(json.dumps(rows, ensure_ascii=True).encode("ascii")).hexdigest()[:16]


class EngineLog:
    """交給引擎的日誌：log(msg, level) 直接叫可以，log.log／info／warn／error 也可以（引擎用哪一種都通）。"""

    def __call__(self, msg: Any, level: str = "info") -> None:
        xlog.log(msg, level)

    def log(self, msg: Any, level: str = "info") -> None:
        xlog.log(msg, level)

    def debug(self, msg: Any) -> None:
        xlog.log(msg, "debug")

    def info(self, msg: Any) -> None:
        xlog.log(msg, "info")

    def warn(self, msg: Any) -> None:
        xlog.log(msg, "warn")

    warning = warn

    def error(self, msg: Any) -> None:
        xlog.log(msg, "error")


# ── 同一個資料夾只准一份 ──────────────────────────────────────────────────

class _Mutex:
    """glite/store.py 的 SingleInstance 還不能用時的替身：同樣的 Windows 具名 mutex、同樣的名稱規則（兩邊互相認得）。"""

    def __init__(self, name: str, data: Any) -> None:
        key = os.path.normcase(os.path.abspath(str(data)))
        h = hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]
        raw = str(name)
        suffix = re.sub(r"[^0-9A-Za-z_.\-]", "_", raw)[:40] or "app"
        if suffix != raw:
            suffix += "_" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]
        self.mutex_name = "Local" + chr(92) + f"{APP_NAME}_{h}_{suffix}"
        self._handle: Any = None

    def acquire(self) -> bool:
        if self._handle is not None:
            return True
        if os.name != "nt":
            self._handle = True
            return True
        try:
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
            k32.CreateMutexW.restype = ctypes.c_void_p
            k32.CloseHandle.argtypes = [ctypes.c_void_p]
            h = k32.CreateMutexW(None, False, self.mutex_name)
            err = ctypes.get_last_error()
            if not h:
                return False
            if err == 183:                       # ERROR_ALREADY_EXISTS
                k32.CloseHandle(h)
                return False
            self._handle = h
            return True
        except Exception:  # noqa: BLE001
            return False

    def release(self) -> None:
        h, self._handle = self._handle, None
        if h is None or h is True or os.name != "nt":
            return
        try:
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.CloseHandle.argtypes = [ctypes.c_void_p]
            k32.CloseHandle(h)
        except Exception:  # noqa: BLE001
            pass


def single_instance(name: str, data: Path) -> Any:
    try:
        from glite import store
        return store.SingleInstance(name, data)
    except Exception:  # noqa: BLE001
        return _Mutex(name, data)


def process_alive(pid: int) -> bool:
    """這個 PID 的程式還在不在（Windows：OpenProcess＋WaitForSingleObject；查不到當作還在）。"""
    if pid <= 0:
        return True
    if os.name != "nt":
        try:
            os.kill(pid, 0)
            return True
        except OSError:
            return False
    try:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.OpenProcess.restype = ctypes.c_void_p
        k32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
        k32.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
        k32.CloseHandle.argtypes = [ctypes.c_void_p]
        h = k32.OpenProcess(0x00100000, False, pid)
        if not h:
            return ctypes.get_last_error() == 5
        try:
            return k32.WaitForSingleObject(h, 0) == 0x102
        finally:
            k32.CloseHandle(h)
    except Exception:  # noqa: BLE001
        return True


# ── 看網頁版的登入（只問兩個不算帳務查詢的端點） ─────────────────────────────

class ProbeError(Exception):
    def __init__(self, message: str, status: int = 0) -> None:
        super().__init__(message)
        self.message = message
        self.status = int(status or 0)


class SidecarProbe:
    """問網頁版的伺服器（經啟動器的 /api 轉送）現在登入了什麼：GET /api/v1/info、/api/v1/auth/accounts。
    不經代理；記下回應的 x-shioaji-instance（伺服器重開會換）。"""

    def __init__(self, base: str) -> None:
        self.base = str(base or DEFAULT_SIDECAR).rstrip("/")
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.instance = ""

    def _seen(self, headers: Any) -> None:
        try:
            inst = headers.get("x-shioaji-instance") if headers is not None else None
        except Exception:  # noqa: BLE001
            inst = None
        if inst:
            self.instance = str(inst)

    def request(self, method: str, path: str, *, timeout: float = 5.0) -> Any:
        req = urllib.request.Request(self.base + path, method=method,
                                     headers={"Accept": "application/json", "User-Agent": APP_ID})
        try:
            with self._opener.open(req, timeout=timeout) as resp:
                self._seen(resp.headers)
                raw = resp.read()
        except urllib.error.HTTPError as e:
            self._seen(e.headers)
            msg = ""
            try:
                body = json.loads(e.read() or b"null")
                if isinstance(body, dict):
                    msg = str(body.get("message") or body.get("error") or "")
                    det = body.get("details")
                    if not msg and isinstance(det, str):
                        msg = det
            except Exception:  # noqa: BLE001
                pass
            raise ProbeError(msg or f"網頁版伺服器回了 HTTP {e.code}", status=e.code) from None
        except (urllib.error.URLError, http.client.HTTPException, OSError):
            raise ProbeError("連不上網頁版的伺服器") from None
        if not raw:
            return None
        try:
            return json.loads(raw)
        except ValueError:
            raise ProbeError("網頁版伺服器的回覆看不懂", status=200) from None


# ── 畫面的程式介面（DESIGN §13） ────────────────────────────────────────────

_NO: Any = object()          # 畫面沒給這個參數（跟給了 null 不一樣）


def _given(**kw: Any) -> dict:
    return {k: v for k, v in kw.items() if v is not _NO}


def _is_timeout(e: BaseException) -> bool:
    return isinstance(e, TimeoutError) or type(e).__name__ in ("EngineError", "EngineTimeout")


class WebApi:
    """畫面可以呼叫的方法（底線開頭的不行）。state 回引擎的快照；其他照名稱、參數原樣轉給引擎（engine.call）。
    畫面沒給的參數不轉（引擎用自己的預設）；參數名稱不對的在 HTTP 那層就擋下。每個方法都回 JSON 可以序列化的東西，絕不丟例外。"""

    def __init__(self, host: "WebHost") -> None:
        self._host = host

    def _call(self, name: str, **kw: Any) -> Any:
        eng = self._host.engine
        if eng is None:
            return {"ok": False, "error": self._host.engine_error or NO_ENGINE}
        try:
            r = eng.call(name, **kw)
        except Exception as e:  # noqa: BLE001
            if _is_timeout(e):
                xlog.log(f"畫面指令 {name} 等引擎逾時：{_err(e)}", "warn")
                return {"ok": False, "timeout": True,
                        "error": f"程式沒有在時間內回覆（{_err(e)}）。結果不明：請看網格的狀態，不要連按"}
            raise
        return {"ok": True} if r is None else r

    @safe
    def state(self) -> Any:
        host = self._host
        web = host.brief()
        eng = host.engine
        if eng is None:
            return {"ok": False, "error": host.engine_error or NO_ENGINE, "ver": VERSION, "web": web}
        s = eng.snapshot()
        s = dict(s) if isinstance(s, dict) else {}
        s.setdefault("ok", True)
        s.setdefault("ver", VERSION)
        s["web"] = web
        return s

    @safe
    def search(self, q: Any = _NO, kind: Any = _NO) -> Any:
        return self._call("search", **_given(q=q, kind=kind))

    @safe
    def months(self, root: Any = _NO) -> Any:
        return self._call("months", **_given(root=root))

    @safe
    def preview(self, spec: Any = _NO) -> Any:
        return self._call("preview", **_given(spec=spec))

    @safe
    def save_grid(self, spec: Any = _NO, confirm: Any = _NO) -> Any:
        return self._call("save_grid", **_given(spec=spec, confirm=confirm))

    @safe
    def delete_grid(self, id: Any = _NO) -> Any:  # noqa: A002
        return self._call("delete_grid", **_given(id=id))

    @safe
    def start_grid(self, id: Any = _NO, confirm: Any = _NO) -> Any:  # noqa: A002
        return self._call("start_grid", **_given(id=id, confirm=confirm))

    @safe
    def stop_grid(self, id: Any = _NO, confirm: Any = _NO) -> Any:  # noqa: A002
        return self._call("stop_grid", **_given(id=id, confirm=confirm))

    @safe
    def resume_grid(self, id: Any = _NO) -> Any:  # noqa: A002
        return self._call("resume_grid", **_given(id=id))

    @safe
    def exit_grid(self, id: Any = _NO, confirm: Any = _NO) -> Any:  # noqa: A002
        return self._call("exit_grid", **_given(id=id, confirm=confirm))

    @safe
    def reset_grid(self, id: Any = _NO, confirm: Any = _NO) -> Any:  # noqa: A002
        return self._call("reset_grid", **_given(id=id, confirm=confirm))

    @safe
    def calibrate(self, id: Any = _NO, q: Any = _NO) -> Any:  # noqa: A002
        return self._call("calibrate", **_given(id=id, q=q))

    @safe
    def alert_action(self, alert_id: Any = _NO, action: Any = _NO) -> Any:
        return self._call("alert_action", **_given(alert_id=alert_id, action=action))

    @safe
    def read_positions(self, kind: Any = _NO) -> Any:
        return self._call("read_positions", **_given(kind=kind))

    @safe
    def query_margin(self) -> Any:
        return self._call("query_margin")

    @safe
    def get_settings(self) -> Any:
        return self._call("get_settings")

    @safe
    def set_settings(self, settings: Any = _NO) -> Any:
        return self._call("set_settings", **_given(settings=settings))

    @safe
    def confirm_prod(self) -> Any:
        return self._call("confirm_prod")

    @safe
    def export_log(self) -> Any:
        return self._call("export_log")


def api_methods() -> frozenset:
    """畫面可以呼叫的方法：WebApi 的公開方法（底線開頭的一律不行）。"""
    return frozenset(n for n in dir(WebApi) if not n.startswith("_") and callable(getattr(WebApi, n, None)))


def bind_error(api: WebApi, name: str, args: dict) -> str:
    """參數名稱對不對（照 WebApi 那個方法的參數）：對 → ''；不對 → 白話的原因。"""
    fn = getattr(type(api), name, None)
    if fn is None:
        return f"沒有這個功能：{name}"
    sig = inspect.signature(fn)
    try:
        sig.bind(api, **args)
    except TypeError:
        allowed = [p for p in sig.parameters if p != "self"]
        extra = [str(k) for k in args if k not in allowed]
        head = f"參數不對：{name} " + (f"只收 {'、'.join(allowed)}" if allowed else "不用參數")
        return head + (f"（沒有 {'、'.join(extra)}）" if extra else "")
    return ""


# ── 主機：看網頁版的登入、HTTP ─────────────────────────────────────────────

class WebHost:
    def __init__(self, data: Path, sidecar: str = DEFAULT_SIDECAR, *, token: str = "", port: int = DEFAULT_PORT,
                 allow_hosts: tuple[str, ...] = (), client: Any = None, ui_dir: Path | None = None) -> None:
        self.data = Path(data)
        self.sidecar = str(sidecar or DEFAULT_SIDECAR).rstrip("/")
        self.token = token or secrets.token_urlsafe(24)
        self.extra_hosts = {h.strip().lower() for h in allow_hosts if h and h.strip()}
        self.port = 0
        self.allow_hosts: set[str] = set()
        self.set_port(port)
        self.client = client if client is not None else SidecarProbe(self.sidecar)
        self.ui_dir = Path(ui_dir) if ui_dir is not None else UI_DIR
        self.api: WebApi | None = None
        self.engine: Any = None
        self.engine_error = ""
        self._lock = threading.Lock()
        self._st: dict = self._blank()
        self._stop = threading.Event()
        self._html: bytes | None = None

    def set_port(self, port: int) -> None:
        self.port = int(port)
        self.allow_hosts = {f"127.0.0.1:{self.port}", f"localhost:{self.port}", *self.extra_hosts}

    @property
    def stopping(self) -> bool:
        return self._stop.is_set()

    def wait(self, s: float) -> bool:
        return self._stop.wait(s)

    def stop(self) -> None:
        self._stop.set()

    # ── 網頁版的登入 ──
    @staticmethod
    def _blank() -> dict:
        return {"reachable": False, "logged_in": False, "env": None, "accounts": {"stock": None, "future": None},
                "error": "", "instance": "", "ident": "", "at": 0.0}

    def poll_sidecar(self) -> dict:
        """問一次網頁版登入了什麼（證券、期貨兩種帳戶都看）。帳號只留遮碼的。"""
        st = self._blank()
        st["at"] = time.monotonic()
        try:
            info = self.client.request("GET", "/api/v1/info", timeout=2) or {}
            st["reachable"] = True
            if isinstance(info, dict) and "simulation" in info:
                st["env"] = "sim" if info.get("simulation") else "prod"
            if isinstance(info, dict) and info.get("instance_id"):
                st["instance"] = str(info.get("instance_id"))
            accts = self.client.request("GET", "/api/v1/auth/accounts", timeout=5) or []
            accts = accts if isinstance(accts, list) else []
            stock = next((a for a in accts if isinstance(a, dict) and a.get("account_type") == "S"), None)
            fut = next((a for a in accts if isinstance(a, dict) and a.get("account_type") == "F"), None)
            st["accounts"] = {"stock": mask_id(stock.get("account_id")) if stock else None,
                              "future": mask_id(fut.get("account_id")) if fut else None}
            st["logged_in"] = bool(stock or fut)
            st["ident"] = login_ident(accts)
        except ProbeError as e:
            st["error"] = e.message
            if e.status:
                st["reachable"] = True
        except Exception as e:  # noqa: BLE001
            st["error"] = f"看網頁版的登入時出錯：{_err(e)}"
        inst = str(getattr(self.client, "instance", "") or "")
        if inst:
            st["instance"] = inst
        with self._lock:
            self._st = st
        return st

    @staticmethod
    def web_info(st: dict) -> dict:
        """交給引擎 web_state 的內容（DESIGN §13.1）：{logged_in, env, accounts: {stock, future}, instance, why}，
        另外加 reachable、ident（登入身分的雜湊：引擎用來看有沒有換帳戶）。"""
        if st.get("logged_in"):
            why = ""
        elif not st.get("reachable"):
            why = "連不上網頁版的伺服器：網頁版的啟動器（黑色視窗）開著嗎？"
        else:
            why = st.get("error") or "網頁版還沒登入永豐：請先在網頁版登入"
        acc = st.get("accounts") or {}
        return {"logged_in": bool(st.get("logged_in")), "env": st.get("env"),
                "accounts": {"stock": acc.get("stock"), "future": acc.get("future")},
                "instance": st.get("instance") or "", "why": why, "reachable": bool(st.get("reachable")),
                "ident": st.get("ident") or ""}

    def brief(self) -> dict:
        """給畫面的（快照的 web）：只有遮碼的帳號，沒有身分雜湊。"""
        with self._lock:
            st = dict(self._st)
        acc = st.get("accounts") or {}
        return {"reachable": bool(st.get("reachable")), "logged_in": bool(st.get("logged_in")), "env": st.get("env"),
                "accounts": {"stock": acc.get("stock"), "future": acc.get("future")}, "error": st.get("error") or ""}

    def watch_once(self) -> dict:
        """看一次網頁版的登入，結果交給引擎（連線、中斷、換環境、換帳戶都由引擎決定）。"""
        info = self.web_info(self.poll_sidecar())
        eng = self.engine
        if eng is not None:
            try:
                eng.web_state(dict(info))
            except Exception:  # noqa: BLE001
                xlog.log("把網頁版的登入狀態交給引擎時出錯：" + traceback.format_exc(), "error")
        return info

    def watch_loop(self) -> None:
        while not self._stop.is_set():
            try:
                self.watch_once()
            except Exception:  # noqa: BLE001
                xlog.log("檢查網頁版的登入時出錯：" + traceback.format_exc(), "error")
            if self._stop.wait(WATCH_EVERY_S):
                return

    # ── 畫面 ──
    def page(self) -> bytes:
        if self._html is None:
            p = self.ui_dir / "index.html"
            try:
                html = webtheme.themable(p.read_text(encoding="utf-8"), self.ui_dir)
            except OSError:
                html = PLACEHOLDER
            shim = SHIM % {"token": _js(self.token), "version": _js(VERSION), "app": _js(APP_ZH),
                           "disclaimer": _js(DISCLAIMER), "risk": _js(RISK_NOTE),
                           "disclaimer_short": _js(DISCLAIMER_SHORT), "risk_short": _js(RISK_SHORT)}
            i = html.find("<head>")
            html = html[: i + 6] + "\n" + shim + html[i + 6:] if i >= 0 else shim + html
            self._html = html.encode("utf-8")
        return self._html

    def static(self, name: str) -> tuple[bytes, str] | None:
        """ui/ 底下的畫面檔（只認白名單的檔名、不進子資料夾）。"""
        if not STATIC_RE.match(name) or name == "index.html":
            return None
        p = self.ui_dir / name
        try:
            if p.parent.resolve() != self.ui_dir.resolve() or not p.is_file():
                return None
            return p.read_bytes(), STATIC_TYPES[name.rsplit(".", 1)[-1].lower()]
        except OSError:
            return None

    def host_ok(self, host: str | None) -> bool:
        return bool(host) and host.strip().lower() in self.allow_hosts

    def origin_ok(self, origin: str | None) -> bool:
        if not origin:
            return True
        o = origin.strip().lower()
        for pre in ("http://", "https://"):
            if o.startswith(pre):
                return o[len(pre):].rstrip("/") in self.allow_hosts
        return False


class WebServer(ThreadingHTTPServer):
    """瀏覽器把閒置的連線斷掉（WinError 10054）是常態：不印追蹤訊息；其他錯誤寫日誌。"""

    daemon_threads = True
    allow_reuse_address = False      # Windows 的 SO_REUSEADDR 會讓兩個程式共用同一個埠

    def handle_error(self, request: Any, client_address: Any) -> None:
        exc = sys.exc_info()[1]
        if isinstance(exc, (ConnectionResetError, ConnectionAbortedError, BrokenPipeError, TimeoutError)):
            return
        xlog.log("網頁版主機：處理請求出錯：" + traceback.format_exc(), "error")


def make_handler(host: WebHost, methods: frozenset, on_shutdown: Any) -> type:
    class Handler(BaseHTTPRequestHandler):
        server_version = APP_ID
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:
            return

        def _send(self, code: int, body: bytes, ctype: str = "application/json; charset=utf-8",
                  extra: dict | None = None, close: bool = False) -> None:
            if close:
                # 請求的本文沒讀（提早擋下）：這條連線不能再用（啟動器轉送會重用連線，沒讀的本文會被當成下一個請求的開頭）
                self.close_connection = True
                extra = {**(extra or {}), "Connection": "close"}
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            for k, v in (extra or {}).items():
                self.send_header(k, v)
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)

        def _json(self, code: int, obj: Any, close: bool = False) -> None:
            self._send(code, json.dumps(jsonable(obj), ensure_ascii=False).encode("utf-8"), close=close)

        def _path(self) -> str:
            p = self.path.split("?", 1)[0].split("#", 1)[0]
            if p == PREFIX:
                return "/"
            if p.startswith(PREFIX + "/"):
                p = p[len(PREFIX):]
            return p

        def do_GET(self) -> None:  # noqa: N802
            if not host.host_ok(self.headers.get("Host")):
                return self._json(403, {"ok": False, "error": "不接受這個網址"}, close=True)
            p = self._path()
            if p in ("/", "/index.html"):
                anc = " ".join(f"http://{h}" for h in sorted(host.allow_hosts))
                return self._send(200, host.page(), "text/html; charset=utf-8",
                                  {"Content-Security-Policy": f"frame-ancestors 'self' {anc}"})
            if p == "/health":
                return self._json(200, {"ok": True, "app": APP_ID, "pid": os.getpid(), "version": VERSION})
            if p == "/favicon.ico":
                return self._send(204, b"", "image/x-icon")
            name = p[4:] if p.startswith("/ui/") else p[1:]
            got = host.static(name)
            if got is not None:
                return self._send(200, got[0], got[1])
            return self._json(404, {"ok": False, "error": "沒有這個網址"})

        do_HEAD = do_GET

        def do_POST(self) -> None:  # noqa: N802
            if not host.host_ok(self.headers.get("Host")) or not host.origin_ok(self.headers.get("Origin")):
                return self._json(403, {"ok": False, "error": "不接受這個網址"}, close=True)
            got = str(self.headers.get(TOKEN_HEADER) or "").encode("utf-8", "replace")
            if not hmac.compare_digest(got, host.token.encode("utf-8")):
                return self._json(403, {"ok": False, "error": "權杖不對：請重新整理這一頁"}, close=True)
            p = self._path()
            if not p.startswith("/api/"):
                return self._json(404, {"ok": False, "error": "沒有這個網址"}, close=True)
            name = p[len("/api/"):]
            if self.headers.get("Transfer-Encoding"):
                return self._json(411, {"ok": False, "error": "要帶 Content-Length"}, close=True)
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = -1
            if n < 0 or n > MAX_BODY:
                return self._json(413, {"ok": False, "error": "資料太大"}, close=True)
            raw = self.rfile.read(n) if n else b""
            try:
                args = json.loads(raw.decode("utf-8")) if raw.strip() else {}
            except (ValueError, UnicodeDecodeError):
                return self._json(400, {"ok": False, "error": "參數不是 JSON"})
            if args is None or args == []:
                args = {}
            if name == "__shutdown":
                self._json(200, {"ok": True})
                threading.Thread(target=on_shutdown, name="gl-web-shutdown", daemon=True).start()
                return
            if not isinstance(args, dict):
                return self._json(400, {"ok": False, "error": "參數要是 JSON 物件（{名稱: 值}）"})
            if name not in methods or host.api is None:
                return self._json(404, {"ok": False, "error": f"沒有這個功能：{name}"})
            why = bind_error(host.api, name, args)
            if why:
                return self._json(200, {"ok": False, "error": why})
            try:
                result = getattr(host.api, name)(**args)
            except Exception as e:  # noqa: BLE001
                xlog.log(f"畫面呼叫 {name} 出錯：" + traceback.format_exc(), "error")
                result = {"ok": False, "error": f"程式出錯：{type(e).__name__}：{e}"}
            return self._json(200, result)

    return Handler


# ── 啟動 ──────────────────────────────────────────────────────────────────

def default_data_dir() -> Path:
    base = os.environ.get("LOCALAPPDATA") or str(Path.home() / "AppData" / "Local")
    return Path(base) / "shioaji-pro-web" / "custom" / APP_NAME


def make_engine(data: Path, sidecar: str) -> tuple[Any, str]:
    """建引擎（glite/engine.py 的 Engine，延遲 import）並起它的執行緒。失敗回 (None, 原因)。"""
    try:
        from glite.engine import Engine
    except Exception as e:  # noqa: BLE001
        xlog.log("程式核心載入失敗：" + traceback.format_exc(), "error")
        return None, f"程式核心還沒裝好或載入失敗（{type(e).__name__}：{_err(e)}）"
    try:
        eng = Engine(Path(data), sidecar, log=EngineLog())
        eng.start()
        return eng, ""
    except Exception as e:  # noqa: BLE001
        xlog.log("程式核心啟動失敗：" + traceback.format_exc(), "error")
        return None, f"程式核心啟動失敗（{type(e).__name__}：{_err(e)}）"


def _env_port() -> int:
    try:
        return int(os.environ.get(PORT_ENV) or DEFAULT_PORT)
    except ValueError:
        return DEFAULT_PORT


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=f"{APP_ZH} 網頁版主機")
    p.add_argument("--port", type=int, default=_env_port())
    p.add_argument("--data", default="")
    p.add_argument("--sidecar", default=DEFAULT_SIDECAR)
    p.add_argument("--allow-host", default="127.0.0.1:5173,localhost:5173")
    p.add_argument("--parent-pid", type=int, default=0)
    p.add_argument("--quiet", action="store_true")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    data = Path(args.data) if args.data else default_data_dir()
    try:
        data.mkdir(parents=True, exist_ok=True)
        xlog.setup(data, echo=not args.quiet)
    except Exception as e:  # noqa: BLE001
        print(f"資料夾無法使用：{data}：{e}", file=sys.stderr)
        return 1
    inst = single_instance("web", data)
    if not inst.acquire():
        xlog.log(f"同一個資料夾已經有一個{APP_ZH}在跑，不再開第二個", "warn")
        print(f"{APP_ZH}已經在跑了（同一個資料夾只能一個）", file=sys.stderr)
        return 3
    host = WebHost(data, args.sidecar, token=os.environ.get(TOKEN_ENV, ""), port=args.port,
                   allow_hosts=tuple(args.allow_host.split(",")))
    engine, err = make_engine(data, host.sidecar)
    host.engine, host.engine_error = engine, err
    host.api = WebApi(host)
    try:
        server = WebServer(("127.0.0.1", args.port), make_handler(host, api_methods(), lambda: None))
    except OSError as e:
        xlog.log(f"網頁版主機開不起來（127.0.0.1:{args.port}）：{e}", "error")
        print(f"開不起來 127.0.0.1:{args.port}：{e}", file=sys.stderr)
        if engine is not None:
            try:
                engine.stop()
            except Exception:  # noqa: BLE001
                pass
        inst.release()
        return 2
    done = threading.Event()

    def shutdown() -> None:
        if done.is_set():
            return
        done.set()
        xlog.log("網頁版主機結束中（停止引擎；掛著的委託不刪）")
        host.stop()
        if engine is not None:
            try:
                engine.stop()
            except Exception:  # noqa: BLE001
                xlog.log("引擎結束時出錯：" + traceback.format_exc(), "error")
        threading.Thread(target=server.shutdown, daemon=True).start()

    server.RequestHandlerClass = make_handler(host, api_methods(), shutdown)
    threading.Thread(target=host.watch_loop, name="gl-web-watch", daemon=True).start()
    if args.parent_pid:
        def parent_watch() -> None:
            while not done.wait(3.0):
                if not process_alive(args.parent_pid):
                    xlog.log("網頁版的啟動器不在了：網頁版主機一起結束", "warn")
                    shutdown()
                    return
        threading.Thread(target=parent_watch, name="gl-web-parent", daemon=True).start()
    xlog.log(f"{APP_ZH} 網頁版 v{VERSION} 啟動：http://127.0.0.1:{args.port}/（資料夾 {data}；伺服器 {host.sidecar}）"
             + (f"；{err}" if err else ""))
    try:
        server.serve_forever(poll_interval=0.5)
    except KeyboardInterrupt:
        pass
    finally:
        shutdown()
        try:
            server.server_close()
        except Exception:  # noqa: BLE001
            pass
        inst.release()
        xlog.log("網頁版主機已結束")
    return 0


if __name__ == "__main__":
    sys.exit(main())
