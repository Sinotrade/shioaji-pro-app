"""保護（DESIGN §9、§7）：G1～G3、只出自己的、別人的委託或成交、每天委託上限、停損觸發。多空寫同一套（d＝±1）。

純函式：不碰網路、檔案、執行緒、券商。帳上淨部位一律帶正負號（多單＋、空單−）；網格方向的量（q、room…）一律 ≥ 0。

API 一覽（引擎照這個用）：
- net_of(rows, code, kind="future") -> int：帳上這一檔（期貨＝這個月份）的淨部位（PositionRow：Buy＋、Sell−；股票只算現股）。
- g1_room(direction, sod_net, fills_net, manual=0, working_close=0) -> int：G1 可以再送的 CLOSE 量
  （dn_est＝d×(時段準備時帳上淨部位＋本時段本模組在這個月份的成交淨量)＋確認過的手動變化；room＝dn_est − 所有掛著的 CLOSE）。
- g1_ok(qty, room) -> bool：送 CLOSE 前 qty ≤ room 才送。
- confirmed_manual(readings, est) -> int：連續兩次可信讀數都一樣、而且跟估計不同 → 手動變化量（網格方向）；不然 0。
- g2_conflict(direction, acct_net) -> bool：帳上這個月份淨部位跟網格方向相反（要暫停、刪這個月份的網格單）。
- g3_gap(direction, acct_net, others_q, q, accepted=0, *, read_at=None, last_fill_at=None, quiet_s=15) -> G3：
  帳本比帳上多（可算給它的＝max(0, d×帳上淨部位 − 本模組別的網格的 q)）；只用最後一筆成交 15 秒以後讀到的數字判定；
  接受過的差距（accepted）沒變大就不再停。
- close_cap(q, keep_left, working_close) -> int：只出自己的：q − 留量 − 已掛著的 CLOSE（不小於 0）。
- stop_keep_left(spec) -> int：停損時的留量（stop_keep=keep → B；all → 0）。stop_out_qty(spec, q, working_close) -> int。
- stop_hit(direction, stop_price, low=None, high=None, last=None) -> bool：停損觸發（做多最低價或最新價 ≤ 停損價；做空最高價或最新價 ≥）。
- stop_blocks_start(direction, stop_price, price) -> bool：現價還在停損價外側（不准開始）。
- foreign(ids, known_ids, *, kind, tag=None, prefix="LG") -> bool：這筆委託或成交是不是別人的
  （回報裡的編號一個都不在 journal；股票有標記而且不是 LG 開頭也算）。
- order_cap_ok(sent_today, cap) -> bool、order_cap_left(sent_today, cap) -> int：每天委託上限（刪單不算）。
"""
from __future__ import annotations

import datetime as dt
from dataclasses import dataclass
from decimal import Decimal
from typing import Any, Iterable

from .spec import BUY, KIND_STOCK, SHORT, GridSpec, d_of, eff_stop_keep

G3_QUIET_S = 15
TAG_PREFIX = "LG"


def _g(o: Any, name: str, default: Any = None) -> Any:
    return o.get(name, default) if isinstance(o, dict) else getattr(o, name, default)


def net_of(rows: Iterable[Any], code: str, kind: str = "future") -> int:
    """帳上淨部位（帶正負號）：Buy＋qty、Sell−qty。股票只算現股（cond＝Cash 或空白），融資融券不算。"""
    total = 0
    want = str(code or "").strip().upper()
    for r in rows or []:
        if str(_g(r, "code", "") or "").strip().upper() != want:
            continue
        if kind == KIND_STOCK and str(_g(r, "cond", "") or "Cash") not in ("Cash", ""):
            continue
        qty = int(_g(r, "qty", 0) or 0)
        total += qty if _g(r, "direction", BUY) == BUY else -qty
    return total


def g1_room(direction: str, sod_net: int, fills_net: int, manual: int = 0, working_close: int = 0) -> int:
    """G1（期貨平倉不超過淨部位）：dn_est＝d×(sod_net＋fills_net)＋manual；room＝dn_est − working_close。
    sod_net＝時段準備時帳上這個月份的淨部位（帶號）；fills_net＝本時段本模組在這個月份的成交淨量（買＋、賣−）；
    manual＝確認過的手動變化（網格方向）；working_close＝本模組在這個月份所有掛著的 CLOSE（各網格、停損、轉倉）。"""
    d = d_of(direction)
    return d * (int(sod_net) + int(fills_net)) + int(manual) - int(working_close)


def g1_ok(qty: int, room: int) -> bool:
    return int(qty) <= int(room)


def confirmed_manual(readings: Iterable[int], est: int) -> int:
    """手動變化（網格方向）：最後兩次可信讀數一樣、而且跟估計的 est 不同 → 讀數 − est；不然 0。
    readings、est 都是「d×帳上淨部位」（網格方向的量）。"""
    rs = list(readings or [])
    if len(rs) < 2 or rs[-1] != rs[-2]:
        return 0
    return int(rs[-1]) - int(est)


def g2_conflict(direction: str, acct_net: int) -> bool:
    """G2：帳上這個月份淨部位跟網格方向相反（做多遇到淨空單、做空遇到淨多單）。"""
    return d_of(direction) * int(acct_net) < 0


@dataclass(frozen=True)
class G3:
    pause: bool                 # 要暫停（提供「校正部位」或「接受差距」）
    avail: int                  # 可算給這個網格的量
    gap: int                    # q − avail（>0＝帳本比帳上多）
    judged: bool = True         # False＝讀數太靠近最後一筆成交，這次不判定
    text: str = ""


def g3_gap(direction: str, acct_net: int, others_q: int, q: int, accepted: int = 0, *,
           read_at: dt.datetime | None = None, last_fill_at: dt.datetime | None = None,
           quiet_s: float = G3_QUIET_S) -> G3:
    """G3（帳本比帳上多）：avail＝max(0, d×帳上淨部位 − 本模組別的網格的 q)；q＞avail 而且差距比接受過的大 → 暫停。
    read_at、last_fill_at 都有給、而且讀數不到最後一筆成交後 quiet_s 秒 → 不判定（券商的部位可能還沒跟上）。"""
    d = d_of(direction)
    avail = max(0, d * int(acct_net) - max(0, int(others_q)))
    gap = int(q) - avail
    if read_at is not None and last_fill_at is not None and (read_at - last_fill_at).total_seconds() < quiet_s:
        return G3(False, avail, gap, judged=False, text="讀數太靠近最後一筆成交，這次不核對")
    pause = gap > 0 and gap > max(0, int(accepted))
    text = f"網格部位 {int(q)}，帳上只能算給它 {avail}（差 {gap}）" if pause else ""
    return G3(pause, avail, gap, judged=True, text=text)


def close_cap(q: int, keep_left: int, working_close: int) -> int:
    """只出自己的：CLOSE 的量永遠 ≤ 網格帳本 q − 留量 − 已掛著的 CLOSE。"""
    return max(0, int(q) - max(0, int(keep_left)) - max(0, int(working_close)))


def stop_keep_left(spec: GridSpec) -> int:
    """停損時留多少：stop_keep=keep → 保留量 B；all → 0。"""
    return 0 if eff_stop_keep(spec) == "all" else max(0, int(spec.keep))


def stop_out_qty(spec: GridSpec, q: int, working_close: int = 0) -> int:
    """停損出場量＝q − 留量 − 已掛著的 CLOSE（q ≤ 留量時是 0：只停網格）。"""
    return close_cap(q, stop_keep_left(spec), working_close)


def _num(v: Any) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    return Decimal(repr(v)) if isinstance(v, float) else Decimal(str(v))


def stop_hit(direction: str, stop_price: Any, low: Any = None, high: Any = None, last: Any = None) -> bool:
    """停損觸發：做多＝這一輪逐筆的最低價或最新成交價 ≤ 停損價；做空＝最高價或最新成交價 ≥ 停損價。
    （只該傳非試撮、今天的成交價；今天還沒成交時呼叫端可以把 120 秒內有快照的參考價當 last 傳進來。）"""
    sp = _num(stop_price)
    if sp is None:
        return False
    if direction == SHORT:
        return any(v is not None and v >= sp for v in (_num(high), _num(last)))
    return any(v is not None and v <= sp for v in (_num(low), _num(last)))


def stop_blocks_start(direction: str, stop_price: Any, price: Any) -> bool:
    """現價還在停損價外側（做多 ≤ 停損價、做空 ≥ 停損價）→ 不准開始。"""
    sp, p = _num(stop_price), _num(price)
    if sp is None or p is None:
        return False
    return p >= sp if direction == SHORT else p <= sp


def foreign(ids: Iterable[Any], known_ids: Iterable[Any], *, kind: str, tag: Any = None,
            prefix: str = TAG_PREFIX) -> bool:
    """這筆委託或成交是不是別人的（呼叫端先確認是同一個帳戶、同一檔／同一個月份）：
    - 回報帶的編號（委託編號、序號、委託書號…）一個都不在本模組的 journal → 別人的；
    - 股票：有標記（custom_field）而且不是 LG 開頭 → 別人的（沒帶標記的回報只看編號）。
    known_ids 要分股票、期貨各一份（模擬環境證券、期貨的編號會撞號）。空字串的編號不算。"""
    mine = {str(x) for x in (known_ids or []) if x not in (None, "")}
    have = [str(x) for x in (ids or []) if x not in (None, "")]
    if kind == KIND_STOCK and tag not in (None, "") and not str(tag).upper().startswith(prefix):
        return True
    if not have:
        return True
    return not any(x in mine for x in have)


def order_cap_ok(sent_today: int, cap: int) -> bool:
    """今天送出的委託筆數（刪單不算）還沒到上限。"""
    return int(sent_today) < int(cap)


def order_cap_left(sent_today: int, cap: int) -> int:
    return max(0, int(cap) - int(sent_today))


CAP_EXTRA_MIN = 50


def order_cap_extra(cap: int) -> int:
    """到上限後，出場（停損、出清）與轉倉的單最多再多送幾筆：防程式出錯一直送，又不讓部位卡著出不去。"""
    return max(CAP_EXTRA_MIN, int(cap) // 10)
