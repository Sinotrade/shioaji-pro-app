"""簡易蛛網的引擎（DESIGN §12、§13.1）：單一執行緒＋佇列。打包清單只列 engine.py，所以全部寫在這一個檔，分六段：

1. 存檔格式：網格帳本（GridState）、每個時段一份的委託紀錄（Journal）、小工具（dnorm、key_str、calc_pnl…）。
2. 委託（OrdersMixin）：journal、送單、刪單、回報、同步、結果不明對回、別人的委託成交、退單、限速。
3. 網格（GridMixin）：行情、時段準備、G1～G3、停損、補部位、出清、計畫與對帳、追價。
4. WebApi 方法與快照（ApiMixin）。
5. 到期與除權息（ExpiryMixin）：結算換月、自動轉倉、提醒（§8）；股票除權息、股期參考價跳空與調整型契約（§11 的 4、5）。
6. 引擎（Engine）：執行緒、佇列、連線、每一輪、送單、存檔、提醒。

API 一覽（主機 webhost.py 照這個用）：
- Engine(data_dir, sidecar, *, log, broker_factory=None, clock=None, calendar=None, exr_lookup=None)：
  broker_factory(env, accounts) -> Broker（預設 broker_http.make_factory(sidecar, clock, budget)）；clock() -> 台北時間 naive
  datetime；calendar＝交易日函式 f(date) 或 calendar_tw.TradingCalendar（預設，讀不到行事曆一律不送單）；exr_lookup＝除權息查詢
  （預設 exrights.lookup，在背景執行緒跑；測試傳假的）。
- start()、stop(timeout=5)（掛著的委託不刪）、snapshot()（§13 的快照，深複本）、call(name, **kw)（WebApi 方法，逾時 10 秒丟
  EngineError；參數錯誤回 {ok: False, error}）、web_state(info)（主機看網頁版登入的結果）、step()（一輪；測試直接叫）。
- WebApi 方法：search、months、preview、save_grid、delete_grid、start_grid、stop_grid、resume_grid、exit_grid、reset_grid、
  calibrate、alert_action、read_positions、query_margin、get_settings、set_settings、confirm_prod、export_log。會送單、會改帳本的
  （start_grid、exit_grid、reset_grid）第一次回 {need_confirm: {token, title, lines}}，畫面按確定後帶 confirm＝token 再叫一次才做。

執行緒：券商的串流執行緒（回報、逐筆、五檔、連線事件）只把事件丟進佇列（set_sink）；call()、web_state() 也是丟佇列。引擎執行緒
每 0.5 秒醒一次跑一輪。測試不叫 start() 時，call() 直接在呼叫的執行緒上處理（一樣拿著同一把鎖）。

每一輪（§12）：事件 → 連線 → 時段（委託同步、結果不明、排好的讀部位、整台帳務次數）→ 每個網格：時段準備 → 除權息（ExpiryMixin．
_step_exrights）→ G2／G3（讀到帳上部位時套用；G2 刪這個月份的網格單）→ 停損檢查 → 到期（ExpiryMixin．_step_expiry）→ 補部位 →
計畫＋對帳（core.plan＋reconcile）→ 停損出場／出清 → 送單（停損最先；每筆送單前看連線、斷線接回同步了沒、今天的委託上限、
時段能送的單別、再看一次 G2、只出自己的、G1、限速）→ 存檔 → 更新快照。各步驟只產生要做的事（Intent），最後一起送。

存檔：<data>\\settings.json（模組設定）、<data>\\budget.json（帳務計數）、<data>\\state\\<env>\\<acct>\\grids.json（網格設定）、
ledger.json（網格帳本＋提醒）、journal_<時段>.json（委託）。acct＝主機給的登入身分雜湊（ident）。
- 先寫檔再送單：委託（sending）先寫進 journal、帳本也先存，寫不進去就不送；送出後照結果改 working／failed／unknown 再存。
- journal 壞了（含只剩 .bak）：那個網格不送單（fail closed，「繼續」解不掉）。ledger.json 壞了退回 .bak：照讀，但每個網格暫停請人核對。
- q＝sod＋（屬於 sod_sid 時段的委託的）方向成交淨量，每次重算、不累加；校正部位、重設、扣掉別人的成交、帳上算進來都只改 sod；
  不在 sod_sid 時段的委託晚到的成交直接加進 sod。filled 只增不減（回報去重後的合計、同步的 filled 取大的）。

委託：
- 結果不明（unknown）絕不重送：refresh:true 同步，照代號、買賣別、價格、數量、標記、委託時間 300 秒內對回；兩次（隔 60 秒以上）
  同步都查不到、而且送出超過 90 秒，才當作沒有送出。重開時還在 sending 的單一律當結果不明。
- 退單（§5.5）：暫時性 3／6／12／24／48 秒重送、第 6 次封鎖；保證金類那一格本時段不送、每邊少掛一格（提醒一次）；價格類格子單封鎖
  價位、補部位／出清／停損換單別；其他封鎖並寫原因。存檔更新、重設清掉封鎖。
- 手動刪單、手動改單、別人的委託或成交（guard.foreign）→ 暫停那個網格、提醒（兩個按鈕）；別人的成交排 10 秒、16 秒後各讀一次部位。
- 暫停有輕重：委託紀錄讀不到 > 反方向部位（G2）> 帳本用備份 > 換帳戶 > 帳本比帳上多（G3）> 其他；輕的不會蓋掉重的。
- 限速：送單＋刪單每秒最多 RATE_1S 筆、10 秒最多 RATE_10S 筆，超過的下一輪再送。

連線（web_state）：模擬環境自動連；正式環境要先 confirm_prod（每次主機啟動後一次）。換環境、換帳戶 → drop：停止自動（執行中的
網格標暫停）、委託不刪、提醒列出還掛著的單與部位。網頁版連續兩次沒登入 → 關掉券商連線（委託不刪）。連上後 learn_orders（空的也交）
→ refresh:true 同步一次 → 對回結果不明的單；斷線接回先同步再送單；券商那邊斷超過 20 秒自己重連（同一個物件）。

帳務查詢只在 §10 列的時候查：部位＝時段準備（每種帳戶一次）、開始網格、別人的成交、停損出場前、使用者按的；委託同步平常每 15 秒讀
伺服器快取（refresh:false，不算次數），refresh:true 只在連上、結果不明、接回、快取不健康；同一種帳戶最快 60 秒一次（從上一次送出算，
成功失敗都算；連續失敗間隔加倍、最多 600 秒；剛連上的第一次、同一筆刪單逾時的第一次例外）；保證金只在使用者按的時候查。整台的次數每
5 分鐘讀一次（budget.set_total；同一天只增不減）。整台今天還沒讀到時只做必要的查詢（別人成交後讀部位、快取不健康的 refresh 先不送）。
額度到了（AcctBudgetError）就只靠成交回報，畫面寫原因。行情：連上或接回後重新訂在跑的網格要的代號；刪網格、停止、轉倉完成、換月後
不需要的放掉（broker.unsubscribe 只停本機處理與重送）。

追價（補部位、出清、停損照送單價格）用 pricing.chase_next；狀態放在帳本的 run（dict）：{mode: chase／rest, locked, cids, tries,
attempt_qty, alerted, stopped, alt, alt_n, retry_n, retry_until, seen_fail}。已送出的量一律照 journal 算，帳本晚存也不會重送。
"""

from __future__ import annotations

import datetime as dt
import hashlib
import inspect
import json
import queue
import re
import secrets
import threading
import traceback
import zipfile
from collections import deque
from dataclasses import dataclass, field, fields
from dataclasses import replace as dc_replace
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Callable

from . import APP_ZH, VERSION
from . import catalog, core, expiry, exrights, guard, paths, pricing, sessions
from . import spec as specmod
from .broker_base import BrokerError
from .broker_sj import normalize_future_code
from .budget import Budget, taipei_now
from .calendar_tw import parse_session_id
from .models import (BUY, KIND_FUTURE, KIND_STOCK, SELL, ST_CANCELLING, ST_DONE, ST_FAILED, ST_SENDING, ST_UNKNOWN,
                     ST_WORKING, BidAskEvent, DealEvent, LiveOrder, OrderEvent, SessionEvent, TickEvent, order_tag)
from .spec import (CLOSE, OPEN, OT_IOC, OT_ROD, PT_LMT, PT_MKP, PT_MKT, PX_LABEL, SHORT, close_side, cond_for, d_of,
                   open_side, unit)
from .store import (GRIDS_FILE, LEDGER_FILE, SingleInstance, StoreError, atomic_write_json, list_journals,
                    load_catalog, load_journal, read_json, save_catalog, save_journal)

try:  # AcctBudgetError 在 broker_http；沒有也能用（紙上撮合）
    from .broker_http import AcctBudgetError
except Exception:  # noqa: BLE001
    class AcctBudgetError(BrokerError):  # type: ignore[no-redef]
        pass


# ════════ 存檔格式 ════════════════════════════════════════════════════════════════════════════════════════════

LEDGER_VERSION = 1
JOURNAL_VERSION = 1


def dnorm(d: Any) -> str:
    """Decimal（或數字字串）→ 存檔用的字串：46000、46000.0 都寫 46000；0.50 寫 0.5。看不懂原樣轉字串。"""
    if d is None:
        return ""
    try:
        x = d if isinstance(d, Decimal) else Decimal(str(d))
    except (InvalidOperation, ValueError):
        return str(d)
    if not x.is_finite():
        return str(d)
    s = format(x, "f")
    if "." in s:
        s = s.rstrip("0").rstrip(".")
    return s or "0"


def dec(v: Any) -> Decimal | None:
    if v is None or v == "":
        return None
    if isinstance(v, Decimal):
        return v
    try:
        return Decimal(repr(v)) if isinstance(v, float) else Decimal(str(v).strip())
    except (InvalidOperation, ValueError):
        return None


def key_str(key: tuple) -> str:
    side, price, cond = key[0], key[1], key[2]
    return f"{side}|{dnorm(price)}|{cond}"


def key_of(s: str) -> tuple:
    parts = str(s or "").split("|")
    if len(parts) != 3:
        return ("", None, "")
    return (parts[0], dec(parts[1]), parts[2])


def iso(t: dt.datetime | None) -> str:
    return t.isoformat(timespec="seconds") if isinstance(t, dt.datetime) else ""


def parse_iso(s: Any) -> dt.datetime | None:
    if isinstance(s, dt.datetime):
        return s
    t = str(s or "").strip()
    if not t:
        return None
    try:
        v = dt.datetime.fromisoformat(t)
    except ValueError:
        return None
    return v.replace(tzinfo=None) if v.tzinfo is not None else v


# ── 網格帳本 ──────────────────────────────────────────────────────────────

@dataclass
class GridState:
    """一個網格的帳本（DESIGN §12 的 ledger）。

    - active：使用者按了開始（執行中或暫停中）；停止、停損完成、出清完成後是 False。
    - sod／sod_sid：q 的基準與它屬於哪個時段（見檔頭）。q：最近算出來的 q（畫面與重開核對用；真正的值每次重算）。
    - prep_sid：已經做過時段準備的時段。established：補部位完成（之後才送格子單）。held_code：實際持有的代號（期貨月份）。
    - initial／exit／stop：補部位、出清、停損的進度（dict；見 GridMixin）。roll／settle／exr：到期與除權息（見 ExpiryMixin）。
    - paused：{kind, text, at, alert}（kind：foreign／manual／g2／g3／stock_flag／dropped／journal／chase／from_bak…）。
    - acct_ack：G3 接受過的差距。counted：部位來源＝帳上時算進來的量。
    - blocked：{key 字串: {why, sid}}（本時段封鎖的價位）；retry：{key 字串: {n, until, sid}}（暫時性退單退避中）。
    - cut／cut_sid：保證金不足每邊預掛少掛幾格（本時段）。
    - pnl：{q, avg, realized, date, sid}（時段準備時結轉的部位、平均成本、當天已實現；之後照本時段成交往下算）。
    - prod_ok：正式環境開始過（第一次開始要確認）。stop_spec：停損那一刻的設定（改了設定才准重新開始）。
    - from_bak：ledger.json 壞了、這筆是從 .bak 讀回來的（暫停請人核對）。"""
    id: str = ""
    active: bool = False
    ever_started: bool = False
    started_at: str = ""
    sod: int = 0
    sod_sid: str = ""
    q: int = 0
    prep_sid: str = ""
    established: bool = False
    held_code: str = ""
    initial: dict | None = None
    exit: dict | None = None
    stop: dict | None = None
    roll: dict | None = None
    settle: dict | None = None
    exr: dict | None = None
    paused: dict | None = None
    acct_ack: int = 0
    counted: int = 0
    blocked: dict = field(default_factory=dict)
    retry: dict = field(default_factory=dict)
    cut: int = 0
    cut_sid: str = ""
    pnl: dict = field(default_factory=dict)
    avg_cost: str | None = None          # 最近算出來的平均成本（畫面、紀錄用；真正的值照成交重算）
    realized_today: str = "0"            # 最近算出來的當天已實現（未扣手續費與稅）
    shift: dict | None = None            # 換月平移量（ExpiryMixin）
    stats: dict = field(default_factory=dict)
    prod_ok: bool = False
    stop_spec: dict | None = None
    from_bak: bool = False
    extra: dict = field(default_factory=dict)

    def to_dict(self) -> dict:
        out = {f.name: getattr(self, f.name) for f in fields(self) if f.name != "extra"}
        for k, v in (self.extra or {}).items():
            out.setdefault(k, v)
        return out

    @classmethod
    def from_dict(cls, d: Any) -> "GridState":
        d = d if isinstance(d, dict) else {}
        names = {f.name for f in fields(cls)}
        kw: dict[str, Any] = {}
        extra: dict[str, Any] = {}
        for k, v in d.items():
            if k in names and k != "extra":
                kw[k] = v
            elif k != "extra":
                extra[k] = v
        st = cls()
        for k, v in kw.items():
            default = getattr(st, k)
            if isinstance(default, bool):
                v = bool(v)
            elif isinstance(default, int):
                try:
                    v = int(v or 0)
                except (TypeError, ValueError):
                    v = default
            elif isinstance(default, str):
                v = "" if v is None else str(v)
            elif isinstance(default, dict) and not isinstance(v, dict):
                v = {}
            setattr(st, k, v)
        st.extra = extra
        if st.avg_cost is not None and not isinstance(st.avg_cost, str):
            st.avg_cost = str(st.avg_cost)
        for k in ("initial", "exit", "stop", "roll", "settle", "exr", "paused", "stop_spec", "shift"):
            if getattr(st, k) is not None and not isinstance(getattr(st, k), dict):
                setattr(st, k, None)
        return st


# ── 委託紀錄 ──────────────────────────────────────────────────────────────

@dataclass
class Journal:
    """一個時段（sid）的委託紀錄。orders 照送單順序；fills 是成交明細（畫面、平均成本用；同一筆委託的 qty 合計＝它的 filled）。"""
    sid: str
    orders: list[LiveOrder] = field(default_factory=list)
    fills: list[dict] = field(default_factory=list)
    fx: dict[str, dict] = field(default_factory=dict)
    seq: int = 0
    dirty: bool = False

    def next_cid(self) -> str:
        self.seq += 1
        return f"{self.sid}#{self.seq}"

    def extra(self, cid: str) -> dict:
        x = self.fx.get(cid)
        if x is None:
            x = self.fx[cid] = {}
        return x

    def to_dict(self) -> dict:
        return {"version": JOURNAL_VERSION, "sid": self.sid, "seq": self.seq,
                "orders": [o.to_dict() for o in self.orders], "fills": list(self.fills),
                "fx": {k: v for k, v in self.fx.items() if v}}

    @classmethod
    def from_dict(cls, sid: str, d: Any) -> "Journal":
        d = d if isinstance(d, dict) else {}
        orders: list[LiveOrder] = []
        for x in d.get("orders") or []:
            if isinstance(x, dict):
                try:
                    orders.append(LiveOrder.from_dict(x))
                except (TypeError, ValueError, InvalidOperation):
                    continue
        fills = [f for f in (d.get("fills") or []) if isinstance(f, dict)]
        fx = {str(k): v for k, v in (d.get("fx") or {}).items() if isinstance(v, dict)}
        try:
            seq = int(d.get("seq") or 0)
        except (TypeError, ValueError):
            seq = 0
        seq = max(seq, len(orders))
        for o in orders:                 # 序號不能比已有的小（cid 的 # 後面）
            try:
                seq = max(seq, int(str(o.cid).rsplit("#", 1)[1]))
            except (IndexError, ValueError):
                pass
        return cls(sid=str(d.get("sid") or sid), orders=orders, fills=fills, fx=fx, seq=seq)


# ── 損益 ──────────────────────────────────────────────────────────────────

def calc_pnl(fills: list[dict], d: int, mult: Decimal | None, carry_q: int = 0,
        carry_avg: Decimal | None = None) -> tuple[Decimal | None, Decimal]:
    """照成交（時間順序）算網格部位的平均成本與已實現損益（未扣手續費與稅）。
    OPEN（做多的買、做空的賣）加部位、重算平均成本；CLOSE 照平均成本算損益：d×(成交價−平均成本)×量×乘數。"""
    q = max(0, int(carry_q))
    avg = carry_avg if q > 0 else None
    realized = Decimal(0)
    m = mult if (mult is not None and mult > 0) else Decimal(1)
    for f in fills:
        px = dec(f.get("price"))
        n = int(f.get("qty") or 0)
        if px is None or n <= 0:
            continue
        opening = (f.get("side") == BUY) == (d > 0)
        if opening:
            avg = px if (avg is None or q <= 0) else (avg * q + px * n) / (q + n)
            q += n
        else:
            if avg is not None and q > 0:
                k = min(n, q)
                realized += Decimal(d) * (px - avg) * k * m
                q -= k
            if q <= 0:
                q, avg = 0, None
    if avg is not None:
        avg = avg.quantize(Decimal("0.0001")).normalize() if avg != avg.to_integral_value() else avg.quantize(Decimal(1))
    return avg, realized


# ════════ 委託這一層（OrdersMixin） ════════════════════════════════════════════════════════════════

LIVE = frozenset({ST_SENDING, ST_WORKING, ST_CANCELLING, ST_UNKNOWN})
BUSY = frozenset({ST_SENDING, ST_CANCELLING, ST_UNKNOWN})
ALIVE_STATUS = frozenset({"PendingSubmit", "PreSubmitted", "Submitted", "PartFilled"})
OVER_STATUS = frozenset({"Filled", "Cancelled", "Inactive"})
NOT_SENT_PREFIX = "沒有送出："
UNKNOWN_MATCH_S = 300          # 結果不明的單：回報、同步的委託時間要在送出前後 300 秒內才對得回來
UNKNOWN_GIVEUP_S = 90          # 送出超過這麼久、兩次健康的同步都查不到 → 當作沒有送出
UNKNOWN_RESYNC_S = 60          # 結果不明：第一次同步之後隔多久再同步一次
UNKNOWN_HOLD_S = 600           # 結果不明的單一直只能模糊對到（好幾筆不能互換的候選）：送出多久後不再為它 refresh、請使用者核對
FOREIGN_READ_S = (10, 16)      # 別人的成交：幾秒後讀部位（10 秒、再 6 秒）
REFRESH_MIN_S = 60             # 同一種帳戶 refresh:true 最短間隔（從上一次送出算，成功失敗都算）
REFRESH_MAX_S = 600            # refresh:true 連續失敗：間隔每次加倍，最多這麼久
RESYNC_CACHE_RETRY_S = 5       # 連上／接回的同步還沒成功：讀快取（refresh:false，不算次數）多久再試一次


class OrdersMixin:
    """委託、回報、同步（見檔頭）。用到 Engine 的：_led、_grids、_broker、_clock、_log、_alert、_pause、_ctx…"""

    RATE_1S = 3
    RATE_10S = 30

    # ── journal 與委託索引 ────────────────────────────────────────────────

    def _orders_init(self) -> None:
        self._journals: dict[str, Journal] = {}
        self._orders: dict[str, LiveOrder] = {}
        self._osid: dict[str, str] = {}
        self._bid: dict[tuple[str, str], list[str]] = {}
        self._ops: deque = deque()
        self._unk_due: dt.datetime | None = None
        # 排好的 refresh:true：種類 → {"at": 時間, "ess": 必要的（整台讀不到也送）, "force": 不看最短間隔（同一筆刪單逾時的第一次）}
        self._refresh_due: dict[str, dict] = {}
        self._last_refresh: dict[str, dt.datetime] = {}   # 種類 → 上一次送出 refresh:true 的時間（成功失敗都算）
        self._refresh_fails: dict[str, int] = {}          # 種類 → refresh:true 連續失敗幾次（間隔加倍用）
        self._resync_next: dt.datetime | None = None      # 連上／接回的同步沒成功：下一次讀快取的時間
        self._foreign: dict[str, dict] = {}       # 網格 id → 這一次別人的委託成交（提醒用）
        self._foreign_seen_keys: set[str] = set()
        self._orders_today = 0
        self._orders_day = ""
        self._cap_alerted = ""
        self._sync_due: dt.datetime | None = None
        self._hot: dict[str, set] = {}
        self._last_fill: dict[str, dt.datetime] = {}

    def _orders_clear(self) -> None:
        self._journals = {}
        self._orders = {}
        self._osid = {}
        self._bid = {}
        self._unk_due = None
        self._refresh_due = {}
        self._resync_next = None
        self._foreign = {}
        self._orders_today = 0
        self._orders_day = ""

    def _index(self, o: LiveOrder, sid: str) -> None:
        self._orders[o.cid] = o
        self._osid[o.cid] = sid
        if o.broker_id:
            lst = self._bid.setdefault((o.kind or KIND_STOCK, str(o.broker_id)), [])
            if o.cid not in lst:
                lst.append(o.cid)

    def _unindex(self, o: LiveOrder) -> None:
        self._orders.pop(o.cid, None)
        self._osid.pop(o.cid, None)
        if o.broker_id:
            lst = self._bid.get((o.kind or KIND_STOCK, str(o.broker_id)))
            if lst and o.cid in lst:
                lst.remove(o.cid)

    def _journal(self, sid: str) -> Journal:
        j = self._journals.get(sid)
        if j is None:
            j = self._journals[sid] = Journal(sid=sid)
        return j

    def _jx(self, o: LiveOrder) -> dict:
        return self._journal(self._osid.get(o.cid, o.session)).extra(o.cid)

    def _load_journal(self, sid: str) -> Journal:
        """讀一個時段的 journal（已經讀過就用記憶體的）。壞了（含只剩 .bak）丟 StoreError（呼叫端 fail closed）。"""
        j = self._journals.get(sid)
        if j is not None:
            return j
        raw = load_journal(self._data, self._ctx["env"], sid, acct=self._ctx["acct"])
        j = Journal.from_dict(sid, raw) if raw is not None else Journal(sid=sid)
        self._journals[sid] = j
        for o in j.orders:
            self._index(o, sid)
        return j

    def _save_journal(self, sid: str) -> None:
        """存一個時段的 journal；失敗丟 StoreError。"""
        j = self._journals.get(sid)
        if j is None or self._ctx is None:
            return
        save_journal(self._data, self._ctx["env"], sid, j.to_dict(), acct=self._ctx["acct"])
        j.dirty = False

    def _save_dirty_journals(self) -> None:
        for sid, j in list(self._journals.items()):
            if j.dirty:
                try:
                    self._save_journal(sid)
                except StoreError as e:
                    self._note_once(f"jsave:{sid}", f"委託紀錄存檔失敗（之後再試）：{e}", "error")

    def _mark(self, o: LiveOrder, now: dt.datetime) -> None:
        o.updated = iso(now)
        self._journal(self._osid.get(o.cid, o.session)).dirty = True

    def _grid_orders(self, gid: str, *, live_only: bool = False, roles: tuple | None = None) -> list[LiveOrder]:
        out = []
        for o in self._orders.values():
            if o.grid_id != gid:
                continue
            if roles is not None and o.role not in roles:
                continue
            if live_only and not (o.state in LIVE and o.remaining > 0):
                continue
            out.append(o)
        return out

    @staticmethod
    def _is_live(o: LiveOrder) -> bool:
        return o.state in LIVE and o.remaining > 0

    def _find(self, kind: str, bid: Any, code: str = "", side: str = "") -> LiveOrder | None:
        """用委託編號找本模組的委託（模擬環境的編號每個盤別重編、證券期貨會撞號：同編號好幾筆時挑代號、買賣別相符、
        還活著、最新的）。"""
        if not bid:
            return None
        cids = self._bid.get((kind or KIND_STOCK, str(bid))) or []
        code = (code or "").strip().upper()
        best = None
        for cid in cids:
            o = self._orders.get(cid)
            if o is None:
                continue
            if code and o.code and code != o.code.strip().upper():
                continue
            if side and o.side and side != o.side:
                continue
            rank = (self._is_live(o), o.created, o.cid)
            if best is None or rank > best[0]:
                best = (rank, o)
        return best[1] if best else None

    def _known_ids(self, kind: str) -> set[str]:
        out: set[str] = set()
        for o in self._orders.values():
            if (o.kind or KIND_STOCK) != kind:
                continue
            for x in (o.broker_id, o.seqno, o.ordno):
                if x:
                    out.add(str(x))
        return out

    # ── 今天的委託筆數（刪單不算；沒送出的不算） ────────────────────────────

    def _count_today(self, now: dt.datetime) -> int:
        day = now.date().isoformat()
        if self._orders_day != day:
            self._orders_day = day
            n = 0
            for o in self._orders.values():
                t = parse_iso(o.created)
                if t is not None and t.date().isoformat() == day and not str(o.msg).startswith(NOT_SENT_PREFIX):
                    n += 1
            self._orders_today = n
        return self._orders_today

    # ── 限速 ──────────────────────────────────────────────────────────────

    def _rate_ok(self, now: dt.datetime) -> bool:
        while self._ops and (now - self._ops[0]).total_seconds() >= 10:
            self._ops.popleft()
        last1 = sum(1 for t in self._ops if (now - t).total_seconds() < 1)
        return last1 < self.RATE_1S and len(self._ops) < self.RATE_10S

    def _rate_take(self, now: dt.datetime) -> None:
        self._ops.append(now)

    # ── 送單、刪單 ────────────────────────────────────────────────────────

    def _new_order(self, gid: str, sid: str, *, role: str, side: str, qty: int, cond: str, code: str, kind: str,
                   price: Decimal | None, price_type: str, order_type: str, level: int = -1, chase: int = 0,
                   attempt: int = 0, now: dt.datetime) -> LiveOrder:
        j = self._journal(sid)
        return LiveOrder(cid=j.next_cid(), grid_id=gid, session=sid, role=role, level=level, side=side,
                         price=price if price is not None else Decimal("0"), qty=int(qty), cond=cond, kind=kind,
                         code=code, price_type=price_type, order_type=order_type, state=ST_SENDING,
                         created=iso(now), updated=iso(now), chase=int(chase), attempt=int(attempt))

    def _send_ok(self, now: dt.datetime, role: str = "") -> str:
        """這一刻能不能送單（""＝可以）：連著、同步過、今天的委託還沒到上限。
        到上限後只擋新掛的單（網格單、補部位）；出場（停損、出清）與轉倉照送，最多再多 guard.order_cap_extra 筆。"""
        b = self._broker
        if b is None or not self._connected:
            return "還沒連上"
        if self._need_resync:
            return "斷線接回，先同步委託再送單"
        try:
            if not b.is_connected():
                return "券商連線中斷"
        except Exception:  # noqa: BLE001
            return "券商連線中斷"
        cap = int(self._settings.order_cap)
        sent = self._count_today(now)
        if not guard.order_cap_ok(sent, cap):
            day = now.date().isoformat()
            if self._cap_alerted != day:
                self._cap_alerted = day
                self._alert(f"今天的委託到上限了（{cap} 筆）：停止掛新的網格單，明天自動恢復；出場、轉倉的單照送。"
                            f"要多送請到「設定」調高", "warn", key=f"cap:{day}")
            if role in ("stop", "exit") + ROLL_ROLES and guard.order_cap_ok(sent, cap + guard.order_cap_extra(cap)):
                return ""
            return f"今天的委託到上限（{cap} 筆）"
        return ""

    def _place(self, o: LiveOrder, now: dt.datetime, *, pre_save: Any = None) -> Any:
        """先寫 journal（＋pre_save：例如帳本）再送單。寫不進去就不送（回 None）。回 PlaceResult。"""
        sid = o.session
        j = self._journal(sid)
        j.orders.append(o)
        self._index(o, sid)
        try:
            self._save_journal(sid)
        except StoreError as e:
            j.orders.remove(o)
            self._unindex(o)
            j.seq = max(0, j.seq - 1) if o.cid.endswith(f"#{j.seq}") else j.seq
            self._alert(f"委託紀錄存不進去，先不送單（{e}）", "error", key="jsave-fail")
            self._log(f"journal 存檔失敗、不送單：{e}", "error")
            return None
        if pre_save is not None:
            try:
                pre_save()
            except Exception as e:  # noqa: BLE001
                o.state, o.msg = ST_FAILED, f"{NOT_SENT_PREFIX}帳本存不進去（{e}）"
                self._jx(o)["not_sent"] = True
                self._mark(o, now)
                self._alert(f"網格帳本存不進去，先不送單（{e}）", "error", key="lsave-fail")
                try:
                    self._save_journal(sid)
                except StoreError:
                    pass
                return None
        self._rate_take(now)
        try:
            res = self._broker.place(o)
        except Exception as e:  # noqa: BLE001  介面約定不會丟；真的丟了一律當結果不明（絕不重送）
            res = None
            o.state, o.msg = ST_UNKNOWN, f"送單結果不明：{type(e).__name__}：{e}"
        if res is None and o.state == ST_SENDING:
            o.state, o.msg = ST_UNKNOWN, "送單沒有回結果，結果不明"      # 沒丟例外也沒回結果：一樣當結果不明（絕不重送）
        if res is not None:
            if res.ok:
                o.state = ST_WORKING
                o.broker_id, o.seqno, o.ordno = res.broker_id or "", res.seqno or "", res.ordno or ""
                o.acked = (res.status or "") not in ("PendingSubmit", "")
                self._index(o, sid)
            elif getattr(res, "timeout", False):
                o.state = ST_UNKNOWN
                o.msg = res.msg or "送單逾時，結果不明"
                if res.broker_id or res.seqno or res.ordno:
                    # 伺服器剛重開時只回序號／委託書號（沒有編號）：一樣存下來，同步時拿來對回
                    o.broker_id, o.seqno, o.ordno = res.broker_id or "", res.seqno or "", res.ordno or ""
                    self._index(o, sid)
            elif getattr(res, "not_sent", False):
                o.state = ST_FAILED
                o.msg = NOT_SENT_PREFIX + (res.msg or "沒有送到券商")
                self._jx(o)["not_sent"] = True
            else:
                o.state = ST_FAILED
                o.msg = res.msg or "券商退單"
                if res.broker_id:
                    o.broker_id, o.seqno, o.ordno = res.broker_id, res.seqno or "", res.ordno or ""
                    self._index(o, sid)
        if o.state == ST_UNKNOWN:
            self._unk_due = min(self._unk_due or now + dt.timedelta(seconds=3), now + dt.timedelta(seconds=3))
            self._log(f"委託結果不明（{o.cid} {o.code} {o.side} {o.qty}）：不重送，等同步對回", "warn")
        if not str(o.msg).startswith(NOT_SENT_PREFIX):
            self._count_today(now)
            self._orders_today += 1
        self._mark(o, now)
        try:
            self._save_journal(sid)
        except StoreError as e:
            self._note_once(f"jsave:{sid}", f"委託紀錄存檔失敗（之後再試）：{e}", "error")
        if o.state == ST_FAILED and o.role == "grid":
            self._grid_failed(o, o.msg, bool(self._jx(o).get("not_sent")), now)
        elif o.state == ST_WORKING and o.role == "grid":
            st = self._led.get(o.grid_id)
            if st is not None:
                st.retry.pop(key_str((o.side, o.price, o.cond)), None)
        return res

    def _cancel(self, o: LiveOrder, now: dt.datetime) -> bool:
        """刪單（只刪掛著、有編號的單）。送出後等刪單回報（state＝cancelling）。"""
        if o.state != ST_WORKING or o.remaining <= 0 or not o.broker_id:
            return False
        b = self._broker
        if b is None:
            return False
        o.cancel_requested = True
        o.cancel_attempts += 1
        o.state = ST_CANCELLING
        self._mark(o, now)
        self._rate_take(now)
        try:
            res = b.cancel(o)
        except Exception as e:  # noqa: BLE001
            res = None
            self._log(f"刪單出錯（{o.cid}）：{e}", "warn")
        if res is not None and res.ok:
            return True
        if res is not None and getattr(res, "timeout", False):
            x = self._jx(o)
            x["cancel_to"] = iso(now)
            first = not x.get("cancel_rt")
            x["cancel_rt"] = True
            # 同一筆單第一次刪單逾時：3 秒後就向券商更新（不看最短間隔）；之後照最短間隔
            self._refresh_soon(o.kind, now, 3, "刪單結果不明", essential=True, force=first)
            return True
        o.state = ST_WORKING                 # 刪不掉（可能已經成交或刪掉了）：同步核對；cancel_attempts 留著（晚到的刪單回報不算手動）
        x = self._jx(o)
        x["cancel_fail"] = int(x.get("cancel_fail") or 0) + 1
        x["cancel_retry_at"] = iso(now + dt.timedelta(seconds=5))
        self._sync_due = min(self._sync_due or now, now + dt.timedelta(seconds=1))
        return False

    # ── 回報 ──────────────────────────────────────────────────────────────

    def _on_order_event(self, ev: OrderEvent, now: dt.datetime) -> None:
        kind = ev.kind or KIND_STOCK
        o = self._find(kind, ev.broker_id, ev.code, ev.side)
        amb: list = []
        if o is None:
            o = self._match_unknown(kind, ev.code, ev.side, ev.price, ev.order_qty, ev.custom_field,
                                    ev.ts or now, ev.broker_id, ev.seqno, ev.ordno, deal_qty=0, out_cands=amb)
        if o is None and amb:
            self._unknown_ambiguous(amb, now)   # 對得上自己結果不明的單（好幾筆分不出來）：不當成別人的，等同步
            return
        if o is None:
            if ev.op == "New" and not ev.ok:
                return                       # 別人被退的單：不影響部位
            self._foreign_seen(kind, ev.code, ev.side, 0, ev.price, ev.ts or now,
                               (ev.broker_id, ev.seqno, ev.ordno), ev.custom_field, now)
            return
        if ev.seqno and not o.seqno:
            o.seqno = ev.seqno
        if ev.ordno and not o.ordno:
            o.ordno = ev.ordno
        op = ev.op or "New"
        if op == "New":
            if ev.ok:
                o.acked = True
                if o.state in (ST_SENDING, ST_UNKNOWN):
                    o.state = ST_WORKING
                    if o.remaining <= 0:
                        o.state = ST_DONE
                if o.role == "grid":
                    st = self._led.get(o.grid_id)
                    if st is not None:
                        st.retry.pop(key_str((o.side, o.price, o.cond)), None)
            else:
                if o.filled <= 0 and o.state in (ST_SENDING, ST_UNKNOWN, ST_WORKING):
                    o.state = ST_FAILED
                    o.msg = ev.msg or "券商退單"
                    self._mark(o, now)
                    if o.role == "grid":
                        self._grid_failed(o, o.msg, False, now)
                    else:
                        self._log(f"{o.cid} 被退單：{o.msg}", "warn")
                    return
        elif op == "Cancel":
            if ev.cancel_qty:
                o.cancelled = max(o.cancelled, min(int(ev.cancel_qty), o.qty - o.filled))
            else:
                # 回報沒寫刪了幾口：不猜（猜錯會多補），等同步讀到刪單量與成交量
                self._sync_due = min(self._sync_due or now, now + dt.timedelta(seconds=1))
            if o.remaining <= 0:
                o.state = ST_DONE
            exch = o.order_type in ("IOC", "FOK") or o.price_type in ("MKT", "MKP")
            if not exch and o.cancel_attempts <= 0 and not self._session_over(o, now):
                self._manual_change(o, "刪掉", now)
        elif op in ("UpdateQty", "UpdatePrice"):
            if op == "UpdateQty" and ev.cancel_qty:
                o.cancelled = max(o.cancelled, min(int(ev.cancel_qty), o.qty - o.filled))
                if o.remaining <= 0:
                    o.state = ST_DONE
            if op == "UpdatePrice" and ev.price is not None and o.price_type == "LMT":
                o.price = Decimal(ev.price)
            self._manual_change(o, "改價" if op == "UpdatePrice" else "改量", now)
        self._mark(o, now)

    def _on_deal_event(self, ev: DealEvent, now: dt.datetime) -> None:
        kind = ev.kind or KIND_STOCK
        o = self._find(kind, ev.broker_id, ev.code, ev.side)
        amb: list = []
        if o is None:
            o = self._match_unknown(kind, ev.code, ev.side, ev.price, 0, "", ev.ts or now, ev.broker_id,
                                    ev.seqno, ev.ordno, deal_qty=int(ev.qty or 0), deal=True, out_cands=amb)
        if o is None and amb:
            self._unknown_ambiguous(amb, now)   # 對得上自己結果不明的單：不當成別人的成交，成交量等同步補上
            return
        if o is None:
            self._foreign_seen(kind, ev.code, ev.side, int(ev.qty or 0), ev.price, ev.ts or now,
                               (ev.broker_id, ev.seqno, ev.ordno), "", now)
            return
        x = self._jx(o)
        keys = x.setdefault("keys", [])
        k = ev.dedup_key
        if k in keys:
            return                           # 重複的回報
        keys.append(k)
        x["sum"] = int(x.get("sum") or 0) + int(ev.qty or 0)
        if o.state in (ST_SENDING, ST_UNKNOWN):
            o.state = ST_WORKING
            o.acked = True
        self._apply_fill(o, min(o.qty, int(x["sum"])), dec(ev.price) or o.price, ev.ts or now, now)

    def _apply_fill(self, o: LiveOrder, new_filled: int, price: Decimal, ts: dt.datetime, now: dt.datetime) -> None:
        """filled 只增不減；增加的部分記一筆成交明細、更新 q（不在 sod_sid 時段的委託直接加進 sod）。"""
        new_filled = min(int(o.qty), int(new_filled))
        delta = new_filled - o.filled
        if delta <= 0:
            return
        o.filled = new_filled
        if o.remaining <= 0 and o.state in LIVE:
            o.state = ST_DONE
        j = self._journal(self._osid.get(o.cid, o.session))
        j.fills.append({"cid": o.cid, "grid": o.grid_id, "ts": iso(ts if isinstance(ts, dt.datetime) else now),
                        "side": o.side, "price": dnorm(price), "qty": delta, "role": o.role, "level": o.level,
                        "code": o.code})
        self._mark(o, now)
        st = self._led.get(o.grid_id)
        spec = self._grids.get(o.grid_id)
        if st is not None and spec is not None:
            signed = delta if o.side == BUY else -delta
            if o.session != st.sod_sid:
                st.sod += d_of(spec.direction) * signed
            st.q = self._q_of(o.grid_id)
            self._led_dirty = True
            if o.role == "grid" and o.level >= 0:
                self._hot.setdefault(o.grid_id, set()).update({o.level - 1, o.level + 1})
            self._last_fill[o.code] = now
        self._log(f"成交 {o.cid} {o.code} {'買' if o.side == BUY else '賣'} {delta} @ {dnorm(price)}（{o.role}）")

    def _q_of(self, gid: str) -> int:
        """q＝sod＋sod_sid 時段裡這個網格的方向成交淨量（每次重算）。"""
        st = self._led.get(gid)
        spec = self._grids.get(gid)
        if st is None or spec is None:
            return 0
        d = d_of(spec.direction)
        net = 0
        for o in self._orders.values():
            if o.grid_id == gid and o.session == st.sod_sid and o.filled:
                net += o.filled if o.side == BUY else -o.filled
        return st.sod + d * net

    def _session_over(self, o: LiveOrder, now: dt.datetime) -> bool:
        """這筆委託的時段已經收盤（收盤後交易所讓 ROD 失效、同步看到的刪單不算手動刪單）。"""
        p = parse_session_id(o.session or "")
        if p is None:
            return True
        day, market = p
        spec = self._grids.get(o.grid_id)
        root = spec.root if spec is not None else ""
        ltd = self._ltd_of(spec, o.code) if spec is not None else None
        kind = o.kind or KIND_STOCK
        for w in sessions.windows_on(day, kind, root or o.code, self._is_trading_day, ltd, False):
            if w.sid == o.session:
                return now >= w.end
        return True

    def _manual_change(self, o: LiveOrder, what: str, now: dt.datetime) -> None:
        """手動刪單、改價、改量（不是本模組做的）：暫停那個網格、提醒（兩個按鈕），排兩次讀部位。"""
        spec = self._grids.get(o.grid_id)
        st = self._led.get(o.grid_id)
        if spec is None or st is None:
            return
        side = "買" if o.side == BUY else "賣"
        px = dnorm(o.price) if o.price_type == "LMT" else "市價"
        text = (f"LG{o.grid_id} 的委託被手動{what}了（{side} {o.qty} {unit(spec.kind)} @{px}），網格先暫停；"
                "同一個帳戶的同一檔請不要手動改網格的單")
        if o.role == "stop":
            self._stop_stuck(o.grid_id, f"停損單被手動{what}了，請自己處理", now)
            return
        self._pause(o.grid_id, "manual", text, now,
                    actions=[{"id": "resume", "label": "繼續網格"}, {"id": "stop", "label": "停止網格"}])
        self._schedule_reads(spec.kind, now)

    # ── 結果不明對回 ──────────────────────────────────────────────────────

    @staticmethod
    def _cid_key(o: LiveOrder) -> tuple:
        """cid 的序號（「時段#序號」）：越小越早送。"""
        tail = str(o.cid or "").rsplit("#", 1)[-1]
        return (int(tail) if tail.isdigit() else 10 ** 9, str(o.created or ""), str(o.cid or ""))

    @staticmethod
    def _swappable(a: LiveOrder, b: LiveOrder) -> bool:
        """兩筆委託彼此可互換（同一輪拆出來的一樣的單）：同代號、買賣別、單別、價格類型、價格、數量、同時段。"""
        return ((a.kind or KIND_STOCK) == (b.kind or KIND_STOCK)
                and (a.code or "").strip().upper() == (b.code or "").strip().upper() and a.side == b.side
                and a.order_type == b.order_type and a.price_type == b.price_type and a.price == b.price
                and a.qty == b.qty and a.session == b.session)

    def _match_unknown(self, kind: str, code: str, side: str, price: Any, qty: int, tag: str, ts: dt.datetime,
                       bid: Any, seqno: Any = "", ordno: Any = "", *, deal_qty: int = 0,
                       deal: bool = False, out_cands: list | None = None) -> LiveOrder | None:
        """結果不明（或還沒拿到編號）的單：照代號、買賣別、價格、數量、標記、委託時間 300 秒內對回；對到就記下編號。
        - 序號或委託書號對得上（送單逾時但回了序號、委託書號）→ 就是那一筆。
        - 價格類型要相容：回報沒有價格類型，市價類（MKT、MKP）送出時價格是 0 → 回報價格 0（或沒有）＝市價類。
          兩邊都是市價類才不比價格；市價回報不對限價的單、限價回報不對市價的單。
        - 成交回報（deal）：限價單的成交價不比委託價差（買 ≤ 委託價、賣 ≥ 委託價）、量不超過剩下的。
        - 只有一筆符合 → 那一筆；好幾筆而且彼此可互換（_swappable）→ 對給最舊的（cid 序號最小）；
          好幾筆分不出來 → 不對（回 None），候選放進 out_cands（呼叫端不能當成別人的委託或成交）。"""
        if not bid:
            return None
        code = (code or "").strip().upper()
        p = dec(price)
        ev_mkt = p is None or p <= 0
        sq, on = str(seqno or ""), str(ordno or "")
        exact: list[LiveOrder] = []
        cands: list[LiveOrder] = []
        for o in self._orders.values():
            if o.state not in (ST_UNKNOWN, ST_SENDING) or o.broker_id:
                continue
            if (o.kind or KIND_STOCK) != kind or (o.code or "").strip().upper() != code:
                continue
            if side and o.side != side:
                continue
            t0 = parse_iso(o.created)
            if ts is not None and t0 is not None and abs((ts - t0).total_seconds()) > UNKNOWN_MATCH_S:
                continue
            if (sq and o.seqno and sq == str(o.seqno)) or (on and o.ordno and on == str(o.ordno)):
                exact.append(o)
                continue
            if (sq and o.seqno) or (on and o.ordno):
                continue                       # 兩邊都有序號（委託書號）而且對不上：不是這一筆
            o_mkt = o.price_type in (PT_MKT, PT_MKP)
            if deal:
                if not o_mkt and p is not None and p > 0:
                    if (o.side == BUY and p > o.price) or (o.side == SELL and p < o.price):
                        continue
                if deal_qty > o.remaining:
                    continue
            else:
                if o_mkt != ev_mkt:
                    continue
                if not o_mkt and p != o.price:
                    continue
                if qty and int(qty) != o.qty:
                    continue
                if kind == KIND_STOCK and tag and tag != order_tag(o):
                    continue
            cands.append(o)
        if exact:
            o = min(exact, key=self._cid_key)
        elif len(cands) == 1:
            o = cands[0]
        elif cands and all(self._swappable(cands[0], c) for c in cands[1:]):
            o = min(cands, key=self._cid_key)
        else:
            if out_cands is not None:
                out_cands.extend(cands)
            return None
        o.broker_id = str(bid)
        if seqno:
            o.seqno = str(seqno)
        if ordno:
            o.ordno = str(ordno)
        if o.state == ST_UNKNOWN:
            o.state = ST_WORKING
        self._index(o, self._osid.get(o.cid, o.session))
        self._log(f"結果不明的委託對回來了：{o.cid} → {o.broker_id}")
        return o

    # ── 別人的委託或成交 ──────────────────────────────────────────────────

    def _grids_on(self, kind: str, code: str) -> list[str]:
        code = (code or "").strip().upper()
        out = []
        for gid, spec in self._grids.items():
            st = self._led.get(gid)
            if st is None or spec.kind != kind:
                continue
            if not (st.active or self._grid_orders(gid, live_only=True)):
                continue
            held = (st.held_code or (spec.code if spec.kind == KIND_STOCK else "")).strip().upper()
            if held and held == code:
                out.append(gid)
        return out

    def _foreign_seen(self, kind: str, code: str, side: str, qty: int, price: Any, ts: dt.datetime,
                      ids: tuple, tag: str, now: dt.datetime, *, cumulative: bool = False) -> None:
        """同一個帳戶、同一檔（期貨同月份）出現不是本模組送的委託或成交 → 停送新單、暫停、提醒（兩個按鈕）；
        有成交的另外排 10 秒、16 秒後各讀一次部位。cumulative＝qty 是這筆委託到現在的累計成交（同步看到的），
        不是這一次的成交（成交回報）。每個網格看過的別人委託與成交量記在帳本（extra.fseen）：重開後同步又看到同一筆
        不再算一次、不再暫停。"""
        gids = self._grids_on(kind, code)
        if not gids:
            return
        if not guard.foreign(ids, self._known_ids(kind), kind=kind, tag=tag or None):
            return
        oid = str(ids[0] or "")
        any_new = False
        for gid in gids:
            spec = self._grids[gid]
            st = self._led[gid]
            u = unit(spec.kind)
            add = max(0, int(qty or 0))
            if oid:
                seen = st.extra.get("fseen") if isinstance(st.extra.get("fseen"), dict) else {}
                known = oid in seen
                before = int(seen.get(oid) or 0)
                if cumulative:
                    add = max(0, add - before)
                if known and add <= 0:
                    continue                   # 看過的委託、沒有新的成交（重開後同步又看到）
                seen.pop(oid, None)
                seen[oid] = before + add
                st.extra["fseen"] = dict(list(seen.items())[-FOREIGN_SEEN_KEEP:])
                self._led_dirty = True
            any_new = True
            info = self._foreign.get(gid)
            if info is None:                   # 重開後：帳本裡還沒處理的「別人的成交」接著累計
                info = self._foreign[gid] = self._foreign_saved(gid)
            if oid and oid not in info["orders"]:
                info["orders"].append(oid)
            if add > 0:
                if side == close_side(spec.direction):
                    info["close"] += add
                else:
                    info["open"] += add
                info["fills"].append(f"{'買' if side == BUY else '賣'} {add} {u} @{dnorm(price)}")
            n = info["close"]
            what = "成交" if info["fills"] else "委託"
            detail = "、".join(info["fills"][-3:]) if info["fills"] else f"{'買' if side == BUY else '賣'}"
            text = (f"{code} 出現不是本模組送的{what}（{detail}），網格先暫停；同一個帳戶的同一檔請不要讓別的自動下單程式或"
                    "手動下單做")
            actions = ([{"id": "mine", "label": f"是我自己下的，從網格扣掉 {n}"}] if n > 0 else []) + \
                [{"id": "ignore", "label": "跟網格無關，繼續"}]
            # 扣幾口跟著暫停存進帳本（重開後按「是我自己下的」照這個扣）
            self._pause(gid, "foreign", text, now, actions=actions,
                        data={"close": int(info["close"]), "open": int(info["open"]),
                              "orders": list(info["orders"])[-20:], "fills": list(info["fills"])[-20:]})
        if not any_new:
            return
        if qty > 0:
            self._schedule_reads(kind, now)
        self._log(f"出現不是本模組的{'成交' if qty else '委託'}：{code} {side} {qty}（{ids}）", "warn")

    def _foreign_saved(self, gid: str) -> dict:
        """帳本裡這個網格還沒處理的「別人的成交」暫停（目前的、或收在比較重的暫停底下的）記的口數；沒有就從 0 開始。"""
        st = self._led.get(gid)
        p = st.paused if st is not None and isinstance(st.paused, dict) else None
        for _ in range(20):
            if p is None:
                break
            if p.get("kind") == "foreign":
                try:
                    return {"close": int(p.get("close") or 0), "open": int(p.get("open") or 0),
                            "orders": [str(x) for x in p.get("orders") or []], "fills": [str(x) for x in p.get("fills") or []]}
                except (TypeError, ValueError):
                    break
            p = p.get("under") if isinstance(p.get("under"), dict) else None
        return {"close": 0, "open": 0, "orders": [], "fills": []}

    def _schedule_reads(self, kind: str, now: dt.datetime) -> None:
        for s in FOREIGN_READ_S:
            t = now + dt.timedelta(seconds=s)
            if any(k == kind and abs((t - x).total_seconds()) < 2 for x, k, _w in self._pos_due):
                continue
            self._pos_due.append((t, kind, "別人的成交"))

    # ── 退單（格子單；補部位、停損、出清在 GridMixin 的追價裡處理） ─────────────────

    def _grid_failed(self, o: LiveOrder, msg: str, not_sent: bool, now: dt.datetime) -> None:
        """§5.5：暫時性 → 退避 3／6／12／24／48 秒重送，第 6 次封鎖；保證金類 → 那一格本時段不送、每邊少掛一格（提醒一次）；
        價格類 → 本時段封鎖那個價位；其他 → 本時段封鎖並寫原因。"""
        st = self._led.get(o.grid_id)
        spec = self._grids.get(o.grid_id)
        if st is None or spec is None:
            return
        key = key_str((o.side, o.price, o.cond))
        cls = "temporary" if not_sent else pricing.classify_reject(msg)
        if cls == "temporary":
            r = st.retry.get(key) or {}
            n = int(r.get("n") or 0) + 1
            wait = pricing.retry_after(n)
            if wait is not None:
                st.retry[key] = {"n": n, "until": iso(now + dt.timedelta(seconds=wait)), "sid": o.session}
                self._led_dirty = True
                self._log(f"LG{o.grid_id} {dnorm(o.price)} 暫時性退單（第 {n} 次）：{wait} 秒後再送（{msg}）", "warn")
                return
            st.retry.pop(key, None)
            cls = "other"
        px = dnorm(o.price)
        st.blocked[key] = {"why": msg, "sid": o.session}
        self._led_dirty = True
        if cls == "funds":
            if st.cut_sid != o.session:
                st.cut, st.cut_sid = 0, o.session
            if spec.per_side - st.cut > 1:
                st.cut += 1
                self._alert(f"LG{o.grid_id} 保證金或額度不足（{msg}）：{px} 這一格這個時段不再送，每邊預掛先少一格", "warn",
                            grid=o.grid_id, key=f"funds:{o.grid_id}:{o.session}")
        elif cls == "price":
            self._log(f"LG{o.grid_id} {px} 價格被退（{msg}）：這個時段不再掛這一格", "warn")
        else:
            self._alert(f"LG{o.grid_id} {px} 的委託被退（{msg}）：這個時段不再掛這一格", "warn", grid=o.grid_id,
                        key=f"rej:{o.grid_id}:{key}:{o.session}")

    # ── 同步 ──────────────────────────────────────────────────────────────

    def _refresh_gap(self, kind: str) -> float:
        """這種帳戶兩次 refresh:true 的最短間隔：60 秒；連續失敗 n 次 → 60×2^(n−1) 秒，最多 600 秒。"""
        n = int(self._refresh_fails.get(kind) or 0)
        return float(min(REFRESH_MAX_S, REFRESH_MIN_S * (2 ** max(0, min(n - 1, 10)))))

    def _refresh_at(self, kind: str) -> dt.datetime | None:
        """這種帳戶下一次可以送 refresh:true 的時間（None＝現在就可以）。"""
        last = self._last_refresh.get(kind)
        if last is None:
            return None
        return last + dt.timedelta(seconds=self._refresh_gap(kind))

    def _refresh_ok(self, kind: str, now: dt.datetime) -> bool:
        at = self._refresh_at(kind)
        return at is None or now >= at

    def _total_known(self) -> bool:
        """整台今天的帳務查詢次數讀到過沒有（讀不到時只做必要的查詢）。"""
        try:
            return self._budget.total_today()[0] is not None
        except Exception:  # noqa: BLE001
            return False

    def _refresh_soon(self, kind: str, now: dt.datetime, secs: float, why: str, *, essential: bool = True,
                      force: bool = False) -> None:
        """排一次 refresh:true（secs 秒後；不能早於這種帳戶的最短間隔，force＝同一筆刪單逾時的第一次，不看間隔）。
        essential＝必要的（整台讀不到也送）；快取不健康不是必要的。"""
        t = now + dt.timedelta(seconds=secs)
        if not force:
            at = self._refresh_at(kind)
            if at is not None and at > t:
                t = at
        cur = self._refresh_due.get(kind)
        if cur is None:
            self._refresh_due[kind] = {"at": t, "ess": bool(essential), "force": bool(force), "why": why}
            return
        if t < cur["at"]:
            cur["at"] = t
            cur["why"] = why
        cur["ess"] = bool(cur.get("ess")) or bool(essential)
        cur["force"] = bool(cur.get("force")) or bool(force)

    def _refresh_step(self, now: dt.datetime) -> None:
        """排好的 refresh:true 時間到了就送（還沒到最短間隔的往後排；不是必要的、整台又還沒讀到的先不送）。"""
        for kind, d in list(self._refresh_due.items()):
            if now < d["at"]:
                continue
            if not d.get("force") and not self._refresh_ok(kind, now):
                d["at"] = self._refresh_at(kind) or now
                continue
            self._refresh_due.pop(kind, None)
            if not d.get("ess") and not self._total_known():
                self._note_once(f"rt-skip:{kind}", "整台帳務查詢次數還沒讀到：委託快取不健康先不向券商更新（只做必要的查詢）")
                continue
            ok = self._sync(now, refresh=True, kinds=[kind], why=str(d.get("why") or "排好的向券商更新"),
                            force=bool(d.get("force")))
            if not ok and d.get("ess"):
                self._refresh_soon(kind, now, 0, str(d.get("why") or ""), essential=True)   # 必要的：照退避再試

    def _sync(self, now: dt.datetime, *, refresh: bool, kinds: list[str] | None, why: str,
              manual: bool = False, force: bool = False) -> bool:
        """同步委託。refresh=False 只讀伺服器的委託快取（不算帳務查詢）；True 才向券商更新（算一次）。
        自動的 refresh:true 同一種帳戶最快 60 秒一次（從上一次送出算，成功失敗都算；連續失敗加倍、最多 600 秒；force＝剛連上的
        第一次、同一筆刪單逾時的第一次，不看間隔）；這一刻還不能送的種類跳過（全部都不能送回 False）。
        快取不健康的帳戶（broker.last_sync_unhealthy）照最短間隔排一次 refresh:true（不是必要的）。"""
        b = self._broker
        if b is None or not self._connected:
            return False
        want = [k for k in (kinds or self._kinds_in_use()) if k in (KIND_STOCK, KIND_FUTURE)]
        if not want:
            return True
        auto_rt = refresh and not manual
        if auto_rt:
            if not force:
                want = [k for k in want if self._refresh_ok(k, now)]
                if not want:
                    return False
            for k in want:
                self._last_refresh[k] = now      # 送出前就記（失敗也算一次間隔）
        try:
            snaps = b.sync_orders(want, refresh=refresh, manual=manual)
        except AcctBudgetError as e:
            if auto_rt:
                self._refresh_failed(want, set())
            self._budget_note = str(e)
            self._note_once("sync-budget", f"帳務查詢到上限，委託改靠成交回報（{e}）", "warn")
            return False
        except BrokerError as e:
            if auto_rt:
                self._refresh_failed(want, set())
            self._note_once("sync-err", f"同步委託失敗：{e}", "warn")
            return False
        except Exception as e:  # noqa: BLE001
            if auto_rt:
                self._refresh_failed(want, set())
            self._log(f"同步委託出錯：{type(e).__name__}：{e}", "error")
            return False
        ok = getattr(b, "last_sync_kinds", None)
        ok_kinds = set(want) if ok is None else {k for k in ok if k in want}
        if auto_rt:
            self._refresh_failed(want, ok_kinds)
        if refresh:
            for k in ok_kinds:                   # 已經到時間的那一次排程，這一次就做到了
                self._rt_ok_at[k] = now
                d = self._refresh_due.get(k)
                if d is not None and d["at"] <= now:
                    self._refresh_due.pop(k, None)
        if not refresh:
            bad = set(getattr(b, "last_sync_unhealthy", None) or set()) & set(want)
            for k in bad:
                if k not in self._refresh_due:
                    self._refresh_soon(k, now, 0, "委託快取不健康", essential=False)
        self._apply_sync(snaps or [], ok_kinds, refresh, now)
        return True

    def _refresh_failed(self, want: list, ok_kinds: set) -> None:
        """refresh:true 的結果：成功的種類失敗次數歸 0，沒成功的加 1（下一次間隔加倍）。"""
        for k in want:
            if k in ok_kinds:
                self._refresh_fails[k] = 0
            else:
                self._refresh_fails[k] = int(self._refresh_fails.get(k) or 0) + 1

    def _apply_sync(self, snaps: list, ok_kinds: set, refresh: bool, now: dt.datetime) -> None:
        seen: set[str] = set()
        amb: set[str] = set()
        for s in snaps:
            kind = s.kind or KIND_STOCK
            if kind not in ok_kinds:
                continue
            o = self._find(kind, s.broker_id, s.code, s.side)
            if o is None:
                cands: list = []
                o = self._match_unknown(kind, s.code, s.side, s.price, s.qty, s.custom_field,
                                        s.order_datetime or now, s.broker_id, s.seqno, s.ordno, out_cands=cands)
                if o is None and cands:
                    amb.update(c.cid for c in cands)   # 模糊對到：算這次看到過，也不當成別人的委託
                    continue
            if o is None:
                self._foreign_snapshot(s, now)
                continue
            seen.add(o.cid)
            self._apply_snapshot(o, s, now)
        if refresh:
            self._resolve_unknown(seen, ok_kinds, now, amb=amb)

    def _unknown_ambiguous(self, cands: list, now: dt.datetime) -> None:
        """回報對得上好幾筆自己結果不明的單、分不出是哪一筆：不當成別人的，讀一次快取（不算次數）看能不能對回。"""
        self._sync_due = min(self._sync_due or now + dt.timedelta(seconds=1), now + dt.timedelta(seconds=1))
        self._log(f"回報對得上好幾筆結果不明的委託（{'、'.join(sorted(o.cid for o in cands))}），分不出是哪一筆：等同步", "warn")

    def _apply_snapshot(self, o: LiveOrder, s: Any, now: dt.datetime) -> None:
        if s.seqno and not o.seqno:
            o.seqno = s.seqno
        if s.ordno and not o.ordno:
            o.ordno = s.ordno
        status = str(s.status or "")
        filled = int(s.filled or 0)
        if filled > o.filled:
            px = o.price
            deals = list(getattr(s, "deals", None) or [])
            if deals:
                tot = sum(int(d[2] or 0) for d in deals)
                if tot > 0:
                    px = sum((dec(d[1]) or o.price) * int(d[2] or 0) for d in deals) / tot
            ts = deals[-1][3] if deals and isinstance(deals[-1][3], dt.datetime) else now
            if o.state in (ST_SENDING, ST_UNKNOWN):
                o.state = ST_WORKING
            self._apply_fill(o, filled, px, ts, now)
        if status == "Failed":
            if o.filled <= 0 and o.state in (ST_SENDING, ST_UNKNOWN, ST_WORKING):
                o.state = ST_FAILED
                o.msg = s.msg or "券商退單"
                self._mark(o, now)
                if o.role == "grid":
                    self._grid_failed(o, o.msg, False, now)
            return
        canc = int(s.cancelled or 0)
        if canc > o.cancelled:
            o.cancelled = min(canc, o.qty - o.filled)
        if status in OVER_STATUS and o.remaining > 0:
            if status == "Cancelled" and o.cancel_attempts <= 0 and o.price_type == "LMT" and o.order_type == "ROD" \
                    and not self._session_over(o, now) and o.state in (ST_WORKING, ST_UNKNOWN, ST_SENDING):
                o.cancelled = o.qty - o.filled
                o.state = ST_DONE
                self._manual_change(o, "刪掉", now)
            else:
                o.cancelled = o.qty - o.filled
        if o.remaining <= 0 and o.state in LIVE:
            o.state = ST_DONE
        elif status in ALIVE_STATUS and o.state in (ST_SENDING, ST_UNKNOWN):
            o.state = ST_WORKING
            o.acked = True
        elif status in ALIVE_STATUS and o.cancel_requested and o.state in (ST_WORKING, ST_CANCELLING):
            # 上次刪單沒成功（被拒、或逾時 5 秒後同步看到單還掛著）：允許再刪（最多 4 次；cancel_attempts 留著，晚到的刪單回報不算手動）
            x = self._jx(o)
            t = parse_iso(x.get("cancel_to"))
            stale = o.state == ST_WORKING or (t is not None and (now - t).total_seconds() >= 5)
            if stale and o.cancel_attempts < 4:
                o.state = ST_WORKING
                o.cancel_requested = False
                x.pop("cancel_to", None)
        self._mark(o, now)

    def _foreign_snapshot(self, s: Any, now: dt.datetime) -> None:
        """同步看到不在 journal 的委託：這個時段（網格那一盤開始以後）、有網格在做的那一檔才算別人的委託或成交。"""
        kind = s.kind or KIND_STOCK
        gids = self._grids_on(kind, s.code)
        if not gids:
            return
        t = s.order_datetime
        if t is None:
            return
        fresh = False
        for gid in gids:
            w = self._window_of(gid)
            if w is not None and t >= w.open:
                fresh = True
        if not fresh:
            return
        key = f"{kind}|{s.broker_id}|{s.seqno}|{s.filled}"
        if key in self._foreign_seen_keys:
            return
        self._foreign_seen_keys.add(key)
        self._foreign_seen(kind, s.code, s.side, int(s.filled or 0), s.price, t,
                           (s.broker_id, s.seqno, s.ordno), s.custom_field, now, cumulative=True)

    def _resolve_unknown(self, seen: set, ok_kinds: set, now: dt.datetime, *, amb: set | None = None) -> None:
        """refresh:true 同步之後：結果不明、這次又沒看到的單記一次；兩次（隔 60 秒以上）都沒看到、送出超過 90 秒 → 沒有送出。
        下一次同步排在「上次查不到的 60 秒後」和「送出 90 秒後」較晚的那一刻：兩次就能定案，不多花一次帳務查詢。
        amb＝這次只模糊對到（好幾筆分不出來）的單：算看到過（不會定案成沒有送出）；送出 10 分鐘後還分不出來 → 不再為它
        refresh，提醒使用者核對（絕不重送）。"""
        due: dt.datetime | None = None
        amb = amb or set()
        for o in list(self._orders.values()):
            if o.state != ST_UNKNOWN or o.cid in seen or (o.kind or KIND_STOCK) not in ok_kinds:
                continue
            x = self._jx(o)
            if o.cid in amb:
                t0 = parse_iso(o.created) or now
                if not x.get("unk_hold") and (now - t0).total_seconds() >= UNKNOWN_HOLD_S:
                    x["unk_hold"] = True
                    self._mark(o, now)
                    self._alert(f"LG{o.grid_id} 有一筆送單結果不明的委託（{o.code} {'買' if o.side == BUY else '賣'} {o.qty}）"
                                "對不回來（同時有好幾筆內容一樣的單）：不會重送，請到券商那邊核對委託與部位", "warn",
                                grid=o.grid_id, key=f"unkhold:{o.cid}")
                if not x.get("unk_hold"):
                    nxt = max(now + dt.timedelta(seconds=UNKNOWN_RESYNC_S), now + dt.timedelta(seconds=1))
                    due = nxt if due is None else min(due, nxt)
                continue
            last = parse_iso(x.get("unk_last"))
            if last is None or (now - last).total_seconds() >= UNKNOWN_RESYNC_S - 1:
                x["unk_n"] = int(x.get("unk_n") or 0) + 1
                x["unk_last"] = iso(now)
            t0 = parse_iso(o.created) or now
            if int(x.get("unk_n") or 0) >= 2 and (now - t0).total_seconds() >= UNKNOWN_GIVEUP_S:
                o.state = ST_FAILED
                o.msg = NOT_SENT_PREFIX + "兩次同步都查不到這筆委託，當作沒有送出"
                x["not_sent"] = True
                x["unsent"] = True
                self._mark(o, now)
                self._log(f"{o.cid} 查不到，當作沒有送出", "warn")
                if o.role == "grid":
                    self._grid_failed(o, o.msg, True, now)
                continue
            nxt = t0 + dt.timedelta(seconds=UNKNOWN_GIVEUP_S)
            if int(x.get("unk_n") or 0) < 2:
                seen_last = parse_iso(x.get("unk_last")) or now
                nxt = max(nxt, seen_last + dt.timedelta(seconds=UNKNOWN_RESYNC_S))
            nxt = max(nxt, now + dt.timedelta(seconds=1))
            due = nxt if due is None else min(due, nxt)
        if due is not None:
            self._unk_due = due

    def _unknown_step(self, now: dt.datetime) -> None:
        """結果不明的單：時間到了就 refresh:true 同步一次（不重送）；同一種帳戶照最短間隔（還不能送就排到可以送的那一刻）。"""
        unk = [o for o in self._orders.values() if o.state == ST_UNKNOWN and not self._jx(o).get("unk_hold")]
        if not unk:
            self._unk_due = None
            return
        if self._unk_due is None:
            self._unk_due = now
        if now < self._unk_due:
            return
        kinds = sorted({o.kind or KIND_STOCK for o in unk})
        ready = [k for k in kinds if self._refresh_ok(k, now)]
        if not ready:
            self._unk_due = min((self._refresh_at(k) or now) for k in kinds)
            return
        self._unk_due = now + dt.timedelta(seconds=UNKNOWN_RESYNC_S)
        self._sync(now, refresh=True, kinds=ready, why="結果不明")


# ════════ 網格這一層（GridMixin） ════════════════════════════════════════════════════════════════════

STOP_CANCEL_WAIT_S = 60        # 停損：刪單最多等幾秒就出場
QUOTE_GAP_S = 30               # 同一檔：快照至少隔幾秒（30 秒沒有成交才補一次）
QUOTE_MAX_10S = 5              # 整個模組 10 秒最多幾次快照（伺服器的上限是 10 秒 50 次，大家共用）
CONTRACT_RETRY_S = 600         # 合約資料讀不到、或不是今天的：隔多久再試
STOP_SESSIONS_MAX = 3          # 停損 3 個時段都沒出完 → 卡住
QUIET_S = 15                   # 讀帳上部位要在最後一筆成交 15 秒以後才拿來核對（G1 基準、G3）
ACCT_POS_RETRY_S = 60          # 帳上原有的算進來（到 X 那一刻）讀不到帳上部位：隔多久再讀（比照轉倉前讀部位）
JOURNAL_BAD_TEXT = "委託紀錄讀不到：請先核對券商那邊的委託與部位，再按「重設帳本」"


@dataclass
class _CodeOnly:
    """放掉行情時沒有合約資料可給：broker.unsubscribe 只用得到代號。"""
    code: str
    kind: str = ""


@dataclass
class Mkt:
    """一檔的行情：非試撮的最新成交、這一輪的最低最高、五檔（串流）、快照。"""
    last: Decimal | None = None
    last_ts: dt.datetime | None = None
    low: Decimal | None = None
    high: Decimal | None = None
    book: pricing.Book | None = None
    snap: Any = None
    snap_at: dt.datetime | None = None
    snap_book: pricing.Book | None = None
    tick_at: dt.datetime | None = None        # 收到最新一筆逐筆的時間（引擎的時鐘）


@dataclass
class Intent:
    """這一輪要做的事。kind＝cancel（cid）或 place；prio 小的先做。before：送出前改帳本（會跟著存檔）；after(o, res)：送出後。"""
    kind: str
    prio: float
    gid: str = ""
    cid: str = ""
    role: str = "grid"
    side: str = ""
    qty: int = 0
    price: Decimal | None = None
    price_type: str = PT_LMT
    order_type: str = OT_ROD
    oc: str = OPEN
    level: int = -1
    chase: int = 0
    attempt: int = 0
    keep_left: int | None = None
    before: Callable[[Any], None] | None = None     # before(o)：委託建好、存檔之前（記 cid、改追價狀態，跟著帳本一起存）
    after: Callable[[Any, Any], None] | None = None
    code: str = ""                                  # 送哪個代號（空的＝持有月份；轉倉的遠月、轉倉中分在兩個月份的出場才填）
    phase: Any = None                               # 這個代號的時段（空的＝網格的；轉倉近月收盤後遠月那一腳用遠月的）
    short: Callable[[int], None] | None = None      # short(n)：停損、出清、轉倉平近月的平倉單被可平量夾小（n＝實際送的量）


class GridMixin:
    """網格的每一輪（見檔頭）。用到 Engine 的：_grids、_led、_broker、_settings、_log、_alert、_pause、_ph…"""

    def _grid_init(self) -> None:
        self._mkt: dict[str, Mkt] = {}
        self._info: dict[str, dict] = {}         # 代號 → {info, at, sid, retry_at, why}
        self._subs: set[str] = set()
        self._subs_refused: set[str] = set()
        self._subs_total: int | None = None
        self._quote_times: list[dt.datetime] = []
        self._pos: dict[str, dict] = {}          # 種類 → {rows, at, fills: {代號: 讀的時候本時段的成交淨量}}
        self._pos_sid: dict[str, str] = {}
        self._pos_due: list[tuple] = []          # [(時間, 種類, 為什麼)]
        self._acct_base: dict[str, int] = {}     # 代號 → 帳上淨部位扣掉讀的時候本時段本模組成交（G1 的基準）
        self._acct_cand: dict[str, int] = {}
        self._ph: dict[str, sessions.Phase] = {}
        self._plan_info: dict[str, dict] = {}
        self._gnotes: dict[str, list[str]] = {}
        self._prepped: dict[str, str] = {}       # 網格 → 這次程式執行已經準備好的時段（重開後同一個時段要再準備一次：合約、訂閱）
        init = getattr(self, "_exp_init", None)  # 到期、除權息的狀態（ExpiryMixin）
        if callable(init):
            init()

    # ── 行情 ──────────────────────────────────────────────────────────────

    def _m(self, code: str) -> Mkt:
        c = (code or "").strip().upper()
        m = self._mkt.get(c)
        if m is None:
            m = self._mkt[c] = Mkt()
        return m

    def _on_tick(self, ev: Any, now: dt.datetime) -> None:
        if getattr(ev, "simtrade", False):
            return
        p = dec(ev.price)
        if p is None or p <= 0:
            return
        m = self._m(ev.code)
        m.last = p
        m.last_ts = ev.ts or now
        m.tick_at = now
        m.low = p if m.low is None else min(m.low, p)
        m.high = p if m.high is None else max(m.high, p)

    def _on_bidask(self, ev: Any, now: dt.datetime) -> None:
        m = self._m(ev.code)
        m.book = pricing.make_book(ev.bid_price or (), ev.ask_price or (), ts=ev.ts or ev.recv or now,
                                   simtrade=bool(ev.simtrade))

    def _quote(self, gid: str, now: dt.datetime, *, force: bool = False) -> None:
        """快照（節流：同一檔 30 秒一次；整個模組 10 秒最多 5 次）。force＝時段準備、開始網格時。"""
        b = self._broker
        info = self._info_of(gid)
        if b is None or info is None or not self._connected:
            return
        m = self._m(info.code)
        if not force and m.snap_at is not None and (now - m.snap_at).total_seconds() < QUOTE_GAP_S:
            return
        self._quote_times = [t for t in self._quote_times if (now - t).total_seconds() < 10]
        if len(self._quote_times) >= QUOTE_MAX_10S:
            return
        self._quote_times.append(now)
        m.snap_at = now
        try:
            qs = b.quotes([info]) or {}
        except Exception as e:  # noqa: BLE001
            self._log(f"快照讀不到（{info.code}）：{e}", "warn")
            return
        q = qs.get(info.code)
        if q is None:
            return
        m.snap = q
        bids = [q.bid1] if getattr(q, "bid1", None) else []
        asks = [q.ask1] if getattr(q, "ask1", None) else []
        m.snap_book = pricing.make_book(bids, asks, ts=now, source="snapshot")

    def _price(self, gid: str, now: dt.datetime) -> Decimal | None:
        """現價（§4）：這個時段非試撮的最新成交；還沒有成交用快照的成交價、再沒有用參考價。"""
        info = self._info_of(gid)
        if info is None:
            return None
        m = self._mkt.get(info.code)
        w = self._window_of(gid)
        start = w.open if w is not None else None
        if m is not None and m.last is not None and m.last_ts is not None and (start is None or m.last_ts >= start):
            return m.last
        if m is not None and m.snap is not None:
            sp, st = getattr(m.snap, "price", None), getattr(m.snap, "ts", None)
            if sp and st is not None and (start is None or st >= start):
                return dec(sp)
        return info.reference

    def _book(self, gid: str, now: dt.datetime) -> tuple[pricing.Book | None, str]:
        info = self._info_of(gid)
        if info is None:
            return None, "還沒有合約資料"
        m = self._m(info.code)
        book, why = pricing.choose_book(m.book, m.snap_book, now)
        if book is None:
            self._quote(gid, now)
            m2 = self._m(info.code)
            book, why = pricing.choose_book(m2.book, m2.snap_book, now)
        return book, why

    # ── 合約、時段 ────────────────────────────────────────────────────────

    def _query_code(self, gid: str) -> str:
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind == KIND_STOCK:
            return spec.code
        if st.held_code:
            return st.held_code
        m = (spec.month or "R1").upper()
        if m in ("R1", "R2"):
            return f"{spec.root}{m}"
        return normalize_future_code(f"{spec.root}{m}")

    def _info_of(self, gid: str) -> Any:
        spec = self._grids.get(gid)
        st = self._led.get(gid)
        if spec is None or st is None:
            return None
        code = (st.held_code or (spec.code if spec.kind == KIND_STOCK else "")).strip().upper()
        if not code:
            return None
        r = self._info.get(code)
        return r["info"] if r else None

    def _ltd_of(self, spec: Any, code: str) -> dt.date | None:
        if spec is None or spec.kind != KIND_FUTURE:
            return None
        r = self._info.get((code or "").strip().upper())
        return getattr(r["info"], "last_trading_date", None) if r else None

    def _contract_days(self, root: str, now: dt.datetime, w: Any = None) -> set:
        """合約資料的 update_date 可以是哪幾天：夜盤（含過了午夜）＝這個夜盤開盤那天或這個夜盤的交易日；其他＝今天。
        w＝這個時段（沒給就照商品根算現在的時段）。"""
        if w is None:
            try:
                w = sessions.phase(now, KIND_FUTURE, root, self._is_trading_day).window
            except Exception:  # noqa: BLE001
                w = None
        if w is not None and getattr(w, "night", False):
            return {d for d in (w.day, w.trade_date) if d is not None}
        return {now.date()}

    def _eff_ltd(self, spec: Any, code: str) -> dt.date | None:
        """時段用的最後交易日：照行事曆那天休市（颱風）→ 先當成順延到下一個交易日（等交易所公告的新日期；下一個時段準備
        重查合約後就換成新的）；讀不到行事曆照原本的。"""
        ltd = self._ltd_of(spec, code)
        if ltd is not None and self._is_trading_day(ltd) is False:
            return sessions.next_trading_day(ltd, self._is_trading_day)
        return ltd

    def _fetch_contract(self, gid: str, now: dt.datetime, *, need_today: bool = True, w: Any = None) -> Any:
        """查合約（漲跌停、參考價）；update_date 不是這個時段的（日盤＝今天；夜盤＝開盤那天或夜盤的交易日）、或查不到 → None，
        600 秒後再試（這段時間不送單）。"""
        b = self._broker
        spec = self._grids[gid]
        st = self._led[gid]
        if b is None or not self._connected:
            return None
        qc = self._query_code(gid)
        key = f"q:{qc}"
        r = self._info.get(key)
        if r is not None and r.get("retry_at") and now < r["retry_at"]:
            return None
        try:
            info = b.contract(spec.kind, qc)
        except LookupError as e:
            self._info[key] = {"retry_at": now + dt.timedelta(seconds=CONTRACT_RETRY_S), "why": str(e)}
            self._gnote(gid, f"查不到合約（{e}）")
            return None
        except (BrokerError, Exception) as e:  # noqa: BLE001
            self._info[key] = {"retry_at": now + dt.timedelta(seconds=CONTRACT_RETRY_S), "why": str(e)}
            self._gnote(gid, f"合約資料讀不到（{e}），{CONTRACT_RETRY_S // 60} 分鐘後再試，這段時間不送單")
            return None
        if w is None:
            w = self._window_of(gid) if spec.kind == KIND_FUTURE else None
        if need_today and info.update_date is not None and \
                info.update_date not in self._contract_days(spec.root or qc, now, w):
            self._info[key] = {"retry_at": now + dt.timedelta(seconds=CONTRACT_RETRY_S), "why": "合約資料不是今天的"}
            self._gnote(gid, f"合約資料還不是今天的（{info.update_date}），{CONTRACT_RETRY_S // 60} 分鐘後再試，這段時間不送單")
            return None
        self._info.pop(key, None)
        code = (info.code or qc).strip().upper()
        self._info[code] = {"info": info, "at": now}
        if spec.kind == KIND_FUTURE and st.held_code != code:
            if not st.held_code or (self._q_of(gid) == 0 and not self._grid_orders(gid, live_only=True)):
                st.held_code = code
                self._led_dirty = True
        elif spec.kind == KIND_STOCK and st.held_code != code:
            st.held_code = code
            self._led_dirty = True
        return info

    def _phase(self, gid: str, now: dt.datetime) -> sessions.Phase:
        spec = self._grids[gid]
        st = self._led[gid]
        ltd = self._eff_ltd(spec, st.held_code)
        ph = sessions.phase(now, spec.kind, spec.root or spec.code, self._is_trading_day, ltd,
                            specmod.eff_day_only(spec))
        self._ph[gid] = ph
        return ph

    def _night_left(self, gid: str, ph: sessions.Phase, now: dt.datetime) -> sessions.Phase | None:
        """夜盤中才把「只做日盤」打開：這個夜盤（網格已經準備過、參加了）剩下的時間。網格還有部位或掛單時回夜盤的時段
        （停損照它檢查、出場；這個時段的格子單、補部位的單要刪），其他回 None。"""
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_FUTURE or ph.window is not None or not spec.day_only \
                or not sessions.has_night(spec.root or spec.code):
            return None
        full = sessions.phase(now, spec.kind, spec.root or spec.code, self._is_trading_day,
                              self._eff_ltd(spec, st.held_code), False)
        w = full.window
        if w is None or not w.night or st.sod_sid != w.sid:
            return None
        if self._q_of(gid) <= 0 and not self._grid_orders(gid, live_only=True):
            return None
        return full

    def _window_of(self, gid: str) -> sessions.Window | None:
        ph = self._ph.get(gid)
        if ph is None:
            return None
        return ph.window or ph.next_window

    @staticmethod
    def _trading(ph: sessions.Phase) -> bool:
        return ph.state in (sessions.ST_CONTINUOUS, sessions.ST_AUCTION)

    def _gnote(self, gid: str, text: str) -> None:
        lst = self._gnotes.setdefault(gid, [])
        if text not in lst:
            lst.append(text)

    # ── 時段準備（§11） ──────────────────────────────────────────────────

    def _prep(self, gid: str, ph: sessions.Phase, now: dt.datetime) -> bool:
        """這個時段準備好了沒（True＝可以送單）。開始前 1 分鐘起做一次：重抓合約、讀一次帳上部位（每種帳戶一次）、G2／G3、
        記 sod、股票的暫停交易／全額交割／分盤交易、訂行情、補一次快照、清掉上個時段的封鎖。"""
        spec = self._grids[gid]
        st = self._led[gid]
        w = ph.window or ph.next_window
        if w is None:
            return False
        if self._prepped.get(gid) == w.sid:
            return True
        if now < w.prep or self._broker is None or not self._connected:
            return False
        if not ph.calendar_ok:
            self._gnote(gid, "行事曆讀不到，先不送單")
            return False
        if spec.kind == KIND_FUTURE and w.night and hasattr(self._broker, "refresh_contracts"):
            if self._info.get(f"night:{w.sid}") is None:
                try:
                    self._broker.refresh_contracts(KIND_FUTURE)
                except Exception:  # noqa: BLE001
                    pass
                self._info[f"night:{w.sid}"] = {"at": now}
        info = self._fetch_contract(gid, now, w=w)
        if info is None:
            return False
        kind = spec.kind
        for o in self._grid_orders(gid, live_only=True):     # 上個時段的 ROD 收盤就失效了
            if o.session != w.sid and o.state in (ST_WORKING, ST_CANCELLING):
                o.cancelled = o.qty - o.filled
                o.state = "done"
                o.msg = o.msg or "時段結束失效"
                self._mark(o, now)
        q = self._q_of(gid)
        if st.sod_sid != w.sid:                              # 同一個時段不重設（不然本時段的成交會算兩次）
            self._pnl_carry(gid, w)
            st.sod, st.sod_sid = q, w.sid                    # 先換時段：之後讀的帳上部位才對得上本時段的成交（0）
        st.q = q
        st.blocked = {k: v for k, v in st.blocked.items() if v.get("sid") == w.sid}
        st.retry = {k: v for k, v in st.retry.items() if v.get("sid") == w.sid}
        if st.cut_sid != w.sid:
            st.cut, st.cut_sid = 0, w.sid
        if self._pos_sid.get(kind) != w.sid:
            self._read_positions(kind, now, "時段準備")
            self._pos_sid[kind] = w.sid          # 讀不到（額度到了）也不再重讀：這個時段只靠成交回報
        if spec.kind == KIND_STOCK:
            flags = []
            if info.trading_suspended:
                flags.append("暫停交易")
            if info.full_delivery:
                flags.append("全額交割")
            if int(info.disposition_level or 0) > 0:
                flags.append("分盤交易")
            if flags:
                self._pause(gid, "stock_flag", f"{spec.code} 今天是{'、'.join(flags)}股票：網格先暫停（按「繼續」照樣交易，"
                                               "但不送市價）", now)
        self._prep_exrights(gid, info, w, now)
        self._prep_expiry(gid, info, w, now)
        if st.initial is not None and not st.established and not self._run_live(st.initial):
            st.initial = None                     # 上個時段沒補完：這個時段照現價重算、重送
        if st.exit is not None and st.exit.get("run") and not self._run_live(st.exit["run"]):
            st.exit["run"] = None
        if st.stop is not None and st.stop.get("state") == "exit":
            ss = st.stop.setdefault("sessions", [])
            if w.sid not in ss:
                ss.append(w.sid)
            if len(ss) > STOP_SESSIONS_MAX:
                self._stop_stuck(gid, f"停損 {STOP_SESSIONS_MAX} 個時段都沒出完，請自己處理", now)
            if st.stop.get("run") and not self._run_live(st.stop["run"]):
                st.stop["run"] = None
            st.stop["rounds"] = 0
        self._subscribe(gid, info, now)
        self._quote(gid, now, force=True)
        st.prep_sid = w.sid
        self._prepped[gid] = w.sid
        self._led_dirty = True
        self._log(f"LG{gid} 時段準備好了（{w.sid}，網格部位 {q} {unit(spec.kind)}）")
        return True

    def _prep_exrights(self, gid: str, info: Any, w: sessions.Window, now: dt.datetime) -> None:
        """除權息、股期參考價跳空、調整型契約（§11 的 4、5）：ExpiryMixin 蓋掉這個掛勾。"""
        return None

    def _step_exrights(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        """除權息（每一輪）：ExpiryMixin 蓋掉這個掛勾（背景查詢、自動更正、確認／改回）。"""
        return None

    def _step_expiry(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        """期貨到期（每一輪）：ExpiryMixin 蓋掉這個掛勾（結算換月、自動轉倉、提醒）。"""
        return None

    def _g2_cancels(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        """G2（帳上這個月份有反方向部位）：刪掉這個月份的網格單（格子單、補部位的單）。"""
        st = self._led[gid]
        if not (st.paused and st.paused.get("kind") == "g2") or not pricing.can_cancel(ph):
            return
        for o in self._grid_orders(gid, live_only=True, roles=("grid", "initial")):
            if o.state == ST_WORKING:
                intents.append(Intent("cancel", 0.5, gid=gid, cid=o.cid))

    def _kind_of_code(self, code: str) -> str:
        r = self._info.get(code)
        if r and r.get("info") is not None:
            return r["info"].kind
        return KIND_STOCK if code[:1].isdigit() else KIND_FUTURE

    def _subscribe(self, gid: str, info: Any, now: dt.datetime, *, force: bool = False) -> None:
        """訂逐筆＋五檔。整台訂閱到上限就不再加（已經有部位的照訂）並提醒。不向伺服器退訂（不需要的用 _release_subs 放掉）。
        force＝重新連上後補訂原本就訂著的（本來就算在整台的數字裡），不看上限。"""
        b = self._broker
        code = info.code
        if b is None or code in self._subs:
            return
        cap = int(self._settings.subs_total_cap)
        total = None
        if not force:
            try:
                total = b.subs_total()
            except Exception:  # noqa: BLE001
                total = None
        if total is not None:
            self._subs_total = int(total)
        if total is not None and total + 2 > cap and self._q_of(gid) <= 0:
            if code not in self._subs_refused:
                self._subs_refused.add(code)
                self._alert(f"整台行情訂閱 {total}，到上限 {cap} 了：{code} 先不訂（已經有部位的照訂），價格改用快照", "warn",
                            grid=gid, key=f"subs:{code}")
            return
        try:
            b.subscribe(info, ("Tick", "BidAsk"))
        except Exception as e:  # noqa: BLE001
            self._log(f"訂閱 {code} 失敗：{e}", "warn")
            return
        self._subs.add(code)
        self._subs_refused.discard(code)

    def _grid_wants_quotes(self, gid: str) -> bool:
        """這個網格現在要不要行情：執行中、停損出場中、出清中、轉倉中（停止後只剩刪單的不用）。"""
        st = self._led.get(gid)
        if st is None or gid not in self._grids:
            return False
        s = st.stop or {}
        r = st.roll if isinstance(st.roll, dict) else {}
        return bool(st.active or s.get("state") in ("cancel", "exit") or st.exit is not None
                    or r.get("phase") in (expiry.ROLL_WATCH, expiry.ROLL_ROLLING))

    def _grid_codes(self, gid: str) -> list[str]:
        """這個網格要訂的代號：持有月份、實際有部位的月份（轉倉中分在兩個月份）、轉倉 watch／rolling（或快開始）的遠月。"""
        spec = self._grids[gid]
        st = self._led[gid]
        out: list[str] = []
        held = (st.held_code or (spec.code if spec.kind == KIND_STOCK else "")).strip().upper()
        if held:
            out.append(held)
        if spec.kind == KIND_FUTURE and held:
            for c in self._split_of(gid):
                c = (c or "").strip().upper()
                if c and c not in out:
                    out.append(c)
            r = st.roll if isinstance(st.roll, dict) else {}
            far = str(r.get("far") or "").strip().upper()
            if far and far not in out and r.get("phase") in (expiry.ROLL_IDLE, expiry.ROLL_WATCH, expiry.ROLL_ROLLING):
                out.append(far)
        return out

    def _needed_codes(self) -> set[str]:
        """現在需要行情的代號（在跑的網格要的）。快照的 subs.mine 只算這些。"""
        out: set[str] = set()
        for gid in self._grids:
            if self._grid_wants_quotes(gid):
                out.update(self._grid_codes(gid))
        return out

    def _sub_info(self, gid: str, code: str, now: dt.datetime) -> Any:
        spec = self._grids[gid]
        r = self._info.get(code)
        info = r.get("info") if r else None
        if info is None and spec.kind == KIND_FUTURE:
            info = self._code_info(code, now)
        return info

    def _ensure_subs(self, gid: str, ph: Any, now: dt.datetime) -> None:
        """時段準備做過的網格：要的代號沒訂著就補訂（重新連上、停止後再開始、放掉之後又要用）。整台到上限被擋的等下一次時段準備。"""
        w = ph.window or ph.next_window
        if w is None or self._prepped.get(gid) != w.sid or self._broker is None or not self._connected:
            return
        if not self._grid_wants_quotes(gid):
            return
        for code in self._grid_codes(gid):
            if code in self._subs or code in self._subs_refused:
                continue
            info = self._sub_info(gid, code, now)
            if info is not None:
                self._subscribe(gid, info, now)

    def _resub_all(self, now: dt.datetime, before: set[str]) -> None:
        """連上或接回後：券商層的訂閱清掉了（新的物件、或 close＋connect），替每個在跑的網格馬上重新訂。
        before＝斷線前訂著的（本來就算在整台的數字裡，不看上限）。"""
        for gid in sorted(self._grids):
            if not self._grid_wants_quotes(gid):
                continue
            for code in self._grid_codes(gid):
                if code in self._subs:
                    continue
                info = self._sub_info(gid, code, now)
                if info is not None:
                    self._subscribe(gid, info, now, force=code in before)

    def _release_subs(self) -> None:
        """不需要的代號放掉（刪網格、停止、轉倉完成、換月之後）：broker.unsubscribe 只停本機處理與每 60 秒的重送，
        不向伺服器取消（網頁版的面板可能也在看）。"""
        need = self._needed_codes()
        b = self._broker
        for code in sorted(self._subs - need):
            r = self._info.get(code)
            info = r.get("info") if r else None
            if b is not None:
                try:
                    b.unsubscribe(info if info is not None else _CodeOnly(code))
                except Exception as e:  # noqa: BLE001
                    self._log(f"放掉 {code} 的行情時出錯：{e}", "warn")
            self._subs.discard(code)
            self._mkt.pop(code, None)            # 不再收逐筆、五檔：舊的成交價不能再當現價（之後用快照，不受上一次的節流）
            self._log(f"{code} 沒有網格要用了：行情不再處理、不再重送")

    def _run_live(self, run: dict | None) -> bool:
        """這個動作還有沒有路上的委託。"""
        if not run:
            return False
        return any(self._is_live(self._orders[c]) for c in run.get("cids", []) if c in self._orders)

    def _pnl_carry(self, gid: str, w: sessions.Window) -> None:
        """時段準備：把到上個時段為止的平均成本、當天已實現結轉（新的交易日已實現歸 0）。"""
        st = self._led[gid]
        avg, realized = self._pnl_now(gid)
        td = w.trade_date.isoformat() if w.trade_date else ""
        same_day = (st.pnl or {}).get("date") == td
        st.pnl = {"q": self._q_of(gid), "avg": dnorm(avg) if avg is not None else None,
                  "realized": dnorm(realized) if same_day else "0", "date": td, "sid": w.sid}

    def _pnl_now(self, gid: str) -> tuple[Decimal | None, Decimal]:
        """平均成本與當天已實現：結轉值＋本時段（pnl.sid）的成交。"""
        spec = self._grids[gid]
        st = self._led[gid]
        base = st.pnl or {}
        sid = base.get("sid") or st.sod_sid
        fills = []
        j = self._journals.get(sid)
        if j is not None:
            fills = [f for f in j.fills if f.get("grid") == gid]
        mult = core.multiplier(spec, self._info_of(gid))
        avg, realized = calc_pnl(fills, d_of(spec.direction), mult, int(base.get("q") or 0), dec(base.get("avg")))
        return avg, realized + (dec(base.get("realized")) or Decimal(0))

    # ── 帳上部位、G1～G3（§9、§10） ──────────────────────────────────────

    def _fills_net(self, code: str, sid: str) -> int:
        """本模組在這個代號、這個時段的成交淨量（買＋、賣−）。"""
        code = (code or "").strip().upper()
        n = 0
        for o in self._orders.values():
            if o.session == sid and (o.code or "").strip().upper() == code and o.filled:
                n += o.filled if o.side == BUY else -o.filled
        return n

    def _cur_sid(self, gid: str) -> str:
        """這個網格現在（或下一個準備中）的時段。"""
        ph = self._ph.get(gid)
        w = (ph.window or ph.next_window) if ph is not None else None
        return w.sid if w is not None else self._led[gid].sod_sid

    def _kind_sid(self, kind: str) -> str:
        """這種帳戶現在的時段：先找正在時段裡的網格（例：夜盤時只做日盤的網格看的是明天的日盤，不算）。"""
        later = ""
        for gid, sp in sorted(self._grids.items()):
            if sp.kind != kind or self._led.get(gid) is None:
                continue
            ph = self._ph.get(gid) or self._phase(gid, self._clock())
            if ph.window is not None:
                return ph.window.sid
            if ph.next_window is not None and not later:
                later = ph.next_window.sid
        return later

    def _read_positions(self, kind: str, now: dt.datetime, why: str, *, manual: bool = False,
                        first: bool = False) -> list | None:
        """讀一次帳上部位（只讀這一種帳戶）。額度到了（AcctBudgetError）就不讀、寫原因（只靠成交回報）。
        這個時段第一次讀（時段準備、或時段中開始第一個網格）：G1 的基準直接採用；之後的讀數要連續兩次一樣才改基準。"""
        b = self._broker
        self._pos_err = ""                # 讀不到的原因（offline／budget／error），給要決定多久再讀的地方看
        if b is None or not self._connected:
            self._pos_err = "offline"
            return None
        sid = self._kind_sid(kind)
        if sid and self._pos_sid.get(kind) != sid:
            self._pos_sid[kind] = sid
            first = True
            for c in [c for c in self._acct_base if self._kind_of_code(c) == kind]:
                self._acct_base.pop(c, None)
                self._acct_cand.pop(c, None)
        try:
            rows = b.positions(kind, manual=manual)
        except AcctBudgetError as e:
            self._pos_err = "budget"
            self._budget_note = str(e)
            self._note_once(f"pos-budget:{kind}", f"帳務查詢到上限，{why}沒有讀帳上部位（只靠成交回報）", "warn")
            return None
        except BrokerError as e:
            self._pos_err = "error"
            self._note_once(f"pos-err:{kind}", f"{why}讀帳上部位失敗：{e}", "warn")
            return None
        except Exception as e:  # noqa: BLE001
            self._pos_err = "error"
            self._log(f"讀帳上部位出錯：{type(e).__name__}：{e}", "error")
            return None
        rows = list(rows or [])
        fills = {}
        for gid, spec in self._grids.items():
            st = self._led.get(gid)
            if st is None or spec.kind != kind or not st.held_code:
                continue
            # 讀數扣掉讀的時候本時段本模組在這一檔的成交（時段準備時是 0：試撮不送單）
            fills[st.held_code] = self._fills_net(st.held_code, self._cur_sid(gid))
        self._pos[kind] = {"rows": rows, "at": now, "fills": fills, "why": why}
        self._apply_positions(kind, now, first=first)
        return rows

    def _apply_positions(self, kind: str, now: dt.datetime, *, first: bool = False) -> None:
        rec = self._pos.get(kind)
        if rec is None:
            return
        rows, at = rec["rows"], rec["at"]
        done_codes: set[str] = set()
        for gid, spec in self._grids.items():
            st = self._led.get(gid)
            if st is None or spec.kind != kind or not st.held_code:
                continue
            if not (st.active or self._grid_orders(gid, live_only=True) or st.stop):
                continue
            code = st.held_code
            net = guard.net_of(rows, code, kind)
            lf = self._last_fill.get(code)
            quiet = lf is None or (at - lf).total_seconds() >= QUIET_S
            if code not in done_codes:
                done_codes.add(code)
                base = net - int(rec["fills"].get(code, 0))
                if quiet:
                    if first or code not in self._acct_base or self._acct_base[code] == base:
                        self._acct_base[code] = base
                        self._acct_cand.pop(code, None)
                    elif self._acct_cand.get(code) == base:
                        self._acct_base[code] = base           # 連續兩次可信讀數一樣：手動變化確認了
                        self._acct_cand.pop(code, None)
                    else:
                        self._acct_cand[code] = base
            if kind == KIND_FUTURE:
                self._check_adjusted(gid, rows, now)       # 股期：帳上出現調整型契約 → 暫停
                if guard.g2_conflict(spec.direction, net):
                    side = "空單" if net < 0 else "多單"
                    self._pause(gid, "g2", f"帳上 {code} 有反方向的部位（淨{side} {abs(net)} 口）：網格先暫停、刪掉這個月份的"
                                           "網格單；要讀到反方向部位消失才會自動恢復", now,
                                actions=[{"id": "reread", "label": "重新讀帳上部位"}])
                elif st.paused and st.paused.get("kind") == "g2":
                    self._unpause(gid, "帳上的反方向部位沒有了，網格自動恢復", restore=True)
            # 轉倉中部位可能分在兩個月份：只拿這個月份的口數跟帳上比
            others = sum(self._split_of(x).get(code, 0) for x, s2 in self._grids.items()
                         if x != gid and s2.kind == kind and s2.direction == spec.direction and self._led.get(x))
            q = self._split_of(gid).get(code, 0)
            r = guard.g3_gap(spec.direction, net, others, q, st.acct_ack, read_at=at, last_fill_at=lf, quiet_s=QUIET_S)
            if r.judged:
                if r.pause:
                    u = unit(spec.kind)
                    self._pause(gid, "g3", f"網格記的部位 {q} {u}，帳上只能算給它 {r.avail} {u}（差 {r.gap}）：網格先暫停", now,
                                actions=[{"id": "calibrate", "label": f"校正部位（改成 {r.avail}）"},
                                         {"id": "accept", "label": "接受差距"}], data={"avail": r.avail, "gap": r.gap})
                elif st.paused and st.paused.get("kind") == "g3":
                    self._unpause(gid, "帳上部位對得起來了，網格自動恢復", restore=True)

    def _g1_room(self, gid: str, code: str = "") -> int | None:
        """G1：這個月份還能送多少 CLOSE（None＝不是期貨）。帳本估的跟帳上估的取小的，再扣掉本模組所有掛著的 CLOSE。
        code＝哪個月份（空的＝持有月份；轉倉中遠月那一份的出場傳遠月）。"""
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_FUTURE or not st.held_code:
            return None
        code = (code or st.held_code).strip().upper()
        cs = close_side(spec.direction)
        working = sum(o.remaining for o in self._orders.values()
                      if self._is_live(o) and (o.code or "").upper() == code and o.side == cs and o.cond == "Cover")
        ledger_est = sum(self._split_of(x).get(code, 0) for x, s2 in self._grids.items()
                         if s2.kind == KIND_FUTURE and s2.direction == spec.direction and self._led.get(x))
        est = ledger_est
        if code in self._acct_base:
            acct = guard.g1_room(spec.direction, self._acct_base[code], self._fills_net(code, st.sod_sid), 0, 0)
            est = min(est, acct)
        return est - working

    def _working_close(self, gid: str, code: str = "") -> int:
        """這個網格掛著的 CLOSE（code＝只算這個月份的；空的＝全部）。"""
        spec = self._grids[gid]
        cs = close_side(spec.direction)
        c = (code or "").strip().upper()
        return sum(o.remaining for o in self._grid_orders(gid, live_only=True)
                   if o.side == cs and (not c or (o.code or "").strip().upper() == c))

    def _due_reads(self, now: dt.datetime) -> None:
        """排好的讀部位（別人的成交 10 秒、16 秒後）。不是必要的查詢：整台今天的次數還沒讀到就先不讀。"""
        due = [x for x in self._pos_due if x[0] <= now]
        if not due:
            return
        self._pos_due = [x for x in self._pos_due if x[0] > now]
        if not self._total_known():
            self._note_once("pos-skip", "整台帳務查詢次數還沒讀到：別人成交後的讀部位先不做（只做必要的查詢）")
            return
        for kind in sorted({k for _t, k, _w in due}):
            why = next(w for _t, k, w in due if k == kind)
            self._read_positions(kind, now, why)

    # ── 停損（§7） ────────────────────────────────────────────────────────

    def _stop_check(self, gid: str, ph: sessions.Phase, now: dt.datetime) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        if not st.active or not spec.stop_on or spec.stop_price is None or st.stop is not None:
            return
        if self._exr_blocks_stop(gid):
            return
        info = self._info_of(gid)
        w = ph.window
        if info is None or w is None or not self._trading(ph):
            return
        sp = self._eff_stop(gid)              # 除權息等使用者調整時：停損價換算過的
        if sp is None:
            return
        for code in self._stop_codes(gid):    # 實際持有的月份；轉倉中兩個月份都有就各自看
            m = self._mkt.get(code)
            low = high = last = None
            if m is not None and m.last_ts is not None and m.last_ts >= w.open:
                low, high, last = m.low, m.high, m.last
            elif code == info.code and m is not None and m.snap_at is not None \
                    and (now - m.snap_at).total_seconds() <= 120:
                last = info.reference
            if not guard.stop_hit(spec.direction, sp, low, high, last):
                continue
            hit = low if spec.direction != specmod.SHORT else high
            hit = hit if hit is not None else last
            self._stop_trigger(gid, hit, now)
            return

    def _exr_blocks_stop(self, gid: str) -> bool:
        """除權息查詢中停損不觸發（ExpiryMixin 蓋掉這個方法）。"""
        ex = self._led[gid].exr
        return bool(ex and ex.get("state") in ("query", "applying"))

    def _stop_trigger(self, gid: str, hit: Any, now: dt.datetime) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        keep_left = guard.stop_keep_left(spec)
        st.stop = {"state": "cancel", "at": iso(now), "hit": dnorm(hit), "price": dnorm(spec.stop_price),
                   "keep_left": keep_left, "how": spec.stop_how, "sessions": [st.sod_sid] if st.sod_sid else [],
                   "rounds": 0, "mkp_bad": False, "lmt_bad": False, "run": None, "pos_read": False, "seen_fail": []}
        st.stop_spec = specmod.to_dict(spec)
        st.initial = None
        st.exit = None
        self._roll_abort(st, "停損觸發，轉倉中止")      # 轉到一半：還掛著的轉倉單由停損刪掉，兩個月份的部位各自出場
        self._led_dirty = True
        try:
            self._save_ledger_now()
        except Exception as e:  # noqa: BLE001
            self._log(f"停損狀態存檔失敗（照樣停止網格）：{e}", "error")
        q = self._q_of(gid)
        u = unit(spec.kind)
        word = "跌到" if spec.direction != specmod.SHORT else "漲到"
        out = max(0, q - keep_left)
        self._alert(f"LG{gid} 停損：價格{word} {dnorm(hit)}（停損價 {dnorm(spec.stop_price)}），網格停止、刪單，"
                    + (f"出場 {out} {u}" if out > 0 else "網格部位不用出（只停網格）"), "error", grid=gid,
                    key=f"stop:{gid}")
        self._log(f"LG{gid} 停損觸發 @{dnorm(hit)}（q={q}，留 {keep_left}）", "warn")

    def _stop_stuck(self, gid: str, why: str, now: dt.datetime) -> None:
        st = self._led[gid]
        if st.stop is None:
            st.stop = {"state": "stuck", "at": iso(now), "price": dnorm(self._grids[gid].stop_price)}
        st.stop["state"] = "stuck"
        st.stop["why"] = why
        st.active = False
        self._led_dirty = True
        self._alert(f"LG{gid} 停損卡住了：{why}", "error", grid=gid, key=f"stuck:{gid}")

    def _stop_step(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        s = st.stop
        if s is None or s.get("state") not in ("cancel", "exit"):
            return
        if s["state"] == "cancel":
            live = [o for o in self._grid_orders(gid, live_only=True) if o.role != "stop"]
            for o in live:
                if o.state == ST_WORKING and pricing.can_cancel(ph):
                    intents.append(Intent("cancel", 0, gid=gid, cid=o.cid))
            at = parse_iso(s.get("at")) or now
            if live and (now - at).total_seconds() < STOP_CANCEL_WAIT_S:
                return
            s["state"] = "exit"
            self._led_dirty = True
        if not self._trading(ph) or st.sod_sid != ph.sid:
            return
        if not s.get("pos_read"):
            s["pos_read"] = True
            self._read_positions(spec.kind, now, "停損出場前")
        if st.paused and st.paused.get("kind") == "g2":
            self._gnote(gid, "帳上是反方向部位，停損先不出場")
            return
        q = self._q_of(gid)
        keep_left = int(s.get("keep_left") or 0)
        live_stop = [o for o in self._grid_orders(gid, live_only=True, roles=("stop",))]
        if q <= keep_left and not live_stop:
            s["state"] = "done"
            s["done_at"] = iso(now)
            st.active = False
            self._led_dirty = True
            self._release_subs()
            self._alert(f"LG{gid} 停損完成：網格部位剩 {q} {unit(spec.kind)}", "warn", grid=gid, key=f"stop:{gid}")
            return
        if s.get("how") == "price":
            run = s.get("run")
            if run is None:
                out = guard.close_cap(q, keep_left, self._working_close(gid))
                alloc = self._exit_alloc(gid, out)     # 平常只有持有月份；轉倉中分在兩個月份就一個月份一個月份出
                if not alloc:
                    return
                run = s["run"] = self._new_run(alloc[0][1])
                run["code"] = alloc[0][0]
            r = self._run_step(gid, run, "stop", CLOSE, ph, now, intents, prio=1, keep_left=keep_left)
            if r == "stopped":
                self._stop_stuck(gid, "停損單沒有成交完（追價用完或被退單），請自己處理", now)
            elif r == "done":
                s["run"] = None
            return
        self._sure_step(gid, s, ph, now, intents, keep_left)

    def _sure_step(self, gid: str, s: dict, ph: sessions.Phase, now: dt.datetime, intents: list,
                   keep_left: int) -> None:
        """§5.4 一定成交的送法：股票跌停價 ROD；期貨範圍市價 IOC（≤10 口）→ 被退改漲跌停價 IOC → 連續 3 輪沒做完改漲跌停價 ROD。
        限價因價格被退之後只用範圍市價；兩種都被退 → 卡住。"""
        spec = self._grids[gid]
        cids = s.setdefault("cids", [])
        t0 = s.get("at") or ""
        # 停損觸發以後這個網格的停損單（照 journal 找：帳本晚存、重開也不會漏掉已經送出的）
        orders = [o for o in self._grid_orders(gid, roles=("stop",)) if (o.created or "") >= t0]
        for o in orders:
            if o.cid not in cids:
                cids.append(o.cid)
        seen = s.setdefault("seen_fail", [])
        for o in orders:
            if o.state != ST_FAILED or o.cid in seen:
                continue
            seen.append(o.cid)
            x = self._jx(o)
            cls = "temporary" if x.get("not_sent") else pricing.classify_reject(o.msg)
            if cls == "temporary":
                n = int(s.get("retry_n") or 0) + 1
                wait = pricing.retry_after(n)
                if wait is not None:
                    s["retry_n"] = n
                    s["retry_until"] = iso(now + dt.timedelta(seconds=wait))
                    continue
                self._stop_stuck(gid, f"停損單一直被退（{o.msg}）", now)
                return
            if o.price_type == PT_MKP:
                s["mkp_bad"] = True
            elif cls == "price":
                s["lmt_bad"] = True
            else:
                self._stop_stuck(gid, f"停損單被退單（{o.msg}）", now)
                return
            self._led_dirty = True
        if s.get("mkp_bad") and s.get("lmt_bad"):
            self._stop_stuck(gid, "範圍市價和限價都被退單", now)
            return
        ru = parse_iso(s.get("retry_until"))
        if ru is not None and now < ru:
            return
        if any(self._is_live(o) for o in orders):
            return
        q = self._q_of(gid)
        out = guard.close_cap(q, keep_left, self._working_close(gid))
        if out <= 0:
            return
        held_info = self._info_of(gid)
        side = close_side(spec.direction)
        rnd = int(s.get("rounds") or 0)
        rno = self._round_no

        def before(o: Any) -> None:
            if o.cid not in cids:
                cids.append(o.cid)
            if s.get("round_no") != rno:            # 同一輪拆成幾筆只算一輪
                s["round_no"] = rno
                s["rounds"] = rnd + 1

        for code, n in self._exit_alloc(gid, out):  # 平常只有持有月份；轉倉中分在兩個月份就各自出
            r = self._info.get(code) or {}
            info = held_info if code in ("", self._led[gid].held_code) else r.get("info")
            px = pricing.sure_step(spec.kind, side, getattr(info, "limit_up", None), getattr(info, "limit_down", None),
                                   rounds=rnd, mkp_bad=bool(s.get("mkp_bad")),
                                   lmt_bad=bool(s.get("lmt_bad")), continuous=ph.continuous or ph.state == "auction")
            if not px.ok:
                self._gnote(gid, f"停損：{px.reason}")
                continue
            for qq in pricing.split_qty(n, spec.kind, px.price_type, ph.night, chunk=px.chunk):
                intents.append(Intent("place", 1, gid=gid, role="stop", side=side, qty=qq, price=px.price,
                                      price_type=px.price_type, order_type=px.order_type, oc=CLOSE,
                                      keep_left=keep_left, chase=rnd, before=before, code=code))

    # ── 追價（補部位、出清、停損照送單價格） ──────────────────────────────────

    @staticmethod
    def _new_run(locked: int, mode: str = "chase", px: Any = None) -> dict:
        return {"mode": mode, "locked": int(locked), "cids": [], "tries": 0, "attempt_qty": int(locked),
                "alerted": False, "stopped": False, "alt": False, "alt_n": 0, "retry_n": 0, "retry_until": "",
                "seen_fail": [], "px": dnorm(px) if px is not None else None, "ended": False}

    def _run_px(self, gid: str, run: dict, side: str, ph: sessions.Phase, now: dt.datetime) -> pricing.Px:
        """這一筆怎麼送：rest＝固定限價（到價才補）；chase＝送單價格（換過單別就用另一種）。"""
        spec = self._grids[gid]
        code = str(run.get("code") or "")
        other = bool(code and spec.kind == KIND_FUTURE and code != self._led[gid].held_code)   # 轉倉中遠月那一份的出場
        info = (self._info.get(code) or {}).get("info") if other else self._info_of(gid)
        up = getattr(info, "limit_up", None)
        dn = getattr(info, "limit_down", None)
        rule = specmod.rule_of(spec, info)
        if run.get("mode") == "rest":
            p = dec(run.get("px"))
            if p is None:
                return pricing.Px(False, reason="沒有掛單價")
            return pricing.Px(True, PT_LMT, OT_ROD, p)
        ref = spec.px_buy if side == BUY else spec.px_sell
        if run.get("alt"):
            if spec.kind == KIND_FUTURE:
                ref = "ask1" if (ref in ("mkp", "mkt") and side == BUY) else ("bid1" if ref in ("mkp", "mkt") else "mkp")
            else:
                ref = "limit"
        book, why = self._book_code(code, now) if other else self._book(gid, now)
        if rule is None:
            return pricing.Px(False, reason="不知道這個商品的跳動單位")
        no_mkt = bool(info is not None and spec.kind == KIND_STOCK
                      and (info.trading_suspended or info.full_delivery or int(info.disposition_level or 0) > 0))
        px = pricing.price_for(ref, side, book, rule, up, dn, spec.px_ticks, spec.kind, phase=ph, no_market=no_mkt)
        if not px.ok and book is None and why:
            return pricing.Px(False, reason=why)
        return px

    def _run_step(self, gid: str, run: dict, role: str, oc: str, ph: sessions.Phase, now: dt.datetime,
                  intents: list, *, prio: float, keep_left: int | None = None) -> str:
        """一個「要馬上成交」的動作的這一輪：回 done／wait／stopped。"""
        spec = self._grids[gid]
        side = open_side(spec.direction) if oc == OPEN else close_side(spec.direction)
        orders = [self._orders[c] for c in run.get("cids", []) if c in self._orders]
        tries = int(run.get("tries") or 0)
        cur = [o for o in orders if o.chase == tries and not self._jx(o).get("unsent")]
        filled = sum(o.filled for o in orders)
        sent_at = min((parse_iso(o.created) for o in cur if parse_iso(o.created)), default=None)
        st = pricing.ChaseState(locked=int(run.get("locked") or 0), filled=filled, tries=tries,
                                attempt_qty=int(run.get("attempt_qty") or 0),
                                attempt_sent=sum(o.qty for o in cur), sent_at=sent_at,
                                alerted=bool(run.get("alerted")), stopped=bool(run.get("stopped")))
        ru = parse_iso(run.get("retry_until"))
        if ru is not None and now < ru:
            return "wait"
        if run.get("mode") == "rest":
            cfg = pricing.ChaseCfg("wait", 5, 1, 10 ** 6)
        else:
            cfg = pricing.chase_cfg(spec)
        px = self._run_px(gid, run, side, ph, now)
        pt = px.price_type if px.ok else (cur[-1].price_type if cur else PT_LMT)
        ioc = (px.order_type == OT_IOC) if px.ok else bool(cur and cur[-1].order_type == OT_IOC)
        step = pricing.chase_next(st, cur, now, cfg, ioc=ioc, can_cancel=pricing.can_cancel(ph), kind=spec.kind,
                                  price_type=pt, night=ph.night)
        a = step.action
        if a == "done":
            return "done"
        if a == "rejected":
            new = [c for c in step.cids if c not in run.setdefault("seen_fail", [])]
            if not new:
                return "stopped" if run.get("stopped") else "wait"
            run["seen_fail"].extend(new)
            self._led_dirty = True
            o = self._orders.get(new[0])
            msg = o.msg if o is not None else ""
            not_sent = any(self._jx(self._orders[c]).get("not_sent") for c in new if c in self._orders)
            cls = "temporary" if not_sent else pricing.classify_reject(msg)
            if cls == "temporary":
                n = int(run.get("retry_n") or 0) + 1
                wait = pricing.retry_after(n)
                if wait is not None:
                    run["retry_n"] = n
                    run["retry_until"] = iso(now + dt.timedelta(seconds=wait))
                    for c in new:
                        if c in self._orders:
                            self._jx(self._orders[c])["unsent"] = True
                    return "wait"
            if cls == "price" and int(run.get("alt_n") or 0) < 2 and run.get("mode") != "rest":
                run["alt"] = not run.get("alt")
                run["alt_n"] = int(run.get("alt_n") or 0) + 1
                for c in new:
                    if c in self._orders:
                        self._jx(self._orders[c])["unsent"] = True
                return "wait"
            run["stopped"] = run["alerted"] = True
            self._alert(f"LG{gid} {self._role_word(role)}的委託被退單（{msg}）：先停下來，請看一下帳戶", "warn", grid=gid,
                        key=f"run:{gid}:{role}")
            return "stopped"
        if a == "wait":
            if step.reason and step.reason not in ("等上一筆有結果",):
                self._gnote(gid, f"{self._role_word(role)}：{step.reason}")
            return "wait"
        if a in ("alert", "stop"):
            run["alerted"] = True
            if a == "stop":
                run["stopped"] = True
            self._led_dirty = True
            if run.get("mode") == "rest" and a == "stop":
                run["ended"] = True
                return "wait"
            self._alert(f"LG{gid} {self._role_word(role)}：{step.reason}", "warn", grid=gid, key=f"run:{gid}:{role}")
            return "stopped" if a == "stop" else "wait"
        if a == "cancel":
            for c in step.cids:
                intents.append(Intent("cancel", prio, gid=gid, cid=c))
            return "wait"
        if a == "send":
            if not px.ok:
                self._gnote(gid, f"{self._role_word(role)}：{px.reason}")
                return "wait"
            if px.note:
                self._gnote(gid, f"{self._role_word(role)}：{px.note}")
            new_state = step.state
            chase_no = new_state.tries if new_state is not None else tries
            cids = run.setdefault("cids", [])

            def before(o: Any) -> None:
                if new_state is not None and int(run.get("tries") or 0) != new_state.tries:
                    run["tries"] = new_state.tries
                    run["attempt_qty"] = new_state.attempt_qty
                if o.cid not in cids:
                    cids.append(o.cid)

            for qq in step.qtys:
                intents.append(Intent("place", prio, gid=gid, role=role, side=side, qty=int(qq), price=px.price,
                                      price_type=px.price_type, order_type=px.order_type, oc=oc, chase=chase_no,
                                      keep_left=keep_left, before=before, code=str(run.get("code") or "")))
            return "wait"
        return "wait"

    @staticmethod
    def _role_word(role: str) -> str:
        return {"initial": "補部位", "exit": "出清", "stop": "停損"}.get(role, role)

    # ── 補部位（§6） ──────────────────────────────────────────────────────

    def _levels(self, gid: str) -> tuple[list[Decimal] | None, Any, str]:
        spec = self._grids[gid]
        info = self._info_of(gid)
        rule = specmod.rule_of(spec, info)
        if rule is None:
            return None, None, "不知道這個商品的跳動單位"
        try:
            return core.build_levels(spec, rule), rule, ""
        except core.GridError as e:
            return None, rule, str(e)

    def _initial_step(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        if not st.active or st.established or st.stop is not None or st.exit is not None:
            return
        if st.paused or not self._trading(ph) or st.sod_sid != ph.sid:
            return
        hold = self._hold_reason(gid, now)             # 除權息、轉倉中、結算日 13:25 以後、到期停止
        if hold:
            self._gnote(gid, hold)
            return
        spec = self._fill_spec(gid)                     # 換月補回、建立過的網格重新開始：照「啟動就補」補到現價那一格
        levels, rule, why = self._levels(gid)
        if levels is None:
            self._gnote(gid, why)
            return
        info = self._info_of(gid)
        up, dn = getattr(info, "limit_up", None), getattr(info, "limit_down", None)
        p = self._price(gid, now)
        run = st.initial
        if run is None:
            q = self._q_of(gid)
            init = core.initial_order(spec, levels, rule, q, p, up, dn)
            if init.wait:
                self._gnote(gid, init.note)
                return
            if spec.fill_when == "price" and spec.source == "account" and not st.extra.get("counted_done"):
                if not init.reached:
                    self._gnote(gid, f"等價格{'漲' if spec.direction == specmod.SHORT else '跌'}到 "
                                     f"{dnorm(init.price)} 再算帳上原有的、再補")
                    return
                c = self._account_take(gid, now, levels, p)
                if c is None:
                    return
                st.extra["counted_done"] = True
                if c > 0:
                    st.sod += c
                    st.counted += c
                self._led_dirty = True
                q = self._q_of(gid)
                init = core.initial_order(spec, levels, rule, q, p, up, dn)
                if init.wait:
                    self._gnote(gid, init.note)
                    return
            if init.establish:
                st.established = True
                st.extra["built"] = True
                st.initial = None
                self._refill_done(gid)
                self._led_dirty = True
                self._log(f"LG{gid} {init.note}")
                return
            if spec.fill_when == "price":
                run = self._new_run(init.need, "rest", init.price)
            else:
                run = self._new_run(init.need)
            run["started"] = iso(now)
            st.initial = run
            self._led_dirty = True
        if run.get("ended"):
            return
        r = self._run_step(gid, run, "initial", OPEN, ph, now, intents, prio=5)
        if r == "done":
            st.established = True
            st.extra["built"] = True
            st.initial = None
            self._refill_done(gid)
            self._led_dirty = True
            self._log(f"LG{gid} 補部位完成（網格部位 {self._q_of(gid)} {unit(spec.kind)}），開始掛格子單")
        elif r == "stopped" and not run.get("paused_once"):
            run["paused_once"] = True

    @staticmethod
    def _built(st: Any) -> bool:
        """網格「建立過」：帳上原有的已經算過（counted_done），或補部位做完過一次（built）。
        停止再開始照現價補（need＝Q(cell(p))−q，跟啟動就補一樣），不再算帳上、不再等 X；只有「重設帳本」才清掉。"""
        return bool(st.extra.get("counted_done") or st.extra.get("built"))

    def _fill_spec(self, gid: str, sp: Any = None) -> Any:
        """補部位用的設定：換月補回、建立過的網格 → 當作「啟動就補、網格自己買」；其他照設定。"""
        sp = sp if sp is not None else self._grids[gid]
        st = self._led[gid]
        if st.extra.get("refill") or self._built(st):
            return dc_replace(sp, fill_when="now", source="own")
        return sp

    def _acct_room(self, gid: str, rows: list) -> tuple[int, int, int, int]:
        """部位來源＝帳上：帳上原有的可以算幾口（§6；開始時、到 X 那一刻共用）。
        可算＝帳上同方向淨部位 − 本模組其他網格在這個代號的帳本部位（不分在跑或停止，含保留量；跟 G3 一樣用 _split_of）
        − 這個網格自己目前在這個代號的部位。回 (帳上同方向, 其他網格占的, 這個網格已有的, 可算)。"""
        spec = self._grids[gid]
        st = self._led[gid]
        code = (st.held_code or (spec.code if spec.kind == KIND_STOCK else "")).strip().upper()
        same = max(0, d_of(spec.direction) * guard.net_of(rows, code, spec.kind))
        others = sum(max(0, self._split_of(x).get(code, 0)) for x, s2 in self._grids.items()
                     if x != gid and s2.kind == spec.kind and s2.direction == spec.direction and self._led.get(x))
        mine = max(0, self._split_of(gid).get(code, 0))
        return same, others, mine, max(0, same - others - mine)

    def _account_take(self, gid: str, now: dt.datetime, levels: list, p: Any) -> int | None:
        """部位來源＝帳上（跌到 X 才補，到 X 那一刻）：c＝min(source_qty, 可算, Q(現價那一格))（可算見 _acct_room）。
        讀不到帳上部位 → None：讀失敗 ACCT_POS_RETRY_S 秒後才再讀（不是每一輪讀）；帳務查詢到上限 → 提醒一次，
        這個時段不再自動讀。失敗以後別的地方讀到了帳上部位（例：按「重新讀帳上部位」）就直接用那一次的讀數。"""
        spec = self._grids[gid]
        st = self._led[gid]
        rows = self._acct_rows_after_fail(gid, now)
        if rows is None:
            wait = self._acct_read_wait(gid, now)
            if wait:
                self._gnote(gid, wait)
                return None
            rows = self._read_positions(spec.kind, now, "帳上原有的算進來")
            if rows is None:
                self._acct_read_failed(gid, now)
                return None
        for k in ("pos_retry_at", "pos_fail_at", "pos_budget_sid"):
            st.extra.pop(k, None)
        self._alerts = [a for a in self._alerts if a.get("key") != f"posbudget:{gid}"]
        k = core.cell(levels, p, spec.direction) if p is not None else spec.grids
        _same, _others, _mine, room = self._acct_room(gid, rows)
        return core.account_take(spec.source_qty, room, 0, core.target(spec, k))

    def _acct_rows_after_fail(self, gid: str, now: dt.datetime) -> list | None:
        """讀失敗以後、別的地方讀到的帳上部位（ACCT_POS_RETRY_S 秒內、讀了以後這一檔沒有本模組的成交）：直接用。"""
        st = self._led[gid]
        fail_at = parse_iso(st.extra.get("pos_fail_at"))
        rec = self._pos.get(self._grids[gid].kind)
        if fail_at is None or rec is None or rec["at"] <= fail_at:
            return None
        if (now - rec["at"]).total_seconds() > ACCT_POS_RETRY_S:
            return None
        lf = self._last_fill.get((st.held_code or "").strip().upper())
        if lf is not None and lf >= rec["at"]:
            return None
        return list(rec["rows"])

    def _acct_read_wait(self, gid: str, now: dt.datetime) -> str:
        """還不能再讀帳上部位的原因（空字串＝可以讀）。"""
        st = self._led[gid]
        bs = st.extra.get("pos_budget_sid")
        if bs and bs == st.sod_sid:
            return "帳務查詢到上限：這個時段不再自動讀帳上部位，帳上原有的先不算、先不補（可以按「重新讀帳上部位」）"
        ra = parse_iso(st.extra.get("pos_retry_at"))
        if ra is not None and now < ra:
            return f"讀不到帳上部位，帳上原有的先不算、先不補（{ra:%H:%M:%S} 再讀一次）"
        return ""

    def _acct_read_failed(self, gid: str, now: dt.datetime) -> None:
        st = self._led[gid]
        why = getattr(self, "_pos_err", "") or "error"
        if why == "offline":                       # 沒連上：沒有真的查（不算帳務查詢），接回再讀
            self._gnote(gid, "還沒連上，帳上原有的先不算、先不補")
            return
        st.extra["pos_fail_at"] = iso(now)
        if why == "budget":
            st.extra["pos_budget_sid"] = st.sod_sid or "-"
            st.extra.pop("pos_retry_at", None)
            self._alert(f"LG{gid} 帳務查詢到上限，讀不到帳上部位：帳上原有的先不算、先不補，這個時段不再自動讀"
                        "（可以按「重新讀帳上部位」）", "warn", grid=gid, key=f"posbudget:{gid}")
            self._gnote(gid, "帳務查詢到上限：這個時段不再自動讀帳上部位，帳上原有的先不算、先不補")
        else:
            st.extra["pos_retry_at"] = iso(now + dt.timedelta(seconds=ACCT_POS_RETRY_S))
            self._gnote(gid, f"讀不到帳上部位，帳上原有的先不算、先不補（{ACCT_POS_RETRY_S} 秒後再讀一次）")
        self._led_dirty = True

    # ── 出清 ──────────────────────────────────────────────────────────────

    def _exit_step(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exit
        if ex is None or st.stop is not None:
            return
        if ex.get("state") == "cancel":
            live = [o for o in self._grid_orders(gid, live_only=True) if o.role != "exit"]
            for o in live:
                if o.state == ST_WORKING and pricing.can_cancel(ph):
                    intents.append(Intent("cancel", 2, gid=gid, cid=o.cid))
            if live:
                return
            ex["state"] = "send"
            self._led_dirty = True
        if not self._trading(ph) or st.sod_sid != ph.sid:
            return
        if st.paused and st.paused.get("kind") == "g2":
            self._gnote(gid, "帳上是反方向部位，出清先不送")
            return
        keep = max(0, int(spec.keep))
        run = ex.get("run")
        if run is None:
            q = self._q_of(gid)
            out = guard.close_cap(q, keep, self._working_close(gid))
            alloc = self._exit_alloc(gid, out)       # 平常只有持有月份；轉倉沒轉完分在兩個月份就一個月份一個月份出
            if not alloc:
                if not self._grid_orders(gid, live_only=True):
                    self._exit_done(gid, now)
                return
            run = ex["run"] = self._new_run(alloc[0][1])
            run["code"] = alloc[0][0]
            self._led_dirty = True
        r = self._run_step(gid, run, "exit", CLOSE, ph, now, intents, prio=3, keep_left=keep)
        if r == "done":
            ex["run"] = None
            if guard.close_cap(self._q_of(gid), keep, self._working_close(gid)) <= 0:
                self._exit_done(gid, now)
        elif r == "stopped":
            self._gnote(gid, "出清沒有做完，請看提醒")

    def _exit_done(self, gid: str, now: dt.datetime) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        st.exit = None
        st.active = False
        st.established = False
        st.initial = None
        self._led_dirty = True
        self._release_subs()
        self._alert(f"LG{gid} 出清完成：網格部位剩 {self._q_of(gid)} {unit(spec.kind)}（保留的留著），網格停止", "info",
                    grid=gid, key=f"exit:{gid}")

    # ── 計畫與對帳（§4） ──────────────────────────────────────────────────

    def _plan_step(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        self._plan_info.pop(gid, None)
        if not (st.active and st.established) or st.stop is not None or st.exit is not None:
            return
        if st.paused:
            return
        if not self._trading(ph) or st.sod_sid != ph.sid:
            return
        hold = self._hold_reason(gid, now)             # 除權息、轉倉中、結算日 13:25 以後、到期停止
        if hold:
            self._gnote(gid, hold)
            return
        levels, rule, why = self._levels(gid)
        if levels is None:
            self._gnote(gid, why)
            return
        p = self._price(gid, now)
        if p is None:
            self._gnote(gid, "還沒有現價")
            return
        info = self._info_of(gid)
        q = self._q_of(gid)
        pl = core.plan(spec, levels, q, p, getattr(info, "limit_up", None), getattr(info, "limit_down", None))
        self._plan_info[gid] = {"skipped_up": pl.skipped_up, "skipped_down": pl.skipped_down,
                                "skipped_qty": pl.skipped_qty, "excess": pl.excess, "price": p}
        live = [o for o in self._grid_orders(gid, live_only=True, roles=("grid",)) if o.session == ph.sid]
        blocked = []
        for k, v in st.blocked.items():
            if v.get("sid") == ph.sid:
                blocked.append(key_of(k))
        for k, v in st.retry.items():
            u = parse_iso(v.get("until"))
            if v.get("sid") == ph.sid and u is not None and now < u:
                blocked.append(key_of(k))
        cut = st.cut if st.cut_sid == ph.sid else 0
        per_side = max(1, int(spec.per_side) - cut)
        hot = self._hot.pop(gid, set())
        acts = core.reconcile(pl.orders, live, per_side, blocked, kind=spec.kind, hot_levels=hot, price=p)
        for a in acts:
            if a.kind == "cancel":
                if pricing.can_cancel(ph):
                    o = self._orders.get(a.cid)
                    x = self._jx(o) if o is not None else {}
                    ra = parse_iso(x.get("cancel_retry_at"))
                    if ra is not None and now < ra:
                        continue
                    intents.append(Intent("cancel", 3, gid=gid, cid=a.cid))
                continue
            w = a.want
            retry = st.retry.get(f"{w.side}|{dnorm(w.price)}|{w.cond}") or {}
            intents.append(Intent("place", 6 + a.priority, gid=gid, role="grid", side=w.side, qty=a.qty, price=w.price,
                                  price_type=PT_LMT, order_type=OT_ROD, oc=w.oc, level=w.level,
                                  attempt=int(retry.get("n") or 0), keep_left=int(spec.keep)))


# ════════ WebApi 方法與快照（ApiMixin） ════════════════════════════════════════════════════════

API_NAMES = ("search", "months", "preview", "save_grid", "delete_grid", "start_grid", "stop_grid", "resume_grid",
             "exit_grid", "reset_grid", "calibrate", "alert_action", "read_positions", "query_margin", "get_settings",
             "set_settings", "confirm_prod", "export_log")
TOKEN_TTL_S = 120
CATALOG_TTL_S = 600
SEARCH_LIMIT = 30
FILLS_SHOWN = 60
EXPORT_LOG_DAYS = 7


def _s(v: Any) -> str | None:
    """Decimal／數字 → 字串（None 照舊）。"""
    if v is None or v == "":
        return None
    return dnorm(v)


def _money(v: Any) -> int | None:
    if v is None:
        return None
    try:
        return int(Decimal(str(v)).to_integral_value())
    except Exception:  # noqa: BLE001
        return None


def _fmt_money(v: Any) -> str:
    n = _money(v)
    return "" if n is None else f"{n:,}"


class ApiMixin:
    """WebApi 方法與快照（見檔頭）。"""

    def _api_init(self) -> None:
        self._tokens: dict[str, dict] = {}
        self._cat: dict | None = None
        self._cat_at: dt.datetime | None = None
        self._pv_info: dict[str, tuple] = {}

    def _api_fn(self, name: str) -> Any:
        if name not in API_NAMES:
            return None
        return getattr(self, "api_" + name, None)

    # ── 小工具 ────────────────────────────────────────────────────────────

    def _g_or_err(self, gid: Any) -> tuple[str, Any, Any, dict | None]:
        g = str(gid or "").strip()
        sp = self._grids.get(g)
        st = self._led.get(g)
        if not g or sp is None or st is None:
            return g, None, None, {"ok": False, "error": "沒有這個網格（可能已經刪掉了）"}
        return g, sp, st, None

    def _catalog(self) -> dict:
        now = self._clock()
        if self._cat is None or self._cat_at is None or (now - self._cat_at).total_seconds() > CATALOG_TTL_S:
            self._cat = load_catalog(self._data)
            self._cat_at = now
        return self._cat

    def _fut_choices(self) -> list[dict]:
        return catalog.futures_choices(self._catalog(), today=self._clock().date())

    def _ctx_key(self) -> tuple | None:
        return (self._ctx["env"], self._ctx["acct"]) if self._ctx is not None else None

    @staticmethod
    def _spec_sig(sp: Any) -> str:
        """網格設定的雜湊（確認權杖用：確認之後設定改了，舊的確認就不算）。"""
        raw = json.dumps(specmod.to_dict(sp), sort_keys=True, ensure_ascii=False, default=str)
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:16]

    def _token(self, verb: str, gid: str, data: dict | None = None, **sig: Any) -> str:
        """確認權杖：記下動作、網格、環境與帳戶（ctx），和呼叫端給的比對值（網格設定的雜湊、確認時算出的口數…）。"""
        now = self._clock()
        self._tokens = {k: v for k, v in self._tokens.items() if v["exp"] > now}
        t = secrets.token_hex(8)
        self._tokens[t] = {"verb": verb, "gid": gid, "exp": now + dt.timedelta(seconds=TOKEN_TTL_S),
                           "data": dict(data or {}), "ctx": self._ctx_key(), "sig": dict(sig)}
        return t

    def _token_get(self, token: Any, verb: str, gid: str, **sig: Any) -> dict | None:
        """權杖還有效、動作與網格一樣、環境與帳戶一樣、給的比對值都一樣 → 回權杖（不用掉）；其他 → None。"""
        if not token:
            return None
        now = self._clock()
        t = self._tokens.get(str(token))
        if t is None or t["exp"] <= now or t["verb"] != verb or t["gid"] != gid or t.get("ctx") != self._ctx_key():
            return None
        if any(t["sig"].get(k) != v for k, v in sig.items()):
            return None
        return t

    def _token_ok(self, token: Any, verb: str, gid: str, **sig: Any) -> dict | None:
        """同 _token_get，但權杖交出來就用掉（對不上的也作廢：要照現在的情況重新確認）。"""
        t = self._token_get(token, verb, gid, **sig)
        if token:
            self._tokens.pop(str(token), None)
        return t

    def _token_drop(self, token: Any = None, *, gid: str | None = None) -> None:
        """作廢一個權杖，或這個網格所有的權杖（存檔、刪除網格時）。"""
        if token:
            self._tokens.pop(str(token), None)
        if gid is not None:
            self._tokens = {k: v for k, v in self._tokens.items() if v.get("gid") != gid}

    def _need(self, verb: str, gid: str, title: str, lines: list[str], data: dict | None = None, **sig: Any) -> dict:
        return {"need_confirm": {"token": self._token(verb, gid, data, **sig), "title": title, "lines": lines}}

    def _px_text(self, sp: Any, side: str) -> str:
        ref = sp.px_buy if side == BUY else sp.px_sell
        t = PX_LABEL.get(ref, ref)
        if sp.px_ticks and ref not in ("mkt", "mkp"):
            t += f"再讓 {sp.px_ticks} 檔"
        return t

    def _pv_contract(self, sp: Any) -> Any:
        """試算用的合約資料：網格已經有的就用；連著的話查一次（60 秒內同一個代號不重查）；查不到 None。"""
        if sp.id and sp.id in self._led:
            info = self._info_of(sp.id)
            if info is not None and self._grids.get(sp.id) is not None and self._grids[sp.id].code == sp.code:
                return info
        if not sp.code:
            return None
        if sp.kind == KIND_STOCK:
            qc = sp.code
        else:
            m = (sp.month or "R1").upper()
            from .broker_sj import normalize_future_code
            qc = f"{sp.root}{m}" if m in ("R1", "R2") else normalize_future_code(f"{sp.root}{m}")
        now = self._clock()
        hit = self._pv_info.get(qc)
        if hit is not None and (now - hit[1]).total_seconds() < 60:
            return hit[0]
        info = None
        if self._broker is not None and self._connected:
            try:
                info = self._broker.contract(sp.kind, qc)
            except Exception:  # noqa: BLE001
                info = None
        self._pv_info[qc] = (info, now)
        return info

    def _pv_price(self, sp: Any, info: Any) -> Decimal | None:
        if info is None:
            return None
        code = (info.code or "").strip().upper()
        if code and code not in self._subs and code in self._info:
            # 停止後行情放掉了（不再收逐筆）：用快照（同一檔 30 秒一次、整個模組 10 秒最多 5 次）
            self._quote_code(code, self._clock())
        m = self._mkt.get(info.code)
        if m is not None and m.last is not None:
            return m.last
        if m is not None and m.snap is not None and getattr(m.snap, "price", None):
            return Decimal(str(m.snap.price))
        return info.reference

    # ── 方法 ──────────────────────────────────────────────────────────────

    def api_search(self, q: Any = "", kind: Any = None) -> list:
        text = str(q or "").strip()
        if not text:
            return []
        out: list[dict] = []
        if kind in (None, "", KIND_FUTURE):
            for it in catalog.search_futures(self._fut_choices(), text, SEARCH_LIMIT):
                it["night"] = sessions.has_night(it.get("root"))
                out.append(it)
        if kind in (None, "", KIND_STOCK):
            out.extend(catalog.search_stocks(self._catalog(), text, SEARCH_LIMIT))
        if text[:1].isdigit():
            out.sort(key=lambda x: 0 if x.get("kind") == KIND_STOCK else 1)
        return out[:SEARCH_LIMIT]

    def api_months(self, root: Any = "") -> list:
        r = str(root or "").strip().upper()
        ch = next((c for c in self._fut_choices() if c.get("root") == r), None)
        if ch is None:
            return []
        return catalog.months_for(ch, today=self._clock().date())

    def _fix_warns(self, sp: Any, warns: list[str], gid: str, price: Any, info: Any) -> list[str]:
        """spec.validate 的提醒，照網格現在的狀態改寫（不改 spec.py）：
        - 範圍外「開始後會先買進 N」：N 改用扣掉帳本 q 的 need＝Q(cell(p))−q；need＝0 只留「現價在網格範圍外」；
          網格在跑：不寫「開始後會先…」，改寫「網格在跑：存檔後照新設定掛單」。
        - 「現價已經在停損價外側，現在不能開始」：網格在跑時改寫「存檔後會馬上停損出場」。"""
        st = self._led.get(gid) if gid else None
        if st is None:
            return list(warns)
        running = bool(st.active)
        u = unit(sp.kind)
        short = sp.direction == SHORT
        out: list[str] = []
        for w in warns:
            if w.startswith("現價 ") and "在網格範圍外，" in w and ("開始後會先" in w or "要等價格回到範圍內" in w):
                head = w.split("，", 1)[0]
                if running:
                    out.append(f"{head}；網格在跑：存檔後照新設定掛單")
                    continue
                need = self._pv_need(sp, gid, price, info)
                if need is None:
                    out.append(w)
                elif need > 0:
                    out.append(f"{head}，開始後會先{'賣出' if short else '買進'} {need} {u}")
                elif need < 0:
                    out.append(f"{head}，開始後會先{'買回' if short else '賣出'} {-need} {u}")
                elif "要等價格回到範圍內" in w:
                    out.append(w)
                else:
                    out.append(head)
                continue
            if w == "現價已經在停損價外側，現在不能開始" and running:
                out.append("現價已經在停損價外側：存檔後會馬上停損出場")
                continue
            out.append(w)
        return out

    def _pv_need(self, sp: Any, gid: str, price: Any, info: Any) -> int | None:
        """試算用的 need＝Q(cell(p))−q（q＝這個網格帳本現在的部位）；算不出來 None。"""
        rule = specmod.rule_of(sp, info)
        if rule is None or price is None:
            return None
        try:
            levels = core.build_levels(sp, rule)
        except core.GridError:
            return None
        q = self._q_of(gid) if gid in self._led else 0
        return core.target(sp, core.cell(levels, price, sp.direction)) - q

    def api_preview(self, spec: Any = None) -> dict:
        sp = specmod.from_dict(spec if isinstance(spec, dict) else {})
        info = self._pv_contract(sp)
        price = self._pv_price(sp, info)
        errs, warns = specmod.validate(sp, info, price)
        mine = sp.id if (sp.id and sp.id in self._led and sp.id in self._grids) else ""
        warns = self._fix_warns(sp, warns, mine, price, info)
        out: dict[str, Any] = {"ok": not errs, "errors": errs, "warnings": warns}
        for gid, other in self._grids.items():
            if gid != sp.id and other.kind == sp.kind and other.code == sp.code and sp.code:
                warns.append(f"同一檔已經有網格 LG{gid}：兩個網格的部位會一起算帳上的量")
                break
        rule = specmod.rule_of(sp, info)
        if rule is None:
            return out
        try:
            levels = core.build_levels(sp, rule)
        except core.GridError:
            return out
        q = self._q_of(sp.id) if sp.id and sp.id in self._led else 0
        pv_sp = self._fill_spec(mine, sp) if mine else sp     # 建立過的網格：重新開始照現價補（不再等 X）
        pv = core.preview(pv_sp, levels, price, q, info)
        if mine and self._led[mine].active:
            pv["first_text"] = "網格在跑：存檔後照新設定掛單"
        elif sp.direction == SHORT and isinstance(pv.get("need"), int) and pv["need"] < 0:
            pv["first_text"] = f"開始後會先買回 {-pv['need']} {pv['unit']}"   # 跟開始的確認框同一個說法
        out.update({
            "levels": [{"k": x["k"], "price": _s(x["price"]), "target": x["target"]} for x in pv["levels"]],
            "step": _s(pv["step"]), "step_max": _s(pv["step_max"]), "step_money": _money(pv["step_money"]),
            "price": _s(pv["price"]), "cell": pv["cell"], "target": pv["target"], "q_max": pv["q_max"],
            "need": pv["need"], "first_text": pv["first_text"], "per_grid_money": _money(pv["per_grid_money"]),
            "notional_max": _money(pv["notional_max"]), "money_max": _money(pv["money_max"]),
            "unit": pv["unit"],
        })
        if sp.kind != KIND_STOCK:
            out.pop("money_max", None)
        return out

    def _product_change_problem(self, gid: str, old: Any, new: Any) -> str:
        """網格帳本還有部位、或還有掛著／路上的單：不能換商品、月份或方向（帳本的部位是舊商品的）。"""
        ch = [k for k in ("code", "month", "direction") if getattr(old, k) != getattr(new, k)]
        if not ch:
            return ""
        q = self._q_of(gid)
        if q != 0:
            return f"網格還有 {q} {unit(old.kind)}部位：先出清或重設帳本，才能換商品、月份或方向"
        if self._grid_orders(gid, live_only=True):
            return "網格還有掛著或在路上的單：等它們結束（或先停止網格）再換商品、月份或方向"
        return ""

    def _stop_would_hit(self, gid: str, sp: Any, now: dt.datetime) -> bool:
        """照這份設定，下一輪停損會不會馬上觸發（跟 _stop_check 用一樣的價格：這一輪的最低／最高、最新成交）。"""
        if not sp.stop_on or sp.stop_price is None or self._exr_blocks_stop(gid):
            return False
        info = self._info_of(gid)
        ph = self._phase(gid, now)
        w = ph.window
        if info is None or w is None or not self._trading(ph):
            return False
        for code in self._stop_codes(gid):
            m = self._mkt.get(code)
            low = high = last = None
            if m is not None and m.last_ts is not None and m.last_ts >= w.open:
                low, high, last = m.low, m.high, m.last
            elif code == info.code and m is not None and m.snap_at is not None \
                    and (now - m.snap_at).total_seconds() <= 120:
                last = info.reference
            if guard.stop_hit(sp.direction, sp.stop_price, low, high, last):
                return True
        return False

    def _save_stop_ask(self, gid: str, sp: Any, confirm: Any) -> dict | None:
        """在跑的網格存檔：新設定開著停損、而且現價已經在停損價外側 → 先確認（存檔後會馬上停損出場）。不用問 → None。"""
        st = self._led[gid]
        if not st.active or st.stop is not None or not self._stop_would_hit(gid, sp, self._clock()):
            return None
        sig = self._spec_sig(sp)
        if self._token_ok(confirm, "save", gid, spec=sig) is not None:
            return None
        u = unit(sp.kind)
        q = self._q_of(gid)
        keep_left = guard.stop_keep_left(sp)
        out = max(0, q - keep_left)
        side = BUY if sp.direction == SHORT else SELL
        how = "一定成交的送法" if sp.stop_how == "sure" else f"照送單價格（{self._px_text(sp, side)}）"
        word = "漲到" if sp.direction == SHORT else "跌到"
        lines = [f"存檔後會馬上停損出場 {out} {u}（送法：{how}）" if out > 0
                 else "存檔後會馬上停損：網格停止（網格部位不用出）",
                 f"現價已經{word}停損價 {dnorm(sp.stop_price)} 外側",
                 "先刪掉這個網格掛著的單，出完網格就停止"]
        if keep_left and out > 0:
            lines.append(f"保留的 {keep_left} {u}留著")
        if self._ctx is not None and self._ctx["env"] == "prod":
            lines.append("這是正式環境：送出的委託都會真的成交")
        return self._need("save", gid, f"存檔 LG{gid}？", lines, spec=sig)

    def api_save_grid(self, spec: Any = None, confirm: Any = None) -> dict:
        if self._ctx is None:
            return {"ok": False, "id": None, "errors": ["還沒連上網頁版：要先登入，網格才知道是哪個帳戶的"]}
        if not isinstance(spec, dict):
            return {"ok": False, "id": None, "errors": ["沒有收到網格設定"]}
        sp = specmod.from_dict(spec)
        gid = sp.id
        old = self._grids.get(gid) if gid else None
        if gid and old is None:
            return {"ok": False, "id": gid, "errors": ["沒有這個網格（可能已經刪掉了）"]}
        info = self._pv_contract(sp)
        price = self._pv_price(sp, info)
        errs, warns = specmod.validate(sp, info, price)
        if old is not None:
            st = self._led[gid]
            rolling = self._roll_locked(st)              # 轉倉已經開始（兩腳在送）才鎖到期設定；等條件時可以改
            errs += specmod.edit_problems(old, sp, running=st.active, rolling=rolling)
            if sp.kind != old.kind:
                errs.append("商品種類不能改：請另外新增一個網格")
            else:
                bad = self._product_change_problem(gid, old, sp)
                if bad:
                    errs.append(bad)
            warns = self._fix_warns(sp, warns, gid, price, info)
        if errs:
            return {"ok": False, "id": gid or None, "errors": errs, "warnings": warns}
        if old is not None:
            ask = self._save_stop_ask(gid, sp, confirm)
            if ask is not None:
                return ask
        if not gid:
            gid = f"{self._next_id:04d}"
            self._next_id += 1
            sp.id = gid
            self._led[gid] = GridState(id=gid)
        st = self._led[gid]
        if old is not None and specmod.diff_needs_stop(old, sp) and not self._grid_orders(gid, live_only=True):
            if self._q_of(gid) == 0:
                st.held_code = ""            # 換了商品或月份：下次開始重新找合約
            st.established = False
            st.initial = None
        self._grids[gid] = sp
        st.blocked, st.retry, st.cut = {}, {}, 0          # 存檔更新清掉封鎖
        if old is not None:
            self._token_drop(gid=gid)                       # 設定改了：之前的確認都不算
            if not (st.stop is not None and st.stop.get("state") in ("cancel", "exit")):
                # 停損完成、卡住的提醒：設定改過了就收掉（狀態另外照新設定寫）；停損出場中的提醒留著
                self._alerts = [a for a in self._alerts if not (a.get("grid") == gid and str(a.get("key", "")).startswith(
                    ("stop:", "stuck:")))]
        self._led_dirty = True
        try:
            self._save_grids_now()
            self._save_ledger_now()
        except StoreError as e:
            return {"ok": False, "id": gid, "errors": [f"存檔失敗：{e}"]}
        return {"ok": True, "id": gid, "errors": [], "warnings": warns, "msg": "存好了"}

    def api_delete_grid(self, id: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        if st.active or self._q_of(gid) != 0 or self._grid_orders(gid, live_only=True):
            return {"ok": False, "error": "執行中或還有部位的網格不能刪：先停止、出清（或重設帳本）"}
        self._grids.pop(gid, None)
        self._led.pop(gid, None)
        self._token_drop(gid=gid)
        self._alerts = [a for a in self._alerts if a.get("grid") != gid]
        self._release_subs()                             # 沒有網格要的代號：行情放掉
        try:
            self._save_grids_now()
            self._save_ledger_now()
        except StoreError as e:
            return {"ok": False, "error": f"存檔失敗：{e}"}
        return {"ok": True, "msg": "刪掉了"}

    def _held_mismatch(self, gid: str, sp: Any, info: Any) -> str:
        """帳本記的部位是哪一檔（held_code）跟設定的商品對不上（例：舊版存檔時沒擋換商品）→ 不准開始的原因。"""
        st = self._led[gid]
        held = (st.held_code or "").strip().upper()
        if not held:
            return ""
        if sp.kind == KIND_FUTURE:
            root = ""
            if info is not None and str(getattr(info, "code", "") or "").strip().upper() == held:
                root = str(getattr(info, "root", "") or "").strip().upper()
            root = sessions.norm_root(root or held[:-2])
            if not root or root == sp.root:
                return ""
        elif held == (sp.code or "").strip().upper():
            return ""
        return (f"網格帳本記的部位是 {held}，跟設定的商品不一樣：先出清或重設帳本，才能換商品"
                f"（網格現在記 {self._q_of(gid)} {unit(sp.kind)}）")

    @staticmethod
    def _close_now_qty(sp: Any, levels: list, q: int, p: Any, up: Any, dn: Any, n: int) -> int:
        """開始後要先平掉的 n 口裡，有幾口是會立即成交的格子單（做多：格價低於現價的賣單；做空鏡像）。"""
        try:
            pl = core.plan(sp, levels, q, p, up, dn)
        except Exception:  # noqa: BLE001
            return 0
        k = sum(w.qty for w in pl.orders if w.oc == CLOSE and w.imm)
        return max(0, min(int(n), int(k)))

    def api_start_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        if st.active:
            return {"ok": True, "msg": "網格已經在跑了"}
        if st.paused is not None and st.paused.get("kind") == "journal":
            return {"ok": False, "error": JOURNAL_BAD_TEXT}
        if self._broker is None or not self._connected:
            return {"ok": False, "error": "還沒連上（正式環境要先按「確認連正式環境」），連上後才能開始"}
        if st.stop is not None and st.stop.get("state") in ("done", "stuck", "cancel", "exit"):
            if st.stop.get("state") in ("cancel", "exit"):
                return {"ok": False, "error": "停損出場還沒做完"}
            if st.stop_spec == specmod.to_dict(sp):
                return {"ok": False, "error": "已經停損：要先改設定或按「重設」才能重新開始"}
        if st.exit is not None:
            return {"ok": False, "error": "出清還沒做完"}
        now = self._clock()
        live = self._grid_orders(gid, live_only=True)
        if self._q_of(gid) == 0 and not live and (sp.kind == KIND_FUTURE
                                                  or (st.held_code or "").strip().upper() != sp.code.strip().upper()):
            st.held_code = ""                          # 沒有部位、沒有單：照設定重新找（股票換了代號也一樣）
        info = self._fetch_contract(gid, now, need_today=False)
        self._phase(gid, now)                       # 這個時段（讀帳上部位要知道是不是這個時段第一次讀）
        if info is None:
            why = "；".join(self._gnotes.get(gid, [])) or "查不到合約資料"
            return {"ok": False, "error": f"先不開始：{why}"}
        bad = self._held_mismatch(gid, sp, info)
        if bad:
            return {"ok": False, "error": bad}
        errs, _w = specmod.validate(sp, info, None)
        if errs:
            return {"ok": False, "error": "設定有錯：" + "；".join(errs)}
        self._quote(gid, now, force=True)
        p = self._price(gid, now)
        if p is None:
            return {"ok": False, "error": "還沒有現價，等一下再開始"}
        if sp.stop_on and guard.stop_blocks_start(sp.direction, sp.stop_price, p):
            return {"ok": False, "error": "現價已經在停損價外側，現在不能開始"}
        levels, rule, why = self._levels(gid)
        if levels is None:
            return {"ok": False, "error": why}
        u = unit(sp.kind)
        short = sp.direction == SHORT
        open_word, close_word = ("賣出", "買回") if short else ("買進", "賣出")
        q = self._q_of(gid)
        built = self._built(st) or st.established       # 建立過：照現價補（跟啟動就補一樣），不再算帳上、不再等 X
        fsp = dc_replace(sp, fill_when="now", source="own") if built else sp
        ssig = self._spec_sig(sp)
        tok = self._token_get(confirm, "start", gid, spec=ssig)
        if confirm and tok is None:
            self._token_drop(confirm)                  # 對不上（換了帳戶、改了設定、過期）：照現在的重新確認
        lines: list[str] = []
        c = 0
        counting = sp.source == "account" and sp.fill_when == "now" and not built
        if counting:
            c = tok["data"].get("c") if tok else None
            if c is None:
                rows = self._read_positions(sp.kind, now, "開始網格")
                if rows is None:
                    return {"ok": False, "error": "讀不到帳上部位：部位來源選「帳上原有的算進來」要先讀得到帳上部位才能開始"}
                same, others, mine, room = self._acct_room(gid, rows)
                k = core.cell(levels, p, sp.direction)
                c = core.account_take(sp.source_qty, room, 0, core.target(sp, k))
                word = "空單" if short else ("多單" if sp.kind == KIND_FUTURE else "庫存")
                has = f"、這個網格已經有 {mine} {u}" if mine else ""
                lines.append(f"帳上同方向的{word}有 {same} {u}，本模組其他網格占 {others} {u}{has}，"
                             f"算進網格 {c} {u}；多的不碰")
        elif sp.source == "account" and sp.fill_when == "price" and not built:
            lines.append(f"帳上原有的等價格{'漲' if short else '跌'}到 {dnorm(sp.fill_price)} 那一刻才算進網格")
        info_up, info_dn = info.limit_up, info.limit_down
        init = core.initial_order(fsp, levels, rule, q + int(c or 0), p, info_up, info_dn)
        need = 0 if init.wait else int(init.need)       # <0＝開始後會先平掉這麼多（停止後改了結構欄位）
        if tok is not None and tok["sig"].get("need") != need:
            self._token_drop(confirm)                  # 確認之後價格跨格、部位變了：照現在的口數重新確認
            return self.api_start_grid(id=gid)
        mult = core.multiplier(sp, info) or Decimal(1)
        reasons = []
        if self._ctx["env"] == "prod" and not st.prod_ok:
            reasons.append("prod")
        if need > 0 and core.big_start(fsp, levels, p, need):
            reasons.append("big")
        if need < 0:
            reasons.append("close")                    # 一開始就要先平倉（做多賣出、做空買回）：一律確認
        if sp.source == "account":
            reasons.append("account")
        if reasons and tok is None:
            if need > 0:
                if fsp.fill_when == "price":
                    lines.insert(0, f"{'漲' if short else '跌'}到 {dnorm(init.price)} 才{open_word} {need} {u}（限價）")
                    amt = need * (init.price or p) * mult
                else:
                    lines.insert(0, f"開始後會先{open_word} {need} {u}（價格參照：{self._px_text(sp, 'Sell' if short else 'Buy')}）")
                    amt = need * p * mult
                lines.insert(1, f"約 {_fmt_money(amt)} 元（未扣手續費與稅）")
            elif need < 0:
                n = -need
                kk = self._close_now_qty(fsp, levels, q + int(c or 0), p, info_up, info_dn, n)
                lines.insert(0, f"開始後會先{close_word} {n} {u}（其中 {kk} {u}會立即成交；價格參照：格價限價）")
                lines.insert(1, f"約 {_fmt_money(n * p * mult)} 元（未扣手續費與稅）")
            else:
                lines.insert(0, "開始後不用先買賣，直接照格價掛單")
            if "big" in reasons:
                lines.append("現價在網格範圍外、或一開始要補的量很大：會一次成交很多")
            if sp.kind == KIND_STOCK:
                lines.append("當天買又賣：帳戶要簽現股當沖，或帳上有夠的庫存")
            if "prod" in reasons:
                lines.append("這是正式環境：送出的委託都會真的成交")
            return self._need("start", gid, f"開始 LG{gid}？", lines, {"c": c}, spec=ssig, need=need)
        if tok is not None:
            self._token_drop(confirm)
        # 開始
        st.active = True
        st.ever_started = True
        st.started_at = iso(now)
        st.paused = None
        st.established = False
        st.initial = None
        st.exit = None
        if st.stop is not None and st.stop.get("state") in ("done", "stuck"):
            st.stop = None
        st.extra.pop("cancel_all", None)
        for k in ("expired", "expired_text", "refill"):     # 到期停止、換月補回的記號：重新開始照 §6 補
            st.extra.pop(k, None)
        if isinstance(st.roll, dict) and st.roll.get("state") in expiry.ROLL_END_PHASES:
            st.roll = None                                 # 轉倉卡住、到期停止過：這個月份重新看（帳上沒有的不會轉）
        if isinstance(st.settle, dict) and st.settle.get("state") in ("done", "refill"):
            st.settle = None
        if built:
            st.extra["built"] = True                       # 舊帳本只有 established 的：記下來（重設帳本才清）
        if counting:
            if c:
                st.sod += int(c)
                st.counted += int(c)
            st.extra["counted_done"] = True
        # 跌到 X 才補＋帳上原有的：counted_done 到 X 那一刻才設；已經算過的不改回 False（停止再開始不重算帳上）
        if self._ctx["env"] == "prod":
            st.prod_ok = True
        self._alerts = [a for a in self._alerts if not (a.get("grid") == gid and str(a.get("key", "")).startswith(
            ("stop:", "stuck:", "exit:", "run:", "pause:")))]
        rec = self._pos.get(sp.kind)
        if rec is not None and (now - rec["at"]).total_seconds() <= 120:
            self._apply_positions(sp.kind, now)          # 剛讀過（確認框那一次）：用那一次的讀數做 G2／G3
        else:
            self._read_positions(sp.kind, now, "開始網格")
        self._led_dirty = True
        try:
            self._save_ledger_now()
        except StoreError as e:
            st.active = False
            return {"ok": False, "error": f"帳本存不進去，沒有開始：{e}"}
        self._log(f"LG{gid} 開始（網格部位 {self._q_of(gid)} {u}）")
        if sp.kind == KIND_STOCK:
            return {"ok": True, "msg": "開始了；提醒：當天買又賣，帳戶要簽現股當沖，或帳上有夠的庫存"}
        return {"ok": True, "msg": "開始了"}

    def api_stop_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        now = self._clock()
        stopping = st.stop is not None and st.stop.get("state") in ("cancel", "exit")
        if stopping or st.exit is not None:
            # 停損出場中、出清中按停止＝放棄沒出完的部位：先確認，寫清楚剩幾口不會出
            if self._token_ok(confirm, "stop", gid, spec=self._spec_sig(sp)) is None:
                u = unit(sp.kind)
                q = self._q_of(gid)
                if stopping:
                    left = int(st.stop.get("keep_left", guard.stop_keep_left(sp)) or 0)
                    head = f"停損出場還沒做完：剩 {max(0, q - left)} {u}不會出，要自己處理"
                else:
                    head = f"出清還沒做完：剩 {max(0, q - max(0, int(sp.keep)))} {u}不會出，要自己處理"
                return self._need("stop", gid, f"停止 LG{gid}？", [head, "掛著的單會刪掉、網格停止，部位留在帳上"],
                                  spec=self._spec_sig(sp))
        if stopping:
            self._stop_stuck(gid, "停損出場被你停止了，剩下的部位請自己處理", now)
        self._roll_abort(st, "轉倉中被停止了：兩個月份的部位請自己核對")
        st.active = False
        st.initial = None
        st.exit = None
        st.extra["cancel_all"] = True
        jbad = st.paused is not None and st.paused.get("kind") == "journal"
        if st.paused is not None and not jbad:           # 委託紀錄讀不到的暫停：停止解不掉（要核對後重設帳本）
            self._unpause(gid)
        self._led_dirty = True
        self._release_subs()                             # 停止了：沒有網格要的代號，行情放掉（再開始時補訂）
        self._log(f"LG{gid} 停止（掛著的單刪掉，部位留著）")
        if jbad:
            return {"ok": True, "msg": f"停止了：掛著的單會刪掉，部位留著；{JOURNAL_BAD_TEXT}"}
        return {"ok": True, "msg": "停止了：掛著的單會刪掉，部位留著"}

    def api_resume_grid(self, id: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        if st.paused is None:
            if st.active and st.initial and st.initial.get("stopped"):
                st.initial = None
                self._led_dirty = True
                return {"ok": True, "msg": "繼續補部位：照現價重新算"}
            return {"ok": True, "msg": "網格沒有暫停"}
        kind = st.paused.get("kind")
        if kind == "exr":                                # 除權息：「繼續」＝確認（自動更正的用更正後的格價）
            return self._exr_ack(gid, "resume")
        if kind == "g2":
            return {"ok": False, "error": "帳上這個月份還有反方向部位：要讀到它消失才會自動恢復（可以按「重新讀帳上部位」）"}
        if kind == "journal":
            return {"ok": False, "error": "委託紀錄讀不到，不能繼續：請先核對券商那邊的委託與部位，停止網格後按「重設帳本」"}
        if kind == "g3":
            st.acct_ack = max(0, int(st.paused.get("gap") or 0))
        if st.initial and st.initial.get("stopped"):
            st.initial = None
        self._unpause(gid, "繼續")
        return {"ok": True, "msg": "繼續了"}

    def api_exit_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        if self._broker is None or not self._connected:
            return {"ok": False, "error": "還沒連上，不能出清"}
        if st.stop is not None and st.stop.get("state") in ("cancel", "exit"):
            return {"ok": False, "error": "停損出場中"}
        if st.exit is not None:
            return {"ok": False, "error": "已經在出清了"}
        keep = max(0, int(sp.keep))
        q = self._q_of(gid)
        out = max(0, q - keep)
        u = unit(sp.kind)
        if out <= 0:
            return {"ok": False, "error": f"網格沒有可以出清的部位（保留的 {keep} {u}不出）"}
        if self._token_ok(confirm, "exit", gid, spec=self._spec_sig(sp)) is None:
            side = "Buy" if sp.direction == SHORT else "Sell"
            p = self._price(gid, self._clock())
            mult = core.multiplier(sp, self._info_of(gid)) or Decimal(1)
            lines = [f"出場 {out} {u}（保留的 {keep} {u}留著）", f"價格參照：{self._px_text(sp, side)}"]
            if p is not None:
                lines.append(f"約 {_fmt_money(out * p * mult)} 元")
            lines.append("先刪掉這個網格掛著的單，出完網格就停止")
            if self._ctx["env"] == "prod":
                lines.append("這是正式環境：送出的委託都會真的成交")
            return self._need("exit", gid, f"出清 LG{gid} 的網格部位？", lines, spec=self._spec_sig(sp))
        st.exit = {"state": "cancel", "at": iso(self._clock()), "run": None}
        st.initial = None
        self._roll_abort(st, "出清，轉倉中止（兩個月份的部位各自出場）")
        self._led_dirty = True
        self._log(f"LG{gid} 出清（{out} {u}）")
        return {"ok": True, "msg": "出清的單會照送單價格送出"}

    def api_reset_grid(self, id: Any = None, confirm: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        if st.active or (st.stop is not None and st.stop.get("state") in ("cancel", "exit")) or st.exit is not None:
            return {"ok": False, "error": "要先停止網格才能重設"}
        if self._grid_orders(gid, live_only=True):
            return {"ok": False, "error": "還有委託在路上（送單中、掛著或結果不明），等它們結束再重設"}
        q = self._q_of(gid)
        u = unit(sp.kind)
        jbad = st.paused is not None and st.paused.get("kind") == "journal"
        if self._token_ok(confirm, "reset", gid, spec=self._spec_sig(sp)) is None:
            lines = [f"網格記的部位歸 0（現在 {q} {u}）", "帳上的部位不會動，也不會送單"]
            if jbad:
                lines.insert(0, "讀不到的委託紀錄裡可能還有掛在券商的單，請先到下單畫面核對、刪掉")
                lines.append("讀不到的委託紀錄另存一份備份，之後的委託寫進新的紀錄")
            return self._need("reset", gid, f"重設 LG{gid} 的帳本？", lines, spec=self._spec_sig(sp))
        if jbad:
            why = self._set_aside_journal(st.sod_sid)
            if why:
                return {"ok": False, "error": f"讀不到的委託紀錄另存備份失敗，沒有重設：{why}"}
        st.sod -= q
        st.established = False
        st.initial = st.exit = st.stop = st.stop_spec = None
        st.blocked, st.retry = {}, {}
        st.cut = st.counted = st.acct_ack = 0
        st.paused = None
        st.held_code = "" if sp.kind == KIND_FUTURE else st.held_code
        for k in ("counted_done", "built", "pos_retry_at", "pos_fail_at", "pos_budget_sid"):
            st.extra.pop(k, None)                      # 建立過的記號只有重設帳本才清
        for k in ("expired", "expired_text", "refill", "held_ltd_code", "held_ltd", "roll_last"):
            st.extra.pop(k, None)
        st.roll = st.settle = None                     # 轉倉、結算換月的紀錄也歸 0（帳本歸 0 就沒有兩個月份的口數）
        st.pnl = {}
        self._alerts = [a for a in self._alerts if a.get("grid") != gid]
        self._led_dirty = True
        try:
            self._save_ledger_now()
        except StoreError as e:
            return {"ok": False, "error": f"存檔失敗：{e}"}
        return {"ok": True, "msg": "帳本歸 0 了"}

    def api_calibrate(self, id: Any = None, q: Any = None) -> dict:  # noqa: A002
        gid, sp, st, err = self._g_or_err(id)
        if err:
            return err
        try:
            n = int(str(q).strip())
        except (TypeError, ValueError):
            n = -1
        if isinstance(q, bool) or n < 0:
            return {"ok": False, "error": "要填 0 以上的整數"}
        cur = self._q_of(gid)
        st.sod += n - cur
        st.acct_ack = 0
        if st.paused is not None and st.paused.get("kind") in ("g3", "from_bak"):
            self._unpause(gid, "校正部位")
        self._led_dirty = True
        try:
            self._save_ledger_now()
        except StoreError as e:
            st.sod -= n - cur
            return {"ok": False, "error": f"存檔失敗：{e}"}
        return {"ok": True, "msg": f"網格部位改成 {n} {unit(sp.kind)}"}

    def api_alert_action(self, alert_id: Any = None, action: Any = None) -> dict:
        aid = str(alert_id or "")
        a = next((x for x in self._alerts + self._galerts if x.get("id") == aid), None)
        if a is None or action not in [b.get("id") for b in a.get("actions") or []]:
            return {"ok": False, "error": "這個提醒已經處理過了"}
        kind = str(a.get("kind") or "")
        gid = str(a.get("grid") or "")
        now = self._clock()
        if action == "ok":
            self._drop_alert(aid)
            return {"ok": True}
        if kind.startswith("pause:") and gid in self._led:
            pk = kind.split(":", 1)[1]
            st = self._led[gid]
            sp = self._grids[gid]
            if pk == "foreign":
                if action == "mine":
                    p = st.paused if isinstance(st.paused, dict) and st.paused.get("kind") == "foreign" else {}
                    n = None
                    try:
                        if p.get("close") is not None:
                            n = int(p.get("close"))
                        elif self._foreign.get(gid) is not None:
                            n = int(self._foreign[gid].get("close") or 0)
                    except (TypeError, ValueError):
                        n = None
                    if n is None or n < 0:            # 讀不到要扣幾口：不能當成 0
                        return {"ok": False, "error": "讀不到這次要從網格扣掉幾口：請用「校正部位」把網格部位改成實際的口數"}
                    cur = self._q_of(gid)
                    new = max(0, cur - n)
                    st.sod -= cur - new
                    self._unpause(gid, f"別人的成交是自己下的：網格部位扣掉 {cur - new}")
                    self._led_dirty = True
                    return {"ok": True, "msg": f"網格部位扣掉 {cur - new} {unit(sp.kind)}，繼續了"}
                self._unpause(gid, "別人的成交跟網格無關：繼續")
                return {"ok": True, "msg": "繼續了"}
            if pk == "g3":
                if action == "calibrate":
                    avail = int((st.paused or {}).get("avail") or 0)
                    st.sod += avail - self._q_of(gid)
                    st.acct_ack = 0
                    self._unpause(gid, "校正部位")
                    self._led_dirty = True
                    return {"ok": True, "msg": f"網格部位改成 {avail} {unit(sp.kind)}"}
                st.acct_ack = max(0, int((st.paused or {}).get("gap") or 0))
                self._unpause(gid, "接受差距")
                return {"ok": True, "msg": "接受差距：差距變大才會再停"}
            if pk == "exr":
                return self._exr_ack(gid, str(action))
            if pk == "g2":
                rows = self._read_positions(sp.kind, now, "手動讀", manual=True)
                if rows is None:
                    return {"ok": False, "error": "讀不到帳上部位"}
                left = (st.paused or {}).get("kind")
                return {"ok": True, "msg": "讀好了" + ("：反方向部位還在" if left == "g2" else
                                                     "：反方向部位沒有了，之前的暫停還要處理" if left else "：網格恢復了")}
            if pk == "manual" and action == "stop":
                return self.api_stop_grid(gid)
            return self.api_resume_grid(gid)
        self._drop_alert(aid)
        return {"ok": True}

    def _drop_alert(self, aid: str) -> None:
        self._alerts = [x for x in self._alerts if x.get("id") != aid]
        self._galerts = [x for x in self._galerts if x.get("id") != aid]
        self._led_dirty = True

    def api_read_positions(self, kind: Any = None) -> dict:
        if kind not in (KIND_STOCK, KIND_FUTURE):
            return {"ok": False, "error": "要說是證券還是期貨"}
        if self._broker is None or not self._connected:
            return {"ok": False, "error": "還沒連上"}
        rows = self._read_positions(kind, self._clock(), "手動讀", manual=True)
        if rows is None:
            return {"ok": False, "error": "讀不到帳上部位（看紀錄裡的原因）"}
        lines = []
        for gid, sp in sorted(self._grids.items()):
            st = self._led[gid]
            if sp.kind != kind or not st.held_code:
                continue
            net = guard.net_of(rows, st.held_code, kind)
            lines.append(f"LG{gid} {st.held_code}：帳上淨 {net} {unit(kind)}，網格記 {self._q_of(gid)}")
        word = "證券" if kind == KIND_STOCK else "期貨"
        return {"ok": True, "msg": f"讀好了：{word}帳上部位", "lines": lines}

    def api_query_margin(self) -> dict:
        b = self._broker
        if b is None or not self._connected:
            return {"ok": False, "error": "還沒連上"}
        try:
            r = b.account_quotas([KIND_FUTURE], manual=True)
        except TypeError:
            r = b.account_quotas(kinds=[KIND_FUTURE], manual=True)
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": f"查保證金失敗：{e}"}
        if not isinstance(r, dict) or r.get("paper"):
            return {"ok": True, "lines": ["這個連線沒有保證金資料（紙上撮合）"]}
        fu = r.get("future")
        if not fu:
            return {"ok": True, "lines": [r.get("error") or "沒有期貨帳戶"]}
        if not fu.get("ok"):
            return {"ok": False, "error": fu.get("error") or "查保證金失敗"}
        names = {"equity": "權益數", "equity_amount": "權益總值", "available_margin": "可用保證金",
                 "initial_margin": "原始保證金", "maintenance_margin": "維持保證金", "risk_indicator": "風險指標",
                 "margin_call": "追繳金額"}
        lines = []
        for k, label in names.items():
            v = fu.get(k)
            if v not in (None, ""):
                lines.append(f"{label} {v}" if k == "risk_indicator" else f"{label} 約 {_fmt_money(v)} 元")
        return {"ok": True, "lines": lines or ["券商沒有回保證金資料"]}

    def api_get_settings(self) -> dict:
        return {"ok": True, "settings": specmod.settings_to_dict(self._settings)}

    def api_set_settings(self, settings: Any = None) -> dict:
        if not isinstance(settings, dict):
            return {"ok": False, "error": "沒有收到設定"}
        cur = specmod.settings_to_dict(self._settings)
        merged = dict(cur)
        for k in cur:
            if k in settings:
                merged[k] = settings[k]
        s = specmod.settings_from_dict(merged)
        for k in cur:
            if k in settings and getattr(s, k) != settings[k] and str(getattr(s, k)) != str(settings[k]).strip():
                return {"ok": False, "error": f"{specmod.SETTINGS_LABEL.get(k, k)}要是整數"}
        errs = specmod.validate_settings(s)
        if errs:
            return {"ok": False, "error": "；".join(errs)}
        old = self._settings
        self._settings = s
        try:
            self._save_settings()
        except StoreError as e:
            self._settings = old
            return {"ok": False, "error": f"存檔失敗：{e}"}
        self._budget.configure(specmod.settings_to_dict(s))
        return {"ok": True, "settings": specmod.settings_to_dict(s), "msg": "設定存好了"}

    def api_confirm_prod(self) -> dict:
        if self._prod_ok:                       # 畫面還沒換掉的舊橫幅又按了一次：不重記
            return {"ok": True, "msg": "已經確認過了" + ("" if self._connected else "：正在連正式環境")}
        self._prod_ok = True
        self._next_connect_at = None
        web = self._web or {}
        if web.get("logged_in") and web.get("env") == "prod" and not self._connected:
            self._conn_text = "正在連正式環境…"
        self._log("使用者確認連正式環境")
        return {"ok": True, "msg": "確認了：正在連正式環境"}

    def api_export_log(self) -> dict:
        """把這幾天的紀錄打包成 zip（日誌、模組設定、帳務計數、這個帳戶的網格／帳本／委託紀錄）。不含金鑰與任何 .txt。"""
        now = self._clock()
        out_dir = self._data / "export"
        out_dir.mkdir(parents=True, exist_ok=True)
        path = out_dir / f"{APP_ZH}紀錄_{now:%Y%m%d-%H%M%S}.zip"
        files: list[tuple[Path, str]] = []
        logs = self._data / "logs"
        if logs.is_dir():
            for p in sorted(logs.glob("*.log"))[-EXPORT_LOG_DAYS:]:
                files.append((p, f"logs/{p.name}"))
        for name in ("settings.json", "budget.json"):
            p = self._data / name
            if p.is_file():
                files.append((p, name))
        if self._ctx is not None:
            sdir = self._sdir()
            for name in ("grids.json", "ledger.json"):
                p = sdir / name
                if p.is_file():
                    files.append((p, f"state/{name}"))
            cut = (now.date() - dt.timedelta(days=5)).isoformat()
            for p in sorted(sdir.glob("journal_*.json")):
                if p.name[len("journal_"):][:10] >= cut:
                    files.append((p, f"state/{p.name}"))
        try:
            with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as z:
                z.writestr("說明.txt", f"{APP_ZH} v{VERSION} 紀錄（{iso(now)}）：不含金鑰、帳號只有遮碼。\n")
                for p, arc in files:
                    try:
                        z.write(p, arc)
                    except OSError:
                        continue
        except OSError as e:
            return {"ok": False, "error": f"打包失敗：{e}"}
        return {"ok": True, "path": str(path), "msg": f"存好了：{path}"}

    # ── 快照（§13） ───────────────────────────────────────────────────────

    def _publish(self, now: dt.datetime) -> None:
        try:
            snap = self._build_snapshot(now)
        except Exception as e:  # noqa: BLE001
            self._log(f"快照出錯：{type(e).__name__}：{e}", "error")
            return
        with self._snap_lock:
            self._snap = snap

    def _build_snapshot(self, now: dt.datetime) -> dict:
        web = self._web or {}
        logged = bool(web.get("logged_in"))
        env = self._ctx["env"] if self._ctx is not None else (web.get("env") if logged else None)
        need_prod = bool(logged and web.get("env") == "prod" and not self._prod_ok)
        acc = dict(self._accounts) if self._connected else dict(web.get("accounts") or {})
        accounts = {"stock": acc.get("stock"), "future": acc.get("future")}
        b = self._budget.snapshot()
        budget = {k: b.get(k) for k in ("mine", "mine_cap", "total", "total_partial", "total_stop", "auto_off", "text")}
        if self._budget_note and b.get("auto_off"):
            budget["text"] = b.get("text")
        fut_root = next((sp.root for sp in self._grids.values() if sp.kind == KIND_FUTURE), "TXF")
        ss = {"stock": sessions.session_text(sessions.phase(now, KIND_STOCK, "", self._is_trading_day)),
              "future": sessions.session_text(sessions.phase(now, KIND_FUTURE, fut_root, self._is_trading_day))}
        alerts = [{k: a.get(k) for k in ("id", "level", "grid", "text", "actions", "ts")}
                  for a in self._galerts + self._alerts]
        grids = []
        for gid in sorted(self._grids):
            try:
                grids.append(self._grid_view(gid, now))
            except Exception as e:  # noqa: BLE001
                self._log(f"網格 LG{gid} 的畫面資料出錯：{type(e).__name__}：{e}", "error")
        conn = self._conn_text
        if self._connected and self._broker is not None:
            try:
                if not self._broker.is_connected():
                    conn = "券商連線中斷，等接回（先不送單）"
            except Exception:  # noqa: BLE001
                conn = "券商連線中斷，等接回（先不送單）"
        return {"ok": True, "ver": VERSION, "env": env, "connected": bool(self._connected), "conn_text": conn,
                "need_prod_confirm": need_prod, "accounts": accounts, "budget": budget,
                "orders_today": self._count_today(now), "order_cap": int(self._settings.order_cap),
                "subs": {"mine": 2 * len(self._subs & self._needed_codes()), "total": self._subs_total,
                         "cap": int(self._settings.subs_total_cap)},
                "sessions": ss, "alerts": alerts, "grids": grids,
                "settings": specmod.settings_to_dict(self._settings)}

    def _status(self, gid: str) -> tuple[str, str]:
        sp = self._grids[gid]
        st = self._led[gid]
        u = unit(sp.kind)
        s = st.stop or {}
        if s.get("state") in ("cancel", "exit"):
            return "stopped_loss", f"停損出場中（停損價 {s.get('price')}）"
        if s.get("state") == "done":
            if st.stop_spec is not None and st.stop_spec != specmod.to_dict(sp):
                return "stopped", "已停止，可以按開始"         # 停損後設定改過了（例：關掉停損、改了停損價）
            return "stopped_loss", f"已停損（{(s.get('done_at') or s.get('at') or '')[11:16]}），要改設定或重設才能重新開始"
        if s.get("state") == "stuck":
            return "stuck", f"卡住了：{s.get('why') or '請自己處理'}"
        if st.paused and st.paused.get("kind") == "journal" and not st.active:
            return "stuck", f"卡住了：{JOURNAL_BAD_TEXT}"
        r = st.roll if isinstance(st.roll, dict) else {}
        if r.get("state") == "stuck" and not st.active:
            return "stuck", f"轉倉沒有完成：{r.get('reason') or '請自己處理'}"
        if st.extra.get("expired"):
            return "expired", str(st.extra.get("expired_text") or "到期停止")
        if st.exit is not None:
            return ("running" if st.active else "stopped"), "出清中"
        if st.active and st.paused:
            return "paused", f"暫停：{st.paused.get('text') or ''}"
        if st.active:
            if not st.established:
                need = self._need_of(gid)
                return "running", (f"執行中：補部位中（差 {need} {u}）" if need > 0 else "執行中：補部位中")
            return "running", "執行中"
        if not st.ever_started and self._q_of(gid) == 0:
            return "draft", "草稿：還沒開始"
        return "stopped", "已停止"

    def _actions(self, gid: str, status: str) -> list[str]:
        sp = self._grids[gid]
        st = self._led[gid]
        q = self._q_of(gid)
        live = bool(self._grid_orders(gid, live_only=True))
        s = st.stop or {}
        if s.get("state") in ("cancel", "exit") or st.exit is not None:
            return ["stop_grid"]
        if st.paused and st.paused.get("kind") == "journal":   # 委託紀錄讀不到：只給停止、（停止後）重設帳本
            if st.active:
                return ["stop_grid"]
            return [] if live else ["reset_grid"]
        if status == "running":
            return ["stop_grid", "exit_grid", "calibrate", "save_grid"]
        if status == "paused":
            return ["resume_grid", "stop_grid", "exit_grid", "calibrate", "save_grid"]
        if status == "stuck":
            out = ["stop_grid", "save_grid", "calibrate"]
            if not st.active and not live:
                out.append("reset_grid")
            return out
        out = []
        if status != "stopped_loss" or st.stop_spec != specmod.to_dict(sp):
            out.append("start_grid")
        out += ["save_grid", "calibrate"]
        if q > max(0, int(sp.keep)):
            out.append("exit_grid")
        if (q != 0 or st.ever_started or status == "stopped_loss") and not live:
            out.append("reset_grid")
        if q == 0 and not live:
            out.append("delete_grid")
        return out

    def _need_of(self, gid: str) -> int:
        sp = self._grids[gid]
        st = self._led[gid]
        if st.established:
            return 0
        levels, rule, _why = self._levels(gid)
        if levels is None or rule is None:
            return 0
        info = self._info_of(gid)
        p = self._price(gid, self._clock())
        # 跟實際掛的補部位單一致：跌到 X 才補、還沒到 X → 用 X 那一格；建立過、換月補回 → 現價那一格
        init = core.initial_order(self._fill_spec(gid, sp), levels, rule, self._q_of(gid), p,
                                  getattr(info, "limit_up", None), getattr(info, "limit_down", None))
        if init.wait and init.need == 0:
            return 0
        return max(0, int(init.need))

    def _grid_view(self, gid: str, now: dt.datetime) -> dict:
        sp = self._grids[gid]
        st = self._led[gid]
        info = self._info_of(gid)
        u = unit(sp.kind)
        q = self._q_of(gid)
        levels, _rule, lv_why = self._levels(gid)
        p = self._price(gid, now)
        m = self._mkt.get(info.code) if info is not None else None
        book = (m.book or m.snap_book) if m is not None else None
        price = {"last": _s(p), "bid1": _s(book.bid1) if book else None, "ask1": _s(book.ask1) if book else None,
                 "ts": (m.last_ts.strftime("%H:%M:%S") if (m is not None and m.last_ts) else None),
                 "up": _s(getattr(info, "limit_up", None)), "down": _s(getattr(info, "limit_down", None)),
                 "ref": _s(getattr(info, "reference", None))}
        status, status_text = self._status(gid)
        orders = self._grid_orders(gid)
        live = [o for o in orders if self._is_live(o)]
        working = [{"cid": o.cid, "side": o.side, "price": _s(o.price) if o.price_type == "LMT" else None,
                    "price_type": o.price_type, "qty": o.qty, "filled": o.filled, "role": o.role, "state": o.state}
                   for o in live]
        today = now.date().isoformat()
        fills = []
        for sid, j in sorted(self._journals.items()):
            for f in j.fills:
                if f.get("grid") != gid:
                    continue
                t = parse_iso(f.get("ts"))
                if t is None or t.date().isoformat() != today:
                    continue
                fills.append({"ts": f.get("ts"), "side": f.get("side"), "price": f.get("price"),
                              "qty": f.get("qty"), "role": f.get("role")})
        fills.sort(key=lambda f: f.get("ts") or "")
        fills = fills[-FILLS_SHOWN:]
        lv_rows = []
        target = None
        step = None
        if levels:
            k_now = core.cell(levels, p, sp.direction) if p is not None else None
            target = core.target(sp, k_now) if k_now is not None else None
            diffs = [b2 - a2 for a2, b2 in zip(levels, levels[1:])]
            step = _s(min(diffs)) if diffs else None
            for k, lv in enumerate(levels):
                buy = sum(o.remaining for o in live if o.role == "grid" and o.side == BUY and o.price == lv)
                sell = sum(o.remaining for o in live if o.role == "grid" and o.side != BUY and o.price == lv)
                filled = sum(int(f.get("qty") or 0) for f in fills
                             if f.get("role") == "grid" and Decimal(str(f.get("price"))) == lv)
                lv_rows.append({"k": k, "price": _s(lv), "target": core.target(sp, k), "buy": buy, "sell": sell,
                                "filled": filled})
        buys = [o.price for o in live if o.role == "grid" and o.side == BUY and o.price_type == "LMT"]
        sells = [o.price for o in live if o.role == "grid" and o.side != BUY and o.price_type == "LMT"]
        avg, realized = self._pnl_now(gid)
        stop = None
        if sp.stop_on and sp.stop_price is not None:
            s = st.stop or {}
            keep_left = guard.stop_keep_left(sp)
            word = "跌到" if sp.direction != SHORT else "漲到"
            text = (f"{word} {dnorm(sp.stop_price)} 就出場（保留的 {keep_left} {u}留著）" if keep_left
                    else f"{word} {dnorm(sp.stop_price)} 就全部出場")
            if s.get("state") in ("cancel", "exit"):
                text = "停損觸發了，出場中"
            elif s.get("state") == "done":
                text = "已停損"
            elif s.get("state") == "stuck":
                text = f"停損卡住了：{s.get('why') or ''}"
            stop = {"price": _s(sp.stop_price), "keep": specmod.eff_stop_keep(sp), "how": sp.stop_how,
                    "state": s.get("state") or "armed", "text": text}
        expiry_v = self._expiry_view(gid, info, now) if sp.kind == KIND_FUTURE else None
        notes = list(self._gnotes.get(gid, []))
        pi = self._plan_info.get(gid) or {}
        if pi.get("skipped_qty"):
            notes.append(f"漲跌停外的格子這一盤不掛（{pi['skipped_qty']} {u}）")
        if pi.get("excess"):
            notes.append(f"網格部位比最多部位多 {pi['excess']} {u}：多出來的不出")
        if sp.keep:
            notes.append(f"保留 {sp.keep} {u}：網格不{'買回' if sp.direction == SHORT else '賣'}")
        if lv_why:
            notes.append(lv_why)
        product = getattr(info, "name", "") if info is not None else ""
        month_text = ""
        if sp.kind == KIND_FUTURE and info is not None and getattr(info, "delivery_month", ""):
            month_text = catalog.month_label(info.delivery_month, now.date())
        if sp.kind == KIND_FUTURE:
            # 合約名稱常帶月份（「臺股期貨 202612」「臺股期貨12」）：月份另外寫，名稱用簡稱（大台、微台、XX期）
            product = catalog.short_name(sp.root, re.sub(r"[\s\d]+$", "", str(product or "")))
        return {"id": gid, "spec": specmod.to_dict(sp), "label": specmod.label(sp, product, month_text),
                "status": status, "status_text": status_text, "actions": self._actions(gid, status),
                "held_code": st.held_code or (sp.code if sp.kind == KIND_STOCK else None), "price": price,
                "q": q, "q_max": core.q_max(sp), "target": target, "keep": int(sp.keep),
                "established": bool(st.established), "need": self._need_of(gid) if st.active else 0, "step": step,
                "levels": lv_rows, "working": working, "fills": fills,
                "avg_cost": _s(avg), "realized_today": _money(realized),
                "next_buy": _s(max(buys)) if buys else None, "next_sell": _s(min(sells)) if sells else None,
                "stop": stop, "expiry": expiry_v, "notes": notes,
                # 暫停的種類（畫面照這個寫「繼續」按下去等於什麼）；沒暫停是 None
                "pause_kind": (st.paused.get("kind") if isinstance(st.paused, dict) else None)}


# ════════ 到期與除權息（ExpiryMixin） ══════════════════════════════════════════════════════════════════

ROLL_ROLES = ("roll_out", "roll_in")
ROLL_LIVE = frozenset({"watch", "rolling"})
ROLL_SPLIT = frozenset({"rolling", "stuck", "settle", "stopped"})   # 這幾個階段網格部位可能分在近月、遠月
EXR_TIMEOUT_S = 90             # 除權息查詢多久沒回＝查不到
EXR_HOLD = frozenset({"check", "query", "applying"})     # 查詢中、更正寫檔中：不送網格單、停損不觸發
EXR_WAIT = frozenset({"confirm", "manual", "keep"})      # 等使用者確認：網格暫停
EXR_DONE_KEEP = 50             # 處理過的除權息事件留最近幾筆（重開不再問同一次）
FOREIGN_SEEN_KEEP = 100        # 每個網格記幾筆看過的別人委託（extra.fseen）
CLIST_RETRY_S = 600            # 列合約失敗或沒有列出東西：隔多久再試（一次最多等 20 秒，不能太常卡住引擎）
ROLL_POS_RETRY_S = 60          # 轉倉前讀不到帳上部位：隔多久再讀
SFUT_JUMP_RATIO = Decimal("0.005")   # 股期：參考價比前一盤最後成交低這麼多（而且至少 2 檔）才算跳空（現金股利）
SFUT_JUMP_TICKS = 2
STOCKLIKE_UK = ("S", "E")      # 個股期、ETF 期（合約資料的 underlying_kind）


def _default_exr_lookup(data: Any, code: str, start: dt.date, end: dt.date, *, today: dt.date,
                        market: str | None = None) -> Any:
    """預設的除權息查詢（只在背景執行緒跑：會連網、會等）。回 exrights.Lookup。"""
    return exrights.lookup(data, code, start, end, today=today, market=market)


def _md(d: Any) -> str:
    return f"{d.month}/{d.day}" if isinstance(d, (dt.date, dt.datetime)) else ""


def _date_of(v: Any) -> dt.date | None:
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    try:
        return dt.date.fromisoformat(str(v or "")[:10])
    except ValueError:
        return None


class ExpiryMixin:
    """期貨到期（§8：結算換月、自動轉倉、提醒）與股票除權息、股期（§11 的 4、5）。接在 GridMixin 留好的掛勾上：
    _prep_exrights／_prep_expiry（時段準備）、_step_exrights、_step_expiry（每一輪）、_expiry_idle（沒在跑的網格）。

    帳本欄位：
    - settle：{state: cancel（結算日 13:25～13:30）／settled（13:30 後近月口數歸 0、還沒換月）／refill（換月了、等補回）／done,
      near, far, q（歸 0 的口數）, was（換月前網格已經建立或有部位：換月後要補回）, shift（13:25 的近遠月價差）, roll_shift}。
    - roll：expiry.RollState 的欄位＋state（＝phase，畫面與「轉倉中不能改」用）、settle（這一輪轉倉對應的結算日）、
      t0（開始轉倉）、acct（prepare 讀到的帳上同方向淨部位）、run（這一腳的追價狀態）、cids_done（之前幾腳的委託）。
    - exr：股票 {state: check／query／applying／confirm／manual／keep／ok, sid, start, end, gap, pc（前一個交易日收盤 [價, 日期]）,
      jump, keys, done（處理過的事件）, before／after（更正前後的價格）, reason, stop_adj}；股期 {state: sfut／ok, sid, pc, ref}。
    - extra：held_ltd_code／held_ltd（持有月份的最後交易日，重開後還沒查到合約時用）、refill（換月補回：照「啟動就補」）、
      expired／expired_text（到期停止）、remind_sid、mult（股期乘數）、adj_seen、roll_last。"""

    def _exp_init(self) -> None:
        self._clist: dict[str, dict] = {}        # 商品根 → {rows, day} 或 {retry_at}
        self._exr_jobs: dict[str, dict] = {}     # 網格 → 除權息背景查詢
        self._rt_ok_at: dict[str, dt.datetime] = {}   # 這次連上以後，各種帳戶最近一次成功的 refresh:true（結算前要有）

    # ── 合約、月份 ─────────────────────────────────────────────────────────

    def _ltd_of(self, spec: Any, code: str) -> dt.date | None:
        """持有月份的最後交易日：合約資料有就用；重開後還沒查到合約時用帳本記的（到期月份過了才認得出來）。"""
        if spec is None or spec.kind != KIND_FUTURE:
            return None
        c = (code or "").strip().upper()
        r = self._info.get(c)
        if r and r.get("info") is not None:
            ltd = getattr(r["info"], "last_trading_date", None)
            if ltd is not None:
                return ltd
        st = self._led.get(spec.id)
        if st is not None and c and st.extra.get("held_ltd_code") == c:
            return _date_of(st.extra.get("held_ltd"))
        return None

    def _remember_ltd(self, st: GridState, info: Any) -> None:
        ltd = getattr(info, "last_trading_date", None)
        code = (getattr(info, "code", "") or "").strip().upper()
        if ltd is None or not code or code != st.held_code:
            return
        if st.extra.get("held_ltd_code") != code or st.extra.get("held_ltd") != ltd.isoformat():
            st.extra["held_ltd_code"] = code
            st.extra["held_ltd"] = ltd.isoformat()
            self._led_dirty = True

    def _code_info(self, code: str, now: dt.datetime, *, force: bool = False) -> Any:
        """期貨某個月份的合約資料（快取）。force＝時段準備時重查（漲跌停要用當天的）。查不到、不是這個時段的（日盤＝今天；
        夜盤含過了午夜＝開盤那天或夜盤的交易日）→ 回之前查到的這個時段的資料（沒有就 None），600 秒後再試。"""
        c = (code or "").strip().upper()
        if not c:
            return None
        days = self._contract_days(sessions.norm_root(c), now)
        r = self._info.get(c)
        have = r.get("info") if r else None
        if have is not None and getattr(have, "update_date", None) is not None and have.update_date not in days:
            have = None
        if have is not None and not force:
            return have
        key = f"q:{c}"
        rr = self._info.get(key)
        if rr is not None and rr.get("retry_at") and now < rr["retry_at"]:
            return have
        b = self._broker
        if b is None or not self._connected:
            return have
        try:
            info = b.contract(KIND_FUTURE, c)
        except Exception as e:  # noqa: BLE001
            self._info[key] = {"retry_at": now + dt.timedelta(seconds=CONTRACT_RETRY_S), "why": str(e)}
            self._log(f"查不到 {c} 的合約資料（{e}），{CONTRACT_RETRY_S // 60} 分鐘後再試", "warn")
            return have
        if info.update_date is not None and info.update_date not in days:
            self._info[key] = {"retry_at": now + dt.timedelta(seconds=CONTRACT_RETRY_S), "why": "合約資料不是今天的"}
            return have
        self._info.pop(key, None)
        real = (info.code or c).strip().upper()
        self._info[real] = {"info": info, "at": now}
        return info

    def _catalog_rows(self, root: str) -> list:
        """券商根本沒有列合約的功能時（紙上撮合、演練）：用商品表的月份。"""
        try:
            cat = self._catalog() or {}
        except Exception:  # noqa: BLE001
            return []
        for f in cat.get("futures") or []:
            if isinstance(f, dict) and str(f.get("root") or "").strip().upper() == root:
                return [{"code": m.get("code"), "root": root, "delivery_month": m.get("month"),
                         "last_trading_date": m.get("ltd")} for m in f.get("months") or [] if isinstance(m, dict)]
        return []

    def _contracts_of(self, root: str, now: dt.datetime) -> list | None:
        """同一個商品根的合約清單（券商列的；一天一次）。沒連上 → None（等連上）；列不出來 → None（之後再試）。
        只有券商根本沒有列合約的功能（紙上撮合、演練）才用商品表（不能拿商品表或內建種子表猜下個月）。"""
        r = self._clist.get(root) or {}
        day = now.date().isoformat()
        if r.get("day") == day and r.get("rows"):
            return r["rows"]
        b = self._broker
        if b is None or not self._connected:
            return None
        if r.get("retry_at") and now < r["retry_at"]:
            return None
        fn = getattr(b, "futures_contracts", None)
        rows: list = []
        if callable(fn):
            try:
                rows = list(fn(root) or [])
            except Exception as e:  # noqa: BLE001
                self._log(f"列 {root} 的合約失敗（{e}），{CLIST_RETRY_S // 60} 分鐘後再試", "warn")
                self._clist[root] = {"retry_at": now + dt.timedelta(seconds=CLIST_RETRY_S)}
                return None
        else:
            rows = self._catalog_rows(root)
        if not rows:
            self._clist[root] = {"retry_at": now + dt.timedelta(seconds=CLIST_RETRY_S)}
            return None
        self._clist[root] = {"rows": rows, "day": day}
        return rows

    def _next_code(self, gid: str, near: str, now: dt.datetime) -> str:
        """下個月合約（§8）：列出同商品根的合約，排除週契約、調整型契約，照交割月份、最後交易日取 near 的下一個。"""
        spec = self._grids[gid]
        near = (near or "").strip().upper()
        if not near:
            return ""
        rows = self._contracts_of(spec.root, now)
        if not rows:
            return ""
        r = self._info.get(near)
        info = r.get("info") if r else None
        cur: Any = near
        ltd = self._ltd_of(spec, near)
        if info is not None and getattr(info, "delivery_month", ""):
            cur = {"code": near, "root": spec.root, "delivery_month": info.delivery_month,
                   "last_trading_date": info.last_trading_date}
        elif ltd is not None and not any(str((x.get("code") if isinstance(x, dict) else getattr(x, "code", "")) or "")
                                         .strip().upper() == near for x in rows):
            cur = {"code": near, "root": spec.root, "delivery_month": f"{ltd.year}{ltd.month:02d}",
                   "last_trading_date": ltd}
        nxt = expiry.next_contract(rows, cur)
        if nxt is None:
            return ""
        code = nxt.get("code") if isinstance(nxt, dict) else getattr(nxt, "code", "")
        return str(code or "").strip().upper()

    def _phase_of_code(self, gid: str, code: str, now: dt.datetime) -> sessions.Phase:
        spec = self._grids[gid]
        return sessions.phase(now, spec.kind, spec.root or spec.code, self._is_trading_day, self._eff_ltd(spec, code),
                              specmod.eff_day_only(spec))

    def _quote_code(self, code: str, now: dt.datetime) -> None:
        """某個代號的快照（節流同 _quote：同一檔 30 秒一次、整個模組 10 秒最多 5 次）。"""
        b = self._broker
        r = self._info.get((code or "").strip().upper())
        info = r.get("info") if r else None
        if b is None or info is None or not self._connected:
            return
        m = self._m(info.code)
        if m.snap_at is not None and (now - m.snap_at).total_seconds() < QUOTE_GAP_S:
            return
        self._quote_times = [t for t in self._quote_times if (now - t).total_seconds() < 10]
        if len(self._quote_times) >= QUOTE_MAX_10S:
            return
        self._quote_times.append(now)
        m.snap_at = now
        try:
            q = (b.quotes([info]) or {}).get(info.code)
        except Exception as e:  # noqa: BLE001
            self._log(f"快照讀不到（{info.code}）：{e}", "warn")
            return
        if q is None:
            return
        m.snap = q
        m.snap_book = pricing.make_book([q.bid1] if getattr(q, "bid1", None) else [],
                                        [q.ask1] if getattr(q, "ask1", None) else [], ts=now, source="snapshot")

    def _book_code(self, code: str, now: dt.datetime) -> tuple[pricing.Book | None, str]:
        m = self._m(code)
        book, why = pricing.choose_book(m.book, m.snap_book, now)
        if book is None:
            self._quote_code(code, now)
            m = self._m(code)
            book, why = pricing.choose_book(m.book, m.snap_book, now)
        return book, why

    # ── 部位分在兩個月份（轉倉中） ─────────────────────────────────────────

    def _split_of(self, gid: str) -> dict[str, int]:
        """網格部位在各月份的口數。平常只有持有月份一個；轉倉中（或轉倉沒轉完）遠月的口數照 journal 裡這個網格在遠月的成交算。"""
        spec = self._grids[gid]
        st = self._led[gid]
        q = self._q_of(gid)
        held = (st.held_code or (spec.code if spec.kind == KIND_STOCK else "")).strip().upper()
        r = st.roll if isinstance(st.roll, dict) else {}
        far = str(r.get("far") or "").strip().upper()
        if spec.kind != KIND_FUTURE or not far or far == held or r.get("state") not in ROLL_SPLIT:
            return {held: q}
        t0 = str(r.get("t0") or "")
        net = 0
        for o in self._orders.values():
            if o.grid_id == gid and o.filled and (o.code or "").strip().upper() == far and (o.created or "") >= t0:
                net += o.filled if o.side == BUY else -o.filled
        fq = max(0, min(q, d_of(spec.direction) * net))
        return {held: q - fq, far: fq}

    def _q_on(self, gid: str, code: str = "") -> int:
        """網格在這個月份的口數（沒分月份時就是 q）。"""
        sp = self._split_of(gid)
        if len(sp) == 1:
            return next(iter(sp.values()))
        return sp.get((code or "").strip().upper(), 0)

    def _exit_alloc(self, gid: str, out: int) -> list[tuple[str, int]]:
        """出場量分到各月份（近月先、遠月後；每個月份不超過網格在那個月份的口數－已掛著的 CLOSE）。平常只有持有月份一個。"""
        sp = self._split_of(gid)
        st = self._led[gid]
        if len(sp) == 1:
            return [(next(iter(sp)), out)] if out > 0 else []
        res = []
        left = out
        for code in sorted(sp, key=lambda c: 0 if c == st.held_code else 1):
            n = min(left, max(0, sp[code] - self._working_close(gid, code)))
            if n > 0:
                res.append((code, n))
                left -= n
        return res

    def _roll_locked(self, st: GridState) -> bool:
        """轉倉已經開始（不能改到期設定）。"""
        return bool(isinstance(st.roll, dict) and st.roll.get("state") == "rolling")

    def _roll_abort(self, st: GridState, why: str) -> None:
        """停損、停止、出清時轉倉中止：還在等條件的回到 idle；已經開始轉的記成 stuck（兩個月份的口數照 journal 分，出場各自出）。"""
        r = st.roll if isinstance(st.roll, dict) else None
        if r is None:
            return
        if r.get("state") == expiry.ROLL_WATCH:
            r["state"] = r["phase"] = expiry.ROLL_IDLE
            self._led_dirty = True
        elif r.get("state") == expiry.ROLL_ROLLING:
            r["state"] = r["phase"] = expiry.ROLL_STUCK
            r["reason"] = why
            self._led_dirty = True
            self._log(f"LG{st.id} {why}", "warn")

    def _hold_reason(self, gid: str, now: dt.datetime | None = None) -> str:
        """這個網格現在不能送格子單、補部位的單的原因（""＝可以）：除權息查詢中／等確認、轉倉中、到期停止、結算日 13:25 以後。"""
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exr if isinstance(st.exr, dict) else {}
        if ex.get("state") in EXR_HOLD:
            return "除權息資料查詢中，先不送網格單"
        if ex.get("state") in EXR_WAIT:
            return "除權息等你確認，先不送網格單"
        if st.extra.get("expired"):
            return "到期停止"
        if spec.kind != KIND_FUTURE or not st.held_code:
            return ""
        if st.extra.get("refill"):
            ra = parse_iso((st.settle if isinstance(st.settle, dict) else {}).get("refill_at"))
            if ra is not None and (now or self._clock()) < ra:
                return f"換月後 {_md(ra)} {ra:%H:%M} 連續交易開始才補回"
        if self._roll_locked(st):
            return "轉倉中，先不送網格單"
        settle = self._eff_ltd(spec, st.held_code)     # 結算日休市：先當成順延到下一個交易日
        if settle is not None and (now or self._clock()) >= dt.datetime.combine(settle, sessions.SETTLE_CANCEL_AT):
            return "結算日 13:25 以後不送近月的新單"
        return ""

    def _eff_stop(self, gid: str) -> Decimal | None:
        """停損門檻：除權息等使用者決定（照原格價 keep、確認新格價 confirm、自己調整 manual）時，停損價照事件公式（沒有事件
        用參考價 ÷ 前一盤收盤的比例）換算後照常觸發；按「繼續（照原格價）」之後才回到原本的停損價。
        確認新格價（confirm）時網格設定已經改成更正後的格價（停損價也是換算過的）。"""
        spec = self._grids[gid]
        ex = self._led[gid].exr if isinstance(self._led[gid].exr, dict) else {}
        if ex.get("state") in EXR_WAIT and dec(ex.get("stop_adj")) is not None:
            return dec(ex.get("stop_adj"))
        return spec.stop_price

    def _exr_stop_adj(self, gid: str, events: list | None = None, jump: dict | None = None) -> str | None:
        """除權息等確認時用的停損價：有事件照事件公式（照日期一個一個換算），沒有事件照參考價 ÷ 前一盤收盤的比例。"""
        spec = self._grids[gid]
        if not spec.stop_on or spec.stop_price is None:
            return None
        x = None
        try:
            if events:
                x = spec.stop_price
                for e in sorted(events, key=lambda e: e.date):
                    x = e.adjust(x)
            elif jump is not None:
                ref, close = dec(jump.get("ref")), dec(jump.get("close"))
                if ref is not None and close is not None and ref > 0 and close > 0:
                    x = spec.stop_price * ref / close
        except (ArithmeticError, TypeError, ValueError, AttributeError):
            x = None
        if x is None or x <= 0:
            return None
        return dnorm(x.quantize(Decimal("0.0001")))

    def _stop_codes(self, gid: str) -> list[str]:
        """停損要看哪些月份的價格：實際持有的那一個；轉倉中兩個月份都有就各自看。"""
        spec = self._grids[gid]
        st = self._led[gid]
        sp = self._split_of(gid)
        codes = [c for c, n in sp.items() if n > 0 and c]
        return codes or [(st.held_code or spec.code).strip().upper()]

    # ── 時段準備（§11） ───────────────────────────────────────────────────

    def _prep_exrights(self, gid: str, info: Any, w: sessions.Window, now: dt.datetime) -> None:
        """股票除權息檢查（§11 的 4）的準備：記下這個時段要比的東西，實際比對在 _step_exrights（等時段準備的快照）。
        參考價 ≠ 前一個交易日收盤（jump）或中間有沒參加的交易日（gap）才查。還在等使用者確認的不重查；同一個時段不重查。"""
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_STOCK:
            return
        ex = dict(st.exr) if isinstance(st.exr, dict) else {}
        if ex.get("state") in EXR_WAIT or ex.get("state") == "applying":
            return
        if ex.get("sid") == w.sid and ex.get("state") in ("ok", "check", "query"):
            return
        today = w.trade_date or now.date()
        prev_day = _date_of(st.prep_sid[:10]) if st.prep_sid and st.prep_sid != w.sid else None
        gap = False
        start = today
        if prev_day is not None and prev_day < today:
            start = prev_day + dt.timedelta(days=1)
            prev_td = sessions.shift_trading_days(today, -1, self._is_trading_day)
            gap = prev_td is None or prev_day < prev_td
        m = self._mkt.get(info.code)
        pc = None
        if m is not None and m.last is not None and m.last_ts is not None and m.last_ts < w.open:
            pc = [dnorm(m.last), m.last_ts.date().isoformat()]
        st.exr = {"state": "check", "sid": w.sid, "start": start.isoformat(), "end": today.isoformat(), "gap": gap,
                  "pc": pc, "ref": dnorm(info.reference) if info.reference is not None else None,
                  "done": list(ex.get("done") or [])[-EXR_DONE_KEEP:], "at": iso(now)}
        self._led_dirty = True

    def _prep_expiry(self, gid: str, info: Any, w: sessions.Window, now: dt.datetime) -> None:
        """期貨的時段準備：記下持有月份的最後交易日；股期的乘數與參考價跳空；結算前提醒（remind）；遠月合約每個時段重查
        （漲跌停用當天的）並訂閱（轉倉、結算換月要平移時）。"""
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_FUTURE:
            return
        self._remember_ltd(st, info)
        if (getattr(info, "underlying_kind", "") or "").upper() in STOCKLIKE_UK:
            self._prep_sfut(gid, info, w, now)
        ltd = getattr(info, "last_trading_date", None)
        if ltd is None or (info.code or "").strip().upper() != st.held_code:
            return
        if spec.expiry == "remind" and st.active and st.extra.get("remind_sid") != w.sid \
                and expiry.should_remind(w.trade_date, ltd, spec.remind_days, self._is_trading_day):
            st.extra["remind_sid"] = w.sid
            self._led_dirty = True
            self._alert(f"LG{gid} {info.code} 在 {_md(ltd)} 結算：結算日 13:25 網格會停止、刪單，近月部位讓它結算"
                        "（13:30 後帳本歸 0）；要繼續做請改月份後再按開始", "warn", grid=gid, key=f"remind:{gid}")
        if self._far_needed(gid, ltd, w):
            far = self._next_code(gid, info.code, now)
            if not far:
                self._gnote(gid, "找不到下個月合約（之後再試）")
                return
            fi = self._code_info(far, now, force=True)
            if fi is not None:
                self._subscribe(gid, fi, now)

    def _far_needed(self, gid: str, ltd: dt.date, w: sessions.Window) -> bool:
        spec = self._grids[gid]
        st = self._led[gid]
        td = w.trade_date
        if spec.expiry == "roll":
            r = st.roll if isinstance(st.roll, dict) else {}
            if r.get("state") in ROLL_LIVE:
                return True
            sa = expiry.roll_start(spec, ltd, self._is_trading_day)
            if sa is not None and td is not None and td >= sa.date():
                return True
        return spec.shift_on_roll == "spread" and spec.expiry in ("settle", "roll") and td == ltd

    def _prep_sfut(self, gid: str, info: Any, w: sessions.Window, now: dt.datetime) -> None:
        """股期（§11 的 5）：同一個代號乘數變了 → 暫停；記下這個時段要比的參考價（跳空在 _step_exrights 比）。"""
        st = self._led[gid]
        code = (info.code or "").strip().upper()
        mult = getattr(info, "multiplier", None)
        rec = st.extra.get("mult") if isinstance(st.extra.get("mult"), dict) else None
        if mult is not None:
            old = dec(rec.get("mult")) if rec else None
            if rec and rec.get("code") == code and old is not None and old != mult:
                self._pause(gid, "sfut", f"{code} 的乘數變了（{dnorm(old)}→{dnorm(mult)}），可能是除權或減資後的調整：網格先暫停，"
                                         "請自己核對部位與格價後按「繼續」", now)
            if not rec or rec.get("code") != code or old != mult:
                st.extra["mult"] = {"code": code, "mult": dnorm(mult)}
                self._led_dirty = True
        ex = st.exr if isinstance(st.exr, dict) else {}
        if ex.get("sid") == w.sid:
            return
        m = self._mkt.get(code)
        pc = None
        if m is not None and m.last is not None and m.last_ts is not None and m.last_ts < w.open:
            pc = [dnorm(m.last), m.last_ts.date().isoformat()]
        st.exr = {"state": "sfut", "sid": w.sid, "pc": pc,
                  "ref": dnorm(info.reference) if info.reference is not None else None}
        self._led_dirty = True

    # ── 除權息（每一輪） ──────────────────────────────────────────────────

    def _step_exrights(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exr if isinstance(st.exr, dict) else None
        if not ex:
            return
        state = ex.get("state")
        if spec.kind == KIND_FUTURE:
            if state == "sfut":
                self._sfut_check(gid, ex, now)
            return
        if state == "check":
            self._exr_check(gid, ex, now)
        elif state == "query":
            self._exr_poll(gid, ex, now)
        elif state == "applying":
            self._exr_finish(gid, now)
        elif state in EXR_WAIT and st.paused is None and st.active:
            self._pause(gid, "exr", str(ex.get("reason") or "除權息：請確認格價"), now, actions=self._exr_buttons(ex))

    def _exr_blocks_stop(self, gid: str) -> bool:
        """除權息查詢中（含還沒開始查、更正寫檔中）停損不觸發：網格的停損價跟現在的股價還不能比。"""
        ex = self._led[gid].exr
        return bool(isinstance(ex, dict) and ex.get("state") in EXR_HOLD)

    @staticmethod
    def _exr_buttons(ex: dict) -> list:
        if ex.get("state") == "confirm":
            return [{"id": "exr_accept", "label": "確認新格價"}, {"id": "exr_revert", "label": "改回原本的格價"}]
        if ex.get("state") == "keep":
            return [{"id": "resume", "label": "繼續（照原格價）"}]
        return [{"id": "resume", "label": "我確認過了，繼續"}]

    def _prev_close(self, gid: str, ex: dict) -> list | None:
        """前一個交易日收盤：時段準備時記下的最後成交；沒有就用快照的「最近一次成交」（要是這個時段開始以前的）。"""
        if ex.get("pc"):
            return ex["pc"]
        info = self._info_of(gid)
        w = self._window_of(gid)
        m = self._mkt.get(info.code) if info is not None else None
        s = m.snap if m is not None else None
        lp, lts = dec(getattr(s, "last", None)), getattr(s, "last_ts", None)
        if lp is not None and lp > 0 and isinstance(lts, dt.datetime) and w is not None and lts < w.open:
            return [dnorm(lp), lts.date().isoformat()]
        return None

    def _exr_check(self, gid: str, ex: dict, now: dt.datetime) -> None:
        spec = self._grids[gid]
        info = self._info_of(gid)
        if info is None:
            return
        pc = self._prev_close(gid, ex)
        ref = info.reference
        jump = None
        if pc and ref is not None and dec(pc[0]) is not None and dec(pc[0]) != ref:
            jump = {"ref": dnorm(ref), "close": pc[0], "since": pc[1], "date": ex.get("end")}
        if jump is None and not ex.get("gap"):
            ex.update(state="ok", pc=pc)
            self._led_dirty = True
            return
        start = _date_of(ex.get("start")) or now.date()
        since = _date_of(jump.get("since")) if jump else None
        if since is not None and since + dt.timedelta(days=1) < start:
            start = since + dt.timedelta(days=1)
        ex.update(state="query", pc=pc, jump=jump, start=start.isoformat(), t0=iso(now))
        self._led_dirty = True
        why = (f"參考價 {jump['ref']} 跟前一個交易日收盤 {jump['close']} 不同" if jump
               else f"中間有沒參加的交易日（{_md(start)} 起）")
        self._log(f"LG{gid} {spec.code}：{why}，查除權息資料（查完之前先不送網格單、停損先不觸發）")
        self._exr_start(gid, now)

    def _exr_start(self, gid: str, now: dt.datetime) -> None:
        """背景執行緒查 exrights.lookup（會連網、會等；90 秒沒回＝查不到）。測試把 _exr_inline 設 True 就在這裡直接查。"""
        spec = self._grids[gid]
        ex = self._led[gid].exr
        info = self._info_of(gid)
        start = _date_of(ex.get("start")) or now.date()
        end = _date_of(ex.get("end")) or now.date()
        market = exrights.EXCHANGE_MARKET.get(((getattr(info, "exchange", "") or "").strip().upper()), "") or None
        job: dict = {"lock": threading.Lock(), "state": "running", "res": None, "error": "", "t0": now}
        self._exr_jobs[gid] = job
        fn, data, code, today = self._exr_lookup, self._data, spec.code, now.date()
        wake = self._wake

        def run() -> None:
            try:
                out = {"state": "ok", "res": fn(data, code, start, end, today=today, market=market)}
            except Exception as e:  # noqa: BLE001  查不到（連不上、格式不對、年度表抓不到）
                out = {"state": "error", "error": str(e) or type(e).__name__}
            with job["lock"]:
                if job["state"] == "running":            # 已經逾時的不再改
                    job.update(out)
            wake.set()

        if self._exr_inline:
            run()
        else:
            threading.Thread(target=run, name=f"glite-exr-{code}", daemon=True).start()

    def _exr_poll(self, gid: str, ex: dict, now: dt.datetime) -> None:
        job = self._exr_jobs.get(gid)
        if job is None:                                  # 重開：查詢的執行緒沒了 → 重新查
            ex["t0"] = iso(now)
            self._led_dirty = True
            self._exr_start(gid, now)
            job = self._exr_jobs.get(gid)
        with job["lock"]:
            if job["state"] == "running":
                t0 = job.get("t0")
                if not isinstance(t0, dt.datetime) or now < t0:
                    job["t0"] = now
                elif (now - t0).total_seconds() >= EXR_TIMEOUT_S:
                    job["state"] = "error"
                    job["error"] = f"查詢 {EXR_TIMEOUT_S} 秒沒有回應"
            state, res, err = job["state"], job["res"], job["error"]
        if state == "running":
            return
        self._exr_jobs.pop(gid, None)
        try:
            self._exr_resolve(gid, ex, res if state == "ok" else None, err, now)
        except Exception as e:  # noqa: BLE001  處理出錯不能當沒事（fail closed）
            self._internal_error(e, gid)
            self._exr_manual(gid, f"除權息檢查出錯（{type(e).__name__}）：請確認格價後按「繼續」", now)

    @staticmethod
    def _exr_explains(ev: Any, jump: dict) -> bool:
        """這個事件在參考價跳動的那段時間裡（前一個收盤那天之後～今天）。"""
        d1, d0 = _date_of(jump.get("date")), _date_of(jump.get("since"))
        return (d1 is None or ev.date <= d1) and (d0 is None or ev.date > d0)

    def _exr_estimate(self, gid: str, jump: dict) -> Any:
        """查不到交易所資料、參考價比前一個收盤低：當成除息，照「參考價 ÷ 前一個收盤」比例推算（一樣要使用者確認）。"""
        spec = self._grids[gid]
        d = _date_of(jump.get("date"))
        ref, close = dec(jump.get("ref")), dec(jump.get("close"))
        if d is None or ref is None or close is None or not (0 < ref < close):
            return None
        return exrights.ExEvent(date=d, code=spec.code.strip().upper(), name="", market="", kind="息", prev_close=close,
                                ref=ref, div_ref=ref, open_ref=ref, cash=Decimal(0), stock_per_k=Decimal(0), exact=False)

    def _exr_resolve(self, gid: str, ex: dict, res: Any, err: str, now: dt.datetime) -> None:
        """查完（res＝exrights.Lookup；None＝查不到）：
        - 有沒處理過、要更正的事件 → 自動更正（auto）或只暫停提醒（keep）。
        - 參考價跳動沒有事件解釋：資料完整 → 可能是減資，暫停請使用者處理；資料不完整（complete 為假）或查不到 → 參考價下跌照比例
          推算（一樣要確認）、上漲暫停。
        - 只有缺天：資料完整、沒有事件 → 照常交易；查不到或不完整 → 不能當成沒有，暫停請使用者確認（查不到不放行）。"""
        spec = self._grids[gid]
        code = spec.code.strip().upper()
        start = _date_of(ex.get("start")) or now.date()
        end = _date_of(ex.get("end")) or now.date()
        jump = ex.get("jump") if isinstance(ex.get("jump"), dict) else None
        done = set(ex.get("done") or [])
        complete = bool(res is not None and getattr(res, "complete", False))
        evs = []
        if res is not None:
            for e in getattr(res, "events", None) or []:
                try:
                    ev = e if isinstance(e, exrights.ExEvent) else exrights.ExEvent.from_dict(e)
                except (KeyError, ValueError, TypeError, InvalidOperation, AttributeError):
                    continue
                if ev.code.strip().upper() == code and start <= ev.date <= end:
                    evs.append(ev)
            for wmsg in getattr(res, "warnings", None) or []:
                self._log(f"LG{gid} {code}：{wmsg}", "warn")
        adj = [e for e in evs if e.needs_adjust]
        new = [e for e in adj if e.key not in done]
        if new:
            self._exr_apply(gid, new, now)
            return
        if jump is not None and not any(self._exr_explains(e, jump) for e in evs):
            if complete:
                self._exr_manual(gid, f"{code} 參考價 {jump['ref']} 跟前一個交易日收盤 {jump['close']} 不同，查不到除權息資料"
                                      "（可能是減資或其他調整）：網格先暫停，請確認格價後按「繼續」", now, jump=jump)
                return
            est = self._exr_estimate(gid, jump)
            if est is not None:
                if est.key not in done:
                    self._exr_apply(gid, [est], now)
                    return
            else:
                why = err or "資料不完整"
                self._exr_manual(gid, f"{code} 參考價 {jump['ref']} 比前一個交易日收盤 {jump['close']} 高，除權息資料查不到（{why}）："
                                      "網格先暫停，請確認格價後按「繼續」", now, jump=jump)
                return
        if not complete and ex.get("gap") and not adj:
            why = err or "資料不完整"
            self._exr_manual(gid, f"{code} {_md(start)}～今天的除權息資料查不到（{why}）：中間如果有除權息，格價要自己調整；"
                                  "確認後按「繼續」", now)
            return
        ex.update(state="ok", done=sorted(done)[-EXR_DONE_KEEP:])
        self._led_dirty = True
        self._log(f"LG{gid} {code}：{_md(start)}～今天沒有要更正網格的除權息，照常交易")

    def _exr_apply(self, gid: str, evs: list, now: dt.datetime) -> None:
        """自動更正（auto）：先寫 ledger.exr（applying）→ 改網格的上下界、停損價、X → 暫停等使用者「確認」或「改回」。
        keep：格價不動，只暫停提醒。更正不了（格價撞在一起、變成 0…）→ 暫停請使用者自己調整。"""
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exr
        info = self._info_of(gid)
        evs = sorted(evs, key=lambda e: e.date)
        keys = [e.key for e in evs]
        desc = "；".join(f"{_md(e.date)} {e.describe()}" for e in evs)
        if spec.exr_mode == "keep":
            text = f"{spec.code} {desc}：設定是照原格價，網格先暫停；確認後按「繼續」"
            # 等確認的這段時間停損照換算後的價格比（除息跳空不是虧損）；按「繼續（照原格價）」之後才回到原本的停損價
            ex.update(state="keep", keys=keys, reason=text, stop_adj=self._exr_stop_adj(gid, events=evs))
            self._led_dirty = True
            self._pause(gid, "exr", text, now, actions=self._exr_buttons(ex))
            return
        rule = specmod.rule_of(spec, info)
        if rule is None:
            self._exr_manual(gid, f"{spec.code} {desc}：不知道跳動單位，沒辦法自動更正，請自己調整網格後按「繼續」", now,
                             events=evs, keys=keys)
            return
        new_spec, changes, err = exrights.correct_spec(spec, evs, rule,
                                                       validate=lambda s2: specmod.validate(s2, info)[0])
        if err or new_spec is None:
            self._exr_manual(gid, f"{spec.code} {desc}：{err or '沒辦法自動更正'}", now, events=evs, keys=keys)
            return
        if not changes:
            ex.update(state="ok", done=(list(ex.get("done") or []) + keys)[-EXR_DONE_KEEP:])
            self._led_dirty = True
            self._log(f"LG{gid} {spec.code} {desc}：網格的價格不用改（對齊跳動單位後一樣）")
            return
        ctext = exrights.changes_text(changes)
        est = "（沒有交易所公告的股利數字，照參考價比例推算）" if any(not e.exact for e in evs) else ""
        reason = f"{spec.code} {desc}：網格已自動更正（{ctext}）{est}，請確認後才開始交易"
        ex.update(state="applying", keys=keys, reason=reason, changes=ctext,
                  before={f: dnorm(a) for f, (a, _b) in changes.items()},
                  after={f: dnorm(b) for f, (_a, b) in changes.items()})
        self._led_dirty = True
        self._exr_finish(gid, now)

    def _exr_finish(self, gid: str, now: dt.datetime) -> None:
        """更正紀錄存好之後才改網格設定（存不進去：這一輪不改、網格照樣不送單，下一輪再試）。重開時 applying 也從這裡補完。"""
        st = self._led[gid]
        ex = st.exr
        try:
            self._save_ledger_now()
        except StoreError as e:
            self._note_once(f"exrsave:{gid}", f"LG{gid} 除權息更正紀錄存不進去，先不改格價（之後再試）：{e}", "error")
            return
        spec = self._grids[gid]
        vals = {}
        after = ex.get("after") or {}
        for f, b in (ex.get("before") or {}).items():
            a = dec(after.get(f))
            cur = getattr(spec, f, None)
            if a is not None and cur is not None and cur == dec(b):
                vals[f] = a
        if vals:
            self._grids[gid] = dc_replace(spec, **vals)
            try:
                self._save_grids_now()
            except StoreError as e:
                self._grids_dirty = True
                self._note_once(f"exrgrid:{gid}", f"LG{gid} 除權息更正後的格價存不進網格設定（之後再試）：{e}", "error")
        ex["state"] = "confirm"
        self._led_dirty = True
        self._pause(gid, "exr", str(ex.get("reason") or "除權息：網格已自動更正，請確認後才開始交易"), now,
                    actions=self._exr_buttons(ex))

    def _exr_manual(self, gid: str, text: str, now: dt.datetime, *, jump: dict | None = None,
                    events: list | None = None, keys: list | None = None) -> None:
        """沒辦法自動更正（或查不到、參考價跳動沒有解釋）：暫停請使用者自己確認。停損價照事件公式或參考價比例換算後照常觸發。"""
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exr if isinstance(st.exr, dict) else {}
        k = list(keys or [])
        if jump is not None and not k:
            k = [f"{spec.code.strip().upper()}:{jump.get('date')}:ref"]
        if not events and jump is None and isinstance(ex.get("jump"), dict):
            jump = ex.get("jump")                       # 出錯改成自己調整：參考價跳動照樣換算停損價
        stop_adj = self._exr_stop_adj(gid, events=events, jump=jump)
        ex.update(state="manual", reason=text, keys=k, stop_adj=stop_adj)
        st.exr = ex
        self._led_dirty = True
        self._pause(gid, "exr", text, now, actions=self._exr_buttons(ex))

    def _exr_ack(self, gid: str, action: str) -> dict:
        """除權息提醒上的按鈕（或「繼續」）：確認（用更正後的格價）、改回（還等於更正後的欄位改回原本的）、我確認過了。
        事件記成處理過（重開、下一個時段都不會再問同一次）。"""
        spec = self._grids[gid]
        st = self._led[gid]
        ex = st.exr if isinstance(st.exr, dict) else {}
        state = ex.get("state")
        msg = "繼續了"
        if state == "confirm" and action == "exr_revert":
            before, after = ex.get("before") or {}, ex.get("after") or {}
            vals = {f: dec(b) for f, b in before.items() if dec(b) is not None and getattr(spec, f, None) == dec(after.get(f))}
            if vals:
                self._grids[gid] = dc_replace(spec, **vals)
                try:
                    self._save_grids_now()
                except StoreError as e:
                    self._grids[gid] = spec
                    return {"ok": False, "error": f"存檔失敗：{e}"}
            msg = "改回原本的格價了"
        elif state == "confirm":
            msg = "確認了：用更正後的格價"
        done = (list(ex.get("done") or []) + [k for k in ex.get("keys") or [] if k not in (ex.get("done") or [])])
        st.exr = {"state": "ok", "sid": ex.get("sid"), "done": done[-EXR_DONE_KEEP:]}
        self._led_dirty = True
        self._unpause(gid, f"除權息：{msg}")
        return {"ok": True, "msg": msg}

    def _sfut_check(self, gid: str, ex: dict, now: dt.datetime) -> None:
        """股期參考價跳空（現金股利）：參考價比前一盤最後成交低超過 0.5%（而且至少 2 檔）→ 暫停提醒（按「繼續」照樣交易）。"""
        spec = self._grids[gid]
        info = self._info_of(gid)
        if info is None:
            return
        pc = self._prev_close(gid, ex)
        ex.update(state="ok", pc=pc)
        self._led_dirty = True
        ref, last = info.reference, dec(pc[0]) if pc else None
        if ref is None or last is None or ref >= last:
            return
        rule = specmod.rule_of(spec, info)
        try:
            tick = rule.tick_at(last) if rule is not None else Decimal(0)
        except Exception:  # noqa: BLE001
            tick = Decimal(0)
        drop = last - ref
        if drop > max(last * SFUT_JUMP_RATIO, tick * SFUT_JUMP_TICKS):
            self._pause(gid, "sfut", f"{info.code} 參考價 {dnorm(ref)} 比前一盤最後成交 {dnorm(last)} 低 {dnorm(drop)}"
                                     "（可能是現金股利）：網格先暫停，確認格價後按「繼續」", now)

    def _adjusted_codes(self, rows: list, root: str) -> list[str]:
        """帳上部位裡同一個標的的調整型契約（商品根第三碼是數字，例 CDF → CD1）。"""
        out = []
        for r in rows or []:
            code = (getattr(r, "code", "") or "").strip().upper()
            if (getattr(r, "kind", "") == KIND_FUTURE and int(getattr(r, "qty", 0) or 0) > 0 and len(code) >= 3
                    and code[:2] == root[:2] and code[2].isdigit()):
                out.append(code)
        return sorted(set(out))

    def _check_adjusted(self, gid: str, rows: list, now: dt.datetime) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        info = self._info_of(gid)
        if spec.kind != KIND_FUTURE or info is None or \
                (getattr(info, "underlying_kind", "") or "").upper() not in STOCKLIKE_UK:
            return
        seen = list(st.extra.get("adj_seen") or [])
        new = [c for c in self._adjusted_codes(rows, spec.root) if c not in seen]
        if not new:
            return
        st.extra["adj_seen"] = (seen + new)[-20:]
        self._led_dirty = True
        self._pause(gid, "sfut", f"帳上出現調整型契約 {'、'.join(new)}（除權或減資後換的代號）：網格先暫停，"
                                 "這筆部位請自己處理，確認後按「繼續」", now)

    # ── 到期（每一輪） ────────────────────────────────────────────────────

    def _step_expiry(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_FUTURE or not st.held_code:
            return
        settle = self._ltd_of(spec, st.held_code)
        if settle is None:
            return
        closed = self._is_trading_day(settle) is False         # 結算日休市（颱風）：等交易所公告的新最後交易日
        near0 = st.held_code
        if spec.expiry == "roll" and st.active and st.stop is None and (not closed or self._roll_locked(st)):
            self._roll_round(gid, ph, now, intents, settle)     # 還沒開始轉的先不動；轉到一半的照樣做完這一筆
            if st.held_code != near0:
                return                     # 這一輪剛轉完、換到遠月了：舊月份的結算日不能套在遠月上
        if now < expiry.roll_stop_at(settle) or not self._settle_day_ok(gid, settle, now):
            return
        se = st.settle if isinstance(st.settle, dict) else {}
        if se.get("near") != st.held_code or se.get("state") in (None, "", "cancel"):
            # 結算日 13:25 以後、這個月份還沒結算（程式 13:25～13:30 沒開著也一樣）：刪近月單、提醒模式停止
            self._expiry_cutoff(gid, ph, now, intents, settle)
        if now >= expiry.near_close_at(settle):
            if self._roll_locked(st):
                return                     # 遠月那一腳還在做（近月收盤後照樣做完），做完才結算
            self._expiry_close(gid, now)

    def _expiry_idle(self, gid: str, now: dt.datetime) -> None:
        """沒在跑、也沒有掛著的單的網格：持有月份到期了一樣要把帳本歸 0（部位已經照結算價結算）。"""
        spec = self._grids[gid]
        st = self._led[gid]
        if spec.kind != KIND_FUTURE or not st.held_code:
            return
        settle = self._ltd_of(spec, st.held_code)
        if settle is None or now < expiry.near_close_at(settle) or not self._settle_day_ok(gid, settle, now):
            return
        self._expiry_close(gid, now)

    def _settle_day_ok(self, gid: str, settle: dt.date, now: dt.datetime) -> bool:
        """結算日照行事曆是交易日才結算。休市（颱風）→ 先不動、提醒一次，每 10 分鐘重查一次持有月份的合約（交易所會把最後
        交易日順延，查到新的日期就照新的）；行事曆讀不到 → 先不動。"""
        td = self._is_trading_day(settle)
        if td is True:
            return True
        st = self._led[gid]
        code = st.held_code
        if td is None:
            self._gnote(gid, "行事曆讀不到，先不結算")
            return False
        self._gnote(gid, f"結算日 {_md(settle)} 休市：等交易所公告的新最後交易日")
        mark = f"{code}:{settle.isoformat()}"
        if st.extra.get("ltd_closed") != mark:
            st.extra["ltd_closed"] = mark
            self._led_dirty = True
            self._alert(f"LG{gid} {code} 的結算日 {_md(settle)} 休市：等交易所公告的新最後交易日（先不結算、不換月）",
                        "warn", grid=gid, key=f"ltdclosed:{gid}")
        key = f"ltdq:{code}"
        last = (self._info.get(key) or {}).get("at")
        if last is None or (now - last).total_seconds() >= CONTRACT_RETRY_S:
            self._info[key] = {"at": now}
            info = self._code_info(code, now, force=True)
            if info is not None:
                self._remember_ltd(st, info)
        return False

    def _remind_expire(self, gid: str, near: str, settle: dt.date | None) -> None:
        """提醒模式到期：網格停止、標到期停止、刪單（近月部位讓它結算；之後不會自己換月補回）。"""
        st = self._led[gid]
        st.active = False
        st.initial = None
        st.extra["expired"] = True
        st.extra["expired_text"] = f"到期停止（{near} {_md(settle)} 結算）" if settle else f"到期停止（{near} 結算）"
        st.extra["cancel_all"] = True
        self._led_dirty = True
        self._alert(f"LG{gid} {near} {_md(settle) + ' ' if settle else ''}結算：網格到期停止、刪單，近月部位讓它結算"
                    "（13:30 後帳本歸 0）；要繼續做請改月份後再按開始", "warn", grid=gid, key=f"remind:{gid}")

    def _expiry_cutoff(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list, settle: dt.date) -> None:
        """結算日 13:25 以後、這個月份還沒結算：刪近月的網格單（之後不送近月新單）；提醒模式網格停止（每次照現在的設定判斷，
        中間改成提醒也會停）；要平移的記下 13:25～13:30 的近遠月價差。"""
        spec = self._grids[gid]
        st = self._led[gid]
        near = st.held_code
        se = st.settle if isinstance(st.settle, dict) else {}
        if se.get("near") != near:
            se = st.settle = {"state": "cancel", "near": near, "at": iso(now)}
            self._led_dirty = True
            if spec.expiry != "remind" and st.active:
                self._log(f"LG{gid} 結算日 13:25：刪掉 {near} 的網格單，之後不送近月的新單")
        if spec.expiry == "remind" and st.active:
            self._remind_expire(gid, near, settle)
        if pricing.can_cancel(ph):
            for o in self._grid_orders(gid, live_only=True, roles=("grid", "initial")):
                if o.state == ST_WORKING and (o.code or "").strip().upper() == near:
                    intents.append(Intent("cancel", 0.8, gid=gid, cid=o.cid))
        if spec.shift_on_roll == "spread" and spec.expiry in ("settle", "roll") and se.get("shift") is None \
                and now < expiry.near_close_at(settle):
            amt = self._spread_now(gid, near, now)
            if amt is not None:
                se["shift"] = dnorm(amt)
                self._led_dirty = True
                self._log(f"LG{gid} 13:25 的近遠月價差（平移量）{dnorm(amt)}")

    def _spread_now(self, gid: str, near: str, now: dt.datetime) -> Decimal | None:
        """結算換月的平移量：遠月中價 − 近月中價（兩邊五檔都要新），對齊跳動單位。抓不到回 None。"""
        spec = self._grids[gid]
        far = self._next_code(gid, near, now)
        if not far:
            return None
        fi = self._code_info(far, now)
        if fi is not None and far not in self._subs:
            self._subscribe(gid, fi, now)
        nb, fb = self._m(near).book, self._m(far).book
        if not (pricing.book_fresh(nb, now) and pricing.book_fresh(fb, now)):
            return None
        rule = specmod.rule_of(spec, self._info_of(gid))
        return expiry.shift_amount(nb, fb, rule) if rule is not None else None

    def _expiry_close(self, gid: str, now: dt.datetime) -> None:
        """持有月份收盤了（結算日 13:30 以後）：近月部位照結算價結算 → 帳本歸 0（只歸近月的口數）→ 換到下個月
        （轉倉轉了一半的換到遠月）→ 執行中、原本有部位的網格在下一個有參加的時段連續交易一開始照「啟動就補」補回。"""
        spec = self._grids[gid]
        st = self._led[gid]
        near = st.held_code
        se = st.settle if isinstance(st.settle, dict) else {}
        r = st.roll if isinstance(st.roll, dict) else {}
        if spec.expiry == "remind" and st.active and not st.extra.get("expired"):
            self._remind_expire(gid, near, self._ltd_of(spec, near))    # 提醒模式：先停（絕不換月補回），再結算歸 0
        if se.get("near") != near or se.get("state") in (None, "", "cancel"):
            why = self._settle_wait(gid, near, now)
            if why:
                self._gnote(gid, why)
                return
            split = self._split_of(gid)
            near_q = split.get(near, 0)
            far = str(r.get("far") or "")
            far = far if far and far != near and split.get(far, 0) > 0 else ""
            was = bool(st.established) or self._q_of(gid) > 0
            nse = {"state": "settled", "near": near, "q": near_q, "far": far, "at": iso(now), "was": was}
            if se.get("near") == near and se.get("shift") is not None:
                nse["shift"] = se.get("shift")
            if far and int(r.get("done") or 0) > 0 and spec.shift_on_roll == "spread":
                rs = self._roll_shift(gid, r)
                if rs is not None:
                    nse["roll_shift"] = dnorm(rs)
            st.sod -= near_q
            st.q = self._q_of(gid)
            st.settle = se = nse
            if spec.expiry == "roll" and spec.roll_from == "date" and spec.roll_date:
                self._grids[gid] = dc_replace(spec, roll_date="")     # 指定日期只用一次：到期了也清掉
                self._grids_dirty = True
            self._led_dirty = True
            u = unit(spec.kind)
            if near_q > 0:
                self._alert(f"LG{gid} {near} 到期結算：網格帳本的 {near_q} {u}歸 0" +
                            ("，換月後在新月份補回" if st.active and was else ""), "info", grid=gid, key=f"settle:{gid}")
            self._log(f"LG{gid} {near} 收盤結算：近月 {near_q} {u}歸 0（網格部位剩 {st.q} {u}）")
        if se.get("state") != "settled":
            return
        if not st.active and not se.get("far") and self._q_of(gid) == 0:
            st.held_code = ""              # 沒在跑、也沒有部位：下次開始重新找合約
            st.extra.pop("held_ltd_code", None)
            st.extra.pop("held_ltd", None)
            st.extra.pop("refill", None)
            st.established = False
            se["state"] = "done"
            st.roll = None
            self._led_dirty = True
            return
        new = se.get("far") or self._next_code(gid, near, now)
        if not new:
            self._gnote(gid, "找不到下個月合約，等一下再換月")
            return
        self._switch_month(gid, new, now)

    def _settle_wait(self, gid: str, near: str, now: dt.datetime) -> str:
        """結算歸 0 之前要等的（""＝可以算了）：連上、連上（接回）後的同步做完、這次連上後向券商更新（refresh:true）過一次；
        近月的委託都要有最終結果：路上的（送單中、刪單中、結果不明）等結果；還掛著的等收盤後向券商更新過一次（成交都對進來了）
        才當成到期失效。向券商更新照最短間隔排（不是固定秒數輪詢）。"""
        if self._broker is None or not self._connected:
            return "還沒連上券商：連上、同步委託後才結算帳本"
        if self._need_resync:
            return "等同步委託後再結算帳本"
        live = [o for o in self._grid_orders(gid, live_only=True) if (o.code or "").strip().upper() == near]
        if any(o.state in BUSY for o in live):
            return "等近月還在路上的委託有結果，再結算帳本"
        close_at = expiry.near_close_at(self._ltd_of(self._grids[gid], near))
        rt = self._rt_ok_at.get(KIND_FUTURE)
        if rt is None or (live and (close_at is None or rt < close_at)):
            self._refresh_soon(KIND_FUTURE, now, 0, "結算前向券商更新委託", essential=True)
            return "等向券商更新委託（確認近月的委託都結束了），再結算帳本"
        for o in live:                     # 收盤後向券商更新過：近月合約已經收盤，還掛著的單不會再成交
            o.cancelled = o.qty - o.filled
            o.state = ST_DONE
            o.msg = o.msg or "到期收盤失效"
            self._mark(o, now)
        return ""

    def _switch_month(self, gid: str, new: str, now: dt.datetime) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        se = st.settle if isinstance(st.settle, dict) else {}
        old = st.held_code
        settle_d = self._ltd_of(spec, old)
        info = self._code_info(new, now)
        st.held_code = new
        st.acct_ack = 0                        # G3 接受過的差距是舊月份的：新月份重新算
        st.extra.pop("held_ltd_code", None)
        st.extra.pop("held_ltd", None)
        st.extra.pop("ltd_closed", None)
        if info is not None:
            self._remember_ltd(st, info)
        amount = None
        if spec.shift_on_roll == "spread":
            amount = dec(se.get("roll_shift")) if se.get("roll_shift") is not None else dec(se.get("shift"))
            if amount is None and st.active:
                self._alert(f"LG{gid} 結算日 13:25 抓不到兩個月份的五檔，換到 {new} 後格價不平移", "warn", grid=gid,
                            key=f"shift:{gid}")
        if amount:
            self._apply_shift(gid, amount, old, new, now)
        refill = bool(st.active and se.get("was"))
        if refill:
            st.established = False
            st.initial = None
            st.extra["refill"] = True
            if settle_d is not None:           # 下一個有參加的時段連續交易開始（指數期 15:00；有夜盤的個股期 17:25；其他隔天 08:45）
                ra = expiry.settle_times(settle_d, spec.root, specmod.eff_day_only(spec), self._is_trading_day)["refill_at"]
                se["refill_at"] = iso(ra) if ra is not None and ra > now else ""
        se["state"] = "refill" if refill else "done"
        se["to"] = new
        st.settle = se
        st.roll = None
        self._prepped.pop(gid, None)           # 新月份要重新做時段準備（合約、訂閱）
        self._release_subs()                   # 舊月份沒有網格要了：行情放掉
        self._led_dirty = True
        self._log(f"LG{gid} 換月：{old} → {new}" + ("，下一個時段連續交易開始時補回" if refill else ""))

    def _refill_done(self, gid: str) -> None:
        """換月補回完成（或不用補）：清掉補回的記號。"""
        st = self._led[gid]
        if st.extra.pop("refill", None):
            se = st.settle if isinstance(st.settle, dict) else {}
            if se.get("state") == "refill":
                se["state"] = "done"
            self._led_dirty = True
            self._log(f"LG{gid} 換月補回完成（網格部位 {self._q_of(gid)} {unit(self._grids[gid].kind)}）")

    def _apply_shift(self, gid: str, amount: Decimal, old: str, new: str, now: dt.datetime) -> None:
        """換月平移：上下界、停損價、X 一起平移 amount（帳本記平移量）。"""
        spec = self._grids[gid]
        st = self._led[gid]
        self._grids[gid] = expiry.shifted(spec, amount)
        st.shift = {"amount": dnorm(amount), "from": old, "to": new, "at": iso(now)}
        self._led_dirty = True
        try:
            self._save_grids_now()
        except StoreError as e:
            self._grids_dirty = True
            self._note_once(f"shiftsave:{gid}", f"LG{gid} 平移後的格價存不進網格設定（之後再試）：{e}", "error")
        sp2 = self._grids[gid]
        self._alert(f"LG{gid} 換到 {new}：格價照價差平移 {dnorm(amount)} 點（下界 {dnorm(sp2.lower)}、上界 {dnorm(sp2.upper)}）",
                    "info", grid=gid, key=f"shift:{gid}")

    # ── 自動轉倉（§8.2） ──────────────────────────────────────────────────

    def _roll_round(self, gid: str, ph: sessions.Phase, now: dt.datetime, intents: list, settle: dt.date) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        near = st.held_code
        r = st.roll if isinstance(st.roll, dict) else None
        if r is None or r.get("settle") != settle.isoformat():
            if r is not None and self._roll_locked(st):
                return
            r = st.roll = {"state": expiry.ROLL_IDLE, "phase": expiry.ROLL_IDLE, "settle": settle.isoformat(), "near": near}
            self._led_dirty = True
        rs = expiry.RollState.from_dict(r)
        if rs.phase in expiry.ROLL_END_PHASES:
            return
        start_at = expiry.roll_start(spec, settle, self._is_trading_day)
        cut_at = expiry.roll_stop_at(settle)
        far = rs.far or ""
        soon = start_at is not None and now >= start_at - dt.timedelta(minutes=5)
        if not far and (rs.phase != expiry.ROLL_IDLE or soon or now >= cut_at):
            far = self._next_code(gid, near, now)
        if not far:
            if rs.phase == expiry.ROLL_IDLE and start_at is None:
                self._gnote(gid, "轉倉日期沒填（或已經用過）：這個月不會自動轉倉")
            if rs.phase in (expiry.ROLL_IDLE, expiry.ROLL_WATCH) and now < cut_at:
                if soon:
                    self._gnote(gid, "找不到下個月合約，轉倉先等")
                return
        fi = self._code_info(far, now) if far else None
        if fi is not None and far not in self._subs and (rs.phase != expiry.ROLL_IDLE or soon):
            self._subscribe(gid, fi, now)
        rs.near, rs.far = near, far
        run = r.get("run") if isinstance(r.get("run"), dict) else None
        lf, lfin, lfail = 0, False, False
        if run is not None and rs.leg > 0 and int(run.get("batch") or 0) == rs.batch and int(run.get("leg") or 0) == rs.leg:
            if rs.forced and not run.get("sure") and not run.get("final"):
                run["sure"] = True             # 時間到改用一定成交的送法：還掛著的先刪
                self._led_dirty = True
            lf, lfin, lfail = self._roll_leg(gid, r, run, now, intents)
        nm, fm = self._m(near), (self._m(far) if far else None)
        ok, _val, why = (expiry.roll_value(spec, spec.direction, nm.book, fm.book, (nm.last, nm.last_ts),
                                           (fm.last, fm.last_ts), now) if fm is not None
                         else (False, None, "找不到下個月合約"))
        run_cids = set((run or {}).get("cids") or [])
        codes = {near, far}
        # 路上的單＝送單中、刪單中、結果不明（結果會改帳上部位的）；別的網格掛著的單不算（它們的 CLOSE 另外扣 others_close）
        in_flight = any(o.state in BUSY and (o.code or "").strip().upper() in codes and o.cid not in run_cids
                        for o in self._orders.values())
        lfa = [t for t in (self._last_fill.get(near), self._last_fill.get(far)) if t is not None]
        cs = close_side(spec.direction)
        others = sum(o.remaining for o in self._orders.values()
                     if self._is_live(o) and o.grid_id != gid and (o.code or "").strip().upper() == near
                     and o.side == cs and o.cond == "Cover")
        acct = r.get("acct")
        if acct is None and rs.asked_pos:
            ra = parse_iso(r.get("pos_retry_at"))
            if ra is not None and now >= ra:
                rs.asked_pos = False           # 上次讀不到：再讀一次
                r.pop("pos_retry_at", None)
        ctx = expiry.RollCtx(
            now=now, start_at=start_at, continuous=bool(ph.continuous), paused=bool(st.paused) or not st.established,
            near_closed=now >= expiry.near_close_at(settle), cond_ok=ok, cond_text=why,
            cancel_done=not self._grid_orders(gid, live_only=True, roles=("grid", "initial")), in_flight=in_flight,
            last_fill_at=max(lfa) if lfa else None, q=self._split_of(gid).get(near, 0),
            acct_same_dir=int(acct) if acct is not None else None, others_close=others, leg_filled=lf, leg_final=lfin,
            leg_failed=lfail, force_at=expiry.roll_force_at(spec, settle),
            stop_at=cut_at if spec.roll_deadline == "stop" else None)
        new, act = expiry.roll_next(rs, spec, ctx)
        self._roll_store(r, new)
        r["cond_text"] = why if new.phase == expiry.ROLL_WATCH and not ok else ""
        k = act.kind
        if k == "watch":
            self._log(f"LG{gid} 到了轉倉開始時間（{near} → {far}），開始看條件")
            if fi is not None:
                self._subscribe(gid, fi, now)
        elif k == "cancel_grid":
            if not r.get("t0"):
                r["t0"] = iso(now)
                self._led_dirty = True
                self._alert(f"LG{gid} 轉倉開始：{near} → {far}（先刪網格單）", "info", grid=gid, key=f"roll:{gid}")
            if pricing.can_cancel(ph):
                for o in self._grid_orders(gid, live_only=True, roles=("grid", "initial")):
                    if o.state == ST_WORKING:
                        intents.append(Intent("cancel", 0.7, gid=gid, cid=o.cid))
        elif k == "read_positions":
            self._roll_read(gid, r, near, far, now)
        elif k == "send":
            run = self._roll_new_run(r, new, act, now)
            try:
                self._save_ledger_now()        # 這一腳先存進帳本再送（當機重開照紀錄接，不會重送）
            except StoreError as e:
                self._log(f"LG{gid} 轉倉紀錄存不進去（這一腳先不送）：{e}", "error")
            self._roll_leg(gid, r, run, now, intents)
        elif k == "stop_leg":
            self._roll_stop_leg(gid, r, now, intents)
            self._gnote(gid, f"轉倉：{act.text}")
        elif k == "rolled":
            self._roll_done(gid, r, now)
        elif k == "stuck":
            self._roll_stuck(gid, act.text, now)
        elif k == "settle":
            self._alert(f"LG{gid} {act.text}", "warn", grid=gid, key=f"roll:{gid}")
        elif k == "stopped":
            self._roll_stopped(gid, act.text, now)
        elif act.text and new.phase != expiry.ROLL_IDLE:
            self._gnote(gid, f"轉倉：{act.text}")

    def _roll_stop_leg(self, gid: str, r: dict, now: dt.datetime, intents: list) -> None:
        """roll_deadline=stop 到了：目前這一腳停下來（還掛著的刪掉，成交多少算多少），等它有最終結果再決定另一腳。"""
        run = r.get("run") if isinstance(r.get("run"), dict) else None
        if run is None or run.get("final"):
            return
        if not run.get("stopped"):
            run["stopped"] = True
            self._led_dirty = True
        lph = self._phase_of_code(gid, str(run.get("code") or ""), now)
        if not pricing.can_cancel(lph):
            return
        for c in run.get("cids") or []:
            o = self._orders.get(c)
            if o is not None and o.state == ST_WORKING:
                intents.append(Intent("cancel", 1.5, gid=gid, cid=c))

    def _roll_store(self, r: dict, new: Any) -> None:
        d = new.to_dict()
        d["state"] = new.phase
        if any(r.get(k) != v for k, v in d.items()):
            r.update(d)
            self._led_dirty = True

    def _roll_read(self, gid: str, r: dict, near: str, far: str, now: dt.datetime) -> None:
        """轉倉 prepare：讀一次帳上部位（帳務查詢）。讀不到就用時段準備的帳上基準＋本時段成交估；都沒有 60 秒後再讀。"""
        spec = self._grids[gid]
        st = self._led[gid]
        d = d_of(spec.direction)
        rows = self._read_positions(KIND_FUTURE, now, "轉倉前")
        if rows is None:
            if near in self._acct_base:
                r["acct"] = max(0, d * (self._acct_base[near] + self._fills_net(near, st.sod_sid)))
                r["acct_src"] = "est"
                self._log(f"LG{gid} 轉倉前讀不到帳上部位，改用時段準備的讀數估（{r['acct']} 口）", "warn")
            else:
                r["pos_retry_at"] = iso(now + dt.timedelta(seconds=ROLL_POS_RETRY_S))
                self._gnote(gid, f"轉倉前讀不到帳上部位，{ROLL_POS_RETRY_S} 秒後再讀")
            self._led_dirty = True
            return
        r["acct"] = max(0, d * guard.net_of(rows, near, KIND_FUTURE))
        r["acct_src"] = "read"
        if far and far not in self._acct_base:
            self._acct_base[far] = guard.net_of(rows, far, KIND_FUTURE) - self._fills_net(far, st.sod_sid)
        self._led_dirty = True

    def _roll_new_run(self, r: dict, new: Any, act: Any, now: dt.datetime) -> dict:
        prev = r.get("run") if isinstance(r.get("run"), dict) else None
        done = list(r.get("cids_done") or [])
        if prev is not None:
            done += [c for c in prev.get("cids") or [] if c not in done]
        r["cids_done"] = done[-400:]
        run = {"batch": new.batch, "leg": act.leg, "code": act.code, "side": act.side, "oc": act.oc, "qty": int(act.qty),
               "sure": bool(act.sure), "t0": iso(now), "cids": [], "tries": 0, "attempt_qty": int(act.qty),
               "alerted": False, "stopped": False, "alt": False, "alt_n": 0, "retry_n": 0, "retry_until": "",
               "seen_fail": [], "mkp_bad": False, "lmt_bad": False, "nofill": 0, "f_mark": None, "final": False,
               "failed": False}
        r["run"] = run
        self._led_dirty = True
        return run

    def _leg_final(self, run: dict, filled: int, failed: bool) -> tuple[int, bool, bool]:
        run["final"] = True
        run["failed"] = bool(failed or filled < int(run.get("qty") or 0))
        self._led_dirty = True
        return filled, True, run["failed"]

    def _roll_leg(self, gid: str, r: dict, run: dict, now: dt.datetime, intents: list) -> tuple[int, bool, bool]:
        """轉倉的一腳（照 journal 找這一腳的委託：帳本晚存、重開也不會漏掉已經送出的）→ (已成交, 有最終結果, 失敗)。"""
        code, side, oc = str(run.get("code") or ""), str(run.get("side") or ""), str(run.get("oc") or "")
        qty = int(run.get("qty") or 0)
        t0 = str(run.get("t0") or "")
        skip = set(r.get("cids_done") or [])
        orders = sorted((o for o in self._orders.values()
                         if o.grid_id == gid and o.role in ROLL_ROLES and (o.code or "").strip().upper() == code
                         and o.side == side and (o.created or "") >= t0 and o.cid not in skip),
                        key=lambda o: (o.created, o.cid))
        cids = run.setdefault("cids", [])
        for o in orders:
            if o.cid not in cids:
                cids.append(o.cid)
                self._led_dirty = True
        filled = min(qty, sum(o.filled for o in orders))
        live = [o for o in orders if self._is_live(o)]
        if run.get("final"):
            return filled, True, bool(run.get("failed"))
        if filled >= qty and not live:
            return self._leg_final(run, filled, False)
        lph = self._phase_of_code(gid, code, now)
        info = self._code_info(code, now)
        if info is None:
            self._gnote(gid, f"轉倉：{code} 還沒有今天的合約資料，先等")
            if run.get("stopped") and not live:
                return self._leg_final(run, filled, True)
            return filled, False, False
        role = "roll_out" if oc == CLOSE else "roll_in"
        if run.get("sure"):
            return self._roll_leg_sure(gid, run, orders, live, filled, qty, info, lph, role, now, intents)
        return self._roll_leg_chase(gid, run, orders, live, filled, qty, info, lph, role, now, intents)

    def _roll_px(self, gid: str, run: dict, info: Any, lph: sessions.Phase, now: dt.datetime) -> pricing.Px:
        """轉倉兩腳自己的送單價格（roll_px_buy／roll_px_sell／roll_px_ticks）；價格被退過就換單別（限價↔範圍市價）。"""
        spec = self._grids[gid]
        side = run["side"]
        ref = spec.roll_px_buy if side == BUY else spec.roll_px_sell
        if run.get("alt"):
            ref = ("ask1" if side == BUY else "bid1") if ref in ("mkp", "mkt") else "mkp"
        rule = specmod.rule_of(spec, info)
        if rule is None:
            return pricing.Px(False, reason="不知道這個商品的跳動單位")
        book, why = self._book_code(run["code"], now)
        px = pricing.price_for(ref, side, book, rule, info.limit_up, info.limit_down, spec.roll_px_ticks, KIND_FUTURE,
                               phase=lph)
        if not px.ok and book is None and why:
            return pricing.Px(False, reason=why)
        return px

    def _roll_leg_chase(self, gid: str, run: dict, orders: list, live: list, filled: int, qty: int, info: Any,
                        lph: sessions.Phase, role: str, now: dt.datetime, intents: list) -> tuple[int, bool, bool]:
        spec = self._grids[gid]
        side, code, oc = run["side"], run["code"], run["oc"]
        tries = int(run.get("tries") or 0)
        cur = [o for o in orders if o.chase == tries and not self._jx(o).get("unsent")]
        sent_at = min((parse_iso(o.created) for o in cur if parse_iso(o.created)), default=None)
        cst = pricing.ChaseState(locked=qty, filled=filled, tries=tries, attempt_qty=int(run.get("attempt_qty") or qty),
                                 attempt_sent=sum(o.qty for o in cur), sent_at=sent_at,
                                 alerted=bool(run.get("alerted")), stopped=bool(run.get("stopped")))
        if run.get("stopped") and not live:
            return self._leg_final(run, filled, filled < qty)
        ru = parse_iso(run.get("retry_until"))
        if ru is not None and now < ru:
            return filled, False, False
        cfg = pricing.chase_cfg(spec, roll=True)
        px = self._roll_px(gid, run, info, lph, now)
        pt = px.price_type if px.ok else (cur[-1].price_type if cur else PT_LMT)
        ioc = (px.order_type == OT_IOC) if px.ok else bool(cur and cur[-1].order_type == OT_IOC)
        step = pricing.chase_next(cst, cur, now, cfg, ioc=ioc, can_cancel=pricing.can_cancel(lph), kind=KIND_FUTURE,
                                  price_type=pt, night=lph.night)
        a = step.action
        if a == "done":
            return self._leg_final(run, filled, filled < qty)
        if a == "rejected":
            seen = run.setdefault("seen_fail", [])
            new = [c for c in step.cids if c not in seen]
            if not new:
                return filled, False, False
            seen.extend(new)
            self._led_dirty = True
            o = self._orders.get(new[0])
            msg = o.msg if o is not None else ""
            not_sent = any(self._jx(self._orders[c]).get("not_sent") for c in new if c in self._orders)
            cls = "temporary" if not_sent else pricing.classify_reject(msg)
            if cls == "temporary":
                n = int(run.get("retry_n") or 0) + 1
                wait = pricing.retry_after(n)
                if wait is not None:
                    run["retry_n"] = n
                    run["retry_until"] = iso(now + dt.timedelta(seconds=wait))
                    for c in new:
                        if c in self._orders:
                            self._jx(self._orders[c])["unsent"] = True
                    return filled, False, False
            if cls == "price" and int(run.get("alt_n") or 0) < 2:
                run["alt"] = not run.get("alt")
                run["alt_n"] = int(run.get("alt_n") or 0) + 1
                for c in new:
                    if c in self._orders:
                        self._jx(self._orders[c])["unsent"] = True
                return filled, False, False
            run["stopped"] = True
            self._alert(f"LG{gid} 轉倉的委託被退單（{msg}）", "warn", grid=gid, key=f"roll:{gid}")
            if not live:
                return self._leg_final(run, filled, True)
            return filled, False, False
        if a == "wait":
            if step.reason and step.reason != "等上一筆有結果":
                self._gnote(gid, f"轉倉：{step.reason}")
            return filled, False, False
        if a in ("alert", "stop"):
            run["alerted"] = True
            self._led_dirty = True
            if a == "stop":
                run["stopped"] = True          # 追價用完：還掛著的刪掉，成交多少算多少（另一腳只做真的成交的口數）
                if pricing.can_cancel(lph):
                    for o in live:
                        if o.state == ST_WORKING:
                            intents.append(Intent("cancel", 1.5, gid=gid, cid=o.cid))
                if not live:
                    return self._leg_final(run, filled, True)
            self._alert(f"LG{gid} 轉倉：{step.reason}", "warn", grid=gid, key=f"roll:{gid}")
            return filled, False, False
        if a == "cancel":
            for c in step.cids:
                intents.append(Intent("cancel", 1.5, gid=gid, cid=c))
            return filled, False, False
        if a == "send":
            if not px.ok:
                self._gnote(gid, f"轉倉：{px.reason}")
                return filled, False, False
            new_state = step.state
            chase_no = new_state.tries if new_state is not None else tries
            cids = run.setdefault("cids", [])

            def before(o: Any) -> None:
                if new_state is not None and int(run.get("tries") or 0) != new_state.tries:
                    run["tries"] = new_state.tries
                    run["attempt_qty"] = new_state.attempt_qty
                if o.cid not in cids:
                    cids.append(o.cid)

            for qq in step.qtys:
                intents.append(Intent("place", 4, gid=gid, role=role, side=side, qty=int(qq), price=px.price,
                                      price_type=px.price_type, order_type=px.order_type, oc=oc, chase=chase_no,
                                      keep_left=0, code=code, phase=lph, before=before,
                                      short=self._roll_short(run) if oc == CLOSE else None))
        return filled, False, False

    def _roll_short(self, run: dict) -> Callable[[int], None]:
        """轉倉平近月那一腳被帳上可平量夾小：這一腳送完就停（沒成交到的不再補），之後照第 1 腳只成交一部分處理。"""
        def short(n: int) -> None:
            if not run.get("stopped"):
                run["stopped"] = True
                run["short"] = int(n)
                self._led_dirty = True
        return short

    def _roll_leg_sure(self, gid: str, run: dict, orders: list, live: list, filled: int, qty: int, info: Any,
                       lph: sessions.Phase, role: str, now: dt.datetime, intents: list) -> tuple[int, bool, bool]:
        """一定成交的送法（roll_deadline=force 時間到以後）：範圍市價 IOC → 被退改漲跌停價 IOC →「連續」3 輪沒成交改漲跌停價
        ROD（有成交就重新算，不是總輪數）；兩種都被退 → 這一腳失敗。"""
        side, code, oc = run["side"], run["code"], run["oc"]
        seen = run.setdefault("seen_fail", [])
        for o in orders:
            if o.state != ST_FAILED or o.cid in seen:
                continue
            seen.append(o.cid)
            self._led_dirty = True
            cls = "temporary" if self._jx(o).get("not_sent") else pricing.classify_reject(o.msg)
            if cls == "temporary":
                n = int(run.get("retry_n") or 0) + 1
                wait = pricing.retry_after(n)
                if wait is not None:
                    run["retry_n"] = n
                    run["retry_until"] = iso(now + dt.timedelta(seconds=wait))
                    continue
                run["stopped"] = True
            elif o.price_type == PT_MKP:
                run["mkp_bad"] = True
            elif cls == "price":
                run["lmt_bad"] = True
            else:
                run["stopped"] = True
            if run.get("stopped"):
                self._alert(f"LG{gid} 轉倉的委託被退單（{o.msg}）", "warn", grid=gid, key=f"roll:{gid}")
        if run.get("stopped") or (run.get("mkp_bad") and run.get("lmt_bad")):
            if not live:
                return self._leg_final(run, filled, True)
            return filled, False, False
        if live:
            if pricing.can_cancel(lph):
                for o in live:                 # 改成一定成交之前（追價時）還掛著的單：先刪，等結果再用一定成交的送法
                    if o.state == ST_WORKING and not self._jx(o).get("sure"):
                        intents.append(Intent("cancel", 1.5, gid=gid, cid=o.cid))
            return filled, False, False
        if filled >= qty:
            return self._leg_final(run, filled, False)
        ru = parse_iso(run.get("retry_until"))
        if ru is not None and now < ru:
            return filled, False, False
        mark = run.get("f_mark")
        if mark is not None:
            run["nofill"] = 0 if filled > int(mark) else int(run.get("nofill") or 0) + 1
            run["f_mark"] = None
            self._led_dirty = True
        px = pricing.sure_step(KIND_FUTURE, side, info.limit_up, info.limit_down, rounds=int(run.get("nofill") or 0),
                               mkp_bad=bool(run.get("mkp_bad")), lmt_bad=bool(run.get("lmt_bad")),
                               continuous=bool(lph.continuous))
        if not px.ok:
            self._gnote(gid, f"轉倉：{px.reason}")
            return filled, False, False
        cids = run.setdefault("cids", [])
        f0 = filled

        def before(o: Any) -> None:
            if o.cid not in cids:
                cids.append(o.cid)
            run["f_mark"] = f0
            self._jx(o)["sure"] = True

        for qq in pricing.split_qty(qty - filled, KIND_FUTURE, px.price_type, lph.night, chunk=px.chunk):
            intents.append(Intent("place", 4, gid=gid, role=role, side=side, qty=int(qq), price=px.price,
                                  price_type=px.price_type, order_type=px.order_type, oc=oc,
                                  chase=int(run.get("nofill") or 0), keep_left=0, code=code, phase=lph, before=before,
                                  short=self._roll_short(run) if oc == CLOSE else None))
        return filled, False, False

    def _roll_avgs(self, gid: str, r: dict) -> tuple[Decimal | None, Decimal | None]:
        """這次轉倉兩腳的平均成交價（近月、遠月）。"""
        t0 = str(r.get("t0") or "")
        near, far = str(r.get("near") or ""), str(r.get("far") or "")
        tot = {near: [Decimal(0), 0], far: [Decimal(0), 0]}
        for j in self._journals.values():
            for f in j.fills:
                if f.get("grid") != gid or f.get("role") not in ROLL_ROLES or str(f.get("ts") or "") < t0[:19]:
                    continue
                c = str(f.get("code") or "").strip().upper()
                p, n = dec(f.get("price")), int(f.get("qty") or 0)
                if c in tot and p is not None and n > 0:
                    tot[c][0] += p * n
                    tot[c][1] += n
        avg = {c: (v[0] / v[1] if v[1] else None) for c, v in tot.items()}
        return avg.get(near), avg.get(far)

    def _roll_shift(self, gid: str, r: dict) -> Decimal | None:
        spec = self._grids[gid]
        na, fa = self._roll_avgs(gid, r)
        rule = specmod.rule_of(spec, self._info_of(gid))
        return expiry.shift_amount_fills(na, fa, rule) if rule is not None else None

    def _roll_done(self, gid: str, r: dict, now: dt.datetime) -> None:
        """轉完：held_code＝遠月；shift_on_roll=spread 照平均成交價差平移；網格馬上在遠月照常交易；指定日期用過就清。"""
        spec = self._grids[gid]
        st = self._led[gid]
        old, far = st.held_code, str(r.get("far") or "")
        if not far:
            return
        amount = self._roll_shift(gid, r) if spec.shift_on_roll == "spread" and int(r.get("done") or 0) > 0 else None
        info = self._code_info(far, now)
        st.held_code = far
        st.acct_ack = 0                        # G3 接受過的差距是近月的：遠月重新算
        st.extra.pop("held_ltd_code", None)
        st.extra.pop("held_ltd", None)
        st.extra.pop("ltd_closed", None)
        if info is not None:
            self._remember_ltd(st, info)
        if amount:
            self._apply_shift(gid, amount, old, far, now)
        if spec.roll_from == "date" and spec.roll_date:
            self._grids[gid] = dc_replace(self._grids[gid], roll_date="")
            self._grids_dirty = True
        st.extra["roll_last"] = {"text": f"已轉倉到 {far}（{int(r.get('done') or 0)} 口）", "until": r.get("settle")}
        self._prepped.pop(gid, None)           # 遠月重新做時段準備（合約、訂閱；不重讀部位、sod 不動）
        self._release_subs()                   # 近月沒有網格要了：行情放掉
        self._led_dirty = True
        self._alert(f"LG{gid} 轉倉完成：{int(r.get('done') or 0)} 口從 {old} 換到 {far}，網格在 {far} 照常交易", "info",
                    grid=gid, key=f"roll:{gid}")

    def _roll_stuck(self, gid: str, text: str, now: dt.datetime) -> None:
        """轉倉失敗（兩種單別都被退、追價用完、帳上沒有部位）：網格停、提醒。"""
        st = self._led[gid]
        st.active = False
        st.initial = None
        st.extra["cancel_all"] = True
        self._led_dirty = True
        self._alert(f"LG{gid} {text}", "error", grid=gid, key=f"roll:{gid}")

    def _roll_stopped(self, gid: str, text: str, now: dt.datetime) -> None:
        """roll_deadline=stop：結算日 13:25 還沒轉完 → 刪單、網格停止（到期停止）、提醒；近月剩下的讓它結算。"""
        st = self._led[gid]
        st.active = False
        st.initial = None
        st.extra["cancel_all"] = True
        st.extra["expired"] = True
        st.extra["expired_text"] = "到期停止（轉倉沒轉完）"
        self._led_dirty = True
        self._alert(f"LG{gid} {text}", "warn", grid=gid, key=f"roll:{gid}")

    # ── 快照 ──────────────────────────────────────────────────────────────

    def _expiry_view(self, gid: str, info: Any, now: dt.datetime) -> dict:
        sp = self._grids[gid]
        st = self._led[gid]
        ltd = self._ltd_of(sp, st.held_code) if st.held_code else getattr(info, "last_trading_date", None)
        base = {"settle": "照結算價結算，下一個時段在新月份補回", "roll": "結算前自動轉到下個月",
                "remind": "結算前提醒；到期網格停止"}.get(sp.expiry, "")
        state, extra, roll_start = "idle", "", None
        se = st.settle if isinstance(st.settle, dict) else {}
        if sp.expiry == "roll":
            r = st.roll if isinstance(st.roll, dict) else {}
            rs = expiry.RollState.from_dict(r) if (ltd is not None and r.get("settle") == ltd.isoformat()) \
                else expiry.RollState()
            state = rs.phase
            sa = expiry.roll_start(sp, ltd, self._is_trading_day) if ltd is not None else None
            roll_start = iso(sa) or None
            extra = expiry.roll_text(rs)
            if rs.phase == expiry.ROLL_WATCH and r.get("cond_text"):
                extra += f"（{r['cond_text']}）"
            last = st.extra.get("roll_last") if isinstance(st.extra.get("roll_last"), dict) else None
            if not extra and last and str(last.get("until") or "") >= now.date().isoformat():
                extra = str(last.get("text") or "")
            if not extra and sa is not None:
                extra = f"{_md(sa)} {sa:%H:%M} 起轉倉"
        if st.extra.get("expired"):
            state, extra = "expired", str(st.extra.get("expired_text") or "到期停止")
        elif se.get("state") == "cancel" and se.get("near") == st.held_code:
            state, extra = "settling", "13:25 已刪近月網格單，13:30 結算後換月"
        elif se.get("state") == "refill" and not st.established:
            state, extra = "refill", f"近月已結算，在 {se.get('to') or st.held_code} 補回中"
        text = (f"{_md(ltd)} 結算：" if ltd else "") + base + (f"；{extra}" if extra else "")
        return {"mode": sp.expiry, "settle_date": ltd.isoformat() if ltd else None, "roll_start": roll_start,
                "state": state, "text": text}


# ════════ 引擎（Engine） ════════════════════════════════════════════════════════════════════════════════

SETTINGS_FILE = "settings.json"
LAST_CTX_FILE = "last_ctx.json"
ENV_NAME = {"sim": "模擬環境", "prod": "正式環境"}
CONNECT_BACKOFF_S = (5, 15, 30, 60)
JOURNAL_DAYS = 5               # 讀幾天內的 journal（網格的 sod_sid 那一份一定讀）
PAUSE_RANK = {"journal": 9, "g2": 8, "from_bak": 7, "dropped": 6, "g3": 5}   # 其他暫停都是 1


class EngineError(Exception):
    """引擎沒有在時間內回覆（主機回「結果不明」）、或引擎不能做這件事。"""


class _LogAdapter:
    """主機給的 log：可以直接叫 log(msg, level)，也可以有 .log／.info／.warn／.error。"""

    def __init__(self, log: Any) -> None:
        self._log = log

    def __call__(self, msg: Any, level: str = "info") -> None:
        lg = self._log
        if lg is None:
            return
        try:
            if callable(lg) and not hasattr(lg, "log"):
                lg(msg, level)
            elif hasattr(lg, "log"):
                lg.log(msg, level)
            else:
                getattr(lg, {"warn": "warn", "error": "error"}.get(level, "info"))(msg)
        except Exception:  # noqa: BLE001  日誌不能害引擎停
            pass


class Engine(OrdersMixin, ExpiryMixin, GridMixin, ApiMixin):
    """見檔頭。ExpiryMixin 排在 GridMixin 前面：它的到期、除權息方法蓋掉 GridMixin 留的掛勾。"""

    TICK_S = 0.5
    CALL_TIMEOUT_S = 10.0
    SYNC_EVERY_S = 15.0
    TOTAL_EVERY_S = 300.0

    def __init__(self, data_dir: Any, sidecar: str = "", *, log: Any = None, broker_factory: Any = None,
                 clock: Callable[[], dt.datetime] | None = None, calendar: Any = None,
                 exr_lookup: Callable[..., Any] | None = None) -> None:
        # exr_lookup(data_dir, code, start, end, *, today, market) -> exrights.Lookup（丟例外＝查不到）：除權息查詢，在背景
        # 執行緒呼叫；None＝exrights.lookup（連網）。測試傳假的；_exr_inline＝True 時在引擎執行緒直接查（測試用）。
        self._exr_lookup: Callable[..., Any] = exr_lookup or _default_exr_lookup
        self._exr_inline = False
        self._data = Path(data_dir)
        self._data.mkdir(parents=True, exist_ok=True)
        self._sidecar = str(sidecar or "")
        self._log = _LogAdapter(log)
        self._clock: Callable[[], dt.datetime] = clock or taipei_now
        self._settings = self._load_settings()
        self._budget = Budget(self._data, settings=specmod.settings_to_dict(self._settings), clock=self._clock)
        if broker_factory is None:
            from .broker_http import make_factory
            broker_factory = make_factory(self._sidecar or None, clock=self._clock, budget=self._budget)
        self._factory = broker_factory
        if calendar is None:
            from .calendar_tw import TradingCalendar
            calendar = TradingCalendar(self._data, clock=self._clock)
        self._cal = calendar
        self._q: queue.Queue = queue.Queue()
        self._wake = threading.Event()
        self._stop_ev = threading.Event()
        self._thread: threading.Thread | None = None
        self._step_lock = threading.RLock()
        self._snap_lock = threading.Lock()
        self._snap: dict = {}
        self._round_no = 0
        # 連線
        self._web: dict | None = None
        self._web_bad = 0
        self._prod_ok = False
        self._broker: Any = None
        self._gen = 0
        self._connected = False
        self._conn_text = "還沒看到網頁版的登入"
        self._next_connect_at: dt.datetime | None = None
        self._connect_fails = 0
        self._need_resync = False
        self._down_since: dt.datetime | None = None
        self._accounts: dict = {"stock": None, "future": None}
        self._env_seen: str | None = None
        self._next_sync: dt.datetime | None = None
        self._next_total: dt.datetime | None = None
        self._cal_day = ""
        self._catalog_day = ""
        self._catalog_retry: dt.datetime | None = None
        self._catalog_job: dict | None = None      # 背景讀商品表中（讀完經佇列交回引擎執行緒）
        self._catalog_thread: bool | None = None   # None＝引擎執行緒在跑就背景讀；True／False＝一定背景／一定當場讀（測試用）
        # 這個帳戶的資料
        self._ctx: dict | None = None
        self._inst: Any = None
        self._grids: dict[str, specmod.GridSpec] = {}
        self._next_id = 1
        self._led: dict[str, GridState] = {}
        self._alerts: list[dict] = []
        self._alert_seq = 0
        self._galerts: list[dict] = []
        self._grids_dirty = False
        self._led_dirty = False
        self._budget_note = ""
        self._notes: dict[str, tuple[str, dt.datetime]] = {}
        self._orders_init()
        self._grid_init()
        self._api_init()
        self._load_last_ctx()
        self._publish(self._clock())

    # ── §13.1 介面 ────────────────────────────────────────────────────────

    def start(self) -> None:
        """起引擎執行緒（上一次用的帳戶的網格、帳本、委託已經讀進來給畫面看；連線等 web_state）。"""
        if self._thread is not None and self._thread.is_alive():
            return
        self._stop_ev.clear()
        try:
            if hasattr(self._cal, "refresh_in_background"):
                self._cal.refresh_in_background()
                self._cal_day = self._clock().date().isoformat()
        except Exception:  # noqa: BLE001
            pass
        self._thread = threading.Thread(target=self._run, name="glite-engine", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 5) -> None:
        """停引擎（掛著的委託不刪）：存檔、關掉券商連線（不登出網頁版）、放掉單一實例鎖。"""
        self._stop_ev.set()
        self._wake.set()
        t = self._thread
        if t is not None and t is not threading.current_thread():
            t.join(timeout=max(0.1, float(timeout)))
        got = self._step_lock.acquire(timeout=max(0.1, float(timeout)))
        try:
            now = self._clock()
            try:
                self._flush(now)
            except Exception:  # noqa: BLE001
                pass
            self._close_broker()
            if self._inst is not None:
                try:
                    self._inst.release()
                except Exception:  # noqa: BLE001
                    pass
                self._inst = None
        finally:
            if got:
                self._step_lock.release()

    def snapshot(self) -> dict:
        """§13 的快照（深複本，JSON 可以直接序列化）。"""
        import copy
        with self._snap_lock:
            return copy.deepcopy(self._snap)

    def web_state(self, info: dict) -> None:
        """主機看網頁版登入的結果（每 3 秒）：丟進佇列，下一輪由引擎決定連線、中斷。"""
        self._q.put(("web", dict(info or {})))
        self._wake.set()

    def call(self, name: str, **kw: Any) -> Any:
        """在引擎執行緒上跑 WebApi 的方法；逾時 10 秒丟 EngineError。參數錯誤回 {ok: False, error}。"""
        if name == "state":
            return self.snapshot()
        fn = self._api_fn(name)
        if fn is None:
            return {"ok": False, "error": f"沒有這個功能：{name}"}
        try:
            inspect.signature(fn).bind(**kw)
        except TypeError:
            allowed = [p for p in inspect.signature(fn).parameters]
            return {"ok": False, "error": f"參數不對：{name} " + (f"只收 {'、'.join(allowed)}" if allowed else "不用參數")}
        t = self._thread
        if t is not None and threading.current_thread() is t:
            return self._run_cmd(fn, name, kw)
        if t is None or not t.is_alive():
            with self._step_lock:
                now = self._clock()
                self._drain(now)
                r = self._run_cmd(fn, name, kw)
                self._flush(now)
                self._publish(now)
                return r
        box: dict = {"done": threading.Event(), "result": None}
        self._q.put(("cmd", name, kw, box, fn))
        self._wake.set()
        if not box["done"].wait(self.CALL_TIMEOUT_S):
            raise EngineError(f"{name} 沒有在 {int(self.CALL_TIMEOUT_S)} 秒內完成")
        return box["result"]

    # ── 執行緒與每一輪 ────────────────────────────────────────────────────

    def _run(self) -> None:
        while not self._stop_ev.is_set():
            try:
                self.step()
            except Exception as e:  # noqa: BLE001
                self._internal_error(e)
            self._wake.wait(timeout=self.TICK_S)
            self._wake.clear()
            if not self._stop_ev.is_set():
                self._stop_ev.wait(0.02)

    def _sink(self, gen: int) -> Callable[[object], None]:
        def put(ev: object) -> None:
            self._q.put(("ev", gen, ev))
            if not isinstance(ev, (TickEvent, BidAskEvent)):
                self._wake.set()
        return put

    def _run_cmd(self, fn: Callable, name: str, kw: dict) -> Any:
        try:
            r = fn(**kw)
        except EngineError as e:
            return {"ok": False, "error": str(e)}
        except Exception as e:  # noqa: BLE001
            self._log(f"指令 {name} 出錯：{type(e).__name__}：{e}\n{traceback.format_exc()}", "error")
            return {"ok": False, "error": f"程式出錯了（{type(e).__name__}：{e}）"}
        return {"ok": True} if r is None else r

    def step(self) -> None:
        """引擎的一輪（執行緒每 0.5 秒叫一次；測試直接叫）。"""
        with self._step_lock:
            now = self._clock()
            self._round_no += 1
            try:
                self._drain(now)
                self._daily(now)
                self._conn_step(now)
                if self._connected and self._broker is not None:
                    self._session_step(now)
                intents: list[Intent] = []
                for gid in sorted(self._grids):
                    try:
                        self._grid_round(gid, now, intents)
                    except Exception as e:  # noqa: BLE001  一個網格出錯不影響別的
                        self._internal_error(e, gid)
                if intents:
                    self._send_intents(intents, now)
                for m in self._mkt.values():
                    m.low = m.high = None
            except Exception as e:  # noqa: BLE001
                self._internal_error(e)
            finally:
                try:
                    self._flush(now)
                except Exception as e:  # noqa: BLE001
                    self._internal_error(e)
                self._publish(now)

    def _drain(self, now: dt.datetime) -> None:
        while True:
            try:
                item = self._q.get_nowait()
            except queue.Empty:
                return
            kind = item[0]
            if kind == "ev":
                if item[1] != self._gen:
                    continue                    # 舊連線的事件
                try:
                    self._event(item[2], now)
                except Exception as e:  # noqa: BLE001
                    self._internal_error(e)
            elif kind == "web":
                self._web = item[1]
            elif kind == "cmd":
                _k, name, kw, box, fn = item
                box["result"] = self._run_cmd(fn, name, kw)
                # 畫面按完馬上問 state：這一輪後面（連線、讀帳務、送單）可能要好幾秒，先把指令的結果放進快照
                self._publish(now)
                box["done"].set()
            elif kind == "catalog":
                _k, day, cat, err = item
                self._catalog_job = None
                self._catalog_done(day, cat, err)

    def _event(self, ev: Any, now: dt.datetime) -> None:
        if isinstance(ev, DealEvent):
            self._on_deal_event(ev, now)
        elif isinstance(ev, OrderEvent):
            self._on_order_event(ev, now)
        elif isinstance(ev, TickEvent):
            self._on_tick(ev, now)
        elif isinstance(ev, BidAskEvent):
            self._on_bidask(ev, now)
        elif isinstance(ev, SessionEvent):
            if ev.kind == "down":
                self._down_since = self._down_since or now
                self._note_once("down", f"券商連線中斷（{ev.info}）：先不送單，接回後先同步", "warn")
            elif ev.kind == "reconnected":
                self._down_since = None
                self._need_resync = True
                self._rt_ok_at = {}              # 斷線期間的成交要等接回後向券商更新過才算數（結算前要有）
                self._resync_next = None         # 先讀一次快取；refresh:true 照最短間隔
                self._log(f"券商連線接回來了（{ev.info}）：先同步委託再送單")

    def _daily(self, now: dt.datetime) -> None:
        day = now.date().isoformat()
        if self._cal_day and self._cal_day != day and self._thread is not None:
            self._cal_day = day
            try:
                if hasattr(self._cal, "refresh_in_background"):
                    self._cal.refresh_in_background()
            except Exception:  # noqa: BLE001
                pass

    def _is_trading_day(self, d: dt.date) -> bool | None:
        try:
            if callable(self._cal) and not hasattr(self._cal, "is_trading_day"):
                return self._cal(d)
            return self._cal.is_trading_day(d)
        except Exception:  # noqa: BLE001  行事曆壞了一律當讀不到（不送單）
            return None

    def _internal_error(self, e: BaseException, gid: str = "") -> None:
        self._log(f"引擎出錯{('（LG' + gid + '）') if gid else ''}：{type(e).__name__}：{e}\n{traceback.format_exc()}",
                  "error")
        self._note_once(f"err:{type(e).__name__}", f"程式內部出錯（{type(e).__name__}：{e}），詳情在紀錄裡", "error")

    def _note_once(self, key: str, text: str, level: str = "info") -> None:
        now = self._clock()
        old = self._notes.get(key)
        if old is not None and old[0] == text and (now - old[1]).total_seconds() < 600:
            return
        self._notes[key] = (text, now)
        self._log(text, level)

    # ── 連線（§13.1 web_state） ───────────────────────────────────────────

    def _conn_step(self, now: dt.datetime) -> None:
        info = self._web
        if info is None:
            return
        b = self._broker
        if b is not None:
            why = str(getattr(b, "dropped_why", "") or "")
            if why:
                self._drop(why, now)
                return
        if not info.get("logged_in"):
            self._web_bad += 1
            self._env_seen = info.get("env") or self._env_seen
            if self._broker is not None and self._web_bad >= 2:
                self._close_broker()
                self._connected = False
                self._log("網頁版登出了（或連不上）：先停止送單，掛著的委託不刪")
            self._conn_text = str(info.get("why") or "網頁版還沒登入永豐")
            return
        self._web_bad = 0
        env = info.get("env")
        if env not in ("sim", "prod"):
            self._conn_text = "看不出網頁版登入的是模擬還是正式環境"
            return
        self._env_seen = env
        acct = self._acct_of(info)
        if self._ctx is not None and (self._ctx["env"] != env or self._ctx["acct"] != acct):
            if self._broker is not None or any(st.active for st in self._led.values()):
                self._drop("網頁版換了" + ("環境（模擬／正式）" if self._ctx["env"] != env else "帳戶（API Key）"), now)
            else:
                self._unload_ctx()
        if self._ctx is None:
            try:
                self._load_ctx(env, acct)
            except EngineError as e:
                self._conn_text = str(e)
                return
        if env == "prod" and not self._prod_ok:
            self._conn_text = "網頁版登入的是正式環境：要先按「確認連正式環境」才會連"
            return
        if self._broker is None:
            if self._next_connect_at is None or now >= self._next_connect_at:
                self._connect(env, info, now)
            return
        # 連著：券商那邊斷太久就自己重連（同一個物件 close＋connect，換了帳戶會丟錯）
        try:
            alive = bool(self._broker.is_connected())
        except Exception:  # noqa: BLE001
            alive = False
        if alive:
            self._down_since = None
        else:
            self._down_since = self._down_since or now
            if (now - self._down_since).total_seconds() >= 20 and (self._next_connect_at is None
                                                                      or now >= self._next_connect_at):
                self._reconnect(env, info, now)

    @staticmethod
    def _acct_of(info: dict) -> str:
        ident = "".join(ch for ch in str(info.get("ident") or "").lower() if ch.isalnum())[:16]
        return ident or "default"

    def _backoff(self, now: dt.datetime) -> None:
        s = CONNECT_BACKOFF_S[min(self._connect_fails, len(CONNECT_BACKOFF_S) - 1)]
        self._connect_fails += 1
        self._next_connect_at = now + dt.timedelta(seconds=s)

    def _connect(self, env: str, info: dict, now: dt.datetime) -> None:
        try:
            b = self._factory(env, dict(info.get("accounts") or {}))
        except Exception as e:  # noqa: BLE001
            self._conn_text = f"連線準備失敗：{e}"
            self._backoff(now)
            return
        self._gen += 1
        try:
            b.set_sink(self._sink(self._gen))
            ainfo = b.connect() or {}
        except Exception as e:  # noqa: BLE001
            self._conn_text = f"連不上：{e}"
            self._log(f"連線失敗：{e}", "warn")
            try:
                b.close()
            except Exception:  # noqa: BLE001
                pass
            self._backoff(now)
            return
        self._broker = b
        self._after_connect(ainfo, env, now)

    def _reconnect(self, env: str, info: dict, now: dt.datetime) -> None:
        b = self._broker
        self._gen += 1
        try:
            b.close()
            b.set_sink(self._sink(self._gen))
            ainfo = b.connect() or {}
        except Exception as e:  # noqa: BLE001
            self._conn_text = f"券商連線中斷，重連失敗：{e}"
            self._backoff(now)
            if str(getattr(b, "dropped_why", "") or ""):
                self._drop(str(b.dropped_why), now)
            return
        self._after_connect(ainfo, env, now)

    def _after_connect(self, ainfo: dict, env: str, now: dt.datetime) -> None:
        b = self._broker
        self._connected = True
        self._connect_fails = 0
        self._next_connect_at = None
        self._down_since = None
        acc = {}
        for k in ("stock", "future"):
            a = ainfo.get(k) if isinstance(ainfo, dict) else None
            aid = str((a or {}).get("account_id") or "") if isinstance(a, dict) else ""
            acc[k] = _mask(aid) if aid else (self._web or {}).get("accounts", {}).get(k)
        self._accounts = acc
        learn = getattr(b, "learn_orders", None)
        if callable(learn):
            try:
                learn(list(self._orders.values()))          # 空的也交（不然回報會排隊 5 秒）
            except Exception as e:  # noqa: BLE001
                self._log(f"交委託紀錄給券商層時出錯：{e}", "warn")
        self._need_resync = True
        self._resync_next = None
        self._rt_ok_at = {}                                 # 這次連上以後的 refresh:true 重新記
        self._resync(now, first=True)                       # 剛連上的第一次 refresh:true 不看最短間隔
        # 券商層的行情訂閱清掉了（新的物件、或同一個物件 close＋connect）：引擎記的也清掉，在跑的網格馬上重新訂
        before = set(self._subs)
        self._subs.clear()
        self._subs_refused.clear()
        try:
            self._resub_all(now, before)
        except Exception as e:  # noqa: BLE001
            self._log(f"重新訂行情時出錯：{type(e).__name__}：{e}", "warn")
        self._next_sync = now + dt.timedelta(seconds=self.SYNC_EVERY_S)
        self._next_total = now
        self._conn_text = f"已連線（{ENV_NAME.get(env, env)}）"
        self._log(f"{APP_ZH} 已連線（{ENV_NAME.get(env, env)}）")

    def _resync(self, now: dt.datetime, *, first: bool = False) -> None:
        """連上、接回後先同步一次才送單：refresh:true（剛連上的第一次不看最短間隔；接回的照最短間隔、失敗照退避）；
        這一刻不能送或失敗 → 退回讀快取（refresh:false，不算次數，沒成功的話每 5 秒再試）。不能送的 refresh:true 排到可以送的
        那一刻再補一次（必要的查詢）。"""
        kinds = self._kinds_in_use()
        if not kinds:
            self._need_resync = False
            return
        if not first and self._resync_next is not None and now < self._resync_next:
            return
        ok_all = True
        for k in kinds:
            ok = False
            if first or self._refresh_ok(k, now):
                ok = self._sync(now, refresh=True, kinds=[k], why="連上", force=first)
            elif k not in self._refresh_due:
                self._refresh_soon(k, now, 0, "接回後向券商更新", essential=True)
            if not ok:
                ok = self._sync(now, refresh=False, kinds=[k], why="連上（讀快取）")
            ok_all = ok_all and ok
        self._need_resync = not ok_all
        self._resync_next = None if ok_all else now + dt.timedelta(seconds=RESYNC_CACHE_RETRY_S)

    def _close_broker(self) -> None:
        b = self._broker
        self._broker = None
        self._connected = False
        self._rt_ok_at = {}
        self._gen += 1
        if b is not None:
            try:
                b.close()
            except Exception:  # noqa: BLE001
                pass

    def _drop(self, why: str, now: dt.datetime) -> None:
        """換環境、換帳戶：停止自動（執行中的網格標暫停）、委託不刪、提醒列出還掛著的單與部位。"""
        lines = []
        for gid, spec in sorted(self._grids.items()):
            st = self._led[gid]
            live = self._grid_orders(gid, live_only=True)
            q = self._q_of(gid)
            if st.active:
                self._pause(gid, "dropped", f"{why}：網格先暫停（換回原本的帳戶後按「繼續」）", now, alert=False)
            if live or q:
                u = specmod.unit(spec.kind)
                lines.append(f"LG{gid} {spec.code}：網格部位 {q} {u}，還掛著 {len(live)} 筆委託")
        try:
            self._save_ledger_now()
        except Exception:  # noqa: BLE001
            pass
        text = f"{why}：原本帳戶的網格停止自動、委託沒有刪" + ("（" + "；".join(lines) + "）" if lines else "")
        self._galert(text, "error")
        self._log(text, "warn")
        self._close_broker()
        self._unload_ctx()
        self._conn_text = why

    def _session_step(self, now: dt.datetime) -> None:
        b = self._broker
        if self._next_total is None or now >= self._next_total:
            # 整台的次數先讀（只問本機、不算次數）：這一輪要不要做不是必要的查詢，看的是最新的讀數
            self._next_total = now + dt.timedelta(seconds=self.TOTAL_EVERY_S)
            try:
                r = b.acct_total_today(now)
            except Exception:  # noqa: BLE001
                r = None
            if r is None:
                self._budget.set_total(None)     # 讀不到：budget 保留上次的數字（標「上次讀到」）
            else:
                self._budget.set_total(int(r[0]), bool(r[1]))
            try:
                t = b.subs_total()
                self._subs_total = int(t) if t is not None else None
            except Exception:  # noqa: BLE001
                self._subs_total = None
        try:
            alive = bool(b.is_connected())
        except Exception:  # noqa: BLE001
            alive = False
        if self._need_resync and alive:          # 券商那邊斷著就不試（接回後再同步）
            self._resync(now)
        if self._next_sync is None or now >= self._next_sync or (self._sync_due is not None and now >= self._sync_due):
            self._next_sync = now + dt.timedelta(seconds=self.SYNC_EVERY_S)
            self._sync_due = None
            if self._kinds_in_use():
                self._sync(now, refresh=False, kinds=None, why="定時讀快取")
        if alive:
            self._refresh_step(now)
            self._unknown_step(now)
        self._due_reads(now)
        self._catalog_step(now)

    def _catalog_step(self, now: dt.datetime) -> None:
        """商品表（搜尋、月份選單用）：每天從伺服器的合約資料存一次 data\\catalog.json。只在沒有網格在時段裡、沒有路上的委託時做
        （讀全部合約會讓伺服器忙一下）。讀不到就照用上次存的或內建種子。
        引擎執行緒在跑的時候在背景執行緒讀（正式環境要 5 秒上下；在引擎執行緒讀，這段時間畫面按什麼都要等），讀完經佇列交回來存檔。"""
        day = now.date().isoformat()
        if self._catalog_day == day or self._broker is None or self._catalog_job is not None:
            return
        if str(self._catalog().get("day") or "") == day:
            self._catalog_day = day                 # 今天已經存過（例：啟動器重開過）：不再讀一次
            return
        if self._catalog_retry is not None and now < self._catalog_retry:
            return
        if any(self._grid_orders(g, live_only=True) for g in self._grids):
            return
        for gid in self._grids:
            ph = self._ph.get(gid)
            if ph is not None and ph.state != sessions.ST_CLOSED:
                return
        self._catalog_retry = now + dt.timedelta(minutes=30)        # 讀不到：30 分鐘後再試
        broker = self._broker

        def fetch() -> tuple[Any, str]:
            try:
                return broker.catalog(), ""
            except Exception as e:  # noqa: BLE001
                return None, str(e) or type(e).__name__

        bg = self._catalog_thread
        if bg is None:
            bg = self._thread is not None and threading.current_thread() is self._thread
        if not bg:
            cat, err = fetch()
            self._catalog_done(day, cat, err)
            return
        self._catalog_job = {"day": day}
        q, wake = self._q, self._wake

        def run() -> None:
            cat, err = fetch()
            q.put(("catalog", day, cat, err))
            wake.set()

        threading.Thread(target=run, name="glite-catalog", daemon=True).start()

    def _catalog_done(self, day: str, cat: Any, err: str) -> None:
        if err:
            self._log(f"商品表讀不到（照用舊的）：{err}", "warn")
            return
        if not isinstance(cat, dict) or not cat.get("stocks") or not cat.get("futures"):
            return
        cat = dict(cat, day=day)                    # 哪一天讀的：重開後同一天不再讀
        try:
            save_catalog(self._data, cat)
        except StoreError as e:
            self._log(f"商品表存檔失敗：{e}", "warn")
            return
        self._catalog_day = day
        self._cat = None
        self._log(f"商品表更新了（股票 {len(cat['stocks'])} 檔、期貨 {len(cat['futures'])} 種）")

    def _kinds_in_use(self) -> list[str]:
        kinds = set()
        for gid, spec in self._grids.items():
            st = self._led.get(gid)
            if st is None:
                continue
            if st.active or st.stop or st.exit or self._grid_orders(gid, live_only=True):
                kinds.add(spec.kind)
        for o in self._orders.values():
            if o.state == ST_UNKNOWN:
                kinds.add(o.kind or KIND_STOCK)
        return sorted(kinds)

    # ── 每個網格（§12 的順序） ────────────────────────────────────────────

    def _grid_round(self, gid: str, now: dt.datetime, intents: list) -> None:
        spec = self._grids[gid]
        st = self._led[gid]
        self._gnotes[gid] = []
        ph = self._phase(gid, now)
        live = self._grid_orders(gid, live_only=True)
        if not (st.active or live or (st.stop and st.stop.get("state") in ("cancel", "exit")) or st.exit):
            self._expiry_idle(gid, now)                # 沒在跑的網格：持有月份到期一樣要把帳本歸 0
            st.q = self._q_of(gid)
            return
        if st.paused and st.paused.get("kind") in ("journal",):
            self._gnote(gid, st.paused.get("text") or "委託紀錄讀不到，先不送單")
            if not st.active and live:
                self._idle_cancels(gid, ph, now, intents)  # 停止了：認得的掛單照樣刪（只刪、不送新單；暫停留著）
            return
        if not ph.calendar_ok:
            self._gnote(gid, "行事曆讀不到，先不送單")
        self._prep(gid, ph, now)                       # 時段準備
        self._ensure_subs(gid, ph, now)                # 要的行情沒訂著就補訂（重新連上、停止後再開始）
        self._step_exrights(gid, ph, now, intents)     # 除權息（ExpiryMixin）
        self._g2_cancels(gid, ph, now, intents)        # G2／G3（讀到帳上部位時已經套用；G2 要刪這個月份的網格單）
        nph = self._night_left(gid, ph, now)           # 夜盤中才改成只做日盤：這個夜盤剩下的時間停損照夜盤看
        sph = nph if nph is not None else ph
        self._stop_check(gid, sph, now)                # 停損檢查（暫停中照樣觸發）
        self._step_expiry(gid, ph, now, intents)       # 到期（ExpiryMixin）
        self._idle_cancels(gid, ph, now, intents)
        if nph is not None and pricing.can_cancel(nph):
            for o in self._grid_orders(gid, live_only=True, roles=("grid", "initial")):
                if o.state == ST_WORKING and o.session == nph.sid:
                    intents.append(Intent("cancel", 2, gid=gid, cid=o.cid))   # 只做日盤：這個夜盤的網格單刪掉
        self._initial_step(gid, ph, now, intents)      # 補部位
        self._plan_step(gid, ph, now, intents)         # 計畫＋對帳
        n0 = len(intents)
        self._stop_step(gid, sph, now, intents)        # 停損出場
        if nph is not None:
            for it in intents[n0:]:
                if it.kind == "place" and it.phase is None:
                    it.phase = nph
        self._exit_step(gid, ph, now, intents)         # 出清
        st.q = self._q_of(gid)
        if self._trading(ph) and st.active:
            m = self._mkt.get(st.held_code or spec.code)
            if m is None or m.tick_at is None or (now - m.tick_at).total_seconds() >= 30:
                self._quote(gid, now)                  # 30 秒沒有成交：補一次快照（節流）
        avg, realized = self._pnl_now(gid)
        a2, r2 = (None if avg is None else str(avg)), str(realized)
        if (st.avg_cost, st.realized_today) != (a2, r2):
            st.avg_cost, st.realized_today = a2, r2
            self._led_dirty = True

    def _idle_cancels(self, gid: str, ph: Any, now: dt.datetime, intents: list) -> None:
        """不在執行中的網格還掛著的單（停止網格之後）：刪掉。"""
        st = self._led[gid]
        if st.active or not pricing.can_cancel(ph):
            return
        stopping = st.stop is not None and st.stop.get("state") in ("cancel", "exit")
        cancel_all = bool(st.extra.get("cancel_all"))
        for o in self._grid_orders(gid, live_only=True):
            if o.state != ST_WORKING:
                continue
            if o.role == "exit" and st.exit is not None:
                continue
            if o.role == "stop" and (stopping or (st.stop is not None and not cancel_all)):
                continue
            intents.append(Intent("cancel", 2, gid=gid, cid=o.cid))
        if cancel_all and not self._grid_orders(gid, live_only=True):
            st.extra.pop("cancel_all", None)
            self._led_dirty = True

    def _send_intents(self, intents: list, now: dt.datetime) -> None:
        intents.sort(key=lambda it: it.prio)
        for it in intents:
            if not self._rate_ok(now):
                self._note_once("rate", "委託操作太快（每秒、每 10 秒有上限），剩下的下一輪再送")
                return
            if it.kind == "cancel":
                o = self._orders.get(it.cid)
                if o is None or o.state != ST_WORKING:
                    continue
                ra = parse_iso(self._jx(o).get("cancel_retry_at"))
                if ra is not None and now < ra:
                    continue                           # 上次刪不掉：隔 5 秒、同步核對過再刪
                self._cancel(o, now)
                continue
            why = self._send_ok(now, it.role)
            if why:
                self._note_once("send-block", f"先不送單：{why}")
                continue
            if not self._intent_ok(it, now):
                continue
            spec = self._grids[it.gid]
            st = self._led[it.gid]
            code = it.code or st.held_code or (spec.code if spec.kind == KIND_STOCK else "")
            o = self._new_order(it.gid, st.sod_sid, role=it.role, side=it.side, qty=it.qty,
                                cond=cond_for(spec.kind, it.oc), code=code, kind=spec.kind, price=it.price,
                                price_type=it.price_type, order_type=it.order_type, level=it.level, chase=it.chase,
                                attempt=it.attempt, now=now)
            if it.before is not None:
                it.before(o)
            self._led_dirty = True
            res = self._place(o, now, pre_save=self._save_ledger_now)
            if res is not None and it.after is not None:
                it.after(o, res)

    def _intent_ok(self, it: Intent, now: dt.datetime) -> bool:
        spec = self._grids.get(it.gid)
        st = self._led.get(it.gid)
        ph = it.phase if it.phase is not None else self._ph.get(it.gid)
        if spec is None or st is None or ph is None or it.qty <= 0:
            return False
        if not ph.calendar_ok or st.sod_sid != ph.sid or not ph.sid:
            return False
        if st.paused:
            kind = st.paused.get("kind")
            if kind in ("g2", "journal", "from_bak", "dropped"):
                return False                  # 再看一次 G2：反方向部位時連停損也先不出
            if it.role not in ("stop", "exit") + ROLL_ROLES:
                return False                  # 轉倉這一筆的另一腳照樣做完（新的一筆在暫停中不會開始）
        if it.role in ("grid", "initial"):
            hold = self._hold_reason(it.gid, now)
            if hold:
                self._gnote(it.gid, hold)
                return False
        why = pricing.allowed(ph, it.price_type, it.order_type, spec.kind)
        if why:
            self._gnote(it.gid, why)
            return False
        if not (st.held_code or spec.kind == KIND_STOCK):
            return False
        if it.oc == CLOSE:
            code = (it.code or st.held_code or spec.code).strip().upper()
            keep_left = int(spec.keep) if it.keep_left is None else int(it.keep_left)
            cap = max(0, self._q_of(it.gid) - keep_left - self._working_close(it.gid))
            if len(self._split_of(it.gid)) > 1:         # 轉倉中分在兩個月份：這個月份也不能超過網格在這個月份的
                cap = min(cap, max(0, self._q_on(it.gid, code) - self._working_close(it.gid, code)))
            room = self._g1_room(it.gid, code if spec.kind == KIND_FUTURE else "")
            lim = cap if room is None else max(0, min(cap, room))
            if it.qty > lim and it.role in ("stop", "exit", "roll_out"):
                # 停損、出清、轉倉平近月：夾到可以平的量再送（不要整筆丟掉）
                if lim <= 0:
                    if room is not None and room <= 0:
                        self._gnote(it.gid, "帳上這個月份已經沒有可以平的部位，先不送平倉單")
                    else:
                        self._gnote(it.gid, "只出網格自己的部位：已經沒有可以出的量，先不送")
                    if it.short is not None:
                        it.short(0)
                    if it.role == "stop" and cap > 0 and room is not None and room <= 0 \
                            and not self._grid_orders(it.gid, live_only=True, roles=("stop",)):
                        self._stop_stuck(it.gid, f"帳上這個月份已經沒有可以平的部位：網格記 {cap} {unit(spec.kind)}，"
                                                 "請核對部位後按「校正部位」", now)
                    return False
                if room is not None and lim == room and room < cap:
                    self._gnote(it.gid, f"帳上這個月份可以平的只剩 {lim} 口：這一筆先送 {lim} 口")
                else:
                    self._gnote(it.gid, f"只出網格自己的部位：這一筆先送 {lim} {unit(spec.kind)}")
                it.qty = lim
                if it.short is not None:
                    it.short(lim)
                return True
            if it.qty > cap:
                self._gnote(it.gid, "只出網格自己的部位：這一筆超過可以出的量，先不送")
                return False
            if room is not None and it.qty > room:
                self._gnote(it.gid, f"帳上這個月份可以平的只剩 {max(0, room)} 口，先不送平倉單")
                return False
        return True

    # ── 存檔 ──────────────────────────────────────────────────────────────

    def _settings_path(self) -> Path:
        return self._data / SETTINGS_FILE

    def _load_settings(self) -> specmod.Settings:
        try:
            raw = read_json(self._settings_path(), None)
        except StoreError:
            raw = None
        s = specmod.settings_from_dict(raw)
        if specmod.validate_settings(s):
            s = specmod.Settings()
        return s

    def _save_settings(self) -> None:
        atomic_write_json(self._settings_path(), specmod.settings_to_dict(self._settings))

    def _sdir(self) -> Path:
        return paths.state_dir(self._data, self._ctx["env"], self._ctx["acct"])

    def _save_grids_now(self) -> None:
        if self._ctx is None:
            return
        data = {"version": 1, "next_id": self._next_id,
                "grids": [specmod.to_dict(self._grids[g]) for g in sorted(self._grids)]}
        atomic_write_json(self._sdir() / GRIDS_FILE, data)
        self._grids_dirty = False

    def _save_ledger_now(self) -> None:
        """存帳本（送單前也叫：寫不進去就不送）。失敗丟 StoreError。"""
        if self._ctx is None:
            return
        data = {"version": LEDGER_VERSION, "grids": {g: self._led[g].to_dict() for g in sorted(self._led)},
                "alerts": self._alerts, "alert_seq": self._alert_seq}
        atomic_write_json(self._sdir() / LEDGER_FILE, data)
        self._led_dirty = False

    def _flush(self, now: dt.datetime) -> None:
        if self._ctx is None:
            return
        self._save_dirty_journals()
        if self._led_dirty:
            try:
                self._save_ledger_now()
            except StoreError as e:
                self._note_once("lsave", f"網格帳本存檔失敗（之後再試）：{e}", "error")
        if self._grids_dirty:
            try:
                self._save_grids_now()
            except StoreError as e:
                self._note_once("gsave", f"網格設定存檔失敗（之後再試）：{e}", "error")

    def _load_last_ctx(self) -> None:
        """上一次用的帳戶：先讀進來給畫面看（連線等 web_state）。"""
        try:
            raw = read_json(self._data / LAST_CTX_FILE, None)
        except StoreError:
            raw = None
        if not isinstance(raw, dict):
            return
        env, acct = raw.get("env"), raw.get("acct")
        if env in ("sim", "prod") and isinstance(acct, str) and paths.ACCT_RE.match(acct):
            try:
                self._load_ctx(env, acct)
            except EngineError as e:
                self._conn_text = str(e)

    def _load_ctx(self, env: str, acct: str) -> None:
        """讀這個帳戶的網格、帳本、委託（換帳戶時先 _unload_ctx）。"""
        if self._ctx is not None and self._ctx["env"] == env and self._ctx["acct"] == acct:
            return
        self._unload_ctx()
        inst = SingleInstance(f"eng_{env}_{acct}", self._data)
        if not inst.acquire():
            raise EngineError(f"已經有另一個{APP_ZH}在用這個帳戶的資料夾，這裡先不連")
        self._inst = inst
        self._ctx = {"env": env, "acct": acct}
        sdir = self._sdir()
        sdir.mkdir(parents=True, exist_ok=True)
        try:
            raw = read_json(sdir / GRIDS_FILE, None)
        except StoreError:
            raw = None
        raw = raw if isinstance(raw, dict) else {}
        self._grids = {}
        for d in raw.get("grids") or []:
            sp = specmod.from_dict(d)
            if sp.id:
                self._grids[sp.id] = sp
        try:
            self._next_id = max(int(raw.get("next_id") or 1), max((int(g) for g in self._grids if g.isdigit()),
                                                                   default=0) + 1)
        except (TypeError, ValueError):
            self._next_id = max((int(g) for g in self._grids if g.isdigit()), default=0) + 1
        info: dict = {}
        try:
            lraw = read_json(sdir / LEDGER_FILE, None, info=info)
        except StoreError:
            lraw = None
        lraw = lraw if isinstance(lraw, dict) else {}
        self._led = {}
        for gid, d in (lraw.get("grids") or {}).items():
            st = GridState.from_dict(d)
            st.id = str(gid)
            self._led[str(gid)] = st
        self._alerts = [a for a in (lraw.get("alerts") or []) if isinstance(a, dict)]
        try:
            self._alert_seq = int(lraw.get("alert_seq") or 0)
        except (TypeError, ValueError):
            self._alert_seq = 0
        for gid in self._grids:
            if gid not in self._led:
                self._led[gid] = GridState(id=gid)
        now = self._clock()
        if info.get("from_bak"):
            for gid, st in self._led.items():
                st.from_bak = True
                if st.active or st.exit is not None:       # 停止了但還在出清的也要先核對（出清照備份的部位出）
                    self._pause(gid, "from_bak", "網格帳本壞了、改用備份讀回來：請先核對部位（校正部位或按「繼續」）", now)
        self._load_journals(now)
        try:
            atomic_write_json(self._data / LAST_CTX_FILE, {"env": env, "acct": acct}, keep_bak=False)
        except StoreError:
            pass

    def _load_journals(self, now: dt.datetime) -> None:
        env, acct = self._ctx["env"], self._ctx["acct"]
        try:
            sids = list_journals(self._data, env, acct)
        except StoreError:
            sids = []
        want = set()
        cut = (now.date() - dt.timedelta(days=JOURNAL_DAYS)).isoformat()
        for sid in sids:
            if sid[:10] >= cut:
                want.add(sid)
        for st in self._led.values():
            if st.sod_sid:
                want.add(st.sod_sid)
        for sid in sorted(want):
            try:
                j = self._load_journal(sid)
            except StoreError as e:
                for gid, st in self._led.items():
                    if st.sod_sid == sid:
                        self._pause(gid, "journal", f"委託紀錄 {sid} 讀不到（{e}）：這個網格先不送單。請先核對券商那邊的"
                                                    "委託與部位，停止網格後按「重設帳本」", now,
                                    actions=[{"id": "ok", "label": "知道了"}])
                continue
            for o in j.orders:
                if o.state == "sending":            # 送出前就當機：不知道有沒有送出 → 結果不明（絕不重送）
                    o.state = ST_UNKNOWN
                    o.msg = o.msg or "程式重開前送出、結果不明"
                    j.dirty = True
        for gid, st in self._led.items():
            st.q = self._q_of(gid)

    def _set_aside_journal(self, sid: str) -> str:
        """讀不到的委託紀錄（含只剩 .bak）另存成 .unread-時間（主檔與 .bak 都搬開，留證），讓出位置：
        之後的委託寫進新的紀錄、重開也不會再因為它暫停。已經讀得到（或記憶體裡已經有這個時段）就不動。成功回 ''，失敗回原因。"""
        if not sid or self._ctx is None or sid in self._journals:
            return ""
        from .store import journal_path
        env, acct = self._ctx["env"], self._ctx["acct"]
        try:
            load_journal(self._data, env, sid, acct=acct)
            return ""
        except StoreError:
            pass
        try:
            p = journal_path(self._data, env, sid, acct)
        except StoreError as e:
            return str(e)
        tag = self._clock().strftime("%Y%m%d-%H%M%S")
        try:
            for src in (p, p.with_name(p.name + ".bak")):
                if src.exists():
                    src.replace(src.with_name(f"{src.name}.unread-{tag}"))
        except OSError as e:
            return str(e)
        self._log(f"委託紀錄 {sid} 讀不到：另存成 .unread-{tag}，之後的委託寫進新的紀錄", "warn")
        return ""

    def _unload_ctx(self) -> None:
        if self._ctx is not None:
            try:
                self._flush(self._clock())
            except Exception:  # noqa: BLE001
                pass
        self._tokens = {}                     # 換帳戶、換環境：之前的確認都不算
        self._ctx = None
        self._grids = {}
        self._led = {}
        self._alerts = []
        self._orders_clear()
        self._grid_init()
        if self._inst is not None:
            try:
                self._inst.release()
            except Exception:  # noqa: BLE001
                pass
            self._inst = None

    # ── 提醒、暫停 ────────────────────────────────────────────────────────

    def _alert(self, text: str, level: str = "info", *, grid: str | None = None, key: str | None = None,
               actions: list | None = None, kind: str = "") -> dict:
        now = self._clock()
        acts = actions if actions is not None else [{"id": "ok", "label": "知道了"}]
        if key:
            for a in self._alerts:
                if a.get("key") == key:
                    # 同一個 key 換了內容（例：別人的成交 → G3）：按鈕跟著換，種類也要跟著換（按鈕才會照新的種類處理）
                    a.update(text=text, level=level, actions=acts, ts=iso(now), kind=kind or a.get("kind", ""),
                             grid=grid if grid is not None else a.get("grid"))
                    self._led_dirty = True
                    return a
        self._alert_seq += 1
        a = {"id": f"a{self._alert_seq}", "level": level, "grid": grid, "text": text, "actions": acts,
             "ts": iso(now), "key": key or f"k{self._alert_seq}", "kind": kind}
        self._alerts.append(a)
        if len(self._alerts) > 60:
            drop = [x for x in self._alerts if not x.get("kind")][:len(self._alerts) - 60]
            self._alerts = [x for x in self._alerts if x not in drop]
        self._led_dirty = True
        self._log(f"提醒：{text}", "warn" if level != "info" else "info")
        return a

    def _galert(self, text: str, level: str = "warn") -> None:
        self._alert_seq += 1
        self._galerts.append({"id": f"g{self._alert_seq}", "level": level, "grid": None, "text": text,
                              "actions": [{"id": "ok", "label": "知道了"}], "ts": iso(self._clock()), "key": "",
                              "kind": "global"})
        self._galerts = self._galerts[-10:]

    def _pause(self, gid: str, kind: str, text: str, now: dt.datetime, *, actions: list | None = None,
               alert: bool = True, data: dict | None = None) -> None:
        """暫停網格（停送新單；停損照樣觸發）。比較嚴重的暫停不會被比較輕的蓋掉
        （委託紀錄讀不到 > 反方向部位 > 帳本用備份 > 換帳戶 > 帳本比帳上多 > 其他）。
        比較輕的暫停（別人的成交、手動改單…）不丟掉：收在比較重的底下（paused.under），那個自動解除（G2、G3 讀到部位對了）時
        恢復比較輕的那個（扣掉 N 的資訊、按鈕照原本的）。data＝要跟著暫停存進帳本的資訊（G3 的 avail／gap、別人成交的口數）。"""
        st = self._led.get(gid)
        if st is None:
            return
        new: dict = {"kind": kind, "text": text, "at": iso(now)}
        if actions is not None:
            new["actions"] = [dict(a) for a in actions]
        if data:
            new.update(data)
        cur = st.paused if isinstance(st.paused, dict) else None
        old = (cur or {}).get("kind")
        if old and PAUSE_RANK.get(old, 1) > PAUSE_RANK.get(kind, 1):
            self._log(f"LG{gid} 已經因為更嚴重的原因暫停（{old}），這次的（{kind}）先收著，那個解除時再提醒：{text}", "warn")
            _under_push(cur, new)
            self._led_dirty = True
            return
        if cur is not None:
            if old != kind and PAUSE_RANK.get(old, 1) < PAUSE_RANK.get(kind, 1):
                new["under"] = cur                       # 比較輕的收在底下
            elif isinstance(cur.get("under"), dict):
                new["under"] = cur["under"]
        st.paused = new
        self._led_dirty = True
        if alert:
            acts = actions if actions is not None else [{"id": "resume", "label": "繼續網格"}]
            self._alert(text, "warn", grid=gid, key=f"pause:{gid}", actions=acts, kind=f"pause:{kind}")

    def _unpause(self, gid: str, msg: str = "", *, restore: bool = False) -> None:
        """解除暫停。restore＝G2、G3 自動解除：收在底下比較輕的暫停（別人的成交、手動改單…）恢復成目前的暫停、重新提醒。"""
        st = self._led.get(gid)
        if st is None or st.paused is None:
            return
        under = st.paused.get("under") if restore and isinstance(st.paused, dict) else None
        st.paused = None
        self._led_dirty = True
        self._alerts = [a for a in self._alerts if a.get("key") != f"pause:{gid}"]
        self._foreign.pop(gid, None)
        if msg:
            self._log(f"LG{gid} {msg}")
        if isinstance(under, dict) and under.get("kind"):
            st.paused = under
            acts = under.get("actions") or [{"id": "resume", "label": "繼續網格"}]
            self._alert(str(under.get("text") or "網格暫停中"), "warn", grid=gid, key=f"pause:{gid}", actions=acts,
                        kind=f"pause:{under.get('kind')}")
            self._log(f"LG{gid} 之前收著的暫停（{under.get('kind')}）還沒處理：網格照樣暫停")


def _under_push(p: dict, q: dict) -> None:
    """把比較輕的暫停 q 收進暫停 p 底下（照輕重排，重的在上；同一種的換成新的，它底下的照留）。"""
    rq = PAUSE_RANK.get(q.get("kind"), 1)
    for _ in range(20):
        u = p.get("under") if isinstance(p.get("under"), dict) else None
        if u is None:
            p["under"] = q
            return
        if u.get("kind") == q.get("kind"):
            if isinstance(u.get("under"), dict):
                q["under"] = u["under"]
            p["under"] = q
            return
        if PAUSE_RANK.get(u.get("kind"), 1) < rq:
            q["under"] = u
            p["under"] = q
            return
        p = u


def _mask(s: str, keep: int = 2) -> str:
    t = str(s or "")
    if len(t) <= keep * 2:
        return "*" * len(t)
    return t[:keep] + "*" * (len(t) - keep * 2) + t[-keep:]


__all__ = ["Engine", "EngineError", "GridState", "Journal", "ENV_NAME", "VERSION"]
