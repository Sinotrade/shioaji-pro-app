"""引擎測試用的裝置：紙上撮合（broker_paper）＋假時鐘＋假行事曆，不連網、不開 socket。

    rig = Rig(tmp_path)                       # 2026-12-02（三）09:00，模擬環境
    rig.login()                               # web_state（模擬環境自動連）＋一輪
    gid = rig.save(fut_spec("long"))          # save_grid
    rig.feed("TXFL6", 23000)                  # 成交價（紙上撮合撮合掛著的單）＋五檔
    rig.start(gid)                            # start_grid（要確認的自動帶 token）
    rig.step(3)                               # 時鐘 +0.5 秒、引擎一輪，三次

商品：TXF 12 月（TXFL6，參考價 23000，乘數 200）、TMF 12 月（TMFL6）、TXF 1 月（TXFA7，遠月）、股票 2317（參考價 180，跳動 0.5）。
行事曆：週一到週五（12/25 休市）。限速在測試裡放寬（要測限速的自己改回來）。
"""
from __future__ import annotations

import datetime as dt
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from glite.broker_paper import BrokerPaper  # noqa: E402
from glite.engine import Engine  # noqa: E402
from glite.models import (BidAskEvent, ContractInfo, KIND_FUTURE, KIND_STOCK, PositionRow)  # noqa: E402
from glite.ticks import STOCK_RULE, TickRule  # noqa: E402

D = Decimal
T0 = dt.datetime(2026, 12, 2, 9, 0, 0)          # 星期三
IDENT = "a1b2c3d4e5f60718"
IDENT2 = "ffeeddccbbaa9988"
HOLIDAYS = {dt.date(2026, 12, 25)}


def trading_day(d: dt.date) -> bool:
    return d.weekday() < 5 and d not in HOLIDAYS


class Clock:
    def __init__(self, t: dt.datetime) -> None:
        self.t = t

    def __call__(self) -> dt.datetime:
        return self.t

    def advance(self, secs: float) -> None:
        self.t = self.t + dt.timedelta(seconds=secs)

    def set(self, t: dt.datetime) -> None:
        self.t = t


def fut_info(root: str = "TXF", code: str = "TXFL6", ref: str = "23000", mult: str = "200",
             ltd: dt.date = dt.date(2026, 12, 16), month: str = "202612", query: str = "") -> ContractInfo:
    rule = TickRule(fixed=D("1"), name=root)
    dn, up = rule.limits(D(ref))
    return ContractInfo(kind=KIND_FUTURE, code=code, query_code=query or f"{root}R1", name=f"{root}{month[-2:]}",
                        exchange="TAIFEX", reference=D(ref), limit_up=up, limit_down=dn, tick=D("1"),
                        underlying_kind="I", root=root, day_trade="Yes", last_trading_date=ltd,
                        delivery_month=month, multiplier=D(mult))


def stock_info(code: str = "2317", ref: str = "180") -> ContractInfo:
    dn, up = STOCK_RULE.limits(D(ref))
    return ContractInfo(kind=KIND_STOCK, code=code, query_code=code, name="鴻海", exchange="TSE", reference=D(ref),
                        limit_up=up, limit_down=dn, day_trade="Yes", multiplier=D("1000"))


def fut_spec(direction: str = "long", **kw: Any) -> dict:
    d = {"kind": "future", "code": "TXF", "month": "R1", "direction": direction, "upper": "24000", "lower": "22000",
         "grids": 10, "lots": 1, "keep": 0, "px_buy": "ask1", "px_sell": "bid1", "per_side": 5}
    d.update(kw)
    return d


def stock_spec(**kw: Any) -> dict:
    d = {"kind": "stock", "code": "2317", "direction": "long", "upper": "190", "lower": "170", "grids": 10, "lots": 1,
         "keep": 0, "px_buy": "ask1", "px_sell": "bid1", "per_side": 5}
    d.update(kw)
    return d


class Rig:
    def __init__(self, tmp_path: Path, *, now: dt.datetime = T0, positions: list | None = None,
                 rules: dict | None = None, data: Path | None = None, broker: BrokerPaper | None = None,
                 clock: Clock | None = None) -> None:
        self.clock = clock or Clock(now)
        txf = fut_info()
        tmf = fut_info("TMF", "TMFL6", mult="10")
        txf_far = fut_info("TXF", "TXFA7", ref="23050", ltd=dt.date(2027, 1, 20), month="202701", query="TXFR2")
        stk = stock_info()
        r = {"daytrade_ok": True}
        r.update(rules or {})
        self.broker = broker or BrokerPaper(
            contracts={"TXFR1": txf, "TMFR1": tmf, "TXFR2": txf_far, "2317": stk},
            positions=positions, clock=self.clock, rules=r)
        self.data = data or (tmp_path / "data")
        self.logs: list[tuple[str, str]] = []
        self.factory_calls: list[str] = []
        self.eng = self._new_engine()

    def _new_engine(self) -> Engine:
        eng = Engine(self.data, "", log=self._log, broker_factory=self._factory, clock=self.clock,
                     calendar=trading_day)
        eng.RATE_1S = 1000
        eng.RATE_10S = 10000
        return eng

    def _log(self, msg: Any, level: str = "info") -> None:
        self.logs.append((level, str(msg)))

    def _factory(self, env: str, accounts: dict) -> BrokerPaper:
        self.factory_calls.append(env)
        return self.broker

    # ── 連線、時間 ──
    def web(self, env: str = "sim", ident: str = IDENT, logged_in: bool = True) -> None:
        self.eng.web_state({"logged_in": logged_in, "env": env if logged_in else None,
                            "accounts": {"stock": "98***02", "future": "91***98"} if logged_in else
                            {"stock": None, "future": None},
                            "instance": "i1", "why": "" if logged_in else "網頁版還沒登入永豐", "reachable": True,
                            "ident": ident if logged_in else ""})

    def login(self, env: str = "sim", ident: str = IDENT) -> None:
        self.web(env, ident)
        self.eng.step()

    def step(self, n: int = 1, secs: float = 0.5) -> None:
        for _ in range(n):
            self.clock.advance(secs)
            self.eng.step()

    def restart(self) -> None:
        """模擬程式重開：同一個資料夾、同一個券商（交易所那邊的委託都還在）。"""
        self.eng.stop()
        self.eng = self._new_engine()

    # ── 行情 ──
    def book(self, code: str, price: Any, *, spread: Any = None, depth: int = 5) -> None:
        p = D(str(price))
        info = self.broker.resolve_contract(code)
        if info is not None and info.kind == KIND_STOCK:
            tick = STOCK_RULE.tick_at(p)
        else:
            tick = D("1")
        s = D(str(spread)) if spread is not None else tick
        bids = [p - s - tick * i for i in range(depth)]
        asks = [p + s + tick * i for i in range(depth)]
        self.broker.emit(BidAskEvent(code=info.code if info else code, kind=info.kind if info else KIND_FUTURE,
                                     ts=self.clock(), bid_price=bids, ask_price=asks,
                                     bid_volume=[1] * depth, ask_volume=[1] * depth))

    def book_at(self, code: str, bids: list, asks: list) -> None:
        """指定五檔（委買、委賣由好到差）。"""
        info = self.broker.resolve_contract(code)
        b = [D(str(x)) for x in bids] + [None] * (5 - len(bids))
        a = [D(str(x)) for x in asks] + [None] * (5 - len(asks))
        self.broker.emit(BidAskEvent(code=info.code if info else code, kind=info.kind if info else KIND_FUTURE,
                                     ts=self.clock(), bid_price=b[:5], ask_price=a[:5],
                                     bid_volume=[1] * 5, ask_volume=[1] * 5))

    def feed(self, code: str, price: Any, *, book: bool = True) -> int:
        n = self.broker.feed_price(code, str(price))
        if book:
            self.book(code, price)
        return n

    # ── 指令 ──
    def call(self, name: str, **kw: Any) -> Any:
        return self.eng.call(name, **kw)

    def save(self, spec: dict) -> str:
        r = self.call("save_grid", spec=spec)
        assert r.get("ok"), r
        return r["id"]

    def start(self, gid: str, *, expect_confirm: bool | None = None) -> dict:
        r = self.call("start_grid", id=gid)
        if "need_confirm" in r:
            assert expect_confirm in (None, True), r
            r = self.call("start_grid", id=gid, confirm=r["need_confirm"]["token"])
        else:
            assert expect_confirm in (None, False), r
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

    def working(self, code: str | None = None) -> list:
        return self.broker.working_orders(code)

    def placed(self, role: str | None = None) -> list:
        """引擎送過的委託（journal 裡的 LiveOrder）。"""
        out = [o for o in self.eng._orders.values() if role is None or o.role == role]
        return sorted(out, key=lambda o: (o.created, o.cid))

    def net(self, code: str, kind: str = KIND_FUTURE) -> int:
        from glite.guard import net_of
        return net_of(self.broker.positions(kind), code, kind)


def pos(code: str, qty: int, direction: str = "Buy", kind: str = KIND_FUTURE) -> PositionRow:
    return PositionRow(kind=kind, code=code, direction=direction, cond="" if kind == KIND_FUTURE else "Cash", qty=qty,
                       yd_qty=qty)


__all__ = ["Rig", "Clock", "T0", "IDENT", "IDENT2", "fut_spec", "stock_spec", "fut_info", "stock_info", "pos",
           "trading_day", "D"]
