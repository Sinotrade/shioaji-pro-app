"""簡易蛛網：模擬環境確認工具（DESIGN §17「要在模擬環境確認的事」）。

只在網頁版登入的是**模擬環境**時才跑（先問 /api/v1/info，simulation 不是 true 就停，結束碼 2）。預設不送任何委託；
帶 --orders 才會送（每一筆送出前再問一次 /api/v1/info，還是模擬環境才送；價格掛在漲跌停、1 口，看完就刪）。
帶 --orders 之前：同一個帳戶如果有簡易蛛網的網格在做微台近月，檢查用的委託（標記 LG9999）會被它當成別人的委託而暫停，
先停掉那個網格再跑。

用法（在「簡易蛛網」資料夾，用網頁版的 Python）：
    python tools\\sim_check.py [--sidecar http://127.0.0.1:5173] [--port 21399] [--data 資料夾] [--wait 20]
                              [--orders] [--keep-open] [--json 結果.json]

做的事：
 0. --data 給的資料夾裡有網格的設定（state\\**\\grids.json）就不跑（結束碼 2）：主機的引擎會接續那些網格，
    連上就向券商更新委託、讀部位、刪單。沒帶 --orders 時，主機的引擎連刪單也不送。
 1. 用 --port 開一個簡易蛛網的主機（真的引擎＋broker_http；資料夾預設是新的暫存資料夾，不碰正式的資料、不會有網格）：
    看網頁版登入 → 引擎自己連上（模擬環境自動連）→ 經主機的 HTTP（帶權杖）讀 state、search、months、preview。
    主機在跑的時候引擎的券商連線不送委託（沒帶 --orders 時連送單都擋掉）。
 2. §17 的每一項：印「步驟」與「結果」（通過／要注意／要人工看／略過／失敗）。
    - 五檔：單一事件串流 /api/v1/stream/data/bidask_fop、bidask_stk 在不在（不在就要用總串流）；訂一檔近月台指等五檔進來。
    - 快照：沒有對手價時 buy_price／sell_price 是 0 還是沒有欄位；datetime 是成交時間還是快照時間（印出來跟現在比）。
    - 統計：/order/trades refresh:false、trade_cache_health 會不會被 /api/v1/monitor/metrics 記成 order 類。
    - 期貨委託的標記：委託清單看不看得到 custom_field、回報本身有沒有（--orders 才送一筆不會成交的單來看）。
    - 平倉（Cover）賣單超過帳上多單退不退單（--orders 才看）；做空遇到同月份多空沖銷要人工看。
    - ZEF、ZFF 有沒有夜盤（夜盤時間才看得出來）。
    - 結算日 R1／R2 換 target_code 的時間（印現在的對照，結算日要在幾個時間點各跑一次）。
 3. 最後一張總表；--json 另外存一份。帳務查詢：沒帶 --orders 一次都不用；帶 --orders 讀一次期貨部位。

結束碼：0＝跑完；1＝有「失敗」的項目；2＝沒有跑（不是模擬環境、連不上、埠不能用、資料夾不對）。
不要拿正式的埠（21322、5173、21330、21340、21342、21344、21346、8765）當 --port。
"""
from __future__ import annotations

import argparse
import datetime as dt
import http.client
import json
import secrets
import shutil
import sys
import tempfile
import threading
import time
import urllib.parse
from decimal import Decimal
from pathlib import Path
from typing import Any, Callable

HERE = Path(__file__).resolve().parent
MOD = HERE.parent
if str(MOD) not in sys.path:
    sys.path.insert(0, str(MOD))

import webhost  # noqa: E402
from glite import log as glog  # noqa: E402
from glite import sessions  # noqa: E402
from glite.broker_http import (MONITOR_HEADERS, BrokerHTTP, SidecarClient, SidecarError, SseStream,  # noqa: E402
                               acct_req, make_factory, parse_naive)
from glite.budget import Budget, taipei_now  # noqa: E402
from glite.engine import Engine  # noqa: E402
from glite.models import KIND_FUTURE, BidAskEvent, LiveOrder, PlaceResult, TickEvent  # noqa: E402

FORBIDDEN_PORTS = frozenset({21322, 5173, 21330, 21340, 21342, 21344, 21346, 8765})
DEFAULT_PORT = 21399
DEFAULT_SIDECAR = "http://127.0.0.1:5173"
PASS, WARN, LOOK, SKIP, FAIL = "通過", "要注意", "要人工看", "略過", "失敗"
CHECK_TAG_GRID = "9999"             # 檢查用的委託標記 LG9999（網格編號從 0001 起，不會撞）
TITLES = {
    "env": "環境：網頁版登入的是模擬環境",
    "host": "主機與引擎（--port 開的主機、經 HTTP 讀資料）",
    "bidask": "§17-1 五檔：單一事件串流 bidask_fop／bidask_stk 在不在",
    "snapshot": "§17-2 快照：沒有對手價時的欄位、datetime 是什麼時間",
    "metrics": "§17-3 統計：refresh:false 與健康度會不會被記成 order 類",
    "tag": "§17-4 期貨委託的標記：委託清單看得到、回報本身沒有",
    "cover": "§17-5 平倉賣單超過帳上多單退不退單、做空遇到多空沖銷",
    "night": "§17-6 ZEF、ZFF 有沒有夜盤",
    "r1r2": "§17-7 結算日 R1／R2 換 target_code 的時間",
}


# ── 結果 ──────────────────────────────────────────────────────────────────

class Item:
    def __init__(self, key: str, out: Callable[[str], None]) -> None:
        self.key = key
        self.title = TITLES.get(key, key)
        self.steps: list[str] = []
        self.result = ""
        self.summary = ""
        self._out = out
        out("")
        out(f"■ {self.title}")

    def step(self, text: str) -> None:
        self.steps.append(text)
        self._out(f"  ・{text}")

    def done(self, result: str, summary: str = "") -> "Item":
        self.result, self.summary = result, summary
        self._out(f"  → {result}{'：' + summary if summary else ''}")
        return self

    def as_dict(self) -> dict:
        return {"key": self.key, "title": self.title, "steps": self.steps, "result": self.result, "summary": self.summary}


class Report:
    def __init__(self, out: Callable[[str], None] | None = None) -> None:
        self.items: list[Item] = []
        self.out = out or (lambda s: print(s, flush=True))

    def item(self, key: str) -> Item:
        it = Item(key, self.out)
        self.items.append(it)
        return it

    def table(self) -> None:
        self.out("")
        self.out("════ 總表 ════")
        for it in self.items:
            self.out(f"{it.result or '（沒做完）'}｜{it.title}" + (f"｜{it.summary}" if it.summary else ""))

    def as_dict(self) -> dict:
        return {"items": [it.as_dict() for it in self.items]}


# ── 小工具 ────────────────────────────────────────────────────────────────

def sim_ok(client: SidecarClient) -> tuple[bool, str]:
    """現在網頁版登入的是不是模擬環境（每一次送單前都再問一次）。"""
    try:
        info = client.request("GET", "/api/v1/info", timeout=5) or {}
    except SidecarError as e:
        return False, f"連不上網頁版伺服器（{e.message}）"
    if not isinstance(info, dict) or info.get("simulation") is not True:
        return False, "網頁版登入的不是模擬環境（或看不出來）"
    return True, str(info.get("instance_id") or "")


def stream_status(base: str, path: str, timeout: float = 4.0) -> int:
    """GET 一條串流，只看回應的狀態碼（拿到標頭就關掉）。0＝連不上或沒有回應。"""
    u = urllib.parse.urlsplit(base)
    try:
        c = http.client.HTTPConnection(u.hostname or "127.0.0.1", u.port or 80, timeout=timeout)
        c.request("GET", path, headers={"Accept": "text/event-stream", "User-Agent": "gridlite-web"})
        r = c.getresponse()
        st = int(r.status)
        c.close()
        return st
    except (OSError, http.client.HTTPException):
        return 0


def wait_for(cond: Callable[[], bool], timeout: float, every: float = 0.1) -> bool:
    t0 = time.monotonic()
    while time.monotonic() - t0 < timeout:
        if cond():
            return True
        time.sleep(every)
    return cond()


def http_api(port: int, token: str, name: str, params: dict | None = None, timeout: float = 15.0) -> Any:
    """經主機的 HTTP 叫一個方法（帶權杖）。"""
    c = http.client.HTTPConnection("127.0.0.1", port, timeout=timeout)
    body = json.dumps(params or {}, ensure_ascii=False).encode("utf-8")
    c.request("POST", f"/api/{name}", body=body, headers={"Host": f"127.0.0.1:{port}", "Content-Type": "application/json",
                                                         "X-GL-Token": token})
    r = c.getresponse()
    out = json.loads(r.read() or b"null")
    c.close()
    return out


def _metrics_counts(client: SidecarClient, now: dt.datetime) -> dict | None:
    """今天（台北 00:00 起）order 類統計裡 /order/trades 與 trade_cache_health 的次數。讀不到 None。"""
    frm = now.replace(hour=0, minute=0, second=0, microsecond=0)
    q = urllib.parse.urlencode({"source": "backend", "origin": "all",
                                "from": (frm - dt.timedelta(hours=8)).strftime("%Y-%m-%dT%H:%M:%S.000Z"),
                                "to": (now - dt.timedelta(hours=8) + dt.timedelta(seconds=5)).strftime(
                                    "%Y-%m-%dT%H:%M:%S.000Z"), "category": "order"})
    try:
        r = client.request("GET", f"/api/v1/monitor/metrics?{q}", timeout=5, headers=MONITOR_HEADERS)
    except SidecarError:
        return None
    if not isinstance(r, dict) or not isinstance(r.get("endpoints"), list):
        return None
    out = {"trades": 0, "health": 0, "capture": (r.get("settings") or {}).get("capture", {}).get("metrics")}
    for e in r["endpoints"]:
        if not isinstance(e, dict):
            continue
        ep, n = str(e.get("endpoint") or ""), e.get("count")
        if not isinstance(n, (int, float)) or isinstance(n, bool):
            continue
        if ep.endswith("/order/trades"):
            out["trades"] += int(n)
        elif ep.endswith("/order/trade_cache_health"):
            out["health"] += int(n)
    return out


def grids_in(data: Path) -> list[Path]:
    """資料夾裡的網格設定（state\\<環境>\\<帳戶>\\grids.json，任何一層都算）。有的話主機的引擎會接續那些網格：
    連上就向券商更新委託、時段準備讀部位、刪單——檢查工具不能用這種資料夾。"""
    try:
        return sorted(p for p in Path(data).glob("state/**/grids.json") if p.is_file())
    except OSError:
        return []


def grids_refusal(data: Path, found: list[Path]) -> str:
    return (f"--data {data} 裡有網格的設定（{found[0]}{f' 等 {len(found)} 個' if len(found) > 1 else ''}）："
            "檢查工具會接續那些網格（帳務查詢、刪單），不能用。請不給 --data（用新的暫存資料夾），或給一個沒有網格的資料夾")


# ── 檢查 ──────────────────────────────────────────────────────────────────

class Checker:
    def __init__(self, args: argparse.Namespace, rep: Report) -> None:
        self.args = args
        self.rep = rep
        self.base = str(args.sidecar).rstrip("/")
        self.client = SidecarClient(self.base)
        self.allow_orders = bool(args.orders)
        self.wait_s = max(0.5, float(args.wait))
        self.token = secrets.token_urlsafe(16)
        self.data: Path | None = None
        self.own_data = False
        self.host: Any = None
        self.engine: Engine | None = None
        self.server: Any = None
        self.port = 0
        self.probe: BrokerHTTP | None = None
        self.budget = Budget(None)
        self.events: list[Any] = []
        self.raw_orders: list[Any] = []
        self.raw_stream: SseStream | None = None
        self.accounts: dict[str, dict] = {}
        self.near = ""                  # 台指近月的實際代號
        self.sent: list[str] = []       # 送出的委託（broker_id）
        self.engine_budget0 = 0         # 主機的引擎開始時，資料夾裡已經記的帳務查詢次數

    # 主機與引擎
    def _factory(self) -> Callable[[str, dict], Any]:
        inner = make_factory(self.base, budget=self.engine._budget if self.engine else None)
        allow = self.allow_orders

        def factory(env: str, accounts: dict) -> Any:
            if env != "sim":
                raise RuntimeError("檢查工具只連模擬環境")
            b = inner(env, accounts)
            if not allow:
                def no_place(o: Any) -> PlaceResult:
                    return PlaceResult(ok=False, not_sent=True, msg="沒有送出：檢查工具沒有帶 --orders，不送委託")

                def no_cancel(o: Any) -> PlaceResult:
                    return PlaceResult(ok=False, not_sent=True, broker_id=getattr(o, "broker_id", ""),
                                       msg="刪單沒有送出：檢查工具沒有帶 --orders，不刪單")
                b.place = no_place                                    # 主機開著的時候也不會送出任何委託
                b.cancel = no_cancel                                  # 刪單也不送（刪單找不到單時會向券商更新委託＝帳務查詢）
            return b
        return factory

    def acct_used(self) -> int:
        """這次檢查用掉的帳務查詢：檢查用的連線＋主機的引擎（引擎的計數存在資料夾裡，只算這次開始以後的）。"""
        n = self.budget.mine_today()
        if self.engine is not None:
            n += max(0, self.engine._budget.mine_today() - self.engine_budget0)
        return n

    def start_host(self) -> bool:
        it = self.rep.item("host")
        if self.args.data:
            self.data = Path(self.args.data)
            if self.data.resolve() == webhost.default_data_dir().resolve():
                it.done(FAIL, "不要用正式的資料夾（請不給 --data，用暫存資料夾）")
                return False
            found = grids_in(self.data)
            if found:
                it.done(FAIL, grids_refusal(self.data, found))
                return False
        else:
            self.data = Path(tempfile.mkdtemp(prefix="gridlite_simcheck_"))
            self.own_data = True
        self.data.mkdir(parents=True, exist_ok=True)
        glog.setup(self.data, echo=False)                               # 券商層的日誌寫進這個資料夾，不印在畫面上
        logs: list[str] = []
        # 行事曆只看星期：這個工具不交易，不去證交所抓休市表（除了網頁版的伺服器，什麼都不連）
        self.engine = Engine(self.data, self.base, log=lambda m, lv="info": logs.append(f"[{lv}] {m}"),
                             calendar=lambda d: d.weekday() < 5)
        self.engine_budget0 = self.engine._budget.mine_today()
        self.engine._factory = self._factory()
        host = webhost.WebHost(self.data, self.base, token=self.token, port=self.args.port)
        host.engine = self.engine
        host.api = webhost.WebApi(host)
        try:
            srv = webhost.WebServer(("127.0.0.1", int(self.args.port)),
                                    webhost.make_handler(host, webhost.api_methods(), lambda: None))
        except OSError as e:
            it.done(FAIL, f"127.0.0.1:{self.args.port} 開不起來（{e}）：換一個 --port，或用 --port 0（隨機）")
            return False
        self.server = srv
        self.host = host
        self.port = srv.server_address[1]
        host.set_port(self.port)
        threading.Thread(target=srv.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True,
                         name="simcheck-http").start()
        threading.Thread(target=host.watch_loop, daemon=True, name="simcheck-watch").start()
        self.engine.start()
        it.step(f"主機開在 http://127.0.0.1:{self.port}/（資料夾 {self.data}）")

        def state() -> dict:
            try:
                s = http_api(self.port, self.token, "state")
            except (OSError, ValueError, http.client.HTTPException):
                return {}
            return s if isinstance(s, dict) else {}

        ok = wait_for(lambda: bool(state().get("connected")), max(self.wait_s, 8.0), 0.3)
        s = state()
        it.step(f"state：環境 {s.get('env')}、連線 {s.get('connected')}（{s.get('conn_text')}）、"
                f"帳戶 證券 {((s.get('accounts') or {}).get('stock'))}・期貨 {((s.get('accounts') or {}).get('future'))}")
        if not ok or s.get("env") != "sim":
            it.done(FAIL, "引擎沒有連上模擬環境：看網頁版有沒有登入")
            return False
        found = http_api(self.port, self.token, "search", {"q": "TXF"})
        it.step(f"search TXF：{len(found) if isinstance(found, list) else found}")
        months = http_api(self.port, self.token, "months", {"root": "TXF"})
        it.step(f"months TXF：{[m.get('code') for m in months] if isinstance(months, list) else months}")
        spec = {"kind": "future", "code": "TXF", "month": "R1", "direction": "short", "upper": "1", "lower": "0",
                "grids": 10, "lots": 1}
        pv = http_api(self.port, self.token, "preview", {"spec": spec})
        it.step(f"preview（故意給錯的上下界）：ok={pv.get('ok') if isinstance(pv, dict) else pv}、"
                f"{'；'.join((pv or {}).get('errors') or [])[:80] if isinstance(pv, dict) else ''}")
        it.done(PASS, f"主機在 127.0.0.1:{self.port}、引擎連上模擬環境")
        return True

    # 給 §17 用的另一個券商連線（不是引擎那一個）
    def start_probe(self) -> bool:
        b = BrokerHTTP("sim", base=self.base, budget=self.budget, clock=taipei_now)
        b.set_sink(self.events.append)
        try:
            b.connect()
        except Exception as e:  # noqa: BLE001
            self.rep.out(f"（檢查用的券商連線連不上：{e}）")
            return False
        b.learn_orders([])
        self.probe = b
        try:
            accts = self.client.request("GET", "/api/v1/auth/accounts", timeout=5) or []
        except SidecarError:
            accts = []
        for a in accts if isinstance(accts, list) else []:
            if isinstance(a, dict) and a.get("account_type") in ("S", "F") and a.get("account_type") not in self.accounts:
                self.accounts[a["account_type"]] = a
        self.raw_stream = SseStream(self.client, "/api/v1/stream/data/order_event",
                                    lambda n, p: self.raw_orders.append((n, p)), None, name="simcheck-orders")
        self.raw_stream.start()
        return True

    def check_bidask(self) -> None:
        it = self.rep.item("bidask")
        st = {name: stream_status(self.base, f"/api/v1/stream/data/{name}") for name in ("bidask_fop", "bidask_stk")}
        it.step(f"GET /api/v1/stream/data/bidask_fop → HTTP {st['bidask_fop'] or '沒有回應'}；bidask_stk → "
                f"HTTP {st['bidask_stk'] or '沒有回應'}")
        all_st = stream_status(self.base, "/api/v1/stream/data?region=TW")
        it.step(f"GET /api/v1/stream/data?region=TW（總串流）→ HTTP {all_st or '沒有回應'}")
        eng_b = getattr(self.engine, "_broker", None) if self.engine else None
        it.step(f"引擎的券商層現在用：{getattr(eng_b, 'bidask_stream', '') or '（還沒連）'}；檢查用的連線用："
                f"{getattr(self.probe, 'bidask_stream', '') or '（沒連）'}")
        got = None
        if self.probe is not None:
            try:
                info = self.probe.contract(KIND_FUTURE, "TXFR1")
                self.near = info.code
                self.probe.subscribe(info, ("Tick", "BidAsk"))
                it.step(f"訂 {info.code}（台指近月）的逐筆與五檔（不退訂，跟網頁版共用），等 {self.wait_s:g} 秒")
                wait_for(lambda: any(isinstance(e, BidAskEvent) and e.code == info.code for e in self.events), self.wait_s)
                got = next((e for e in self.events if isinstance(e, BidAskEvent) and e.code == info.code), None)
            except Exception as e:  # noqa: BLE001
                it.step(f"訂閱失敗：{e}")
        single = st["bidask_fop"] == 200 and st["bidask_stk"] == 200
        mode = getattr(self.probe, "bidask_stream", "")
        if got is not None:
            it.step(f"收到五檔：委買1 {got.bid1}、委賣1 {got.ask1}（交易所時間 {got.ts}），走的是 {mode} 串流")
            return it.done(PASS if single else WARN,
                           "單一事件路徑可以用" if single else "單一事件路徑不在，程式會自己改用總串流（auto）")
        if single:
            return it.done(LOOK, "單一事件路徑在，但這段時間沒收到五檔（可能不在交易時段），請在交易時段再跑一次")
        return it.done(WARN if all_st == 200 else FAIL,
                       "單一事件路徑不在：程式會改用總串流" + ("" if all_st == 200 else "；總串流也接不上"))

    def check_snapshot(self) -> None:
        it = self.rep.item("snapshot")
        rows = []
        for q in ("TXFR1", "TXFR2"):
            try:
                base = self.client.request("GET", f"/api/v1/data/contracts/{q}", timeout=5) or {}
                code = str(base.get("target_code") or base.get("code") or "")
                if code:
                    rows.append({"code": code, "exchange": "TAIFEX", "security_type": "FUT"})
            except SidecarError as e:
                it.step(f"{q} 查不到（{e.message}）")
        rows.append({"code": "2330", "exchange": "TSE", "security_type": "STK"})
        try:
            snaps = self.client.request("POST", "/api/v1/data/snapshots", {"contracts": rows}, timeout=10) or []
        except SidecarError as e:
            return it.done(FAIL, f"快照讀不到（{e.message}）")
        now = taipei_now()
        missing = zeros = 0
        want = {r["code"] for r in rows}
        for s in snaps if isinstance(snaps, list) else []:
            if not isinstance(s, dict) or str(s.get("code") or "") not in want:
                continue
            has_b, has_s = "buy_price" in s, "sell_price" in s
            missing += (not has_b) + (not has_s)
            zeros += (has_b and not s.get("buy_price")) + (has_s and not s.get("sell_price"))
            ts = parse_naive(s.get("datetime"))
            age = f"{(now - ts).total_seconds():.0f} 秒前" if ts else "看不懂"
            it.step(f"{s.get('code')}：buy_price{'＝' + str(s.get('buy_price')) if has_b else ' 沒有欄位'}、sell_price"
                    f"{'＝' + str(s.get('sell_price')) if has_s else ' 沒有欄位'}、close {s.get('close')}、"
                    f"total_volume {s.get('total_volume')}、datetime {s.get('datetime')}（{age}）")
        it.step("datetime 跟現在差很多、而且盤中一直不動：是最後成交時間；跟著現在走：是快照時間")
        hint = []
        if zeros:
            hint.append("有對手價是 0（有欄位）")
        if missing:
            hint.append("有對手價沒有欄位")
        it.done(LOOK, "；".join(hint) or "這次每一檔都有對手價：收盤後或冷門月份再跑一次看沒有對手價的樣子")

    def check_metrics(self) -> None:
        it = self.rep.item("metrics")
        before = _metrics_counts(self.client, taipei_now())
        if before is None:
            return it.done(LOOK, "本機統計讀不到（/api/v1/monitor/metrics）：整台的帳務查詢次數程式會當成讀不到")
        it.step(f"統計開著嗎：{before.get('capture')}；之前 order 類 /order/trades {before['trades']} 次、"
                f"trade_cache_health {before['health']} 次")
        n = 0
        for at, a in sorted(self.accounts.items()):
            for _ in range(3):
                try:
                    self.client.request("POST", "/api/v1/order/trades", {**acct_req(a), "refresh": False}, timeout=10)
                    self.client.request("POST", "/api/v1/order/trade_cache_health", acct_req(a), timeout=5)
                    n += 1
                except SidecarError as e:
                    it.step(f"{at} 帳戶讀快取失敗：{e.message}")
                    break
        it.step(f"讀了 {n} 次委託快取（refresh:false，不算帳務查詢）＋{n} 次健康度；等統計更新")
        after = before
        t0 = time.monotonic()
        while time.monotonic() - t0 < min(8.0, self.wait_s):
            time.sleep(1.0)
            got = _metrics_counts(self.client, taipei_now())
            if got is not None:
                after = got
                if after["trades"] != before["trades"] or after["health"] != before["health"]:
                    break
        dt_trades, dt_health = after["trades"] - before["trades"], after["health"] - before["health"]
        it.step(f"之後 order 類 /order/trades 多了 {dt_trades} 次、trade_cache_health 多了 {dt_health} 次")
        if n == 0:
            return it.done(LOOK, "沒有帳戶可以讀快取")
        if dt_trades == 0 and dt_health == 0:
            return it.done(PASS, "refresh:false 與健康度不會被記成 order 類：整台計數不用扣")
        return it.done(WARN, f"會被記成 order 類（{dt_trades}／{dt_health}）：整台的帳務查詢次數要扣掉這兩種，不然會多算")

    def _place_check_order(self, it: Item, side: str, cond: str, qty: int) -> tuple[LiveOrder | None, Any]:
        ok, why = sim_ok(self.client)
        if not ok:
            it.step(f"不送：{why}")
            return None, None
        if self.probe is None:
            it.step("不送：檢查用的券商連線沒連上")
            return None, None
        info = self.probe.contract(KIND_FUTURE, "TMFR1")
        price = info.limit_down if side == "Buy" else info.limit_up      # 掛在漲跌停：不會成交
        o = LiveOrder(cid="check", grid_id=CHECK_TAG_GRID, side=side, price=Decimal(str(price)), qty=qty, cond=cond,
                      kind=KIND_FUTURE, code=info.code, price_type="LMT", order_type="ROD")
        res = self.probe.place(o)
        if res.broker_id:
            o.broker_id, o.seqno, o.ordno = res.broker_id, res.seqno or "", res.ordno or ""
            self.sent.append(res.broker_id)
        it.step(f"送出 {info.code} {'買' if side == 'Buy' else '賣'} {qty} 口 {cond} @{price}（LMT ROD、標記 LG{CHECK_TAG_GRID}）→ "
                f"{'成功' if res.ok else ('結果不明' if res.timeout else '沒有成功')}"
                f"{'：' + res.msg if res.msg else ''}（編號 {res.broker_id or '—'}）")
        return o, res

    def _cancel_check_order(self, it: Item, o: LiveOrder) -> None:
        if self.probe is None or not o.broker_id:
            return
        res = self.probe.cancel(o)
        it.step(f"刪單 {o.broker_id} → {'成功' if res.ok else '沒有成功'}{'：' + res.msg if res.msg else ''}")

    def check_tag(self) -> None:
        it = self.rep.item("tag")
        a = self.accounts.get("F")
        if a is None:
            return it.done(SKIP, "沒有期貨帳戶")
        try:
            rows = self.client.request("POST", "/api/v1/order/trades", {**acct_req(a), "refresh": False}, timeout=10) or []
        except SidecarError as e:
            return it.done(FAIL, f"期貨委託清單讀不到（{e.message}）")
        tagged = [t for t in rows if isinstance(t, dict) and ((t.get("order") or {}).get("custom_field"))]
        it.step(f"期貨委託清單（refresh:false）{len(rows)} 筆，帶標記的 {len(tagged)} 筆"
                + (f"（例：{(tagged[0].get('order') or {}).get('custom_field')}）" if tagged else ""))
        if not self.allow_orders:
            if tagged:
                return it.done(PASS, "委託清單看得到期貨的標記；回報本身有沒有要帶 --orders 看")
            return it.done(LOOK, "清單裡沒有帶標記的期貨委託：帶 --orders 送一筆不會成交的單來確認")
        o, res = self._place_check_order(it, "Buy", "New", 1)
        if o is None or not (res and res.ok):
            return it.done(FAIL if res is not None else SKIP, "檢查用的委託沒有送出")
        wait_for(lambda: self._raw_order_of(o) is not None, self.wait_s)
        raw = self._raw_order_of(o)
        if raw is None:
            it.step("等不到這筆的委託回報（串流）")
        else:
            order = (raw.get("order") or {}) if isinstance(raw, dict) else {}
            it.step(f"委託回報裡的 custom_field：{order.get('custom_field') if 'custom_field' in order else '沒有這個欄位'}")
        try:
            rows = self.client.request("POST", "/api/v1/order/trades", {**acct_req(a), "refresh": False}, timeout=10) or []
        except SidecarError:
            rows = []
        mine = next((t for t in rows if isinstance(t, dict) and (t.get("order") or {}).get("id") == res.broker_id), None)
        cf = ((mine or {}).get("order") or {}).get("custom_field")
        it.step(f"委託清單裡這筆的 custom_field：{cf if mine else '清單裡找不到這筆'}")
        self._cancel_check_order(it, o)
        if mine and cf == f"LG{CHECK_TAG_GRID}":
            in_report = raw is not None and "custom_field" in ((raw.get("order") or {}) if isinstance(raw, dict) else {}) \
                and bool((raw.get("order") or {}).get("custom_field"))
            return it.done(PASS, "委託清單看得到標記" + ("；回報本身也有" if in_report else "；回報本身沒有（照設計靠編號對）"))
        return it.done(WARN, "委託清單看不到期貨的標記：別人的委託只能靠編號分辨")

    def _raw_order_of(self, o: LiveOrder) -> dict | None:
        for _n, p in list(self.raw_orders):
            data = (p or {}).get("data") if isinstance(p, dict) else None
            body = (data or {}).get("FuturesOrder") if isinstance(data, dict) else None
            if isinstance(body, dict) and ((body.get("order") or {}).get("id") == o.broker_id
                                           or (o.seqno and (body.get("order") or {}).get("seqno") == o.seqno)):
                return body
        return None

    def check_cover(self) -> None:
        it = self.rep.item("cover")
        it.step("做空網格遇到同月份多空沖銷：模擬環境開一個做空網格、在同月份手動買進，看帳上淨部位與網格的暫停（G2／G3），要人工看")
        if not self.allow_orders:
            return it.done(SKIP, "要帶 --orders 才會送平倉賣單來看")
        if self.probe is None:
            return it.done(SKIP, "檢查用的券商連線沒連上")
        try:
            rows = self.probe.positions(KIND_FUTURE, manual=True)            # 帳務查詢一次
        except Exception as e:  # noqa: BLE001
            return it.done(FAIL, f"讀不到期貨部位（{e}）")
        info = self.probe.contract(KIND_FUTURE, "TMFR1")
        net = sum((r.qty if r.direction == "Buy" else -r.qty) for r in rows if r.code == info.code)
        it.step(f"帳上 {info.code} 淨部位 {net}（讀了一次期貨部位）")
        qty = max(0, net) + 1
        n0 = len(self.raw_orders)
        o, res = self._place_check_order(it, "Sell", "Cover", qty)
        if o is None:
            return it.done(SKIP, "沒有送出")
        wait_for(lambda: self._raw_order_of(o) is not None or len(self.raw_orders) > n0, min(5.0, self.wait_s))
        raw = self._raw_order_of(o)
        op = (raw or {}).get("operation") or {}
        if raw is not None:
            it.step(f"委託回報：op_code {op.get('op_code')}、{op.get('op_msg') or '（沒有訊息）'}")
        rejected = (res is not None and not res.ok and not res.timeout) or (raw is not None and str(op.get("op_code")) != "00")
        if not rejected and res is not None and res.ok:
            self._cancel_check_order(it, o)
        return it.done(LOOK, ("券商退單" if rejected else "券商沒有退單（掛上了、已刪掉）") + f"：平倉賣 {qty} 口、帳上多單 {max(0, net)}")

    def check_night(self) -> None:
        it = self.rep.item("night")
        now = taipei_now()
        night_now = now.time() >= dt.time(15, 0) or now.time() < dt.time(5, 0)
        found = []
        for root in ("ZEF", "ZFF"):
            it.step(f"{root}：程式現在當成{'有' if sessions.has_night(root) else '沒有'}夜盤")
            if self.probe is None:
                continue
            try:
                info = self.probe.contract(KIND_FUTURE, f"{root}R1")
            except Exception as e:  # noqa: BLE001
                it.step(f"{root}R1 查不到（{e}）")
                continue
            it.step(f"{root}R1 → {info.code}（{info.name}）")
            if night_now:
                self.probe.subscribe(info, ("Tick",))
                found.append(info.code)
        if not night_now:
            return it.done(LOOK, "現在不是夜盤時間：15:00 以後再跑一次（或在網頁版看 ZEF、ZFF 夜盤有沒有成交）")
        if found:
            wait_for(lambda: any(isinstance(e, TickEvent) and e.code in found for e in self.events), self.wait_s)
        ticks = sorted({e.code for e in self.events if isinstance(e, TickEvent) and e.code in found})
        if ticks:
            return it.done(WARN, f"夜盤有成交（{'、'.join(ticks)}）：要把 ZEF／ZFF 加進有夜盤的商品")
        return it.done(LOOK, f"等了 {self.wait_s:g} 秒沒有夜盤成交（冷門商品可能只是沒人交易）：多看幾次")

    def check_r1r2(self) -> None:
        it = self.rep.item("r1r2")
        today = taipei_now().date()
        settle = None
        for q in ("TXFR1", "TXFR2"):
            try:
                base = self.client.request("GET", f"/api/v1/data/contracts/{q}", timeout=5) or {}
            except SidecarError as e:
                it.step(f"{q} 查不到（{e.message}）")
                continue
            tc = str(base.get("target_code") or "")
            ltd = ""
            if tc:
                try:
                    info = self.client.request("GET", f"/api/v1/data/contracts/{tc}/info", timeout=5) or {}
                    ltd = str(info.get("last_trading_date") or info.get("delivery_date") or "")[:10]
                except SidecarError:
                    ltd = ""
            if q == "TXFR1" and ltd:
                try:
                    settle = dt.date.fromisoformat(ltd)
                except ValueError:
                    settle = None
            it.step(f"{q} → target_code {tc or '（沒有）'}，最後交易日 {ltd or '查不到'}")
        if settle == today:
            return it.done(LOOK, "今天是結算日：13:30、14:45、15:00 各跑一次，看 R1 什麼時候換成下個月")
        when = settle.isoformat() if settle else "（查不到）"
        return it.done(LOOK, f"近月結算日 {when}：那天 13:30、14:45、15:00 各跑一次，記下 R1 換月的時間")

    def close(self) -> None:
        if self.raw_stream is not None:
            try:
                self.raw_stream.stop()
            except Exception:  # noqa: BLE001
                pass
        if self.probe is not None:
            try:
                self.probe.close()
            except Exception:  # noqa: BLE001
                pass
        if self.host is not None:
            self.host.stop()
        if self.engine is not None:
            try:
                self.engine.stop()
            except Exception:  # noqa: BLE001
                pass
        if self.server is not None:
            try:
                self.server.shutdown()
                self.server.server_close()
            except Exception:  # noqa: BLE001
                pass
        glog.setup(None)
        if self.own_data and self.data is not None and not self.args.keep_data:
            shutil.rmtree(self.data, ignore_errors=True)


# ── 啟動 ──────────────────────────────────────────────────────────────────

def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="簡易蛛網：模擬環境確認工具（DESIGN §17）")
    p.add_argument("--sidecar", default=DEFAULT_SIDECAR, help="網頁版的伺服器（經啟動器的轉送）")
    p.add_argument("--port", type=int, default=DEFAULT_PORT, help="主機要開的埠（不能是正式的埠；0＝隨機）")
    p.add_argument("--data", default="", help="主機的資料夾（預設新的暫存資料夾）")
    p.add_argument("--wait", type=float, default=20.0, help="等五檔、回報、連線最多幾秒")
    p.add_argument("--orders", action="store_true",
                   help="送檢查用的委託（只在模擬環境；微台 1 口、掛在漲跌停、看完就刪；同帳戶做微台近月的網格會暫停）")
    p.add_argument("--keep-open", action="store_true", help="檢查完主機先不關（按 Ctrl+C 結束）")
    p.add_argument("--keep-data", action="store_true", help="暫存資料夾留著（看紀錄用）")
    p.add_argument("--json", default="", help="結果另外存成 JSON")
    return p.parse_args(argv)


def main(argv: list[str] | None = None, out: Callable[[str], None] | None = None) -> int:
    args = parse_args(argv)
    rep = Report(out)
    if args.port in FORBIDDEN_PORTS:
        rep.out(f"--port {args.port} 是正式在用的埠，不能用：換一個（例：{DEFAULT_PORT}），或用 0（隨機）")
        return 2
    if args.data:
        data = Path(args.data)
        # 正式的資料夾不去翻（裡面是使用者的網格與紀錄）：交給 start_host 擋下
        found = [] if data.resolve() == webhost.default_data_dir().resolve() else grids_in(data)
        if found:
            rep.out(grids_refusal(data, found) + "（沒有連網頁版、沒有開主機、沒有送任何東西）")
            return 2
    it = rep.item("env")
    ok, why = sim_ok(SidecarClient(str(args.sidecar).rstrip("/")))
    it.step(f"GET {args.sidecar}/api/v1/info")
    if not ok:
        it.done(FAIL, f"{why}：這個工具只在模擬環境跑，停止（沒有開主機、沒有送任何東西）")
        rep.table()
        return 2
    it.done(PASS, f"模擬環境（伺服器程序 {why or '—'}）")
    ck = Checker(args, rep)
    code = 0
    try:
        if ck.start_host():
            ck.start_probe()
            for fn in (ck.check_bidask, ck.check_snapshot, ck.check_metrics, ck.check_tag, ck.check_cover,
                       ck.check_night, ck.check_r1r2):
                try:
                    fn()
                except Exception as e:  # noqa: BLE001  一項出錯不影響別的
                    cur = rep.items[-1] if rep.items and not rep.items[-1].result else rep.item(fn.__name__)
                    cur.done(FAIL, f"程式出錯（{type(e).__name__}：{e}）")
            rep.out("")
            rep.out(f"這次檢查用掉的帳務查詢（檢查用的連線＋主機的引擎）：{ck.acct_used()} 次；送出的委託：{len(ck.sent)} 筆"
                    + ("（都刪掉了）" if ck.sent else ""))
            if args.keep_open:
                rep.out(f"主機開著：http://127.0.0.1:{ck.port}/（按 Ctrl+C 結束）")
                try:
                    while True:
                        time.sleep(1.0)
                except KeyboardInterrupt:
                    pass
        else:
            code = 1
    finally:
        ck.close()
    rep.table()
    if any(i.result == FAIL for i in rep.items):
        code = 1
    if args.json:
        Path(args.json).write_bytes(json.dumps({**rep.as_dict(), "port": ck.port, "orders_sent": len(ck.sent),
                                                "acct_queries": ck.acct_used()},
                                               ensure_ascii=False, indent=1).encode("utf-8"))
    return code


if __name__ == "__main__":
    sys.exit(main())
