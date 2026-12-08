"""測試用的假網頁版 shioaji server（stdlib HTTP＋SSE；不連網、不登入；只綁 127.0.0.1 的隨機埠）。

    fs = FakeSidecar(); fs.start()        # fs.base＝http://127.0.0.1:隨機埠
    fs.push('order_event', {...})         # 串流推一則（連著 /api/v1/stream/data/order_event 的，和連著總串流的）
    fs.drop('order_event')                # 把那條串流斷掉（測試重接）；總串流叫 '__all__'
    fs.restart()                          # 伺服器重新啟動（程序代碼換新、委託編號重編、串流斷掉、成交回報訂閱與委託快取清空）
    fs.calls                              # [(method, path, body)] 收到的請求；fs.requests 另有 query 與標頭
    fs.stop()
回應可以改：fs.simulation、fs.accounts、fs.place_status／fs.place_body、fs.cancel_plan（每次刪單依序回的 (status, body)）、
fs.trades[account_type]、fs.trades_status[account_type]、fs.positions[...]、fs.contracts、fs.infos、fs.snapshots、fs.kbars_body、
fs.delay[path]、fs.ts_fn（新委託的 order_ts，預設現在）、fs.recovering（/api/v1/health 回 503、session_recovering: true）、
fs.fail[path]＝(status, message, error_code)（這個路徑一律回這個錯誤）。

簡易蛛網加的：
- 委託快取：POST /api/v1/order/trades 帶 refresh:false 只回伺服器的快取——別處下的單（new_trade(..., elsewhere=True)、或
  伺服器重開前的委託）不在裡面；refresh:true（或沒帶 refresh）回全部，並把它們放進快取、建立基準（baseline）。
  經這個伺服器下的單（place_order）一定在快取裡。
- 委託快取健康度（POST /api/v1/order/trade_cache_health）：沒訂成交回報＝NotSubscribed、重開後還沒 refresh:true＝NoBaseline，
  有原因就是 Degraded；fs.health_override[account_type]＝照回的內容、fs.health_status[account_type]＝狀態碼（例 404：舊伺服器）。
  subscribe_trade 把帳號記進 fs.subscribed_accts（重開清空）；fs.sub_clear_once＝True：下一次訂閱會把別的帳戶弄掉一次（上游 sw#183）。
- 五檔串流：/api/v1/stream/data/bidask_stk、bidask_fop（單一事件）與總串流 /api/v1/stream/data?region=TW 都有；
  fs.missing_streams＝{'bidask_stk', 'bidask_fop'} → 單一事件路徑回 404（模擬沒有這條路徑）。
- GET /api/v1/monitor/subscriptions：fs.subs_report 有給就照回；沒給就照實際收到的訂閱（(代號, 種類) 的個數＋fs.subs_others）；
  fs.subs_unavailable、fs.subs_status。
- GET /api/v1/monitor/metrics：fs.metrics_reports[category] 有給就照回；沒給就照實際收到的請求算（/portfolio/* 與
  refresh 不是 false 的 /order/trades、下單、刪單；refresh:false 與健康度不算）＋fs.acct_others（別的程式用掉的，記在 portfolio）；
  fs.metrics_capture（False＝統計停錄）、fs.metrics_incomplete、fs.metrics_dropped、fs.metrics_status。
"""
from __future__ import annotations

import copy
import datetime as dt
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlsplit

STREAMS = ("order_event", "tick_stk", "tick_fop", "bidask_stk", "bidask_fop")
ALL = "__all__"                       # 總串流 /api/v1/stream/data?region=TW

STOCK_ACCT = {"account_type": "S", "person_id": "A123456789", "broker_id": "9A9i", "account_id": "9800002",
              "signed": True, "username": "測試"}
FUT_ACCT = {"account_type": "F", "person_id": "A123456789", "broker_id": "F002000", "account_id": "9100098",
            "signed": True, "username": "測試"}
ORDER_ACTIONS = ("/api/v1/order/place_order", "/api/v1/order/cancel_order")


class _Server(ThreadingHTTPServer):
    allow_reuse_address = False     # Windows：SO_REUSEADDR 會讓兩個程式綁同一個埠
    daemon_threads = True


class FakeSidecar:
    def __init__(self) -> None:
        self.simulation = True
        self.instance = "inst-1"
        self.accounts: list[dict] = [dict(FUT_ACCT), dict(STOCK_ACCT)]
        self.calls: list[tuple[str, str, Any]] = []
        self.requests: list[dict] = []           # {'method','path','query','body','headers'}
        self.place_status = 200
        self.place_body: Any = None            # None＝照委託內容回一筆 PendingSubmit 的 Trade
        self.cancel_plan: list[tuple[int, Any]] = []
        self.trades: dict[str, list] = {"S": [], "F": []}
        self.trades_status: dict[str, int] = {"S": 200, "F": 200}
        self.positions: dict[tuple[str, str], list] = {}
        self.contracts: dict[str, dict] = {
            "2330": {"security_type": "STK", "region": "TW", "exchange": "TSE", "code": "2330", "target_code": None},
            "TMFR1": {"security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": "TMFR1", "target_code": "TMFK6"},
            "TMFK6": {"security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": "TMFK6", "target_code": None},
        }
        self.infos: dict[str, dict] = {
            "2330": {"dataset": "TW/STK", "security_type": "STK", "region": "TW", "exchange": "TSE", "code": "2330",
                     "name": "台積電", "category": "24", "unit": 1000.0, "day_trade": "Yes", "reference": 2425.0,
                     "limit_up": 2665.0, "limit_down": 2185.0, "margin_loan_ratio": 0.6, "margin_quota_lots": 40,
                     "short_quota_lots": 11, "margin_shortable": True, "below_ref_shortable": True,
                     "disposition_level": 0, "attention_flag": False, "settlement_type": "0", "trading_suspended": False,
                     "update_date": "2026-10-29"},
            "TMFK6": {"dataset": "TW/FUT", "security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": "TMFK6",
                      "name": "微型臺指期貨 202611", "root": "TMF", "delivery_month": "202611",
                      "delivery_date": "2026-11-18", "last_trading_date": "2026-11-18", "underlying_kind": "I",
                      "multiplier": 10.0, "tick_basis": "fixed", "tick": 1.0, "spec_kind": "index_fut",
                      "reference": 46569.0, "limit_up": 51225.0, "limit_down": 41913.0, "update_date": "2026-10-29"},
        }
        self.snapshots: list[dict] = []
        self.kbars_body: Any = {"datetime": [], "Open": [], "High": [], "Low": [], "Close": [], "Volume": [], "Amount": []}
        self.delay: dict[str, float] = {}
        self.ts_fn = time.time                 # 新委託的 order_ts（epoch 秒）
        self.recovering = False                # 伺服器跟永豐的連線還在恢復（/api/v1/health 回 503）
        self.fail: dict[str, tuple[int, str, str]] = {}   # 路徑 → (status, message, error_code)
        # 委託快取與健康度
        self.subscribed_accts: set[str] = set()
        self.baseline: set[str] = {"S", "F"}   # 這個伺服器程序做過 refresh:true 的帳戶種類（剛開：網頁版開機時做過）
        self.health_override: dict[str, Any] = {}
        self.health_status: dict[str, int] = {}
        self.sub_clear_once = False
        # 五檔串流
        self.missing_streams: set[str] = set()
        # 本機監控
        self.subscribed_quotes: set[tuple[str, str]] = set()
        self.subs_others = 0
        self.subs_unavailable = False
        self.subs_report: Any = None
        self.subs_status = 200
        self.metrics_reports: dict[str, Any] = {}
        self.metrics_capture = True
        self.metrics_incomplete = False
        self.metrics_dropped = 0
        self.metrics_status = 200
        self.acct_others = 0
        self._next_id = 0x1000
        self._lock = threading.Lock()
        self._sse: dict[str, list[tuple[Any, threading.Event]]] = {s: [] for s in (*STREAMS, ALL)}
        self._srv: ThreadingHTTPServer | None = None

    # ── 控制 ──
    @property
    def base(self) -> str:
        assert self._srv is not None
        return f"http://127.0.0.1:{self._srv.server_address[1]}"

    def start(self) -> "FakeSidecar":
        self._srv = _Server(("127.0.0.1", 0), _handler(self))
        threading.Thread(target=self._srv.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True).start()
        return self

    def stop(self) -> None:
        for s in (*STREAMS, ALL):
            self.drop(s)
        if self._srv is not None:
            self._srv.shutdown()
            self._srv.server_close()

    def push(self, stream: str, payload: Any, event: str | None = None) -> None:
        """推一則：連著這個事件的單一事件串流、和連著總串流的都收得到（同真的伺服器）。"""
        line = f"event:{event or stream}\ndata:{json.dumps(payload, ensure_ascii=False)}\n\n".encode("utf-8")
        with self._lock:
            conns = list(self._sse.get(stream, [])) + (list(self._sse[ALL]) if stream != ALL else [])
        for wfile, _gone in conns:
            try:
                wfile.write(line)
                wfile.flush()
            except OSError:
                pass

    def drop(self, stream: str) -> None:
        with self._lock:
            conns, self._sse[stream] = self._sse.get(stream, []), []
        for _wfile, gone in conns:
            gone.set()

    def restart(self, *, simulation: bool | None = None, accounts: list | None = None, renumber: bool = True) -> None:
        """伺服器重新啟動：程序代碼（x-shioaji-instance）換新、委託編號整個重編（序號、委託書號不變；真的伺服器重開後
        trade_id 會換，網頁版 docs/adr/0003）、串流全部斷掉、成交回報的訂閱沒了、委託快取清空（要 refresh:true 才回來）。
        simulation／accounts：重開後換成別的環境、帳戶。"""
        with self._lock:
            tail = self.instance.rsplit("-", 1)[-1]
            n = int(tail) + 1 if tail.isdigit() else 2
            self.instance = f"inst-{n}"
            if renumber:
                base = 0x9000 + n * 0x100
                k = 0
                for lst in self.trades.values():
                    for t in lst:
                        k += 1
                        nid = f"{base + k:06X}"
                        t["order"]["id"] = nid
                        t["status"]["id"] = nid
            for lst in self.trades.values():
                for t in lst:
                    t["_elsewhere"] = True          # 新的伺服器程序：快取是空的
            self.subscribed_accts = set()
            self.baseline = set()
        if simulation is not None:
            self.simulation = simulation
        if accounts is not None:
            self.accounts = accounts
        for s in (*STREAMS, ALL):
            self.drop(s)

    def connected(self, stream: str) -> int:
        with self._lock:
            return len(self._sse.get(stream, []))

    def wait_connected(self, stream: str, n: int = 1, timeout: float = 5.0) -> bool:
        t0 = time.monotonic()
        while time.monotonic() - t0 < timeout:
            if self.connected(stream) >= n:
                return True
            time.sleep(0.02)
        return False

    def paths(self, method: str | None = None) -> list[str]:
        return [p for m, p, _b in self.calls if method is None or m == method]

    def bodies(self, path: str) -> list[Any]:
        return [b for _m, p, b in self.calls if p == path]

    def new_trade(self, contract: dict, order: dict, status: str = "PendingSubmit", *, elsewhere: bool = False,
                  **st: Any) -> dict:
        """一筆 Trade。elsewhere＝別處下的（App、別的程式）：refresh:true 之前不在這個伺服器的委託快取裡。"""
        with self._lock:
            self._next_id += 1
            tid = f"{self._next_id:06X}"
        o = {"id": tid, "seqno": tid, "ordno": f"N{tid}", "action": order.get("action"), "price": order.get("price"),
             "quantity": order.get("quantity"), "order_type": order.get("order_type"),
             "price_type": order.get("price_type"), "custom_field": order.get("custom_field"),
             "order_cond": order.get("order_cond"), "octype": order.get("octype"), "account": order.get("account")}
        s = {"id": tid, "status": status, "status_code": "00", "order_ts": self.ts_fn(), "msg": "",
             "order_quantity": order.get("quantity"), "deal_quantity": 0, "cancel_quantity": 0, "deals": []}
        s.update(st)
        t = {"contract": dict(contract), "order": o, "status": s}
        if elsewhere:
            t["_elsewhere"] = True
        return t

    # ── 快取健康度、監控 ──
    def _acct_of(self, body: Any) -> dict:
        aid = (body or {}).get("account_id") if isinstance(body, dict) else None
        return next((a for a in self.accounts if a.get("account_id") == aid), {})

    def health_now(self, body: Any) -> tuple[int, Any]:
        at = (body or {}).get("account_type") or "S"
        code = self.health_status.get(at, 200)
        if code != 200:
            return code, {"code": code, "message": "health unavailable", "details": None}
        if at in self.health_override:
            return 200, self.health_override[at]
        acct = self._acct_of(body)
        ev = "StockOrder" if at == "S" else "FuturesOrder"
        reasons = []
        if not acct or acct.get("account_id") not in self.subscribed_accts:
            reasons.append({"event_type": ev, "reason": "NotSubscribed"})
        if at not in self.baseline:
            reasons.append({"event_type": ev, "reason": "NoBaseline"})
        return 200, {"state": "Degraded" if reasons else "Healthy", "reasons": reasons}

    def subs_now(self) -> dict:
        """GET /api/v1/monitor/subscriptions 現在會回的內容（同網頁版 server-monitor.ts 的 SubscriptionsReport）。"""
        if isinstance(self.subs_report, dict):
            return dict(self.subs_report)
        with self._lock:
            md = len(self.subscribed_quotes) + int(self.subs_others)
        return {"total": md + 1, "market_data": md, "trade_accounts": 1, "by_type": {"tick": md},
                "partial": False, "unavailable": bool(self.subs_unavailable)}

    def metrics_now(self, category: str | None) -> dict:
        """GET /api/v1/monitor/metrics 現在會回的內容（最小的合法格式；次數照實際收到的請求算）。"""
        if category in self.metrics_reports:
            return self.metrics_reports[category]
        counts: dict[tuple[str, str], int] = {}
        for r in list(self.requests):
            p, b = r["path"], r["body"]
            if p.startswith("/api/v1/portfolio/"):
                key = (p, "portfolio")
            elif p == "/api/v1/order/trades" and not (isinstance(b, dict) and b.get("refresh") is False):
                key = (p, "order")
            elif p in ORDER_ACTIONS:
                key = (p, "order")
            else:
                continue
            counts[key] = counts.get(key, 0) + 1
        if self.acct_others:
            key = ("/api/v1/portfolio/margin", "portfolio")
            counts[key] = counts.get(key, 0) + int(self.acct_others)
        now = dt.datetime.now(dt.timezone.utc)
        eps = [{"plane": "backend", "origin": "all", "method": "POST", "endpoint": ep, "category": cat, "count": n,
                "errors": 0, "timeouts": 0, "cancelled": 0, "in_flight": 0, "p95_us": 1000}
               for (ep, cat), n in sorted(counts.items()) if category is None or cat == category]
        return {"source": "backend",
                "range": {"from": (now - dt.timedelta(hours=8)).isoformat(), "to": now.isoformat()},
                "endpoints": eps, "series": [], "series_interval_ms": 1000,
                "history_incomplete": bool(self.metrics_incomplete), "dropped": int(self.metrics_dropped),
                "persistence_error": None, "last_saved_ms": None,
                "settings": {"capture": {"metrics": bool(self.metrics_capture), "requests": True, "streams": "auto"}},
                "coverage": []}


def _public(t: dict) -> dict:
    """回應裡不帶測試用的標記。"""
    if "_elsewhere" not in t:
        return t
    return {k: v for k, v in t.items() if k != "_elsewhere"}


def _handler(fs: FakeSidecar) -> type:
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.0"

        def log_message(self, *a: Any) -> None:
            return

        def _json(self, code: int, obj: Any) -> None:
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("x-shioaji-instance", fs.instance)
            self.end_headers()
            self.wfile.write(body)

        def _err(self, code: int, message: str, error_code: str = "") -> None:
            self._json(code, {"code": code, "message": message, "details": {"error_code": error_code} if error_code else None})

        def _route(self, method: str) -> None:
            u = urlsplit(self.path)
            path = u.path
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"null") if n else None
            fs.calls.append((method, path, body))
            fs.requests.append({"method": method, "path": path, "query": parse_qs(u.query), "body": body,
                                "headers": {k.lower(): v for k, v in self.headers.items()}})
            d = fs.delay.get(path)
            if d:
                time.sleep(d)
            if path == "/api/v1/stream/data":
                return self._sse(ALL)
            if path.startswith("/api/v1/stream/data/"):
                name = path.rsplit("/", 1)[-1]
                if name in fs.missing_streams:
                    return self._err(404, f"no route {path}")
                return self._sse(name)
            if path in fs.fail:
                code, message, error_code = fs.fail[path]
                return self._err(code, message, error_code)
            if path == "/api/v1/health":
                # 真的伺服器（1.7.3 起）：跟永豐的連線還在恢復時 503（Service is unavailable while the trading session recovers）
                body = {"status": "unavailable" if fs.recovering else "healthy", "session_recovering": fs.recovering,
                        "session_recovery_attempts": 3 if fs.recovering else 0, "instance_id": fs.instance}
                return self._json(503 if fs.recovering else 200, body)
            if path == "/api/v1/info":
                return self._json(200, {"name": "fake", "simulation": fs.simulation, "instance_id": fs.instance})
            if path == "/api/v1/auth/accounts":
                return self._json(200, fs.accounts)
            if path == "/api/v1/auth/subscribe_trade":
                acct = fs._acct_of(body)
                with fs._lock:
                    if fs.sub_clear_once and fs.subscribed_accts:
                        fs.sub_clear_once = False
                        fs.subscribed_accts = set()        # 上游 sw#183：訂一個帳戶把別的帳戶的回報弄掉
                    if acct.get("account_id"):
                        fs.subscribed_accts.add(acct["account_id"])
                return self._json(200, {"account": acct, "subscribe_trade": True, "ts": 0})
            if path == "/api/v1/auth/usage":
                return self._json(200, {"connections": 2, "bytes": 10, "limit_bytes": 100, "remaining_bytes": 90})
            if path.startswith("/api/v1/data/contracts/"):
                rest = path[len("/api/v1/data/contracts/"):]
                if rest.endswith("/info"):
                    code = rest[: -len("/info")]
                    info = fs.infos.get(code)
                    return self._json(200, info) if info else self._err(404, f"Contract not found: {code}")
                c = fs.contracts.get(rest)
                return self._json(200, c) if c else self._err(404, f"Contract not found: {rest}")
            if path == "/api/v1/data/snapshots":
                return self._json(200, fs.snapshots)
            if path == "/api/v1/data/kbars":
                return self._json(200, fs.kbars_body)
            if path == "/api/v1/stream/subscribe":
                if isinstance(body, dict) and body.get("code"):
                    with fs._lock:
                        fs.subscribed_quotes.add((str(body["code"]), str(body.get("quote_type") or "")))
                return self._json(200, {"success": True, "message": "Subscription successful", "subscription": body})
            if path == "/api/v1/order/place_order":
                if fs.place_status != 200:
                    b = fs.place_body if isinstance(fs.place_body, dict) else {"code": fs.place_status, "message": "rejected"}
                    return self._json(fs.place_status, b)
                if fs.place_body is not None:
                    return self._json(200, fs.place_body)
                order = (body or {}).get("stock_order") or (body or {}).get("futures_order") or {}
                t = fs.new_trade((body or {}).get("contract") or {}, order)
                at = (order.get("account") or {}).get("account_type") or "S"
                fs.trades.setdefault(at, []).append(t)
                return self._json(200, t)
            if path == "/api/v1/order/cancel_order":
                tid = (body or {}).get("trade_id")
                if fs.cancel_plan:
                    code, b = fs.cancel_plan.pop(0)
                    if code != 200:
                        return self._json(code, b)
                    return self._json(200, b)
                for lst in fs.trades.values():
                    for t in lst:
                        if t["order"]["id"] == tid and not t.get("_elsewhere"):
                            t = copy.deepcopy(_public(t))
                            t["status"]["status"] = "Submitted"
                            return self._json(200, t)
                return self._err(404, f"Trade not found: {tid}")
            if path == "/api/v1/order/trades":
                at = (body or {}).get("account_type") or "S"
                code = fs.trades_status.get(at, 200)
                if code != 200:
                    return self._err(code, "upstream failed")
                lst = fs.trades.get(at, [])
                if isinstance(body, dict) and body.get("refresh") is False:
                    return self._json(200, [t for t in lst if not t.get("_elsewhere")])
                for t in lst:
                    t.pop("_elsewhere", None)               # 向券商更新過：都進快取了
                fs.baseline.add(at)
                return self._json(200, [_public(t) for t in lst])
            if path == "/api/v1/order/trade_cache_health":
                code, b = fs.health_now(body)
                return self._json(code, b)
            if path == "/api/v1/portfolio/position_unit":
                key = ((body or {}).get("account_type") or "S", (body or {}).get("unit") or "Common")
                return self._json(200, fs.positions.get(key, []))
            if path in ("/api/v1/portfolio/trading_limits", "/api/v1/portfolio/margin"):
                return self._json(200, {"trading_limit": 0, "equity": 0})
            if path == "/api/v1/portfolio/account_balance":
                return self._json(200, {"acc_balance": 0.0, "date": "", "errmsg": ""})
            if path == "/api/v1/monitor/subscriptions":
                if fs.subs_status != 200:
                    return self._err(fs.subs_status, "monitor unavailable")
                return self._json(200, fs.subs_now())
            if path == "/api/v1/monitor/metrics":
                if fs.metrics_status != 200:
                    return self._err(fs.metrics_status, "monitor unavailable")
                cat = (parse_qs(u.query).get("category") or [None])[0]
                return self._json(200, fs.metrics_now(cat))
            return self._err(404, f"no route {path}")

        def _sse(self, name: str) -> None:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("x-shioaji-instance", fs.instance)
            self.end_headers()
            gone = threading.Event()
            with fs._lock:
                fs._sse.setdefault(name, []).append((self.wfile, gone))
            try:
                self.wfile.write(b'event:heartbeat\ndata:{"type":"heartbeat"}\n\n')
                self.wfile.flush()
            except OSError:
                return
            gone.wait(30)

        def do_GET(self) -> None:  # noqa: N802
            self._route("GET")

        def do_POST(self) -> None:  # noqa: N802
            self._route("POST")

    return H
