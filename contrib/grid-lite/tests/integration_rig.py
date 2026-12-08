"""端到端測試的裝置：真的引擎＋真的 broker_http（預設的 broker_factory）＋假伺服器（tests/fake_sidecar.py，只綁 127.0.0.1 的
隨機埠）＋一個很小的「交易所」（Exchange：成交、刪單照真的伺服器的格式推進回報串流，同時改假伺服器的委託清單與帳上部位）。
不連網、不碰正式埠、不送任何真的委託。

    e = E2E(tmp_path)                 # 2026-12-02（三）09:00:30，模擬環境；TXF 12 月（TXFL6）、2330
    e.login()                         # web_state（模擬環境自動連）＋一輪
    gid = e.save(fut_spec("short"))
    e.start(gid)                      # start_grid（要確認的自動帶 token）
    e.step(2)                         # 時鐘 +0.5 秒、引擎一輪
    t = e.ex.live("TXFL6")[0]         # 假伺服器上掛著的委託（Trade dict）
    e.ex.fill(t); e.deliver()         # 成交：推成交回報、等它進到引擎的佇列再跑一輪
    e.close()

時間：引擎用假時鐘（Clock），假伺服器的委託時間（order_ts）、回報的時間都照假時鐘算（結果不明的單要照時間對回）。
串流事件是背景執行緒送進引擎佇列的：deliver(n) 等 n 則進來再跑一輪；wait_until(cond) 一直跑（不動時鐘）直到成立。
"""
from __future__ import annotations

import datetime as dt
import time
from pathlib import Path
from typing import Any, Callable

from engine_rig import Clock, fut_spec, stock_spec, trading_day
from fake_sidecar import FUT_ACCT, STOCK_ACCT, FakeSidecar
from glite.engine import Engine

T0 = dt.datetime(2026, 12, 2, 9, 0, 30)          # 星期三；期貨日盤、股票都在連續交易
IDENT = "0123456789abcdef"
IDENT2 = "fedcba9876543210"
ACCT_OF = {"S": STOCK_ACCT, "F": FUT_ACCT}


def epoch(t: dt.datetime) -> float:
    """台北時間 naive → Unix epoch 秒（假伺服器的 order_ts、回報的 ts 都是 epoch）。"""
    return (t - dt.timedelta(hours=8)).replace(tzinfo=dt.timezone.utc).timestamp()


def web(env: str = "sim", ident: str = IDENT, logged_in: bool = True) -> dict:
    """主機交給引擎 web_state 的內容（webhost.WebHost.web_info 的格式）。"""
    return {"logged_in": logged_in, "env": env if logged_in else None,
            "accounts": {"stock": "98***02", "future": "91***98"} if logged_in else {"stock": None, "future": None},
            "instance": "inst-1", "why": "" if logged_in else "網頁版還沒登入永豐", "reachable": True,
            "ident": ident if logged_in else ""}


def fut_info(code: str, month: str, ltd: str, ref: float, day: str, *, root: str = "TXF", mult: float = 200.0,
             name: str = "臺股期貨") -> dict:
    """假伺服器 /api/v1/data/contracts/{code}/info 的期貨合約（漲跌停 ±10%）。"""
    return {"dataset": "TW/FUT", "security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": code,
            "name": f"{name} {month}", "root": root, "delivery_month": month, "delivery_date": ltd,
            "last_trading_date": ltd, "underlying_kind": "I", "multiplier": mult, "tick_basis": "fixed", "tick": 1.0,
            "spec_kind": "index_fut", "reference": ref, "limit_up": round(ref * 1.1), "limit_down": round(ref * 0.9),
            "update_date": day}


def prepare(fs: FakeSidecar, clock: Clock, *, fut_ref: float = 23000.0, far_ref: float = 23050.0,
            stock_ref: float = 1000.0) -> None:
    """假伺服器的商品、快照、時間：TXF 近月 TXFL6（12/16 結算）、遠月 TXFA7、2330（參考價 1000、漲跌停 900～1100）。
    合約資料的 update_date＝假時鐘的日期；新委託的 order_ts 跟著假時鐘。"""
    day = clock().date().isoformat()
    fs.ts_fn = lambda: epoch(clock())
    fs.contracts["TXFR1"] = {"security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": "TXFR1",
                             "target_code": "TXFL6"}
    fs.contracts["TXFR2"] = {"security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": "TXFR2",
                             "target_code": "TXFA7"}
    for code in ("TXFL6", "TXFA7"):
        fs.contracts[code] = {"security_type": "FUT", "region": "TW", "exchange": "TAIFEX", "code": code,
                              "target_code": None}
    fs.infos["TXFL6"] = fut_info("TXFL6", "202612", "2026-12-16", fut_ref, day)
    fs.infos["TXFA7"] = fut_info("TXFA7", "202701", "2027-01-20", far_ref, day)
    fs.infos["2330"].update(update_date=day, reference=stock_ref, limit_up=round(stock_ref * 1.1),
                            limit_down=round(stock_ref * 0.9))
    fs.contracts["futures"] = [   # GET /api/v1/data/contracts/futures?root=TXF（找下個月合約）
        {"code": "TXFR1", "root": "TXF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
        {"code": "TXFL6", "root": "TXF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
        {"code": "TXFA7", "root": "TXF", "delivery_month": "202701", "last_trading_date": "2027-01-20"},
    ]
    set_snapshots(fs, clock, {"TXFL6": (fut_ref, 1), "TXFA7": (far_ref, 1), "2330": (stock_ref, 5)})


def set_snapshots(fs: FakeSidecar, clock: Clock, prices: dict) -> None:
    """假伺服器的行情快照：{代號: (成交價, 委買委賣離成交價幾元)}；時間＝假時鐘現在。"""
    t = clock().isoformat()
    fs.snapshots = [{"code": c, "close": float(p), "total_volume": 10, "datetime": t, "buy_price": float(p) - gap,
                     "sell_price": float(p) + gap, "change_price": 0.0} for c, (p, gap) in prices.items()]


class Exchange:
    """假伺服器上的交易所：成交（fill）、刪單（cancel／ack_cancels）推真的伺服器格式的回報，改委託清單（refresh:false 讀得到），
    帳上部位（/portfolio/position_unit）跟著成交改。期貨的回報不帶委託標記（同真的伺服器）。"""

    def __init__(self, fs: FakeSidecar, clock: Clock) -> None:
        self.fs = fs
        self.clock = clock
        self.net: dict[tuple[str, str], int] = {}
        self._cancel_seen = 0
        self._seq = 0

    # ── 查 ──
    def trades(self, at: str | None = None) -> list[dict]:
        out: list[dict] = []
        for k in (("S", "F") if at is None else (at,)):
            out.extend(self.fs.trades.get(k, []))
        return out

    @staticmethod
    def remaining(t: dict) -> int:
        o, s = t["order"], t["status"]
        return int(o.get("quantity") or 0) - int(s.get("deal_quantity") or 0) - int(s.get("cancel_quantity") or 0)

    @staticmethod
    def kind_of(t: dict) -> str:
        return "F" if (t.get("contract") or {}).get("security_type") == "FUT" else "S"

    def live(self, code: str | None = None, side: str | None = None, price: Any = None,
             octype: str | None = None) -> list[dict]:
        """還掛著（沒成交完、沒刪掉）的委託，照送單順序。"""
        out = []
        for t in self.trades():
            o, s = t["order"], t["status"]
            if s.get("status") in ("Filled", "Cancelled", "Failed") or self.remaining(t) <= 0:
                continue
            if code and (t.get("contract") or {}).get("code") != code:
                continue
            if side and o.get("action") != side:
                continue
            if price is not None and float(o.get("price") or 0) != float(price):
                continue
            if octype and o.get("octype") != octype:
                continue
            out.append(t)
        return out

    def placed(self, code: str | None = None) -> list[dict]:
        """引擎送過的委託本文（/order/place_order 的 futures_order／stock_order）。"""
        out = []
        for b in self.fs.bodies("/api/v1/order/place_order"):
            o = (b or {}).get("futures_order") or (b or {}).get("stock_order") or {}
            if code and ((b or {}).get("contract") or {}).get("code") != code:
                continue
            out.append(o)
        return out

    # ── 部位 ──
    def set_net(self, at: str, code: str, qty: int, price: float = 0.0) -> None:
        self.net[(at, code)] = int(qty)
        self._publish_positions(at, {code: price})

    def _publish_positions(self, at: str, px: dict | None = None) -> None:
        rows = []
        for (k, code), n in sorted(self.net.items()):
            if k != at or n == 0:
                continue
            row = {"code": code, "direction": "Buy" if n > 0 else "Sell", "quantity": abs(n),
                   "price": float((px or {}).get(code) or 0.0), "last_price": 0.0}
            if at == "S":
                row.update(cond="Cash", yd_quantity=0)
            rows.append(row)
        self.fs.positions[(at, "Common")] = rows

    # ── 成交、刪單 ──
    def _ids(self, t: dict) -> dict:
        o = t["order"]
        return {"id": o["id"], "seqno": o.get("seqno"), "ordno": o.get("ordno")}

    def fill(self, t: dict, qty: int | None = None, price: Any = None, *, push: bool = True) -> int:
        """成交 qty（預設剩下的全部）@ price（預設委託價；市價、範圍市價一定要給）。"""
        o, s = t["order"], t["status"]
        n = self.remaining(t) if qty is None else min(int(qty), self.remaining(t))
        if n <= 0:
            return 0
        px = float(price if price is not None else (o.get("price") or 0))
        assert px > 0, "市價單的成交價要給"
        now = self.clock()
        self._seq += 1
        s["deal_quantity"] = int(s.get("deal_quantity") or 0) + n
        s.setdefault("deals", []).append({"seq": f"d{self._seq}", "price": px, "quantity": n, "ts": epoch(now)})
        s["status"] = "Filled" if self.remaining(t) == 0 else "PartFilled"
        at = self.kind_of(t)
        code = t["contract"]["code"]
        self.net[(at, code)] = self.net.get((at, code), 0) + (n if o.get("action") == "Buy" else -n)
        self._publish_positions(at, {code: px})
        if push:
            self.fs.push("order_event", self.deal_payload(t, n, px, now))
        return n

    def deal_payload(self, t: dict, n: int, px: float, now: dt.datetime, *, trade_id: str | None = None) -> dict:
        o = t["order"]
        at = self.kind_of(t)
        code = t["contract"]["code"]
        ids = self._ids(t)
        acct = ACCT_OF[at]
        if at == "F":
            return {"state": "FuturesDeal", "data": {"FuturesDeal": {
                "trade_id": trade_id or ids["id"], "seqno": ids["seqno"], "ordno": ids["ordno"],
                "exchange_seq": f"x{self._seq}", "event_id": f"ev{self._seq}-{ids['id']}", "code": code[:3],
                "full_code": code, "action": o.get("action"), "price": px, "quantity": n, "ts": epoch(now),
                "account_id": acct["account_id"], "broker_id": acct["broker_id"]}}}
        return {"state": "StockDeal", "data": {"StockDeal": {
            "trade_id": trade_id or ids["id"], "seqno": ids["seqno"], "ordno": ids["ordno"],
            "exchange_seq": f"x{self._seq}", "event_id": f"ev{self._seq}-{ids['id']}", "code": code,
            "action": o.get("action"), "price": px, "quantity": n, "ts": epoch(now), "order_cond": "Cash",
            "account_id": acct["account_id"]}}}

    def cancel(self, t: dict, *, push: bool = True) -> int:
        """交易所刪掉剩下的量（刪單成功、IOC 沒成交的部分）：委託清單改 Cancelled、推刪單回報。"""
        o, s = t["order"], t["status"]
        n = self.remaining(t)
        if n <= 0:
            return 0
        s["cancel_quantity"] = int(s.get("cancel_quantity") or 0) + n
        s["status"] = "Cancelled"
        if push:
            self.fs.push("order_event", self.order_payload(t, "Cancel", cancel_qty=int(s["cancel_quantity"])))
        return n

    def order_payload(self, t: dict, op: str, *, cancel_qty: int = 0, ok: bool = True, msg: str = "") -> dict:
        o = t["order"]
        at = self.kind_of(t)
        code = t["contract"]["code"]
        acct = ACCT_OF[at]
        body = {"operation": {"op_type": op, "op_code": "00" if ok else "88", "op_msg": msg},
                "order": {"id": o["id"], "seqno": o.get("seqno"), "ordno": o.get("ordno"), "action": o.get("action"),
                          "price": o.get("price"), "quantity": o.get("quantity"),
                          "account": {"account_id": acct["account_id"], "broker_id": acct["broker_id"],
                                      "account_type": acct["account_type"]}},
                "status": {"id": o["id"], "exchange_ts": epoch(self.clock()), "order_quantity": o.get("quantity"),
                           "cancel_quantity": cancel_qty}}
        if at == "F":
            body["contract"] = {"code": code[:3], "full_code": code, "security_type": "FUT"}
            return {"state": "FuturesOrder", "data": {"FuturesOrder": body}}
        body["order"]["custom_field"] = o.get("custom_field")
        body["contract"] = {"code": code, "security_type": "STK"}
        return {"state": "StockOrder", "data": {"StockOrder": body}}

    def ack_cancels(self, *, push: bool = True) -> int:
        """引擎送來的刪單（/order/cancel_order）照順序刪掉剩下的量；回這次刪了幾筆。"""
        bodies = self.fs.bodies("/api/v1/order/cancel_order")
        new, self._cancel_seen = bodies[self._cancel_seen:], len(bodies)
        n = 0
        for b in new:
            tid = (b or {}).get("trade_id")
            t = next((x for x in self.trades() if x["order"]["id"] == tid), None)
            if t is not None and self.cancel(t, push=push):
                n += 1
        return n

    def foreign_fill(self, code: str, side: str, qty: int, price: float, *, at: str = "F", in_list: bool = True) -> dict:
        """別的程式（或手動）在同一個帳戶下的單成交：委託清單多一筆（不在伺服器快取：refresh:true 才看得到）、推成交回報、
        帳上部位跟著改。"""
        contract = {"code": code, "security_type": "FUT" if at == "F" else "STK",
                    "exchange": "TAIFEX" if at == "F" else "TSE"}
        order = {"action": side, "price": price, "quantity": qty, "order_type": "ROD", "price_type": "LMT",
                 "custom_field": "", "octype": "New" if at == "F" else None, "account": dict(ACCT_OF[at])}
        t = self.fs.new_trade(contract, order, "Filled", elsewhere=True, deal_quantity=qty)
        if in_list:
            self.fs.trades.setdefault(at, []).append(t)
        now = self.clock()
        self._seq += 1
        self.net[(at, code)] = self.net.get((at, code), 0) + (qty if side == "Buy" else -qty)
        self._publish_positions(at, {code: price})
        self.fs.push("order_event", self.deal_payload(t, qty, price, now))
        return t


class E2E:
    """真的引擎＋broker_http＋假伺服器＋交易所。restart() 模擬程式重開（同一個資料夾、同一個假伺服器）。"""

    def __init__(self, tmp_path: Path, *, now: dt.datetime = T0, fs: FakeSidecar | None = None,
                 data: Path | None = None, bidask_mode: str | None = None, prep: bool = True) -> None:
        self.fs = fs or FakeSidecar().start()
        self._own_fs = fs is None
        self.clock = Clock(now)
        if prep:
            prepare(self.fs, self.clock)
        self.ex = Exchange(self.fs, self.clock)
        self.data = data or Path(tmp_path) / "data"
        self.logs: list[tuple[str, str]] = []
        self.bidask_mode = bidask_mode
        self.eng = self._new_engine()

    def _log(self, msg: Any, level: str = "info") -> None:
        self.logs.append((level, str(msg)))

    def _new_engine(self) -> Engine:
        eng = Engine(self.data, self.fs.base, log=self._log, clock=self.clock, calendar=trading_day)
        if self.bidask_mode is not None:
            from glite.broker_http import make_factory
            eng._factory = make_factory(self.fs.base, clock=self.clock, budget=eng._budget,
                                        bidask_mode=self.bidask_mode)
        eng.RATE_1S = 1000
        eng.RATE_10S = 10000
        return eng

    def close(self) -> None:
        try:
            self.eng.stop()
        finally:
            if self._own_fs:
                self.fs.stop()

    def restart(self) -> None:
        """程式重開：停掉引擎（掛著的委託不刪、券商連線關掉），同一個資料夾開新的引擎（還沒連上）。"""
        self.eng.stop()
        self.eng = self._new_engine()

    # ── 時間與事件 ──
    @property
    def broker(self) -> Any:
        return self.eng._broker

    def login(self, env: str = "sim", ident: str = IDENT) -> None:
        self.eng.web_state(web(env, ident))
        self.eng.step()

    def step(self, n: int = 1, secs: float = 0.5) -> None:
        for _ in range(n):
            self.clock.advance(secs)
            self.eng.step()

    def deliver(self, n: int = 1, timeout: float = 4.0) -> bool:
        """等 n 則串流事件進到引擎的佇列，再跑一輪（不動時鐘）。"""
        t0 = time.monotonic()
        while self.eng._q.qsize() < n and time.monotonic() - t0 < timeout:
            time.sleep(0.01)
        got = self.eng._q.qsize() >= n
        self.eng.step()
        return got

    def wait_until(self, cond: Callable[[], bool], timeout: float = 4.0, secs: float = 0.0) -> bool:
        """一直跑引擎的一輪（secs＝每輪時鐘往前幾秒），直到 cond() 成立。"""
        t0 = time.monotonic()
        while True:
            if secs:
                self.clock.advance(secs)
            self.eng.step()
            if cond():
                return True
            if time.monotonic() - t0 > timeout:
                return False
            time.sleep(0.01)

    def tick(self, code: str, price: Any, *, wait: bool = True) -> None:
        """逐筆成交（tick_fop／tick_stk 串流；只有訂了的代號引擎才收得到）。"""
        t = self.clock()
        name = "tick_stk" if code[:1].isdigit() else "tick_fop"
        self.fs.push(name, {"code": code, "date": t.strftime("%Y/%m/%d"), "time": t.strftime("%H:%M:%S.%f"),
                            "close": str(price), "simtrade": False})
        if wait:
            self.deliver()

    def book(self, code: str, bid: Any, ask: Any, *, step: Any = 1, wait: bool = True, simtrade: bool = False) -> None:
        """五檔（bidask_fop／bidask_stk 串流；單一事件、總串流都會收到）。"""
        t = self.clock()
        name = "bidask_stk" if code[:1].isdigit() else "bidask_fop"
        bids = [float(bid) - float(step) * i for i in range(5)]
        asks = [float(ask) + float(step) * i for i in range(5)]
        self.fs.push(name, {"code": code, "date": t.strftime("%Y/%m/%d"), "time": t.strftime("%H:%M:%S.%f"),
                            "bid_price": [str(p) for p in bids], "bid_volume": [1] * 5,
                            "ask_price": [str(p) for p in asks], "ask_volume": [1] * 5, "simtrade": simtrade})
        if wait:
            self.deliver()

    # ── 指令 ──
    def call(self, name: str, **kw: Any) -> Any:
        return self.eng.call(name, **kw)

    def save(self, spec: dict) -> str:
        r = self.call("save_grid", spec=spec)
        assert r.get("ok"), r
        return r["id"]

    def start(self, gid: str) -> dict:
        r = self.call("start_grid", id=gid)
        if "need_confirm" in r:
            r = self.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
        assert r.get("ok"), r
        return r

    def snap(self) -> dict:
        return self.eng.snapshot()

    def grid(self, gid: str) -> dict:
        return next(g for g in self.snap()["grids"] if g["id"] == gid)

    def q(self, gid: str) -> int:
        return self.eng._q_of(gid)

    def st(self, gid: str) -> Any:
        return self.eng._led[gid]

    def orders(self, role: str | None = None, state: str | None = None) -> list:
        """引擎 journal 裡的委託（照送單順序）。"""
        out = [o for o in self.eng._orders.values()
               if (role is None or o.role == role) and (state is None or o.state == state)]
        return sorted(out, key=lambda o: (o.created, int(str(o.cid).rsplit("#", 1)[-1] or 0), o.cid))

    # ── 假伺服器上的請求 ──
    def n_calls(self, path: str, method: str | None = None) -> int:
        return len([1 for m, p, _b in self.fs.calls if p == path and (method is None or m == method)])

    def trades_refresh(self) -> list:
        """/order/trades 的 refresh 值（照順序）。"""
        return [(b or {}).get("refresh", "沒帶") for b in self.fs.bodies("/api/v1/order/trades")]

    def acct_requests(self) -> int:
        """算帳務查詢的請求（/portfolio/*、/order/trades 沒帶 refresh:false 的）。"""
        n = 0
        for _m, p, b in self.fs.calls:
            if p.startswith("/api/v1/portfolio/"):
                n += 1
            elif p == "/api/v1/order/trades" and not (isinstance(b, dict) and b.get("refresh") is False):
                n += 1
        return n


def short_fut(**kw: Any) -> dict:
    """期貨做空網格：TXF 22000～24000、10 格、每格 1 口；送單價格用委買1／委賣1（限價）。"""
    d = dict(per_side=2)
    d.update(kw)
    return fut_spec("short", **d)


def long_stock(**kw: Any) -> dict:
    """股票做多網格：2330 950～1050、10 格、每格 1 張（股價 1000 附近）。"""
    d = dict(code="2330", upper="1050", lower="950", per_side=2)
    d.update(kw)
    return stock_spec(**d)


__all__ = ["E2E", "Exchange", "T0", "IDENT", "IDENT2", "web", "epoch", "prepare", "set_snapshots", "fut_info",
           "short_fut", "long_stock"]
