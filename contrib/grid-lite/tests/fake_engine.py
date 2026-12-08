"""假的引擎（DESIGN §13.1 的介面）：主機、畫面先照這個做起來，引擎完成後主機改接真的 Engine，同一份主機測試要照過。

- snapshot() 回一份像樣的快照（DESIGN §13 的格式）：兩個網格——期貨做空執行中（TXF，停損關）、股票做多暫停中（2330，停損開，
  有「別人的成交」提醒與按鈕）。fake_snapshot(kind) 另外有 prod（正式環境、還沒確認）、empty（沒登入、沒網格）、limits（帳務查詢停了）。
- call(name, **kw) 記下呼叫內容（self.calls），回假的結果；start_grid／exit_grid／reset_grid 第一次回 need_confirm（token），
  第二次帶對的 confirm 才做；preview 照 DESIGN §4 的公式算（跳動單位簡化），錯的回白話訊息。
- web_state(info) 記在 self.web。
不連網、不碰檔案；只用標準函式庫。
"""
from __future__ import annotations

import copy
from decimal import ROUND_FLOOR, Decimal, InvalidOperation
from typing import Any

# 假的商品表：現價、乘數（每口、每張多少單位）、有沒有夜盤
PRODUCTS: dict[str, dict] = {
    "2330": {"kind": "stock", "name": "台積電", "price": Decimal("1065"), "mult": 1000},
    "2317": {"kind": "stock", "name": "鴻海", "price": Decimal("180.5"), "mult": 1000},
    "0050": {"kind": "stock", "name": "元大台灣50", "price": Decimal("192.35"), "mult": 1000},
    "2603": {"kind": "stock", "name": "長榮", "price": Decimal("201"), "mult": 1000},
    "TXF": {"kind": "future", "name": "臺股期貨", "price": Decimal("23412"), "mult": 200, "night": True},
    "MXF": {"kind": "future", "name": "小型臺指", "price": Decimal("23412"), "mult": 50, "night": True},
    "TMF": {"kind": "future", "name": "微型臺指", "price": Decimal("23412"), "mult": 10, "night": True},
    "CDF": {"kind": "future", "name": "台積電期貨", "price": Decimal("1065"), "mult": 2000, "night": True},
    "DHF": {"kind": "future", "name": "鴻海期貨", "price": Decimal("180.5"), "mult": 2000, "night": False},
}
MONTHS: dict[str, list[tuple[str, str]]] = {
    # 商品根 → [(月份, 結算日)]
    "*": [("202612", "2026-12-16"), ("202701", "2027-01-20"), ("202702", "2027-02-17")],
}
MONTH_LETTER = "ABCDEFGHIJKL"
SETTINGS = {"order_cap": 1000, "acct_cap": 300, "acct_total_stop": 2000, "subs_total_cap": 185}

SPEC_TXF = {
    "id": "0001", "name": "", "kind": "future", "code": "TXF", "month": "R1", "direction": "short",
    "upper": "24400", "lower": "22400", "grids": 10, "lots": 1, "keep": 0,
    "stop_on": False, "stop_price": None, "stop_keep": "all", "stop_how": "sure",
    "expiry": "settle", "day_only": False, "source": "own", "source_qty": None, "fill_when": "now", "fill_price": None,
    "px_buy": "mkp", "px_sell": "mkp", "px_ticks": 0, "chase": "chase", "chase_secs": 5, "chase_max": 5,
    "wait_alert_min": 5, "per_side": 5, "shift_on_roll": "none", "exr_mode": "auto",
    "roll_from": "days", "roll_days": 2, "roll_date": "", "roll_time": "09:00", "roll_cond": "none", "roll_n": "20",
    "roll_check": "once", "roll_px_buy": "ask1", "roll_px_sell": "bid1", "roll_px_ticks": 0, "roll_chase": "chase",
    "roll_chase_secs": 5, "roll_chase_max": 5, "roll_lots": 1, "roll_gap_secs": 5, "roll_order": "close_first",
    "roll_deadline": "settle", "roll_force_time": "13:20", "remind_days": 1,
}
# 真的引擎給的設定一律是完整的一份（每個欄位都有，用不到的是預設值）：股票也有月份、到期、轉倉這些欄位
SPEC_2330 = {
    "id": "0002", "name": "台積電長抱", "kind": "stock", "code": "2330", "month": "R1", "direction": "long",
    "upper": "1100", "lower": "1000", "grids": 10, "lots": 1, "keep": 2,
    "stop_on": True, "stop_price": "950", "stop_keep": "keep", "stop_how": "sure",
    "expiry": "settle", "day_only": False,
    "source": "account", "source_qty": 3, "fill_when": "now", "fill_price": None,
    "px_buy": "ask1", "px_sell": "bid1", "px_ticks": 0, "chase": "wait", "chase_secs": 5, "chase_max": 5,
    "wait_alert_min": 5, "per_side": 5, "shift_on_roll": "none", "exr_mode": "auto",
    "roll_from": "days", "roll_days": 2, "roll_date": "", "roll_time": "09:00", "roll_cond": "none", "roll_n": "20",
    "roll_check": "once", "roll_px_buy": "ask1", "roll_px_sell": "bid1", "roll_px_ticks": 0, "roll_chase": "chase",
    "roll_chase_secs": 5, "roll_chase_max": 5, "roll_lots": 1, "roll_gap_secs": 5, "roll_order": "close_first",
    "roll_deadline": "settle", "roll_force_time": "13:20", "remind_days": 1,
}


def _dec(v: Any) -> Decimal | None:
    if v is None or isinstance(v, bool):
        return None
    try:
        d = Decimal(str(v).strip().replace(",", ""))
    except (InvalidOperation, ValueError):
        return None
    return d if d.is_finite() else None


def _int(v: Any, default: int | None = None) -> int | None:
    if v is None or v == "":
        return default
    if isinstance(v, bool):
        return None
    try:
        d = Decimal(str(v).strip())
    except (InvalidOperation, ValueError):
        return None
    return int(d) if d == d.to_integral_value() else None


def stock_tick(p: Decimal) -> Decimal:
    if p < 10:
        return Decimal("0.01")
    if p < 50:
        return Decimal("0.05")
    if p < 100:
        return Decimal("0.1")
    if p < 500:
        return Decimal("0.5")
    if p < 1000:
        return Decimal("1")
    return Decimal("5")


def align(p: Decimal, kind: str) -> Decimal:
    """對齊跳動單位（四捨五入，平手取低）。"""
    t = stock_tick(p) if kind == "stock" else Decimal("1")
    low = (p / t).to_integral_value(rounding=ROUND_FLOOR) * t
    return low if p - low <= (low + t) - p else low + t


def levels_of(lower: Decimal, upper: Decimal, n: int, kind: str) -> list[Decimal]:
    return [align(lower + (upper - lower) * k / n, kind) for k in range(n + 1)]


def cell_of(levels: list[Decimal], p: Decimal, direction: str) -> int:
    n = len(levels) - 1
    if direction == "short":
        ks = [k for k, x in enumerate(levels) if x <= p]
        return max(ks) if ks else 0
    ks = [k for k, x in enumerate(levels) if x >= p]
    return min(ks) if ks else n


def target_of(k: int, n: int, v: int, b: int, direction: str) -> int:
    return (k * v + b) if direction == "short" else ((n - k) * v + b)


def _num(d: Decimal) -> int | float:
    return int(d) if d == d.to_integral_value() else float(d)


def _level_rows(spec: dict, q: int, price: Decimal) -> tuple[list[dict], int, int, str | None, str | None]:
    """網格明細的格價表＋現在該有、下一筆買／賣（照 DESIGN §4 的 plan，每邊最多 per_side 格）。"""
    kind, d = spec["kind"], spec["direction"]
    lo, up, n, v, b = Decimal(spec["lower"]), Decimal(spec["upper"]), int(spec["grids"]), int(spec["lots"]), int(spec["keep"])
    lv = levels_of(lo, up, n, kind)
    k_now = cell_of(lv, price, d)
    rows = [{"k": k, "price": str(x), "target": target_of(k, n, v, b, d), "buy": 0, "sell": 0, "filled": 0}
            for k, x in enumerate(lv)]
    q_max = n * v + b
    qe = min(q, q_max)
    buys, sells = [], []
    order = range(n + 1) if d == "long" else range(n, -1, -1)
    prev = 0
    for k in order:                      # CLOSE
        c = max(0, qe - target_of(k, n, v, b, d))
        if c - prev > 0:
            (sells if d == "long" else buys).append((k, c - prev))
        prev = c
    prev = 0
    for k in (range(n, -1, -1) if d == "long" else range(n + 1)):   # OPEN
        a = max(0, target_of(k, n, v, b, d) - q)
        if a - prev > 0:
            (buys if d == "long" else sells).append((k, a - prev))
        prev = a
    k_side = int(spec.get("per_side") or 5)
    buys = sorted(buys, key=lambda x: -lv[x[0]])[:k_side]
    sells = sorted(sells, key=lambda x: lv[x[0]])[:k_side]
    for k, nq in buys:
        rows[k]["buy"] = nq
    for k, nq in sells:
        rows[k]["sell"] = nq
    nb = str(lv[buys[0][0]]) if buys else None
    ns = str(lv[sells[0][0]]) if sells else None
    return rows, k_now, target_of(k_now, n, v, b, d), nb, ns


def _grid_txf() -> dict:
    spec = copy.deepcopy(SPEC_TXF)
    price = PRODUCTS["TXF"]["price"]
    rows, _k, target, nb, ns = _level_rows(spec, 5, price)
    for r in rows:
        if r["price"] in ("23600", "23400"):
            r["filled"] = 1
    working = []
    i = 0
    for r in rows:
        for side, key in (("Buy", "buy"), ("Sell", "sell")):
            if r[key]:
                i += 1
                working.append({"cid": f"LG0001-{i:03d}", "side": side, "price": r["price"], "price_type": "LMT",
                                "qty": r[key], "filled": 0, "role": "grid", "state": "working"})
    return {
        "id": "0001", "spec": spec, "label": "臺股期貨 近月（TXFL6）", "status": "running", "status_text": "執行中",
        "actions": ["stop_grid", "exit_grid", "calibrate", "save_grid"], "held_code": "TXFL6",
        "price": {"last": "23412", "bid1": "23411", "ask1": "23413", "ts": "10:31:05", "up": "25753", "down": "21071",
                  "ref": "23412"},
        "q": 5, "q_max": 10, "target": target, "keep": 0, "established": True, "need": 0, "step": "200",
        "levels": rows, "working": working,
        "fills": [{"ts": "09:12:44", "side": "Sell", "price": "23600", "qty": 1, "role": "grid"},
                  {"ts": "10:02:10", "side": "Buy", "price": "23400", "qty": 1, "role": "grid"}],
        "avg_cost": "23440", "realized_today": 40000, "next_buy": nb, "next_sell": ns, "stop": None,
        "expiry": {"mode": "settle", "settle_date": "2026-12-16", "roll_start": None, "state": "idle",
                   "text": "12/16（三）結算：照結算價結算，下一個時段在新月份補回"},
        "notes": ["做空：價格往上漲時賣出、往下跌時買回；保留 0 口"], "pause_kind": None,
    }


def _grid_2330() -> dict:
    spec = copy.deepcopy(SPEC_2330)
    price = PRODUCTS["2330"]["price"]
    rows, _k, target, nb, ns = _level_rows(spec, 5, price)
    return {
        "id": "0002", "spec": spec, "label": "2330 台積電", "status": "paused",
        "status_text": "暫停：帳戶裡出現不是本模組送的成交（2330 買 1 張）",
        "actions": ["resume_grid", "stop_grid", "exit_grid", "calibrate", "save_grid"], "held_code": "2330",
        "price": {"last": "1065", "bid1": "1060", "ask1": "1065", "ts": "10:31:02", "up": "1170", "down": "960",
                  "ref": "1065"},
        "q": 5, "q_max": 12, "target": target, "keep": 2, "established": True, "need": 0, "step": "10",
        "levels": rows, "working": [],
        "fills": [{"ts": "09:05:31", "side": "Buy", "price": "1070", "qty": 1, "role": "grid"}],
        "avg_cost": "1052.5", "realized_today": -1500, "next_buy": nb, "next_sell": ns,
        "stop": {"price": "950", "keep": "keep", "how": "sure", "state": "armed", "text": "跌到 950 就出場（保留的 2 張留著）"},
        "expiry": None,
        "notes": ["帳上原有的算進來 3 張；保留 2 張不賣"], "pause_kind": "foreign",
    }


def fake_snapshot(kind: str = "trading") -> dict:
    s = {
        "ok": True, "ver": "2026.12.02", "env": "sim", "connected": True, "conn_text": "已連線（模擬環境）",
        "need_prod_confirm": False,
        "accounts": {"stock": "98***02", "future": "91***98"},
        "budget": {"mine": 12, "mine_cap": 300, "total": 341, "total_partial": False, "total_stop": 2000, "auto_off": False,
                   "text": "今天帳務查詢：本模組 12、整台 341／3000"},
        "orders_today": 18, "order_cap": 1000, "subs": {"mine": 2, "total": 37, "cap": 185},
        "sessions": {"stock": "股票 交易中 09:00～13:30", "future": "期貨日盤 交易中 08:45～13:45"},
        "alerts": [
            {"id": "a1", "level": "warn", "grid": "0002",
             "text": "2330 出現不是本模組送的成交：買 1 張 @1060（10:12:30），網格先暫停",
             "actions": [{"id": "mine", "label": "是我自己下的，從網格扣掉 1"}, {"id": "ignore", "label": "跟網格無關，繼續"}],
             "ts": "10:12:41"},
            {"id": "a2", "level": "info", "grid": None, "text": "TXF 近月 12/16（三）結算：網格照結算價結算後在新月份補回",
             "actions": [{"id": "ok", "label": "知道了"}], "ts": "08:45:00"},
        ],
        "grids": [_grid_txf(), _grid_2330()],
        "settings": dict(SETTINGS),
    }
    if kind == "prod":
        s.update(env="prod", connected=False, need_prod_confirm=True,
                 conn_text="網頁版登入的是正式環境：要先按「確認連正式環境」才會連")
    elif kind == "empty":
        s.update(env=None, connected=False, conn_text="網頁版還沒登入永豐", alerts=[], grids=[],
                 accounts={"stock": None, "future": None}, orders_today=0,
                 sessions={"stock": "股票 收盤", "future": "期貨 休息中"})
    elif kind == "limits":
        s["budget"] = {"mine": 300, "mine_cap": 300, "total": None, "total_partial": False, "total_stop": 2000,
                       "auto_off": True, "text": "今天帳務查詢：本模組 300（到上限，自動查詢停了）、整台讀不到"}
        s["orders_today"] = 1000
    return s


KINDS = ("trading", "prod", "empty", "limits")


class FakeEngine:
    """同 glite.engine.Engine 的介面；回固定的快照與假結果，記下每一個呼叫。"""

    def __init__(self, data_dir: Any = None, sidecar: str = "", *, log: Any = None, broker_factory: Any = None,
                 clock: Any = None, kind: str = "trading") -> None:
        self.data_dir = data_dir
        self.sidecar = sidecar
        self.log = log
        self.snap = fake_snapshot(kind)
        self.calls: list[tuple[str, dict]] = []
        self.web: list[dict] = []
        self.started = False
        self.stopped = False
        self.raise_on: dict[str, BaseException] = {}
        self._next_id = 3

    # ── §13.1 ──
    def start(self) -> None:
        self.started = True

    def stop(self, timeout: float = 5) -> None:
        self.stopped = True

    def snapshot(self) -> dict:
        return copy.deepcopy(self.snap)

    def web_state(self, info: dict) -> None:
        self.web.append(copy.deepcopy(info))

    def call(self, name: str, **kw: Any) -> Any:
        self.calls.append((name, copy.deepcopy(kw)))
        if name in self.raise_on:
            raise self.raise_on[name]
        fn = getattr(self, "_c_" + name, None)
        if fn is None:
            return {"ok": False, "error": f"沒有這個功能：{name}"}
        try:
            return fn(**kw)
        except TypeError:
            return {"ok": False, "error": f"參數不對：{name}"}

    def names(self) -> list[str]:
        return [n for n, _ in self.calls]

    # ── 假的方法 ──
    def _grid(self, gid: Any) -> dict | None:
        return next((g for g in self.snap["grids"] if g["id"] == str(gid or "")), None)

    def _c_search(self, q: Any = "", kind: Any = None) -> list:
        t = str(q or "").strip().upper()
        out = []
        for code, p in PRODUCTS.items():
            if kind in ("stock", "future") and p["kind"] != kind:
                continue
            if t and not (code.startswith(t) or t in p["name"].upper()):
                continue
            it = {"code": code, "name": p["name"], "kind": p["kind"], "label": f"{code} {p['name']}"}
            if p["kind"] == "future":
                it["root"] = code
                it["night"] = bool(p.get("night"))
            out.append(it)
        return out[:30]

    def _c_months(self, root: Any = "") -> list:
        r = str(root or "").upper()
        if PRODUCTS.get(r, {}).get("kind") != "future":
            return []
        out = []
        for ym, last in MONTHS["*"]:
            letter = MONTH_LETTER[int(ym[4:]) - 1]
            out.append({"code": f"{r}{letter}{ym[3]}", "month": ym, "label": f"{ym[:4]}/{ym[4:]}（{last[5:].replace('-', '/')} 結算）",
                        "last_trading_date": last})
        return out

    def _c_preview(self, spec: Any = None) -> dict:
        s = spec if isinstance(spec, dict) else {}
        kind, code = s.get("kind"), str(s.get("code") or "").upper()
        p = PRODUCTS.get(code)
        if not code or kind not in ("stock", "future") or p is None or p["kind"] != kind:
            return {"ok": False, "errors": ["請先選商品"], "warnings": []}
        unit = "張" if kind == "stock" else "口"
        errors: list[str] = []
        warnings: list[str] = []
        up, lo = _dec(s.get("upper")), _dec(s.get("lower"))
        n, v, b = _int(s.get("grids")), _int(s.get("lots")), _int(s.get("keep"), 0)
        d = s.get("direction") or "long"
        if up is None or lo is None:
            errors.append("上界、下界要填數字")
        elif lo >= up:
            errors.append("下界要小於上界")
        if n is None or not 1 <= n <= 200:
            errors.append("格數要是 1～200 的整數")
        lots_max = 499 if kind == "stock" else 100
        if v is None or not 1 <= v <= lots_max:
            errors.append(f"每格{unit}數要是 1～{lots_max}")
        if b is None or not 0 <= b <= 9999:
            errors.append(f"保留{unit}數要是 0～9999")
        if kind == "stock" and d != "long":
            errors.append("股票只能做多")
        if kind == "stock" and "mkp" in (s.get("px_buy"), s.get("px_sell")):
            errors.append("股票不能選範圍市價")
        if errors:
            return {"ok": False, "errors": errors, "warnings": warnings}
        lv = levels_of(lo, up, n, kind)
        for i in range(1, len(lv)):
            if lv[i] == lv[i - 1]:
                return {"ok": False, "warnings": [],
                        "errors": [f"間距小於最小跳動單位（在 {lv[i]} 附近），請減少格數或拉大上下限"]}
        if s.get("stop_on"):
            sp = _dec(s.get("stop_price"))
            if sp is None:
                errors.append("停損價要填數字")
            elif d == "long" and sp > lo:
                errors.append("做多的停損價要等於或低於下界")
            elif d == "short" and sp < up:
                errors.append("做空的停損價要等於或高於上界")
        if s.get("fill_when") == "price" and _dec(s.get("fill_price")) is None:
            errors.append(("漲" if d == "short" else "跌") + "到多少才補：要填價格")
        if errors:
            return {"ok": False, "errors": errors, "warnings": warnings}
        price, mult = p["price"], p["mult"]
        cell = cell_of(lv, price, d)
        target = target_of(cell, n, v, b, d)
        q_max = n * v + b
        g = self._grid(s.get("id"))
        q = int(g["q"]) if g else 0
        step = lv[1] - lv[0]
        if not lo <= price <= up:
            warnings.append("現價在範圍外：開始時會一次補很多（開始前會先問你）")
        if (_int(s.get("per_side"), 5) or 5) > n:
            warnings.append("每邊預掛的格數比格數多：照格數掛")
        out = {"ok": True, "errors": [], "warnings": warnings, "levels": [{"k": k, "price": str(x)} for k, x in enumerate(lv)],
               "step": str(step), "step_money": _num(step * mult), "price": str(price), "cell": cell, "target": target,
               "q_max": q_max, "need": target - q, "per_grid_money": _num(step * mult * v),
               "notional_max": _num(q_max * price * mult)}
        if kind == "stock":
            out["money_max"] = _num(sum(lv[k] * v for k in range(n)) * mult + b * price * mult)
        return out

    def _c_save_grid(self, spec: Any = None) -> dict:
        pv = self._c_preview(spec)
        if pv.get("ok") is False:
            return {"ok": False, "id": None, "errors": pv.get("errors") or ["設定不對"]}
        s = copy.deepcopy(spec)
        g = self._grid(s.get("id"))
        if g is not None:
            g["spec"].update(s)
            return {"ok": True, "id": g["id"], "errors": []}
        gid = f"{self._next_id:04d}"
        self._next_id += 1
        s = {**copy.deepcopy(SPEC_TXF), "name": "", "stop_on": False, "stop_price": None, **s, "id": gid}   # 完整的一份
        name = PRODUCTS.get(str(s.get("code") or "").upper(), {}).get("name", "")
        # 同真的引擎：存好還沒開始的網格是「草稿」
        self.snap["grids"].append({
            "id": gid, "spec": s, "label": f"{s.get('code')} {name}".strip(), "status": "draft", "status_text": "草稿：還沒開始",
            "actions": ["start_grid", "save_grid", "calibrate", "delete_grid"], "held_code": s.get("code"),
            "price": {k: None for k in ("last", "bid1", "ask1", "ts", "up", "down", "ref")}, "q": 0, "q_max": pv["q_max"],
            "target": pv["target"], "keep": s.get("keep") or 0, "established": False, "need": 0, "step": pv["step"],
            "levels": [], "working": [], "fills": [], "avg_cost": None, "realized_today": 0, "next_buy": None,
            "next_sell": None, "stop": None, "expiry": None, "notes": [], "pause_kind": None})
        return {"ok": True, "id": gid, "errors": []}

    def _c_delete_grid(self, id: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        if g["status"] in ("running", "paused") or g["q"]:
            return {"ok": False, "error": "執行中或還有部位的網格不能刪：先停止、出清"}
        self.snap["grids"].remove(g)
        return {"ok": True}

    def _confirm_flow(self, verb: str, gid: Any, confirm: Any, title: str, lines: list[str]) -> dict | None:
        token = f"tok-{verb}-{gid}"
        if confirm is None:
            return {"need_confirm": {"token": token, "title": title, "lines": lines}}
        if confirm != token:
            return {"ok": False, "error": "確認過期了：請再按一次"}
        return None

    def _c_start_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        unit = "張" if g["spec"]["kind"] == "stock" else "口"
        side = "賣出" if g["spec"].get("direction") == "short" else "買進"
        need = self._confirm_flow("start", g["id"], confirm, f"開始 LG{g['id']}？",
                                  [f"開始後會先{side} 3 {unit}（價格參照：委賣1）", "約 3,195,000 元", "之後照格價掛單"])
        if need is not None:
            return need
        g.update(status="running", status_text="執行中", actions=["stop_grid", "exit_grid", "calibrate", "save_grid"])
        return {"ok": True}

    def _c_stop_grid(self, id: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        g.update(status="stopped", status_text="已停止：掛著的單刪掉了，部位留著",
                 actions=["start_grid", "exit_grid", "reset_grid", "calibrate", "save_grid", "delete_grid"])
        return {"ok": True}

    def _c_resume_grid(self, id: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        g.update(status="running", status_text="執行中", actions=["stop_grid", "exit_grid", "calibrate", "save_grid"])
        return {"ok": True, "msg": "繼續了"}

    def _c_exit_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        unit = "張" if g["spec"]["kind"] == "stock" else "口"
        need = self._confirm_flow("exit", g["id"], confirm, f"出清 LG{g['id']} 的網格部位？",
                                  [f"出場 {max(0, g['q'] - int(g['keep']))} {unit}（保留的 {g['keep']} {unit}留著）",
                                   "價格參照：照送單價格", "約 1,600,000 元"])
        return need if need is not None else {"ok": True, "msg": "出清的單送出了"}

    def _c_reset_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        if g is None:
            return {"ok": False, "error": "沒有這個網格"}
        need = self._confirm_flow("reset", g["id"], confirm, f"重設 LG{g['id']} 的帳本？",
                                  ["網格記的部位歸 0", "帳上的部位不會動，也不會送單"])
        if need is not None:
            return need
        g["q"] = 0
        return {"ok": True}

    def _c_calibrate(self, id: Any = None, q: Any = None) -> dict:  # noqa: A002
        g = self._grid(id)
        n = _int(q)
        if g is None or n is None or n < 0:
            return {"ok": False, "error": "要填 0 以上的整數"}
        g["q"] = n
        return {"ok": True, "msg": f"網格部位改成 {n}"}

    def _c_alert_action(self, alert_id: Any = None, action: Any = None) -> dict:
        a = next((x for x in self.snap["alerts"] if x["id"] == alert_id), None)
        if a is None or action not in [b["id"] for b in a["actions"]]:
            return {"ok": False, "error": "這個提醒已經處理過了"}
        self.snap["alerts"].remove(a)
        return {"ok": True}

    def _c_read_positions(self, kind: Any = None) -> dict:
        if kind not in ("stock", "future"):
            return {"ok": False, "error": "要說是證券還是期貨"}
        return {"ok": True, "msg": "讀好了：" + ("證券" if kind == "stock" else "期貨") + "帳上部位"}

    def _c_query_margin(self) -> dict:
        return {"ok": True, "lines": ["權益數 約 1,520,000 元", "可用保證金 約 1,234,000 元"]}

    def _c_get_settings(self) -> dict:
        return {"ok": True, "settings": dict(self.snap["settings"])}

    def _c_set_settings(self, settings: Any = None) -> dict:
        s = settings if isinstance(settings, dict) else {}
        out = dict(self.snap["settings"])
        for k in SETTINGS:
            if k in s:
                n = _int(s[k])
                if n is None or n <= 0:
                    return {"ok": False, "error": f"{k} 要是正整數"}
                out[k] = n
        self.snap["settings"] = out
        return {"ok": True, "settings": out}

    def _c_confirm_prod(self) -> dict:
        self.snap["need_prod_confirm"] = False
        return {"ok": True}

    def _c_export_log(self) -> dict:
        return {"ok": True, "path": "C:\\Users\\me\\Desktop\\簡易蛛網紀錄.zip"}
