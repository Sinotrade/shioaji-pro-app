"""網格核心（DESIGN §4、§6）：格價、目標部位、每一輪該掛的單、對帳、補部位、試算。做多、做空同一套（d＝±1）。

純函式：不碰網路、檔案、執行緒、券商。OPEN＝做多的買、做空的賣；CLOSE＝另一邊。帳本 q＝網格方向的口數（≥0）。

API 一覽（引擎照這個用）：
- GridError：算不出格價（訊息白話，可以直接給畫面）。
- build_levels(spec, rule) -> list[Decimal]：L[k]＝round_nearest(lower＋(upper−lower)·k/N)，k＝0..N，平手取低；
  相鄰相同 → GridError「間距小於最小跳動單位（在 X 附近），請減少格數或拉大上下限」。
- cell(levels, p, direction) -> int：現價那一格。做多 min{k: L[k]≥p}（沒有→N）；做空 max{k: L[k]≤p}（沒有→0）。
- target(spec, k) -> int：Q(k)。做多 (N−k)·V＋B；做空 k·V＋B。q_max(spec) -> int：N·V＋B。
- plan(spec, levels, q, p, up=None, down=None) -> Plan：每一輪該掛的格子單（Plan.orders＝[Want]；Want 有 side、price、
  qty、level、oc（open／close）、cond、imm、rank、key）；漲跌停外的格子不掛，記在 Plan.skipped_*；q 超過最大部位記在 excess。
- reconcile(desired, live, per_side, blocked=(), frozen_keys=(), busy_keys=(), *, kind="future", hot_levels=(),
  price=None, max_chunk=None) -> list[Action]：對帳。Action.kind＝cancel（cid）或 place（want、qty）；
  已排好順序（先刪 → 剛成交的相鄰格 → imm → 離現價近的），超過每筆上限的已拆筆。
- initial_order(spec, levels, rule, q, p, up=None, down=None) -> Initial：補部位（§6）這一輪要送多少、限價還是照送單價格、
  要不要直接建立、是不是還不能送。fill_limit_price(spec, rule) -> Decimal|None：到價才補的掛單價 px。
- multiplier(spec, info=None) -> Decimal|None：每點價值（期貨乘數；股票每張股數 1000）。
- account_take(source_qty, acct_same_dir, taken_by_others, q_at_cell) -> int：部位來源＝帳上時算進帳本的量 c。
- big_start(spec, levels, p, need) -> bool：一開始就會大量成交（現價在範圍外，或 need ≥ 最大部位的一半），要跳確認框。
- preview(spec, levels, price, q=0, info=None) -> dict：§13 preview 的數字（levels、step、step_money、cell、target、
  q_max、need、first_text、per_grid_money、notional_max、money_max、mult、unit）。Decimal 值由主機轉 JSON 時轉字串。
- order_key(side, price, cond) -> tuple、live_key(o) -> tuple、remaining(o) -> int：對帳用（委託可以是 dict 或物件，
  欄位 cid、side、price、cond、state、qty、filled、cancelled（或 remaining）、cancel_requested、created）。
- 常數：LIVE_STATES、BUSY_STATES、ST_*（委託狀態，跟 journal 一樣的字串）。
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any, Iterable

from .spec import (BUY, CLOSE, KIND_FUTURE, KIND_STOCK, OPEN, SELL, SHORT, GridSpec, close_side, cond_for,
                   open_side, per_order_cap, rule_of, unit)
from .ticks import TickRule

ST_SENDING = "sending"
ST_WORKING = "working"
ST_CANCELLING = "cancelling"
ST_DONE = "done"
ST_FAILED = "failed"
ST_UNKNOWN = "unknown"
LIVE_STATES = frozenset({ST_SENDING, ST_WORKING, ST_CANCELLING, ST_UNKNOWN})
BUSY_STATES = frozenset({ST_SENDING, ST_CANCELLING, ST_UNKNOWN})
STOCK_SHARES = Decimal("1000")          # 股票每張股數（合約資料沒給時）
INDEX_MULT = {"TXF": Decimal("200"), "MXF": Decimal("50"), "TMF": Decimal("10"), "EXF": Decimal("4000"),
              "FXF": Decimal("1000"), "ZEF": Decimal("500"), "ZFF": Decimal("250")}


class GridError(ValueError):
    pass


def _num(v: Any) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    if isinstance(v, float):
        return Decimal(repr(v))
    return Decimal(str(v))


def _fmt(d: Decimal | None) -> str:
    if d is None:
        return ""
    s = format(d, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s


# ── 格價與目標部位 ────────────────────────────────────────────────────────

def build_levels(spec: GridSpec, rule: TickRule) -> list[Decimal]:
    """N+1 個格價（由低到高），等差後對齊跳動單位（最近的合法價，平手取低）。"""
    lo, hi, n = spec.lower, spec.upper, spec.grids
    if lo is None or hi is None:
        raise GridError("請填上界和下界")
    lo, hi = _num(lo), _num(hi)
    if lo <= 0 or hi <= 0:
        raise GridError("上下界要大於 0")
    if lo >= hi:
        raise GridError("下界要小於上界")
    if not isinstance(n, int) or isinstance(n, bool) or n < 1:
        raise GridError("格數要是 1 以上的整數")
    out = [rule.round_nearest(lo + (hi - lo) * k / n) for k in range(n + 1)]
    for a, b in zip(out, out[1:]):
        if not b > a:
            raise GridError(f"間距小於最小跳動單位（在 {_fmt(a)} 附近），請減少格數或拉大上下限")
    return out


def cell(levels: list[Decimal], p: Any, direction: str) -> int:
    """現價那一格（等於格價就算那一格）。做多 min{k: L[k]≥p}，沒有→N；做空 max{k: L[k]≤p}，沒有→0。"""
    price = _num(p)
    n = len(levels) - 1
    if direction == SHORT:
        for k in range(n, -1, -1):
            if levels[k] <= price:
                return k
        return 0
    for k, lv in enumerate(levels):
        if lv >= price:
            return k
    return n


def target(spec: GridSpec, k: int) -> int:
    """Q(k)：做多 (N−k)·V＋B；做空 k·V＋B（永遠 ≥ B，保留量不會被網格出掉）。"""
    if spec.direction == SHORT:
        return k * spec.lots + spec.keep
    return (spec.grids - k) * spec.lots + spec.keep


def q_max(spec: GridSpec) -> int:
    return spec.grids * spec.lots + spec.keep


# ── 每一輪該掛的單 ────────────────────────────────────────────────────────

def order_key(side: Any, price: Any, cond: Any) -> tuple:
    return (str(side), _num(price), str(cond))


@dataclass(frozen=True)
class Want:
    """一筆「應該掛著」的單。level＝格號（補部位的單是 −1）；oc＝open／close；imm＝會立即成交；
    rank＝離現價第幾格（非 imm：SELL 由低到高、BUY 由高到低編 0,1,…；imm 一律 0、不佔名額）。"""
    side: str
    price: Decimal
    qty: int
    level: int
    oc: str
    cond: str
    imm: bool = False
    rank: int = 0
    role: str = "grid"

    @property
    def key(self) -> tuple:
        return order_key(self.side, self.price, self.cond)


@dataclass
class Plan:
    orders: list[Want] = field(default_factory=list)
    skipped_up: int = 0         # 高於漲停、這一輪不掛的格數
    skipped_down: int = 0       # 低於跌停、這一輪不掛的格數
    skipped_qty: int = 0        # 上面兩種合計的量
    excess: int = 0             # q 超過最大部位的量（多出來的不是網格的，不出）


def plan(spec: GridSpec, levels: list[Decimal], q: int, p: Any, up: Any = None, down: Any = None) -> Plan:
    """DESIGN §4 的 plan(q, p)：
      qe＝min(q, Qmax)
      CLOSE：k 依序（做多 0..N｜做空 N..0）：c＝max(0, qe−Q(k))，n＝c−prev → CLOSE n @ L[k]
      OPEN ：k 依序（做多 N..0｜做空 0..N）：a＝max(0, Q(k)−q)，n＝a−prev → OPEN n @ L[k]
    現價那一格不會有單；做多的買單都在賣單下面、做空的賣單都在買單上面（不會自成交）。"""
    n = spec.grids
    short = spec.direction == SHORT
    qm = q_max(spec)
    q = max(0, int(q))
    qe = min(q, qm)
    price = _num(p)
    hi, lo = _num(up), _num(down)
    oside, cside = open_side(spec.direction), close_side(spec.direction)
    raw: list[tuple[int, int, str]] = []           # (k, 量, oc)
    prev = 0
    for k in (range(n, -1, -1) if short else range(n + 1)):
        c = max(0, qe - target(spec, k))
        m = c - prev
        prev = c
        if m > 0:
            raw.append((k, m, CLOSE))
    prev = 0
    for k in (range(n + 1) if short else range(n, -1, -1)):
        a = max(0, target(spec, k) - q)
        m = a - prev
        prev = a
        if m > 0:
            raw.append((k, m, OPEN))
    out = Plan(excess=max(0, q - qm))
    kept: list[tuple[int, int, str]] = []
    for k, m, oc in raw:
        lv = levels[k]
        if hi is not None and lv > hi:
            out.skipped_up += 1
            out.skipped_qty += m
        elif lo is not None and lv < lo:
            out.skipped_down += 1
            out.skipped_qty += m
        else:
            kept.append((k, m, oc))

    def is_imm(side: str, lv: Decimal) -> bool:
        if price is None:
            return False
        return (side == BUY and lv > price) or (side == SELL and lv < price)

    items = []
    for k, m, oc in kept:
        side = oside if oc == OPEN else cside
        items.append((k, m, oc, side, is_imm(side, levels[k])))
    sells = sorted({levels[k] for k, _m, _oc, s, imm in items if s == SELL and not imm})
    buys = sorted({levels[k] for k, _m, _oc, s, imm in items if s == BUY and not imm}, reverse=True)
    rank_sell = {lv: r for r, lv in enumerate(sells)}
    rank_buy = {lv: r for r, lv in enumerate(buys)}
    for k, m, oc, side, imm in items:
        lv = levels[k]
        rank = 0 if imm else (rank_sell[lv] if side == SELL else rank_buy[lv])
        out.orders.append(Want(side=side, price=lv, qty=m, level=k, oc=oc, cond=cond_for(spec.kind, oc),
                               imm=imm, rank=rank))
    out.orders.sort(key=lambda w: (w.side, w.price))
    return out


# ── 對帳 ──────────────────────────────────────────────────────────────────

def _g(o: Any, name: str, default: Any = None) -> Any:
    if isinstance(o, dict):
        return o.get(name, default)
    return getattr(o, name, default)


def remaining(o: Any) -> int:
    """還掛著的量：有 remaining 用它；不然 qty − filled − cancelled。"""
    r = _g(o, "remaining")
    if r is not None:
        return max(0, int(r))
    return max(0, int(_g(o, "qty", 0) or 0) - int(_g(o, "filled", 0) or 0) - int(_g(o, "cancelled", 0) or 0))


def live_key(o: Any) -> tuple:
    return order_key(_g(o, "side", ""), _g(o, "price"), _g(o, "cond", ""))


def _newest_first(o: Any) -> tuple:
    cid = str(_g(o, "cid", "") or "")
    return (str(_g(o, "created", "") or ""), len(cid), cid)


@dataclass(frozen=True)
class Action:
    kind: str                   # cancel／place
    key: tuple
    cid: str = ""               # cancel：要刪的委託
    want: Want | None = None    # place：照這筆送
    qty: int = 0                # place：這一筆的量（已拆筆）；cancel：那一筆還掛著的量
    priority: float = 0.0


def _split(n: int, chunk: int) -> list[int]:
    chunk = max(1, int(chunk))
    out = []
    while n > 0:
        c = min(n, chunk)
        out.append(c)
        n -= c
    return out


def reconcile(desired: Iterable[Want], live: Iterable[Any], per_side: int,
              blocked: Iterable[tuple] = (), frozen_keys: Iterable[tuple] = (), busy_keys: Iterable[tuple] = (), *,
              kind: str = KIND_FUTURE, hot_levels: Iterable[int] = (), price: Any = None,
              max_chunk: int | None = None) -> list[Action]:
    """DESIGN §4 的 reconcile（key＝(side, 價, cond)）。live 只傳這個網格、由對帳管的委託。
    - key 有送單中／刪單中／結果不明的單，或已要求刪單，或在 busy_keys → 這一輪跳過整個 key。
    - frozen_keys（補部位的單鎖住數量時）→ 跳過。
    - 非 imm：rank ≥ K+2 → 想要 0（已掛的刪）；rank ≥ K → 想要 min(想要, 已掛)（留 2 格緩衝，不來回刪掛）。K＝per_side。
    - 已掛 > 想要 → 從最新的一筆整筆刪（不改量）；想要 > 已掛 → blocked（封鎖或退避中）就跳過，否則補差額並拆筆。
    - 同 side＋cond 有單在刪（含這一輪要刪的）→ 這一輪不新增。"""
    blocked = {tuple(b) for b in blocked}
    frozen = {tuple(b) for b in frozen_keys}
    busy = {tuple(b) for b in busy_keys}
    hot = set(hot_levels)
    p = _num(price)
    k_side = max(0, int(per_side))
    chunk = max_chunk if max_chunk else per_order_cap(kind)
    by_key: dict[tuple, list[Any]] = defaultdict(list)
    for o in live:
        if _g(o, "state") in LIVE_STATES:
            by_key[live_key(o)].append(o)
    want: dict[tuple, Want] = {}
    for w in desired:
        cur = want.get(w.key)
        if cur is None:
            want[w.key] = w
        else:   # 同 key 合併（正常不會發生）
            want[w.key] = Want(side=cur.side, price=cur.price, qty=cur.qty + w.qty, level=cur.level, oc=cur.oc,
                               cond=cur.cond, imm=cur.imm or w.imm, rank=min(cur.rank, w.rank), role=cur.role)
    cancelling_src = {(o_key[0], o_key[2]) for o_key, os_ in by_key.items()
                      for o in os_ if _g(o, "state") == ST_CANCELLING or _g(o, "cancel_requested")}
    actions: list[Action] = []
    for key in sorted(set(want) | set(by_key), key=lambda t: (t[0], t[1] if t[1] is not None else Decimal(0), t[2])):
        orders = by_key.get(key, [])
        if key in busy or key in frozen:
            continue
        if any(_g(o, "state") in BUSY_STATES or _g(o, "cancel_requested") for o in orders):
            continue
        working = [o for o in orders if _g(o, "state") == ST_WORKING and remaining(o) > 0]
        have = sum(remaining(o) for o in working)
        w = want.get(key)
        wq = w.qty if w else 0
        if w is not None and not w.imm and k_side > 0:
            if w.rank >= k_side + 2:
                wq = 0
            elif w.rank >= k_side:
                wq = min(wq, have)
        if have > wq:
            excess = have - wq
            for o in sorted(working, key=_newest_first, reverse=True):
                if excess <= 0:
                    break
                r = remaining(o)
                actions.append(Action("cancel", key, cid=str(_g(o, "cid", "")), qty=r, priority=0.0))
                cancelling_src.add((key[0], key[2]))
                excess -= r
        elif wq > have and w is not None:
            if key in blocked:
                continue
            if w.level in hot:
                pri = 1.0
            elif w.imm:
                pri = 2.0
            elif p:
                pri = 3.0 + float(abs(w.price - p) / p)
            else:
                pri = 3.0 + w.rank / 1000.0
            for c in _split(wq - have, chunk):
                actions.append(Action("place", key, want=w, qty=c, priority=pri))
    actions = [a for a in actions if a.kind == "cancel" or (a.key[0], a.key[2]) not in cancelling_src]
    actions.sort(key=lambda a: a.priority)
    return actions


# ── 補部位（§6） ──────────────────────────────────────────────────────────

@dataclass(frozen=True)
class Initial:
    """補部位這一輪的結果。price＝None：照送單價格（啟動就補）；有值：在這個價掛限價（到價才補）。"""
    need: int                   # 要補的量（≤0 → establish）
    side: str
    price: Decimal | None = None
    cell: int | None = None
    reached: bool = True        # 到價才補：已經到價了沒（啟動就補一律 True）
    establish: bool = False     # 不用補、直接建立
    imm: bool = False           # 會立即成交
    wait: bool = False          # 這一輪還不能送（沒有現價、價格在今天漲跌停外…）
    note: str = ""


def fill_limit_price(spec: GridSpec, rule: TickRule) -> Decimal | None:
    """到價才補的掛單價 px：做多往下對齊 X、做空往上對齊 X（不在 X 外側成交）。"""
    if spec.fill_price is None:
        return None
    x = _num(spec.fill_price)
    return rule.round_up(x) if spec.direction == SHORT else rule.round_down(x)


def initial_order(spec: GridSpec, levels: list[Decimal], rule: TickRule, q: int, p: Any,
                  up: Any = None, down: Any = None) -> Initial:
    """DESIGN §6 的補部位（還沒建立時；建立前不送格子單）。
    - 啟動就補：need＝Q(cell(p))−q；>0 → 照送單價格送 OPEN（imm）；≤0 → 直接建立。沒有現價 → 等。
    - 跌到 X 才補（做空：漲到 X）：px＝X 對齊（做多往下、做空往上）。還沒到：在 px 預掛 Q(cell(px))−q；
      已經到：Q(cell(p))−q，一樣限價 px。做多 px 高於漲停用漲停價、低於跌停今天不掛（做空鏡像）。"""
    short = spec.direction == SHORT
    side = open_side(spec.direction)
    u = unit(spec.kind)
    price = _num(p)
    q = max(0, int(q))
    if spec.fill_when != "price":
        if price is None:
            return Initial(0, side, wait=True, note="還沒有現價，等有價格才補")
        k = cell(levels, price, spec.direction)
        need = target(spec, k) - q
        if need <= 0:
            return Initial(need, side, cell=k, establish=True, note="部位已經夠了，網格直接開始")
        return Initial(need, side, cell=k, imm=True, note=f"補到現價那一格的 {target(spec, k)} {u}")
    px = fill_limit_price(spec, rule)
    word = "漲到" if short else "跌到"
    if px is None:
        return Initial(0, side, wait=True, note=f"沒有填{word}多少才補")
    reached = price is not None and (price >= px if short else price <= px)
    k = cell(levels, price if reached else px, spec.direction)
    need = target(spec, k) - q
    if need <= 0:
        return Initial(need, side, price=px, cell=k, reached=reached, establish=True,
                       note="部位已經夠了，網格直接開始")
    hi, lo = _num(up), _num(down)
    lim = px
    if not short:
        if lo is not None and px < lo:
            return Initial(need, side, price=px, cell=k, reached=reached, wait=True,
                           note=f"{word} {_fmt(px)} 才補，但今天跌停是 {_fmt(lo)}，今天不會掛")
        if hi is not None and px > hi:
            lim = hi
    else:
        if hi is not None and px > hi:
            return Initial(need, side, price=px, cell=k, reached=reached, wait=True,
                           note=f"{word} {_fmt(px)} 才補，但今天漲停是 {_fmt(hi)}，今天不會掛")
        if lo is not None and px < lo:
            lim = lo
    imm = price is not None and (lim <= price if short else lim >= price)
    if reached:
        note = f"已經{word} {_fmt(px)}：補到現價那一格的 {target(spec, k)} {u}，限價 {_fmt(lim)}"
    else:
        note = f"先在 {_fmt(lim)} 掛 {need} {u}，{word}才成交"
    return Initial(need, side, price=lim, cell=k, reached=reached, imm=imm, note=note)


def account_take(source_qty: int | None, acct_same_dir: int, taken_by_others: int, q_at_cell: int) -> int:
    """部位來源＝帳上（§6）：c＝min(source_qty, 帳上同方向淨部位 − 本模組別的網格已算走的, Q(現價那一格))，不小於 0。
    source_qty 是 None（還沒填）→ 只看後兩項（當作建議值）。"""
    avail = max(0, int(acct_same_dir) - max(0, int(taken_by_others)))
    c = min(avail, max(0, int(q_at_cell)))
    if source_qty is not None:
        c = min(c, max(0, int(source_qty)))
    return max(0, c)


def big_start(spec: GridSpec, levels: list[Decimal], p: Any, need: int) -> bool:
    """一開始就會大量成交：要補的量 > 0，而且現價在範圍外或 need ≥ 最大部位的一半（模擬、正式都跳確認框）。"""
    if need <= 0:
        return False
    price = _num(p)
    if price is not None and (price < levels[0] or price > levels[-1]):
        return True
    return need * 2 >= q_max(spec)


# ── 試算（§4 試算、§13 preview） ──────────────────────────────────────────

def multiplier(spec: GridSpec, info: Any = None) -> Decimal | None:
    """每點（每元）價值：期貨＝合約乘數（沒有合約資料時只認台指、電子、金融）；股票＝每張股數（預設 1000）。"""
    m = _num(getattr(info, "multiplier", None)) if info is not None else None
    if m is not None and m > 0:
        return m
    if spec.kind == KIND_STOCK:
        return STOCK_SHARES
    return INDEX_MULT.get(spec.root)


def preview(spec: GridSpec, levels: list[Decimal], price: Any, q: int = 0, info: Any = None) -> dict:
    """試算：格價表、每格間距（點數與每口金額）、現價那一格、現在該有的量、最多部位、一開始要補多少、
    每格來回賺多少（間距×乘數×每格量，未扣手續費與稅）、最多部位的合約價值；股票另算最多要幾元。
    need＞0＝開始後先 OPEN 這麼多；＜0＝開始後先 CLOSE 這麼多（停止的網格改了結構欄位時會出現）。"""
    p = _num(price)
    u = unit(spec.kind)
    short = spec.direction == SHORT
    mult = multiplier(spec, info)
    n = len(levels) - 1
    diffs = [b - a for a, b in zip(levels, levels[1:])]
    step = min(diffs) if diffs else None
    step_max = max(diffs) if diffs else None
    k = cell(levels, p, spec.direction) if p is not None else None
    tq = target(spec, k) if k is not None else None
    qm = q_max(spec)
    need = None
    first = ""
    open_word, close_word = ("賣出", "買進") if short else ("買進", "賣出")
    rule = rule_of(spec, info)
    init = initial_order(spec, levels, rule, q, p, getattr(info, "limit_up", None),
                         getattr(info, "limit_down", None)) if rule is not None else None
    if init is not None and not (init.wait and init.need == 0):
        need = init.need
        if need > 0:
            if spec.fill_when == "price" and not init.reached and init.price is not None:
                word = "漲到" if short else "跌到"
                first = f"{word} {_fmt(init.price)} 才{open_word} {need} {u}"
            else:
                first = f"開始後會先{open_word} {need} {u}"
        elif need < 0:
            first = f"開始後會先{close_word} {-need} {u}"
        else:
            first = "開始後不用先買賣"
    step_money = step * mult if (step is not None and mult is not None) else None
    per_grid = step_money * spec.lots if step_money is not None else None
    notional = None
    if mult is not None and levels:
        notional = qm * (levels[-1] if short else levels[0]) * mult
    money_max = None
    if spec.kind == KIND_STOCK and mult is not None and levels:
        # 最多要幾元：一開始補的（約現價，或到價才補的限價）＋價格一路跌到下界以下時網格會買的（未扣手續費與稅）。
        # 還沒有現價時當作從上界開始（先補保留量）。
        if init is not None and init.cell is not None:
            k0, buy0 = init.cell, max(0, init.need)
            at = init.price if init.price is not None else p
        else:
            k0, buy0, at = n, max(0, target(spec, n) - max(0, int(q))), levels[-1]
        if at is None:
            at = levels[k0]
        cost = buy0 * at + sum((spec.lots * levels[i] for i in range(k0)), Decimal(0))
        money_max = cost * mult
    return {
        "levels": [{"k": i, "price": lv, "target": target(spec, i)} for i, lv in enumerate(levels)],
        "step": step, "step_max": step_max, "step_money": step_money, "price": p, "cell": k, "target": tq,
        "q_max": qm, "need": need, "first_text": first, "per_grid_money": per_grid, "notional_max": notional,
        "money_max": money_max, "mult": mult, "unit": u,
    }
