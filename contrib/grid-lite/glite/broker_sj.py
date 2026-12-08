"""永豐 Shioaji 1.7.7 券商實作（env＝'sim' 模擬／'prod' 正式）。

研究依據：docs/research/R1、R2、R7a，並用 .venv 的 1.7.7 實際檢查過簽名、列舉、例外類別（不登入）。

重點：
- shioaji 在 connect() 裡才 import（沒裝 shioaji 也能 import 本模組）；import 之前要先
  paths.prepare_shioaji_env()（本模組會補呼叫一次當保險）。
- 登入在背景執行緒跑、有看門狗逾時（Windows 上 login 可能卡死，GH#237）；逾時後若登入才完成，
  會自動登出，把連線數還回去（每個身分證最多 5 條）。
- 順序：login(subscribe_trade=False, force_refresh=True) → 註冊 callback（1.7.7 登入前註冊會丟 AuthError）
  → subscribe_trade(各帳戶) → 正式環境 activate_ca（必須回 True）並檢查 Account.signed。
- callback 只把正規化事件交給 emit()，不呼叫任何 API。委託回報 msg 是 OrderEventDict
  （像 dict 但不是 dict，巢狀也是），先遞迴轉成 dict 再解析。
- place／cancel 絕不丟例外：逾時、連線中斷、「請再確認委託狀態」、5xx → timeout=True
  （引擎標「待確認」、不重送，等 sync_orders）；券商明確拒絕 → ok=False＋原因。
- 絕不記錄 trade.order（內含憑證簽章 ca）、API Key、密碼、完整帳號與身分證字號。

時間：一律台北時間 naive datetime。Windows 版 Python 沒有 tzdata（.venv 實測 ZoneInfo('Asia/Taipei') 找不到），
所以用固定 UTC+8（台灣沒有日光節約）。
- 成交回報 ts、委託回報 exchange_ts：真正的 Unix epoch 秒 → 轉 UTC+8。
- snapshot.ts：「台北牆上時間當成 UTC」的奈秒 epoch → 直接當 UTC 解讀、不加 8 小時。
"""
from __future__ import annotations

import ast
import hashlib
import datetime as dt
import math
import re
import sys
import threading
import time
from decimal import Decimal, InvalidOperation
from pathlib import Path
from typing import Any, Callable, Iterable

from .broker_base import Broker, BrokerError, LoginError
from .models import (KIND_FUTURE, KIND_STOCK, ContractInfo, DealEvent, LiveOrder, OrderEvent, OrderSnapshot,
                     PlaceResult, PositionRow, Quote, SessionEvent, TickEvent, order_tag)
from .ticks import is_etf_code

try:  # 日誌模組由 infra 代理提供；沒有也不能害本模組 import 失敗
    from . import log as _logmod
except Exception:  # noqa: BLE001
    _logmod = None  # type: ignore[assignment]


def _log(msg: str, level: str = "info") -> None:
    try:
        if _logmod is not None:
            _logmod.log(f"[永豐] {msg}", level)
    except Exception:  # noqa: BLE001
        pass


# ── 常數 ──────────────────────────────────────────────────────────────────

TPE = dt.timezone(dt.timedelta(hours=8), "Asia/Taipei")
ORDER_TIMEOUT_MS = 10_000        # place_order／cancel_order 阻塞等待券商後台回覆
QUERY_TIMEOUT_MS = 15_000        # update_status／list_positions／snapshots
SUB_TRADE_TIMEOUT_MS = 10_000
CA_TIMEOUT_S = 60.0
LOGOUT_TIMEOUT_S = 10.0
SNAPSHOT_CHUNK = 500             # snapshots 每次最多 500 檔
SYNC_WINDOW = dt.timedelta(hours=20)          # sync_orders：已結案的委託只回最近 20 小時的（引擎再依時段過濾）
# 預約單審查 2026-10-04：還活著的狀態（剩餘量 > 0 時）不管什麼時候下的都回——週五 14:30 在券商軟體下的預約單（PreSubmitted）
# 週一要算佔用，以前 20 小時窗連同步結果都不回，庫存頁出清會跟它重複平倉
ALIVE_STATUSES = ("PendingSubmit", "PreSubmitted", "Submitted", "PartFilled")
FUT_QUOTE_MAX_AGE = dt.timedelta(hours=16)    # 期貨快照：最後成交在 16 小時內才算「現價」
RELOAD_THROTTLE_S = 600.0        # 合約資料過期時，每種商品最多 10 分鐘重新載入一次
MAX_STOCK_LOTS = 499
MAX_FUTURE_LOTS = 100
KBARS_TIMEOUT_MS = 60_000        # 歷史 K 線（一個月約 0.35 秒；留寬一點）
# 帳戶額度 2026-10-05（account_quotas）：每個帳務查詢各自用 call_with_timeout 包（券商的 timeout 先到，看門狗再寬 2 秒）；
# 三個查詢（trading_limits、account_balance、margin）只讀這些欄位、數字轉成 Decimal 字串
QUOTA_WATCHDOG_S = QUERY_TIMEOUT_MS / 1000 + 2
QUOTA_STOCK_FIELDS = ("trading_limit", "trading_used", "trading_available", "margin_limit", "margin_used",
                      "margin_available", "short_limit", "short_used", "short_available")
QUOTA_FUTURE_FIELDS = ("equity", "equity_amount", "available_margin", "initial_margin", "maintenance_margin",
                       "margin_call", "risk_indicator", "today_balance", "future_open_position", "order_margin_premium")

STOCK_CONDS = ("Cash", "MarginTrading", "ShortSelling")
FUTURE_OCTYPES = ("New", "Cover", "DayTrade", "Auto")

_EVENT_KIND = {0: "up", 1: "down", 2: "error", 12: "reconnecting", 13: "reconnected"}
_STATE_ALIAS = {"StockOrder": "SORDER", "StockDeal": "SDEAL", "FuturesOrder": "FORDER", "FuturesDeal": "FDEAL"}
_MONTH_LETTERS = "ABCDEFGHIJKL"
# 期交所商品代號 → Shioaji 商品根（其他 2 碼代號一律補 F，例：CD→CDF、TX→TXF；3 碼原樣）
_ROOT_ALIAS = {"MTX": "MXF", "TE": "EXF", "TF": "FXF"}
_SENSITIVE_KEYS = {"account_id", "person_id", "username", "ca", "ca_passwd", "api_key", "secret_key", "token"}

_TIMEOUT_EXC = {"ShioajiTimeoutError", "TimeoutError", "WatchdogTimeout", "MarketDataQueryTimeoutError"}
_CONN_EXC = {"ShioajiConnectionError", "ConnectionError"}
_DEFINITE_EXC = {"BadRequestError", "ValidationError", "TokenError", "AuthError", "AccountNotSignError",
                 "AccountNotProvideError", "CaError", "ShioajiValueError", "ShioajiTypeError",
                 "ShioajiPermissionError", "TypeError", "ValueError", "KeyError", "AttributeError"}
_DEFINITE_CODES = {400, 401, 403, 404, 405, 406, 409, 410, 412, 413, 415, 417, 422, 429, 451, 501}
_UNCERTAIN_CODES = {408, 500, 502, 503, 504}
_CODE_RE = re.compile(r"(?:StatusCode|status_code|\bcode)\s*[:=]\s*(\d{3})\b", re.IGNORECASE)
_STS_RE = re.compile(r"\bSTS\b")
_ENUM_STR_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*\.([A-Za-z_][A-Za-z0-9_]*)$")


# ── 小工具（純函式，測試會直接用） ────────────────────────────────────────

def taipei_now() -> dt.datetime:
    """現在的台北時間（naive）。不看主機時區。"""
    return dt.datetime.now(TPE).replace(tzinfo=None)


def _val(x: Any) -> str:
    """列舉取 .value（'Buy'、'SORDER'…）；'Action.Buy' 這種字串取最後一段；None → ''。"""
    if x is None:
        return ""
    v = getattr(x, "value", x)
    if v is None:
        return ""
    if not isinstance(v, str):
        v = str(v)
    m = _ENUM_STR_RE.match(v)
    return m.group(1) if m else v


def _num_ok(x: Any) -> bool:
    if x is None or isinstance(x, bool):
        return False
    if isinstance(x, float) and (math.isnan(x) or math.isinf(x)):
        return False
    return True


def _dec(x: Any) -> Decimal | None:
    """價格轉 Decimal（float 先轉字串避免二進位誤差）；None／空字串／NaN → None。"""
    if not _num_ok(x):
        return None
    if isinstance(x, Decimal):
        return None if x.is_nan() else x
    try:
        s = str(x).strip()
        if not s:
            return None
        d = Decimal(s)
        return None if (d.is_nan() or d.is_infinite()) else d
    except (InvalidOperation, ValueError, TypeError):
        return None


def _dec_pos(x: Any) -> Decimal | None:
    """> 0 的價格才算數（0 代表沒有）。"""
    d = _dec(x)
    return d if d is not None and d > 0 else None


def _dec_text(x: Any) -> str | None:
    """帳戶額度的數字 → 字串（去掉多餘的 0，跟引擎快照其他金額一致：5000000 → '5000000'、225.6 照舊）；None／NaN → None。"""
    d = _dec(x)
    if d is None:
        return None
    s = format(d.normalize(), "f")
    return s if s not in ("-0", "") else "0"


def _int(x: Any, default: int | None = None) -> int | None:
    if not _num_ok(x):
        return default
    try:
        return int(x)
    except (TypeError, ValueError, OverflowError):
        try:
            return int(Decimal(str(x)))
        except Exception:  # noqa: BLE001
            return default


def _float(x: Any) -> float | None:
    if not _num_ok(x):
        return None
    try:
        f = float(x)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def _to_date(x: Any) -> dt.date | None:
    if x is None or x == "":
        return None
    if isinstance(x, dt.datetime):
        return x.date()
    if isinstance(x, dt.date):
        return x
    s = str(x).strip()
    for fmt in ("%Y-%m-%d", "%Y/%m/%d", "%Y%m%d"):
        try:
            return dt.datetime.strptime(s[:10] if fmt != "%Y%m%d" else s[:8], fmt).date()
        except ValueError:
            continue
    return None


def epoch_to_taipei(x: Any) -> dt.datetime | None:
    """真正的 Unix epoch（秒；太大時自動判斷毫秒／微秒／奈秒）→ 台北時間 naive。0 或 None → None。"""
    f = _float(x)
    if f is None or f <= 0:
        return None
    if f > 1e17:
        f /= 1e9
    elif f > 1e14:
        f /= 1e6
    elif f > 1e11:
        f /= 1e3
    try:
        return dt.datetime.fromtimestamp(f, TPE).replace(tzinfo=None)
    except (OverflowError, OSError, ValueError):
        return None


def snapshot_ts_to_naive(ns: Any) -> dt.datetime | None:
    """snapshot.ts（台北牆上時間當成 UTC 的奈秒 epoch）→ 台北時間 naive。不加 8 小時。"""
    n = _int(ns)
    if n is None or n <= 0:
        return None
    try:
        return dt.datetime(1970, 1, 1) + dt.timedelta(microseconds=n // 1000)
    except OverflowError:
        return None


def to_taipei_naive(x: Any) -> dt.datetime | None:
    """datetime（有時區就換成台北）、epoch 秒、ISO 字串 → 台北時間 naive。"""
    if x is None or x == "":
        return None
    if isinstance(x, dt.datetime):
        if x.tzinfo is not None:
            return x.astimezone(TPE).replace(tzinfo=None)
        return x
    if isinstance(x, (int, float)) and not isinstance(x, bool):
        return epoch_to_taipei(x)
    if isinstance(x, str):
        try:
            return to_taipei_naive(dt.datetime.fromisoformat(x.strip()))
        except ValueError:
            return None
    return None


def mask_id(s: Any, keep: int = 2) -> str:
    """遮蔽帳號／身分證字號：'0012345' → '00***45'。"""
    try:
        if _logmod is not None:
            return _logmod.mask(s, keep)
    except Exception:  # noqa: BLE001
        pass
    t = "" if s is None else str(s)
    if len(t) <= keep * 2:
        return "*" * len(t)
    return t[:keep] + "*" * (len(t) - keep * 2) + t[-keep:]


def to_plain(x: Any, _depth: int = 0) -> Any:
    """把 Shioaji 的 dict-like 包裝（OrderEventDict 等，不是 dict 子類別）遞迴轉成 dict／list／基本型別。"""
    if _depth > 10:
        return x
    if x is None or isinstance(x, (bool, int, float, str, Decimal, dt.date, dt.time)):
        return x
    if isinstance(x, dict):
        return {str(k): to_plain(v, _depth + 1) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [to_plain(v, _depth + 1) for v in x]
    items = getattr(x, "items", None)
    if callable(items):
        try:
            return {str(k): to_plain(v, _depth + 1) for k, v in items()}
        except Exception:  # noqa: BLE001
            pass
    keys = getattr(x, "keys", None)
    if callable(keys):
        try:
            return {str(k): to_plain(x[k], _depth + 1) for k in keys()}
        except Exception:  # noqa: BLE001
            pass
    as_dict = getattr(x, "dict", None)
    if callable(as_dict):
        try:
            return to_plain(as_dict(), _depth + 1)
        except Exception:  # noqa: BLE001
            pass
    v = getattr(x, "value", None)
    if isinstance(v, str):          # 列舉
        return v
    return x


def event_dict(msg: Any) -> dict:
    """委託／成交回報 → dict。OrderEventDict 用 items()；只支援 str() 的舊物件用 literal_eval 備援。"""
    d = to_plain(msg)
    if isinstance(d, dict):
        return d
    try:
        s = msg if isinstance(msg, str) else str(msg)
        r = ast.literal_eval(s)
        if isinstance(r, dict):
            return to_plain(r)
    except Exception:  # noqa: BLE001
        pass
    return {}


def mask_tree(x: Any) -> Any:
    """除錯輸出用：遮蔽帳號、身分證、憑證等欄位。"""
    if isinstance(x, dict):
        out = {}
        for k, v in x.items():
            if k in _SENSITIVE_KEYS:
                out[k] = "<省略>" if k in ("ca", "ca_passwd", "api_key", "secret_key", "token") else mask_id(v)
            else:
                out[k] = mask_tree(v)
        return out
    if isinstance(x, list):
        return [mask_tree(v) for v in x]
    return x


def normalize_future_code(code: str) -> str:
    """期貨代號轉成 Shioaji 月份代號（例 TXFJ6）。給 positions() 用（券商部位代號格式未實測確認）。

    - 已是月份代號（3 碼商品根＋月份字母 A～L＋年尾數，如 TXFJ6、G2FK6）→ 原樣
    - 商品根＋YYYYMM（TXF202610、MXF 202610、MTX202610、TX202610、CD202611）→ 根＋月份字母＋年尾數
      （期交所代號 MTX→MXF、TE→EXF、TF→FXF；其他 2 碼代號補 F，如 TX→TXF、CD→CDF）
    - 連續月（TXFR1）與看不懂的（選擇權等）→ 去空白、轉大寫後原樣
    """
    s = re.sub(r"\s+", "", str(code or "")).upper()
    if re.fullmatch(r"[A-Z0-9]{3}[A-L]\d", s) or re.fullmatch(r"[A-Z0-9]{3}R[12]", s):
        return s
    m = re.fullmatch(r"([A-Z][A-Z0-9]{1,2})(20\d{2})(0[1-9]|1[0-2])", s)
    if m:
        root, yyyy, mm = m.groups()
        if root in _ROOT_ALIAS:
            root = _ROOT_ALIAS[root]
        elif len(root) == 2:
            root = root + "F"
        return f"{root}{_MONTH_LETTERS[int(mm) - 1]}{yyyy[-1]}"
    return s


def _is_etf_like(code: str, category: Any) -> bool:
    """適用 ETF 升降單位表的證券（ETF／ETN／受益證券）。
    依據（2026-10-02 合約快取 3,153 檔）：所有 00 開頭代號的 category 都是 '00'（ETF）；
    category '00' 另含 ETN（02 開頭 6 碼，如 020000）、受益證券（T 結尾，如 01001T）、
    轉換公司債（5 碼數字）與 DR（9110）——後兩者不適用 ETF 表，所以不能只看 category。"""
    c = (code or "").strip().upper()
    if is_etf_code(c):
        return True
    if str(category or "").strip() == "00":
        if len(c) == 6 and c.startswith("02"):
            return True
        if c.endswith("T") and c[:-1].isdigit():
            return True
    return False


def _exc_names(e: BaseException) -> set[str]:
    return {c.__name__ for c in type(e).__mro__}


def _exc_text(e: BaseException) -> str:
    try:
        s = str(e)
    except Exception:  # noqa: BLE001
        s = ""
    return s.strip()


def _status_code(text: str) -> int | None:
    m = _CODE_RE.search(text or "")
    return int(m.group(1)) if m else None


def _scrub(text: str, secrets: Iterable[str]) -> str:
    for s in secrets or ():
        if s and len(s) >= 6:
            text = text.replace(s, "***")
    return text


def _short(text: str, n: int = 160) -> str:
    t = " ".join((text or "").split())
    return t if len(t) <= n else t[: n - 1] + "…"


def login_error_message(e: BaseException, secrets: Iterable[str] = ()) -> str:
    """登入／啟用憑證失敗 → 給使用者看的中文說明（台灣用語）。原始訊息可能含金鑰或 IP，先遮掉。"""
    names = _exc_names(e)
    raw = _scrub(_exc_text(e), secrets)
    low = raw.lower()
    code = _status_code(raw)
    suffix = ""
    if "cached from a previous failure" in low:
        suffix = "（這是剛才失敗留下的錯誤：請等一下再登入，不要連續重試）"

    def r(msg: str) -> str:
        return msg + suffix

    if "CaPasswordError" in names or "ca password incorrect" in low:
        return r("憑證密碼錯誤：憑證密碼預設是身分證字號（英文字母大寫）；下載憑證時若另外設了密碼，請輸入那一組")
    if "CaExpiredError" in names or "ca has expired" in low:
        return r("憑證已過期：請到永豐「API 管理」頁重新下載憑證（.pfx）後再登入")
    if "CaError" in names or "ca not activated" in low or "login to activate ca" in low:
        return r(f"憑證啟用失敗：請確認憑證檔、憑證密碼與身分證字號都正確（{_short(raw, 80)}）")
    if "sign data is timeout" in low:
        return r("電腦時間不準，簽章逾時（406）：請到 Windows「日期和時間」設定按「立即同步」後再登入")
    if "not allow" in low and "ip" in low:
        return r("這台電腦的對外 IP 不在 API Key 的白名單：請到永豐「API 管理」頁把目前的 IP 加進白名單"
                 "（或取消 IP 限制）；換網路後也要重新設定")
    if "public ip not available" in low:
        return r("取不到這台電腦的對外 IP：請確認網路連線")
    if "production permission" in low:
        return r("這組 API Key 沒有勾「正式環境」權限（401）：請到永豐「API 管理」頁編輯權限，或先改用模擬環境")
    if "doesn't have permission" in low or "does not have permission" in low:
        return r("這組 API Key 權限不足（401）：請到永豐「API 管理」頁確認已勾選 行情／帳務／交易 權限")
    if "account not acceptable" in low or "please sign" in low or "AccountNotSignError" in names:
        return r("帳戶還沒簽署 API 使用條款，或還沒完成 API 測試（406）：請先到永豐簽署中心簽署，"
                 "再用模擬環境完成登入與下單測試，約 5 分鐘後再登入正式環境")
    if "too many connections" in low or code == 451:
        return r("同一個身分證已經有 5 條 Shioaji 連線（451）：請關掉其他 Shioaji 程式"
                 "（其他下單機、看盤或監控程式）後再登入；還是不行請重開機")
    if "操作異常" in raw:
        return r("操作異常（503）：券商暫時擋下這組帳號的登入，請 1 分鐘後再登入；不要一直重試，重試會延長封鎖時間")
    if "update the version" in low:
        return r("券商要求更新 Shioaji 版本（503）：請改用新版的蛛網下單機")
    if "密碼重置" in raw or "密碼錯誤" in raw:
        return r("登入密碼錯誤或已被鎖定：請到永豐金證券網站重置密碼後再登入")
    if "token is expired" in low:
        return r("登入憑證（Token）已過期：請重新登入")
    if "not match signature" in low:
        return r("Secret Key 不正確（和 API Key 不成對）：請重新複製完整的 Secret Key")
    if "not exist" in low and "key" in low:
        return r("API Key 不存在（打錯或已刪除）：請重新複製完整的 API Key")
    if "is expired" in low:
        return r("API Key 已過期：請到永豐「API 管理」頁重新申請")
    if "api_key must" in low or "secret_key" in low or "base58" in low:
        return r("API Key 或 Secret Key 格式不對：請重新完整複製（不要多帶空白或換行）")
    if "incorrect userid or password" in low:
        return r("API Key 或 Secret Key 錯誤：請重新確認")
    if "could not validate credentials" in low:
        return r("登入驗證失敗：請確認模擬／正式環境選對、API Key 與 Secret Key 正確")
    if names & _TIMEOUT_EXC or "timeout" in low or "timed out" in low:
        return r("登入逾時：永豐伺服器沒有回應，請確認網路後稍等再試（不要連續重試）")
    if names & _CONN_EXC:
        return r("連不上永豐伺服器：請確認網路連線")
    if "SystemMaintenance" in names or code == 503 or "維護" in raw:
        return r(f"永豐系統維護中或暫停服務（503），請稍後再登入（{_short(raw, 80)}）")
    if "ShioajiPermissionError" in names or "without write permission" in low:
        return r("Shioaji 的合約快取資料夾不能寫入：請確認 data\\shioaji 資料夾的權限")
    return r(f"登入失敗：{_short(raw) or type(e).__name__}")


def order_error_message(e: BaseException) -> str:
    """下單／刪單例外 → 中文原因。"""
    names = _exc_names(e)
    raw = _exc_text(e)
    low = raw.lower()
    if "order price error" in low:
        return "價格錯誤：不在升降單位上或超出漲跌停（406）"
    if "ca is empty" in low:
        return "正式環境還沒啟用憑證，不能下單（請重新登入）"
    if "account not acceptable" in low or "please sign" in low:
        return "帳戶還沒完成 API 簽署或測試（406），不能下單"
    if "token is expired" in low or "not authenticated" in low or "not provided authenticated token" in low:
        return "登入已失效，請重新登入"
    if "please run update_status first" in low or "not found in cache" in low:
        return "券商端找不到這筆委託的明細，請先按「同步」再操作"
    if "無法刪單" in raw:
        return "無法刪單（可能已全部成交或已刪除）"
    if "無原委託內容" in raw or "對應不到原序號" in raw:
        return "找不到原委託（可能已全部成交或已刪除）"
    if names & _TIMEOUT_EXC:
        return f"券商沒有在時間內回覆，結果不明（{_short(raw, 80)}）"
    if names & _CONN_EXC:
        return "和券商的連線中斷，結果不明"
    return _short(raw) or type(e).__name__


def _is_uncertain_text(msg: str) -> bool:
    """Failed 狀態的訊息若是「處理中／連線逾時，請再確認委託狀態」→ 結果不明，不能當成被拒。"""
    msg = msg or ""
    low = msg.lower()
    return ("請再確認" in msg or "逾時" in msg or "處理中" in msg or "忙線" in msg or "timeout" in low
            or "timed out" in low or bool(_STS_RE.search(msg)))


_POST_SEND_EXC = {"KeyError", "AttributeError", "IndexError"}   # 多半是送出後解析回覆時出錯：單可能已經送到


def is_uncertain_after_send(e: BaseException) -> bool:
    """place_order／cancel_order **呼叫中**丟出的例外：除了 is_uncertain_exception 之外，
    KeyError／AttributeError／IndexError（解析券商回覆時的錯）也當結果不明——委託可能已經送到交易所，
    當成明確失敗的話，那筆單之後的成交永遠對不回來（還可能重送）。"""
    if is_uncertain_exception(e):
        return True
    return bool(_exc_names(e) & _POST_SEND_EXC) and _status_code(_exc_text(e)) not in _DEFINITE_CODES


def is_uncertain_exception(e: BaseException) -> bool:
    """送出（呼叫 place_order／cancel_order）之後的例外：True＝結果不明（不可重送，要等同步）。"""
    names = _exc_names(e)
    raw = _exc_text(e)
    code = _status_code(raw)
    if code in _DEFINITE_CODES:
        return False
    if code in _UNCERTAIN_CODES:
        return True
    if names & _TIMEOUT_EXC or names & _CONN_EXC:
        return True
    if _is_uncertain_text(raw):
        return True
    if names & _DEFINITE_EXC:
        return False
    return True      # ServerError（沒有代碼）、SystemMaintenance、不認得的例外：保守當不明


class WatchdogTimeout(Exception):
    """背景呼叫超過時限（呼叫本身仍在背景跑）。"""


def call_with_timeout(fn: Callable[[], Any], timeout: float, *, name: str = "sj-call",
                      on_abandon: Callable[[Any, BaseException | None], None] | None = None) -> Any:
    """在背景執行緒跑 fn()，最多等 timeout 秒；逾時丟 WatchdogTimeout。
    逾時後 fn 才結束的話，會在那條背景執行緒呼叫 on_abandon(result, error)（例：把晚到的登入登出）。"""
    lock = threading.Lock()
    state: dict[str, Any] = {"done": False, "abandoned": False, "result": None, "error": None}
    finished = threading.Event()

    def run() -> None:
        result: Any = None
        error: BaseException | None = None
        try:
            result = fn()
        except BaseException as e:  # noqa: BLE001  連 SystemExit 都要帶回呼叫端
            error = e
        with lock:
            state["result"], state["error"], state["done"] = result, error, True
            abandoned = state["abandoned"]
        finished.set()
        if abandoned and on_abandon is not None:
            try:
                on_abandon(result, error)
            except Exception:  # noqa: BLE001
                pass

    th = threading.Thread(target=run, name=name, daemon=True)
    th.start()
    finished.wait(max(0.0, float(timeout)))
    with lock:
        if not state["done"]:
            state["abandoned"] = True
            raise WatchdogTimeout(name)
    if state["error"] is not None:
        raise state["error"]
    return state["result"]


def _getter(obj: Any) -> Callable[..., Any]:
    """讀 Info 物件欄位：先 getattr，沒有再查 obj.dict()（1.7 的 Info 欄位是動態屬性）。"""
    cache: dict[str, dict] = {}

    def g(name: str, default: Any = None) -> Any:
        try:
            return getattr(obj, name)
        except AttributeError:
            pass
        except Exception:  # noqa: BLE001
            return default
        if "d" not in cache:
            try:
                fn = getattr(obj, "dict", None)
                d = fn() if callable(fn) else {}
                cache["d"] = d if isinstance(d, dict) else to_plain(d) or {}
            except Exception:  # noqa: BLE001
                cache["d"] = {}
        return cache["d"].get(name, default)
    return g


def _sec_type(base: Any) -> str:
    st = _val(getattr(base, "security_type", "")).upper()
    return {"STOCK": "STK", "FUTURE": "FUT", "FUTURES": "FUT", "OPTION": "OPT", "INDEX": "IND"}.get(st, st)


def _kind_of_sec(st: str) -> str | None:
    return {"STK": KIND_STOCK, "FUT": KIND_FUTURE}.get(st)


# ── 合約 → ContractInfo ──────────────────────────────────────────────────

def stock_contract_info(info: Any, query_code: str = "", base: Any = None) -> ContractInfo:
    """StockInfo → ContractInfo。

    - full_delivery：settlement_type 不是 '0'（2026-10-02 快取：'0' 2744 檔、'1' 20 檔、'2' 8 檔、None 381 檔；
      '1'／'2' 的 28 檔全是變更交易方法／全額交割股，如 1213 大飲、2067 嘉鋼、2321 東訊、5701 劍湖山，
      而且 day_trade 都是 No、融資成數都是空的）。None 視為未知 → False。
    - margin_ok：融資成數 > 0 且（有配額欄位時）配額 > 0。short_ok：margin_shortable 且（有配額時）券配額 > 0。
    - below_ref_shortable：margin_shortable and below_ref_shortable（平盤下可融券；官方 CONTRACT_FIELDS 的定義）。
    - is_etf：見 _is_etf_like()（適用 ETF 升降單位表）。
    """
    g = _getter(info)
    code = str(g("code") or getattr(base, "code", "") or query_code).strip()
    settle = g("settlement_type")
    settle_s = "" if settle is None else str(_val(settle)).strip()
    margin_ratio = _float(g("margin_loan_ratio"))
    margin_quota = _int(g("margin_quota_lots"))
    short_quota = _int(g("short_quota_lots"))
    ms = g("margin_shortable")
    brs = g("below_ref_shortable")
    margin_ok = margin_ratio is not None and margin_ratio > 0 and (margin_quota is None or margin_quota > 0)
    short_ok = (ms is None or bool(ms)) and (short_quota is None or short_quota > 0)
    dtv = _val(g("day_trade")) or "No"
    return ContractInfo(
        kind=KIND_STOCK,
        code=code,
        query_code=query_code or code,
        name=str(g("name") or ""),
        exchange=_val(g("exchange") or getattr(base, "exchange", "")),
        reference=_dec_pos(g("reference")),
        limit_up=_dec_pos(g("limit_up")),
        limit_down=_dec_pos(g("limit_down")),
        update_date=_to_date(g("update_date")),
        tick=None,
        is_etf=_is_etf_like(code, g("category")),
        day_trade=dtv if dtv in ("Yes", "OnlyBuy", "No") else "No",
        disposition_level=_int(g("disposition_level"), 0) or 0,
        trading_suspended=bool(g("trading_suspended") or False),
        full_delivery=settle_s not in ("", "0"),
        attention=bool(g("attention_flag") or False),
        margin_ok=bool(margin_ok),
        short_ok=bool(short_ok),
        below_ref_shortable=bool((ms is None or bool(ms)) and (brs is None or bool(brs))),
        multiplier=_dec_pos(g("unit")) or Decimal("1000"),
    )


def _norm_underlying_kind(spec_kind: str, tick_rule: str, raw_uk: str) -> str:
    """Shioaji 的 underlying_kind：S 股票、I 指數、**E 外匯**、C 商品（ETF 期貨也是 S，要看 spec_kind='etf_fut'）。
    本專案 ContractInfo.underlying_kind 的約定（ticks.rule_for 用）：I 指數、S 個股、E ETF；外匯另標 X、商品 C。"""
    sk = (spec_kind or "").lower()
    tr = (tick_rule or "").lower()
    uk = (raw_uk or "").upper()
    if sk == "etf_fut" or "etf_fut" in tr:
        return "E"
    if sk == "stock_fut" or "stock_fut" in tr:
        return "S"
    if sk == "index_fut" or uk == "I":
        return "I"
    if sk == "fx" or uk == "E":
        return "X"
    if sk == "commodity" or uk == "C":
        return "C"
    return uk


def futures_contract_info(info: Any, real_code: str, query_code: str = "") -> ContractInfo:
    """FuturesInfo → ContractInfo（code＝實際月份代號、query_code＝使用者填的）。
    tick：只有 tick_basis='fixed'（指數期、外匯、商品）才填；股票／ETF 期貨依價格級距（ticks.py 的表）。"""
    g = _getter(info)
    tick_basis = str(g("tick_basis") or "").lower()
    tick = _dec_pos(g("tick")) if tick_basis in ("", "fixed") else None
    root = str(g("root") or real_code[:3]).strip().upper()
    return ContractInfo(
        kind=KIND_FUTURE,
        code=real_code,
        query_code=query_code or real_code,
        name=str(g("name") or ""),
        exchange=_val(g("exchange")) or "TAIFEX",
        reference=_dec_pos(g("reference")),
        limit_up=_dec_pos(g("limit_up")),
        limit_down=_dec_pos(g("limit_down")),
        update_date=_to_date(g("update_date")),
        tick=tick,
        is_etf=False,
        underlying_kind=_norm_underlying_kind(str(g("spec_kind") or ""), str(g("tick_rule") or ""),
                                              str(g("underlying_kind") or "")),
        root=root,
        day_trade="",
        last_trading_date=_to_date(g("last_trading_date")) or _to_date(g("delivery_date")),
        delivery_month=str(g("delivery_month") or ""),
        multiplier=_dec_pos(g("multiplier")),
    )


# ── 回報 → 事件 ──────────────────────────────────────────────────────────

def state_code(stat: Any, d: dict | None = None) -> str:
    """OrderState → 'SORDER'／'SDEAL'／'FORDER'／'FDEAL'（認不得時看內容猜）。"""
    s = _val(stat)
    s = _STATE_ALIAS.get(s, s).upper()
    if s in ("SORDER", "SDEAL", "FORDER", "FDEAL"):
        return s
    d = d or {}
    if "operation" in d:
        c = d.get("contract") or {}
        fut = isinstance(c, dict) and (c.get("full_code") or _val(c.get("security_type")) in ("FUT", "OPT"))
        return "FORDER" if fut else "SORDER"
    if "trade_id" in d:
        return "FDEAL" if ("full_code" in d or "market_type" in d) else "SDEAL"
    return s


def order_event_from(state: str, d: dict) -> OrderEvent:
    """SORDER／FORDER 回報 dict → OrderEvent。"""
    fut = state == "FORDER"
    op = d.get("operation") or {}
    order = d.get("order") or {}
    status = d.get("status") or {}
    contract = d.get("contract") or {}
    op_type = _val(op.get("op_type")) or "New"
    op_code = str(op.get("op_code") if op.get("op_code") is not None else "").strip()
    price = _dec(order.get("price"))
    mp = _dec_pos(status.get("modified_price"))
    if op_type == "UpdatePrice" and mp is not None:
        price = mp                      # 改價回報：用改後價格
    if fut:
        code = normalize_future_code(str(contract.get("full_code") or contract.get("code") or ""))
    else:
        code = str(contract.get("code") or "")
    oq = _int(status.get("order_quantity"))
    if oq is None:
        oq = _int(order.get("quantity"), 0)
    return OrderEvent(
        broker_id=str(order.get("id") or status.get("id") or ""),
        seqno=str(order.get("seqno") or ""),
        ordno=str(order.get("ordno") or ""),
        op=op_type,
        ok=op_code == "00",
        msg=str(op.get("op_msg") or ""),
        kind=KIND_FUTURE if fut else KIND_STOCK,
        code=code,
        side=_val(order.get("action")),
        price=price,
        order_qty=oq or 0,
        cancel_qty=_int(status.get("cancel_quantity"), 0) or 0,
        custom_field="" if fut else str(order.get("custom_field") or ""),
        event_id=str(d.get("event_id") or ""),
        ts=epoch_to_taipei(status.get("exchange_ts")),
    )


def deal_event_from(state: str, d: dict) -> DealEvent:
    """SDEAL／FDEAL 回報 dict → DealEvent（broker_id＝trade_id＝下單時的 trade.order.id）。"""
    fut = state == "FDEAL"
    if fut:
        code = normalize_future_code(str(d.get("full_code") or d.get("code") or ""))
    else:
        code = str(d.get("code") or "")
    return DealEvent(
        broker_id=str(d.get("trade_id") or ""),
        seqno=str(d.get("seqno") or ""),
        ordno=str(d.get("ordno") or ""),
        exchange_seq=str(d.get("exchange_seq") or ""),
        event_id=str(d.get("event_id") or ""),
        kind=KIND_FUTURE if fut else KIND_STOCK,
        code=code,
        side=_val(d.get("action")),
        price=_dec(d.get("price")) or Decimal("0"),
        qty=_int(d.get("quantity"), 0) or 0,
        cond="" if fut else _val(d.get("order_cond")),
        ts=epoch_to_taipei(d.get("ts")),
    )


def tick_event_from(tick: Any) -> TickEvent | None:
    """TickSTKv1／TickFOPv1 → TickEvent（close 在 1.7.7 是 str）。盤中零股的 tick 不要。"""
    if getattr(tick, "intraday_odd", False) is True:
        return None
    code = str(getattr(tick, "code", "") or "")
    price = _dec(getattr(tick, "close", None))
    if not code or price is None:
        return None
    return TickEvent(code=code, price=price, ts=to_taipei_naive(getattr(tick, "datetime", None)),
                     simtrade=bool(getattr(tick, "simtrade", False)))


def quote_from_snapshot(snap: Any, kind: str, now: dt.datetime) -> Quote | None:
    """Snapshot → Quote。price＝今天（期貨：16 小時內）有成交的最新價，否則 None；
    reference＝close − change_price（只在 price 有值時給，舊快照的參考價不是今天的）。"""
    code = str(getattr(snap, "code", "") or "")
    if not code:
        return None
    ts = snapshot_ts_to_naive(getattr(snap, "ts", None))
    close = _dec_pos(getattr(snap, "close", None))
    vol = _int(getattr(snap, "total_volume", None), 0) or 0
    # 最近一次成交（不管是不是今天的）：盤前通常是上一個交易日的收盤，引擎用來比對今天的參考價（除權息／減資）
    last = close if (close is not None and vol > 0 and ts is not None) else None
    last_ts = ts if last is not None else None
    fresh = False
    if close is not None and vol > 0 and ts is not None:
        if kind == KIND_FUTURE:
            fresh = (now - ts) <= FUT_QUOTE_MAX_AGE
        else:
            fresh = ts.date() == now.date()
    if not fresh:
        return Quote(code=code, price=None, reference=None, ts=ts, last=last, last_ts=last_ts)
    chg = _dec(getattr(snap, "change_price", None)) or Decimal("0")
    ref = close - chg
    return Quote(code=code, price=close, reference=ref if ref > 0 else None, ts=ts, last=last, last_ts=last_ts)


def _trade_kind(t: Any) -> str:
    st = _sec_type(getattr(t, "contract", None))
    k = _kind_of_sec(st)
    if k:
        return k
    order = getattr(t, "order", None)
    acct = getattr(order, "account", None)
    at = _val(getattr(acct, "account_type", "")) if acct is not None else ""
    if at == "F":
        return KIND_FUTURE
    if at == "S":
        return KIND_STOCK
    if _val(getattr(order, "octype", None)) and not _val(getattr(order, "order_cond", None)):
        return KIND_FUTURE
    return KIND_STOCK


def _contract_code(c: Any) -> str:
    if c is None:
        return ""
    tgt = str(getattr(c, "target_code", "") or "").strip()
    return tgt or str(getattr(c, "full_code", "") or getattr(c, "code", "") or "").strip()


def _trade_code(t: Any, kind: str | None = None) -> str:
    """Trade 的商品代號；期貨轉成月份代號（回復的委託若是 TXF202610 這種格式也對得上）。"""
    code = _contract_code(getattr(t, "contract", None))
    if (kind or _trade_kind(t)) == KIND_FUTURE:
        code = normalize_future_code(code)
    return code


def snapshot_from_trade(t: Any) -> OrderSnapshot | None:
    """Trade（update_status＋list_trades 的一筆）→ OrderSnapshot。不碰 trade.order.ca。"""
    try:
        cp = getattr(t, "copy", None)
        if callable(cp):
            t = cp()        # 1.7.6+ Trade 是即時檢視：先取固定快照
    except Exception:  # noqa: BLE001
        pass
    order = getattr(t, "order", None)
    status = getattr(t, "status", None)
    if order is None or status is None:
        return None
    kind = _trade_kind(t)
    price = _dec(getattr(order, "price", None))
    mp = _dec_pos(getattr(status, "modified_price", None))
    if mp is not None:
        price = mp
    deals: list[tuple] = []
    try:
        for dl in list(getattr(status, "deals", None) or []):
            ts = to_taipei_naive(getattr(dl, "datetime", None)) or epoch_to_taipei(getattr(dl, "ts", None))
            deals.append((str(getattr(dl, "seq", "") or ""), _dec(getattr(dl, "price", None)),
                          _int(getattr(dl, "quantity", None), 0) or 0, ts))
    except Exception:  # noqa: BLE001
        pass
    cond = _val(getattr(order, "order_cond", None)) if kind == KIND_STOCK else _val(getattr(order, "octype", None))
    return OrderSnapshot(
        broker_id=str(getattr(order, "id", "") or getattr(status, "id", "") or ""),
        seqno=str(getattr(order, "seqno", "") or ""),
        ordno=str(getattr(order, "ordno", "") or ""),
        kind=kind,
        code=_trade_code(t, kind),
        side=_val(getattr(order, "action", None)),
        price=price,
        qty=_int(getattr(order, "quantity", None), 0) or 0,
        filled=_int(getattr(status, "deal_quantity", None), 0) or 0,
        cancelled=_int(getattr(status, "cancel_quantity", None), 0) or 0,
        status=_val(getattr(status, "status", None)),
        msg=str(getattr(status, "msg", "") or ""),
        cond=cond,
        daytrade_short=bool(getattr(order, "daytrade_short", False) or False),
        custom_field=str(getattr(order, "custom_field", "") or ""),
        order_datetime=to_taipei_naive(getattr(status, "order_datetime", None)),
        deals=deals,
    )


def _snapshot_alive(s: OrderSnapshot) -> bool:
    """這筆委託還活著（還可能成交）：狀態在 ALIVE_STATUSES 而且剩餘量 > 0（預約單審查 2026-10-04）。"""
    return ((s.status or "") in ALIVE_STATUSES
            and int(s.qty or 0) - int(s.filled or 0) - int(s.cancelled or 0) > 0)


def result_from_trade(trade: Any, *, cancel: bool = False, fallback: LiveOrder | None = None) -> PlaceResult:
    """place_order／cancel_order 回傳的 Trade → PlaceResult。"""
    order = getattr(trade, "order", None)
    status = getattr(trade, "status", None)
    st = _val(getattr(status, "status", None))
    msg = str(getattr(status, "msg", "") or "")
    bid = str(getattr(order, "id", "") or getattr(status, "id", "") or "")
    seqno = str(getattr(order, "seqno", "") or "")
    ordno = str(getattr(order, "ordno", "") or "")
    if fallback is not None:
        bid = bid or fallback.broker_id
        seqno = seqno or fallback.seqno
        ordno = ordno or fallback.ordno
    filled = _int(getattr(status, "deal_quantity", None), 0) or 0
    if st == "Failed":
        if _is_uncertain_text(msg):
            return PlaceResult(ok=False, broker_id=bid, seqno=seqno, ordno=ordno, status=st, timeout=True,
                               msg=f"結果不明，等同步確認：{msg}", filled=filled)
        return PlaceResult(ok=False, broker_id=bid, seqno=seqno, ordno=ordno, status=st,
                           msg=msg or "券商拒絕（沒有說明原因）", filled=filled)
    if not cancel and st == "Inactive":
        return PlaceResult(ok=False, broker_id=bid, seqno=seqno, ordno=ordno, status=st, timeout=True,
                           msg=f"委託狀態 Inactive，等同步確認：{msg}", filled=filled)
    if not bid:
        return PlaceResult(ok=False, seqno=seqno, ordno=ordno, status=st, timeout=True,
                           msg="券商回覆沒有委託編號，等同步確認", filled=filled)
    return PlaceResult(ok=True, broker_id=bid, seqno=seqno, ordno=ordno, status=st, msg=msg, filled=filled)


def stock_position_row(p: Any) -> PositionRow:
    """StockPosition → PositionRow（last＝部位資料帶的現價 last_price，庫存頁顯示用）。"""
    return PositionRow(kind=KIND_STOCK, code=str(getattr(p, "code", "") or "").strip(),
                       direction=_val(getattr(p, "direction", None)), cond=_val(getattr(p, "cond", None)),
                       qty=_int(getattr(p, "quantity", None), 0) or 0,
                       yd_qty=_int(getattr(p, "yd_quantity", None), 0) or 0,
                       price=_dec(getattr(p, "price", None)), last=_dec_pos(getattr(p, "last_price", None)))


def future_position_row(p: Any) -> PositionRow:
    """期貨部位（FuturePosition 沒有昨日庫存欄位 → yd_qty=0）。代號用 normalize_future_code() 轉成月份代號。"""
    return PositionRow(kind=KIND_FUTURE, code=normalize_future_code(str(getattr(p, "code", "") or "")),
                       direction=_val(getattr(p, "direction", None)), cond="",
                       qty=_int(getattr(p, "quantity", None), 0) or 0, yd_qty=0,
                       price=_dec(getattr(p, "price", None)), last=_dec_pos(getattr(p, "last_price", None)))


# ── 券商實作 ──────────────────────────────────────────────────────────────


def account_key(pid: str, *accounts: Any) -> str:
    """網格部位與委託紀錄跟著「人」走的資料夾代碼：身分證字號的雜湊（不可逆，檔名看不出身分證）。
    拿不到身分證才改用帳號（分公司＋帳號）。同一個人換新的 API Key 還是同一個代碼。"""
    basis = (pid or "").strip().upper()
    if not basis:
        basis = "|".join(sorted(f"{getattr(a, 'broker_id', '')}-{getattr(a, 'account_id', '')}"
                                for a in accounts if a is not None))
    if not basis:
        return ""
    return "p" + hashlib.sha256(("sinopac|" + basis).encode("utf-8")).hexdigest()[:12]

class BrokerSJ(Broker):
    """永豐 Shioaji。只會被引擎執行緒呼叫（callback 例外，見 broker_base 的約定）。

    額外（不在 Broker 介面）：debug_raw＝None 或 fn(kind, payload)，除錯時接收遮蔽過的原始回報；
    refresh_contracts(kind) 手動重新載入合約資料。
    """

    def __init__(self, env: str, creds: dict, *, login_timeout: float = 90,
                 clock: Callable[[], dt.datetime] | None = None) -> None:
        super().__init__()
        if env not in ("sim", "prod"):
            raise ValueError(f"永豐環境只能是 sim 或 prod：{env!r}")
        self.env = env
        self._creds = dict(creds or {})
        self.login_timeout = float(login_timeout)
        self._now: Callable[[], dt.datetime] = clock or taipei_now
        self._sj: Any = None
        self._api: Any = None
        self._gen = 0
        self._connected = False
        self._session_ok = False
        self._ca_ok = False
        self._accounts: dict[str, Any] = {KIND_STOCK: None, KIND_FUTURE: None}
        self._bases: dict[str, Any] = {}          # 實際代號 → BaseContract（下單／訂閱／快照用）
        self._kinds: dict[str, str] = {}
        # 刪單要用 Trade 物件：本連線送出的（(商品, broker_id) → Trade）＋ 最近一次 list_trades 的結果。
        # 不只用 broker_id 當唯一鍵：模擬環境不同盤別的委託編號可能撞號（同事版實測），證券、期貨帳戶也各自編號
        # （審查 2026-10-04：以前用編號當 key，同編號的期貨單會把股票單蓋掉，還沒同步前刪股票那筆就刪到期貨單）。
        self._placed: dict[tuple[str, str], Any] = {}
        self._listed: list[Any] = []
        self._subscribed: set[str] = set()
        self._last_reload: dict[str, float] = {}
        self._login_info: dict = {}
        self.debug_raw: Callable[[str, Any], None] | None = None

    # ── 連線 ─────────────────────────────────────────────────────────────

    def _load_sj(self) -> Any:
        if "shioaji" not in sys.modules:
            try:   # 保險：app 應該已經呼叫過（環境變數已設就不會動）
                from .paths import data_dir, prepare_shioaji_env
                prepare_shioaji_env(data_dir())
            except Exception:  # noqa: BLE001
                pass
        try:
            import shioaji as sj  # noqa: PLC0415
        except Exception as e:  # noqa: BLE001
            raise LoginError(f"載入 Shioaji 失敗：{_short(_exc_text(e)) or type(e).__name__}") from None
        return sj

    def connect(self) -> dict:
        """登入（正式環境另外啟用憑證）。失敗丟 LoginError（中文訊息）。重複呼叫會先登出舊連線。"""
        self.close()
        c = self._creds
        api_key = str(c.get("api_key") or "").strip()
        secret_key = str(c.get("secret_key") or "").strip()
        ca_path = str(c.get("ca_path") or "").strip().strip('"')
        ca_passwd = str(c.get("ca_passwd") or "")
        person_id = str(c.get("person_id") or "").strip().upper()
        if not api_key or not secret_key:
            raise LoginError("請輸入 API Key 與 Secret Key")
        if self.env == "prod":
            if not ca_path:
                raise LoginError("正式環境要選憑證檔（Sinopac.pfx）")
            if not Path(ca_path).is_file():
                raise LoginError(f"找不到憑證檔：{ca_path}")
            if not ca_passwd:
                raise LoginError("請輸入憑證密碼（預設是身分證字號）")
        secrets = [api_key, secret_key, ca_passwd, person_id]     # 身分證也遮（Shioaji 的錯誤訊息會帶 person_id）
        sj = self._load_sj()
        sim = self.env == "sim"
        holder: dict[str, Any] = {}

        def _login() -> Any:
            api = sj.Shioaji(simulation=sim)
            holder["api"] = api
            api.login(api_key, secret_key, subscribe_trade=False, force_refresh=True)
            return api

        def _late(_result: Any, _err: BaseException | None) -> None:
            _quiet_logout(holder.get("api"))
            _log("逾時後才完成的登入已自動登出", "warn")

        _log(f"登入中（{'模擬' if sim else '正式'}環境）")
        try:
            api = call_with_timeout(_login, self.login_timeout, name="sj-login", on_abandon=_late)
        except WatchdogTimeout:
            raise LoginError(f"登入逾時（{int(self.login_timeout)} 秒沒有回應）：請確認網路後再試；"
                             "若一直卡住，請關掉其他 Shioaji 程式或重開機") from None
        except Exception as e:  # noqa: BLE001
            msg = login_error_message(e, secrets)
            _log(f"登入失敗：{type(e).__name__}：{_short(_scrub(_exc_text(e), secrets), 200)}", "warn")
            _background_logout(holder.get("api"))
            raise LoginError(msg) from None

        self._gen += 1
        gen = self._gen
        self._sj = sj
        self._api = api
        try:
            info = self._after_login(api, gen, ca_path, ca_passwd, person_id, secrets)
        except LoginError:
            self._abort_login(api)
            raise
        except Exception as e:  # noqa: BLE001
            self._abort_login(api)
            raise LoginError(login_error_message(e, secrets)) from None
        self._connected = True
        self._session_ok = True
        self._login_info = info
        _log(f"登入成功：證券 {(info.get('stock') or {}).get('account_id', '無')}、"
             f"期貨 {(info.get('future') or {}).get('account_id', '無')}")
        return info

    def _after_login(self, api: Any, gen: int, ca_path: str, ca_passwd: str, person_id: str,
                     secrets: list[str]) -> dict:
        warnings: list[str] = []
        self._register_callbacks(api, gen, warnings)
        stock = _safe_attr(api, "stock_account")
        fut = _safe_attr(api, "futopt_account")
        self._accounts = {KIND_STOCK: stock, KIND_FUTURE: fut}
        if stock is None and fut is None:
            raise LoginError("這組 API Key 沒有可用的證券或期貨帳戶：請到永豐「API 管理」頁確認 API Key 有勾選帳戶")
        for kind, acct in ((KIND_STOCK, stock), (KIND_FUTURE, fut)):
            if acct is None:
                continue
            label = "證券" if kind == KIND_STOCK else "期貨"
            try:
                ok = api.subscribe_trade(acct, timeout=SUB_TRADE_TIMEOUT_MS)
                if ok is False:
                    warnings.append(f"{label}帳戶的委託回報訂閱沒有成功（之後靠同步補）")
            except Exception as e:  # noqa: BLE001
                warnings.append(f"{label}帳戶的委託回報訂閱失敗：{order_error_message(e)}")
        if self.env == "prod":
            try:
                ok = call_with_timeout(lambda: api.activate_ca(ca_path=ca_path, ca_passwd=ca_passwd,
                                                               person_id=person_id or None),
                                       min(CA_TIMEOUT_S, max(self.login_timeout, 1.0)), name="sj-ca")
            except WatchdogTimeout:
                raise LoginError("憑證啟用逾時：請確認憑證檔後再試") from None
            except Exception as e:  # noqa: BLE001
                raise LoginError(login_error_message(e, secrets)) from None
            if ok is not True:
                hint = "；憑證檔路徑有中文時，請把 .pfx 移到純英文路徑再試" if not ca_path.isascii() else ""
                raise LoginError("憑證啟用失敗：請確認選的是本人的憑證檔、憑證密碼與身分證字號正確" + hint)
            self._ca_ok = True
            signed = {k: bool(getattr(a, "signed", False)) for k, a in self._accounts.items() if a is not None}
            if not any(signed.values()):
                raise LoginError("帳戶還沒簽署 API 使用條款，或還沒完成 API 測試（406）：請先到永豐簽署中心簽署，"
                                 "再用模擬環境完成登入與下單測試，約 5 分鐘後再登入正式環境")
            for k, s in signed.items():
                if not s:
                    warnings.append(("證券" if k == KIND_STOCK else "期貨") + "帳戶還沒簽署 API，這類商品不能下單")
        pid = person_id or str(getattr(stock or fut, "person_id", "") or "")
        acct_key = account_key(pid, stock, fut)
        for w in warnings:
            _log(w, "warn")
        return {
            "env": self.env,
            "simulation": self.env == "sim",
            "stock": _acct_info(stock),
            "future": _acct_info(fut),
            "person_id_masked": mask_id(pid) if pid else "",
            "account_key": acct_key,
            "ca_activated": self._ca_ok,
            "warnings": warnings,
        }

    def _register_callbacks(self, api: Any, gen: int, warnings: list[str]) -> None:
        """一定要在 login 之後註冊。callback 全部是單一參數或固定參數的閉包（不用 bound method，
        避免 SDK 依參數個數判斷 1／2 參數形式時誤判）。"""
        me = self

        def on_order(stat, msg):
            if me._gen != gen:
                return
            try:
                me._on_order(stat, msg)
            except Exception:  # noqa: BLE001  絕不讓 SDK 執行緒掛掉
                pass

        def on_tick_stk(tick):
            if me._gen != gen:
                return
            try:
                ev = tick_event_from(tick)
                if ev is not None:
                    me.emit(ev)
            except Exception:  # noqa: BLE001
                pass

        def on_tick_fop(tick):
            if me._gen != gen:
                return
            try:
                ev = tick_event_from(tick)
                if ev is not None:
                    me.emit(ev)
            except Exception:  # noqa: BLE001
                pass

        def on_event(resp_code, event_code, info, event):
            if me._gen != gen:
                return
            try:
                code = _int(event_code)
                kind = _EVENT_KIND.get(code if code is not None else -999)
                if kind is None:
                    return
                me._session_ok = kind in ("up", "reconnected")
                me.emit(SessionEvent(kind=kind, info=_short(f"{event_code} {info} {event}".strip(), 200)))
                hook = me.debug_raw
                if hook is not None:
                    hook("event", {"resp_code": resp_code, "event_code": event_code, "info": str(info),
                                   "event": str(event)})
            except Exception:  # noqa: BLE001
                pass

        def on_session_down():
            if me._gen != gen:
                return
            try:
                me._session_ok = False
                me.emit(SessionEvent(kind="down", info="session down"))
            except Exception:  # noqa: BLE001
                pass

        api.set_order_callback(on_order)      # 必要：失敗就整個登入失敗
        for setter, cb, label in (("set_on_tick_stk_v1_callback", on_tick_stk, "股票逐筆"),
                                  ("set_on_tick_fop_v1_callback", on_tick_fop, "期貨逐筆"),
                                  ("set_event_callback", on_event, "連線事件"),
                                  ("set_session_down_callback", on_session_down, "斷線通知")):
            try:
                getattr(api, setter)(cb)
            except Exception as e:  # noqa: BLE001
                warnings.append(f"{label} callback 註冊失敗：{type(e).__name__}")

    def _on_order(self, stat: Any, msg: Any) -> None:
        d = event_dict(msg)
        if not d:
            _log(f"看不懂的委託回報（{type(msg).__name__}），略過", "warn")
            return
        st = state_code(stat, d)
        hook = self.debug_raw
        if hook is not None:
            try:
                hook(st, mask_tree(d))
            except Exception:  # noqa: BLE001
                pass
        if st in ("SORDER", "FORDER"):
            self.emit(order_event_from(st, d))
        elif st in ("SDEAL", "FDEAL"):
            self.emit(deal_event_from(st, d))

    def _reset_state(self) -> None:
        self._gen += 1                 # 舊連線之後的 callback 一律丟掉
        self._api = None
        self._connected = False
        self._session_ok = False
        self._ca_ok = False
        self._placed.clear()
        self._listed = []
        self._subscribed.clear()
        self._bases.clear()
        self._kinds.clear()
        self._accounts = {KIND_STOCK: None, KIND_FUTURE: None}
        self._login_info = {}

    def _abort_login(self, api: Any) -> None:
        self._reset_state()
        _background_logout(api)

    def close(self) -> None:
        """登出、釋放連線（可重複呼叫；不丟例外；最多等 10 秒）。"""
        api = self._api
        self._reset_state()
        if api is not None:
            try:
                call_with_timeout(api.logout, LOGOUT_TIMEOUT_S, name="sj-logout")
                _log("已登出")
            except Exception as e:  # noqa: BLE001
                _log(f"登出沒有確認（{type(e).__name__}）：若之後登入出現連線數已滿，請關掉其他 Shioaji 程式", "warn")

    def is_connected(self) -> bool:
        return self._api is not None and self._connected and self._session_ok

    # ── 內部小工具 ───────────────────────────────────────────────────────

    def _require_api(self) -> Any:
        if self._api is None:
            raise BrokerError("尚未登入永豐")
        return self._api

    def _get_base(self, api: Any, code: str) -> Any:
        try:
            return api.contracts.get(code)
        except Exception as e:  # noqa: BLE001
            if "ShioajiPermissionError" in _exc_names(e) or "without write permission" in _exc_text(e).lower():
                raise BrokerError("Shioaji 合約快取資料夾不能寫入（data\\shioaji\\contracts）") from None
            raise BrokerError(f"查合約失敗：{_short(_exc_text(e)) or type(e).__name__}") from None

    def _base_for(self, kind: str, code: str) -> Any:
        """下單／訂閱／快照用的 BaseContract（快取）；期貨連續月會換成實際月份。"""
        b = self._bases.get(code)
        if b is not None:
            return b
        api = self._require_api()
        base = self._get_base(api, code)
        if base is None:
            raise LookupError(f"找不到代號 {code}")
        if _kind_of_sec(_sec_type(base)) != kind:
            raise LookupError(f"{code} 不是{'股票' if kind == KIND_STOCK else '期貨'}")
        if kind == KIND_FUTURE:
            tgt = str(getattr(base, "target_code", "") or "").strip()
            if tgt and tgt != code:
                real = self._get_base(api, tgt)
                if real is None:
                    raise LookupError(f"找不到 {code} 對應的實際月份 {tgt}")
                base = real
        self._bases[code] = base
        self._kinds[code] = kind
        return base

    def _maybe_reload(self, kind: str) -> bool:
        """合約資料不是今天的：每種商品最多 10 分鐘重新載入一次（只在 07:45～14:00 之間，夜盤不處理）。"""
        now = self._now()
        if not (dt.time(7, 45) <= now.time() < dt.time(14, 0)):
            return False
        mono = time.monotonic()
        last = self._last_reload.get(kind)
        if last is not None and mono - last < RELOAD_THROTTLE_S:
            return False
        self._last_reload[kind] = mono
        return self.refresh_contracts(kind)

    def refresh_contracts(self, kind: str) -> bool:
        """重新載入合約資料（Contract V2 reload）。不丟例外；回傳是否成功。"""
        api, sj = self._api, self._sj
        if api is None or sj is None:
            return False
        try:
            st_enum = getattr(sj, "SecurityType", None)
            st = getattr(st_enum, "Stock" if kind == KIND_STOCK else "Futures", None) if st_enum else None
            try:
                if st is not None:
                    api.contracts.reload(security_types=[st], info=True, timeout=30_000)
                else:
                    api.contracts.reload(info=True, timeout=30_000)
            except TypeError:
                api.contracts.reload(info=True)
            self._bases.clear()
            _log(f"已重新載入{'股票' if kind == KIND_STOCK else '期貨'}合約資料")
            return True
        except Exception as e:  # noqa: BLE001
            _log(f"重新載入合約資料失敗：{type(e).__name__}：{_short(_exc_text(e), 120)}", "warn")
            return False

    # ── 合約與行情 ───────────────────────────────────────────────────────

    def contract(self, kind: str, code: str) -> ContractInfo:
        """查合約。期貨 R1/R2 解析成實際月份（ContractInfo.code＝月份代號、query_code＝原輸入）。
        找不到丟 LookupError；其他錯誤丟 BrokerError。資料不是今天的會自動（節流）重新載入一次。"""
        ci = self._contract_once(kind, code)
        today = self._now().date()
        if ci.update_date is not None and ci.update_date < today and self._maybe_reload(kind):
            ci = self._contract_once(kind, code)
        return ci

    def _contract_once(self, kind: str, code: str) -> ContractInfo:
        api = self._require_api()
        raw_in = (code or "").strip()
        q = raw_in.upper()
        if not q:
            raise LookupError("請填商品代號")
        if kind not in (KIND_STOCK, KIND_FUTURE):
            raise LookupError(f"商品類型錯誤：{kind}")
        if kind == KIND_FUTURE:
            q = normalize_future_code(q)
        base = self._get_base(api, q)
        if base is None and kind == KIND_FUTURE and re.fullmatch(r"[A-Z0-9]{3}", q):
            base = self._get_base(api, q + "R1")     # 只填商品根（TXF）→ 近月
        if base is None:
            raise LookupError(f"找不到代號 {raw_in}")
        k = _kind_of_sec(_sec_type(base))
        if k != kind:
            what = {"STK": "股票", "FUT": "期貨", "OPT": "選擇權", "IND": "指數"}.get(_sec_type(base), "其他商品")
            raise LookupError(f"{raw_in} 是{what}，不是{'股票' if kind == KIND_STOCK else '期貨'}")
        try:
            if kind == KIND_STOCK:
                info = api.contracts.info(base)
                ci = stock_contract_info(info, query_code=raw_in, base=base)
                real_code, real_base = ci.code or str(getattr(base, "code", q)), base
            else:
                tgt = str(getattr(base, "target_code", "") or "").strip()
                real_code = tgt or str(getattr(base, "code", q))
                real_base = base
                if tgt and tgt != str(getattr(base, "code", "")):
                    rb = self._get_base(api, tgt)
                    if rb is None:
                        rb = self._sj.BaseContract("FUT", _val(getattr(base, "exchange", "")) or "TAIFEX", tgt)
                    real_base = rb
                info = api.contracts.info(real_base)
                ci = futures_contract_info(info, real_code=real_code, query_code=raw_in)
        except (LookupError, BrokerError):
            raise
        except ValueError as e:
            raise LookupError(f"{raw_in} 查不到合約資料（{_short(_exc_text(e), 80)}）") from None
        except Exception as e:  # noqa: BLE001
            raise BrokerError(f"查合約 {raw_in} 失敗：{_short(_exc_text(e)) or type(e).__name__}") from None
        self._bases[real_code] = real_base
        self._kinds[real_code] = kind
        return ci

    def quotes(self, infos: list[ContractInfo]) -> dict[str, Quote]:
        """快照（每次最多 500 檔）。查詢失敗丟 BrokerError；個別代號找不到就略過。"""
        api = self._require_api()
        bases: list[Any] = []
        kinds: dict[str, str] = {}
        seen: set[str] = set()
        for info in infos or []:
            code = info.code
            if not code or code in seen:
                continue
            seen.add(code)
            try:
                bases.append(self._base_for(info.kind, code))
                kinds[code] = info.kind
            except LookupError as e:
                _log(f"快照略過 {code}：{e}", "warn")
        out: dict[str, Quote] = {}
        now = self._now()
        for i in range(0, len(bases), SNAPSHOT_CHUNK):
            chunk = bases[i:i + SNAPSHOT_CHUNK]
            try:
                snaps = api.snapshots(chunk, timeout=QUERY_TIMEOUT_MS)
            except Exception as e:  # noqa: BLE001
                raise BrokerError(f"取不到行情快照：{order_error_message(e)}") from None
            for s in snaps or []:
                code = str(getattr(s, "code", "") or "")
                q = quote_from_snapshot(s, kinds.get(code) or self._kinds.get(code, KIND_STOCK), now)
                if q is not None:
                    out[q.code] = q
        return out

    def subscribe(self, info: ContractInfo) -> None:
        """訂閱逐筆成交（Tick v1）。失敗只記日誌、不丟例外（價格另有快照）。"""
        code = info.code
        try:
            api, sj = self._api, self._sj
            if api is None or sj is None or code in self._subscribed:
                return
            base = self._base_for(info.kind, code)
            api.subscribe(base, quote_type=sj.QuoteType.Tick, version=sj.QuoteVersion.v1)
            self._subscribed.add(code)
        except Exception as e:  # noqa: BLE001
            _log(f"訂閱 {code} 逐筆成交失敗：{type(e).__name__}：{_short(_exc_text(e), 120)}", "warn")

    def unsubscribe(self, info: ContractInfo) -> None:
        code = info.code
        try:
            api, sj = self._api, self._sj
            if api is None or sj is None or code not in self._subscribed:
                return
            base = self._base_for(info.kind, code)
            api.unsubscribe(base, quote_type=sj.QuoteType.Tick, version=sj.QuoteVersion.v1)
        except Exception as e:  # noqa: BLE001
            _log(f"取消訂閱 {code} 失敗：{type(e).__name__}", "warn")
        finally:
            self._subscribed.discard(code)

    # ── 委託 ─────────────────────────────────────────────────────────────

    def _account(self, kind: str) -> Any:
        return self._accounts.get(kind)

    def _build_order(self, o: LiveOrder) -> tuple[Any, Any] | PlaceResult:
        """回傳 (contract, order)，或不能送時的 PlaceResult（不會送出）。"""
        sj = self._sj
        side = o.side
        if side not in ("Buy", "Sell"):
            return PlaceResult(ok=False, msg=f"買賣別錯誤：{side!r}")
        if not isinstance(o.qty, int) or isinstance(o.qty, bool) or o.qty < 1:
            return PlaceResult(ok=False, msg=f"數量錯誤：{o.qty!r}")
        pt = (o.price_type or "LMT").upper()
        ot = (o.order_type or "ROD").upper()
        if pt not in ("LMT", "MKT", "MKP") or ot not in ("ROD", "IOC", "FOK"):
            return PlaceResult(ok=False, msg=f"委託條件錯誤：{pt}／{ot}")
        if pt == "LMT":
            p = _dec(o.price)
            if p is None or p <= 0:
                return PlaceResult(ok=False, msg=f"價格錯誤：{o.price!r}")
            price: float | int = float(p)
        else:
            price = 0                 # 市價／範圍市價：價格送 0
        if o.kind == KIND_STOCK:
            acct = self._account(KIND_STOCK)
            if acct is None:
                return PlaceResult(ok=False, msg="沒有證券帳戶，不能下股票委託")
            if self.env == "prod" and not bool(getattr(acct, "signed", False)):
                return PlaceResult(ok=False, msg="證券帳戶還沒簽署 API，不能下單")
            if o.qty > MAX_STOCK_LOTS:
                return PlaceResult(ok=False, msg=f"股票每筆最多 {MAX_STOCK_LOTS} 張（{o.qty}）")
            cond = o.cond or "Cash"
            if cond not in STOCK_CONDS:
                return PlaceResult(ok=False, msg=f"股票信用別錯誤：{cond!r}")
            if o.daytrade_short and not (side == "Sell" and cond == "Cash"):
                return PlaceResult(ok=False, msg="現股當沖先賣只能是 現股（Cash）賣出")
            order = sj.StockOrder(action=side, price=price, quantity=o.qty, price_type=pt, order_type=ot,
                                  order_lot="Common", order_cond=cond, daytrade_short=bool(o.daytrade_short),
                                  custom_field=order_tag(o), account=acct)
        elif o.kind == KIND_FUTURE:
            acct = self._account(KIND_FUTURE)
            if acct is None:
                return PlaceResult(ok=False, msg="沒有期貨帳戶，不能下期貨委託")
            if self.env == "prod" and not bool(getattr(acct, "signed", False)):
                return PlaceResult(ok=False, msg="期貨帳戶還沒簽署 API，不能下單")
            if o.qty > MAX_FUTURE_LOTS:
                return PlaceResult(ok=False, msg=f"期貨每筆最多 {MAX_FUTURE_LOTS} 口（{o.qty}）")
            octype = o.cond or ""
            if octype not in FUTURE_OCTYPES:
                return PlaceResult(ok=False, msg=f"期貨開平倉別錯誤：{octype!r}")
            order = sj.FuturesOrder(action=side, price=price, quantity=o.qty, price_type=pt, order_type=ot,
                                    octype=octype, account=acct)
        else:
            return PlaceResult(ok=False, msg=f"商品類型錯誤：{o.kind!r}")
        base = self._base_for(o.kind, o.code)
        return base, order

    def place(self, o: LiveOrder) -> PlaceResult:
        """下單。絕不丟例外（全部轉成 PlaceResult）；逾時／結果不明 → timeout=True。"""
        api = self._api
        if api is None or self._sj is None:
            return PlaceResult(ok=False, msg="尚未登入永豐，不能下單")
        try:
            built = self._build_order(o)
        except LookupError as e:
            return PlaceResult(ok=False, msg=str(e))
        except Exception as e:  # noqa: BLE001  還沒送出：一定是明確失敗
            return PlaceResult(ok=False, msg=f"委託建立失敗：{order_error_message(e)}")
        if isinstance(built, PlaceResult):
            return built
        base, order = built
        label = f"{o.cid} {o.code} {o.side} {o.price}x{o.qty} {o.cond}{' 先賣' if o.daytrade_short else ''}"
        try:
            trade = api.place_order(base, order, timeout=ORDER_TIMEOUT_MS)
        except Exception as e:  # noqa: BLE001
            uncertain = is_uncertain_after_send(e)
            msg = order_error_message(e)
            _log(f"下單{'結果不明' if uncertain else '失敗'} {label}：{type(e).__name__}：{_short(_exc_text(e), 160)}",
                 "warn")
            return PlaceResult(ok=False, timeout=uncertain, msg=("結果不明，等同步確認：" if uncertain else "") + msg)
        try:
            res = result_from_trade(trade)
            if res.broker_id:
                self._placed[(o.kind or KIND_STOCK, res.broker_id)] = trade
            _log(f"下單 {label} → {res.status or '?'} {res.broker_id} {res.ordno}"
                 f"{'' if res.ok else '：' + res.msg}", "info" if res.ok else "warn")
            return res
        except Exception as e:  # noqa: BLE001  已送出但回覆看不懂：當不明
            return PlaceResult(ok=False, timeout=True, msg=f"下單回覆看不懂，等同步確認（{type(e).__name__}）")

    def _match_trade(self, o: LiveOrder) -> Any:
        """找 LiveOrder 對應的 Trade。有 broker_id 只用 broker_id 對（序號可能撞號）；沒有才用序號／委託書號。
        同編號多筆（模擬環境跨盤別撞號）時挑商品、買賣別、價格相符而且委託時間最新的。
        用編號找也一定要商品類型、代號、買賣別相符（審查 2026-10-04：模擬環境證券、期貨帳戶各自編號，同編號只剩
        另一個帳戶那筆時以前會刪到它）：對不上寧可找不到（呼叫端再查一次、或回報找不到），絕不刪到別的委託。"""
        pool = list(self._placed.values()) + list(self._listed)
        cands: list[Any] = []
        for t in pool:
            order = getattr(t, "order", None)
            if order is None:
                continue
            if o.broker_id and str(getattr(order, "id", "") or "") != o.broker_id:
                continue
            if o.kind and _trade_kind(t) != o.kind:
                continue
            if o.code and _trade_code(t, o.kind) not in ("", o.code):
                continue
            if o.side and _val(getattr(order, "action", None)) not in ("", o.side):
                continue
            if o.broker_id:
                cands.append(t)
                continue
            if ((o.seqno and str(getattr(order, "seqno", "") or "") == o.seqno)
                    or (o.ordno and str(getattr(order, "ordno", "") or "") == o.ordno)):
                cands.append(t)
        if not cands:
            return None
        if len(cands) == 1:
            return cands[0]
        placed_ids = {id(t) for t in self._placed.values()}

        def score(t: Any) -> tuple:
            order = getattr(t, "order", None)
            status = getattr(t, "status", None)
            od = to_taipei_naive(getattr(status, "order_datetime", None)) or dt.datetime.min
            return (_trade_code(t) == o.code,
                    _val(getattr(order, "action", None)) == o.side,
                    _dec(getattr(order, "price", None)) == _dec(o.price),
                    od, id(t) in placed_ids)
        return max(cands, key=score)

    def _refresh_trades(self, kinds: Iterable[str]) -> tuple[int, list[str]]:
        """update_status（指定帳戶，各自保護）＋ list_trades。回傳（更新成功的帳戶數, 錯誤訊息）。
        self._refresh_ok＝這次 update_status 成功的帳戶種類；self._list_ok＝list_trades 有沒有成功。"""
        api = self._require_api()
        ok, errors = 0, []
        ok_kinds: set[str] = set()
        for kind in kinds:
            acct = self._account(kind)
            if acct is None:
                continue
            if self.env == "prod" and not bool(getattr(acct, "signed", False)):
                continue            # 未簽署的帳戶查了只會 406
            try:
                api.update_status(account=acct, timeout=QUERY_TIMEOUT_MS)
                ok += 1
                ok_kinds.add(kind)
            except Exception as e:  # noqa: BLE001
                errors.append(f"{'證券' if kind == KIND_STOCK else '期貨'}：{order_error_message(e)}")
        list_ok = True
        try:
            self._listed = list(api.list_trades() or [])
        except Exception as e:  # noqa: BLE001
            list_ok = False
            errors.append(f"list_trades：{order_error_message(e)}")
        self._refresh_ok = ok_kinds
        self._list_ok = list_ok
        return ok, errors

    def cancel(self, o: LiveOrder) -> PlaceResult:
        """刪單（用 o.broker_id 找回 Trade；快取沒有就 update_status＋list_trades 再找）。絕不丟例外。"""
        api = self._api
        if api is None:
            return PlaceResult(ok=False, broker_id=o.broker_id, msg="尚未登入永豐，不能刪單")
        try:
            trade = self._match_trade(o)
            if trade is None:
                self._refresh_trades([o.kind])
                trade = self._match_trade(o)
        except Exception as e:  # noqa: BLE001
            return PlaceResult(ok=False, broker_id=o.broker_id, msg=f"找委託失敗：{order_error_message(e)}")
        if trade is None:
            return PlaceResult(ok=False, broker_id=o.broker_id, seqno=o.seqno, ordno=o.ordno,
                               msg="找不到這筆委託（可能已全部成交或已刪除），請按「同步」確認")
        try:
            res_trade = api.cancel_order(trade, timeout=ORDER_TIMEOUT_MS)
        except Exception as e:  # noqa: BLE001
            uncertain = is_uncertain_after_send(e)
            msg = order_error_message(e)
            _log(f"刪單{'結果不明' if uncertain else '失敗'} {o.cid} {o.broker_id}：{type(e).__name__}："
                 f"{_short(_exc_text(e), 160)}", "warn")
            return PlaceResult(ok=False, broker_id=o.broker_id, seqno=o.seqno, ordno=o.ordno, timeout=uncertain,
                               msg=("結果不明，等同步確認：" if uncertain else "") + msg)
        try:
            res = result_from_trade(res_trade if res_trade is not None else trade, cancel=True, fallback=o)
            _log(f"刪單 {o.cid} {o.code} {res.broker_id} → {res.status or '?'}{'' if res.ok else '：' + res.msg}",
                 "info" if res.ok else "warn")
            return res
        except Exception as e:  # noqa: BLE001
            return PlaceResult(ok=False, broker_id=o.broker_id, timeout=True,
                               msg=f"刪單回覆看不懂，等同步確認（{type(e).__name__}）")

    def sync_orders(self) -> list[OrderSnapshot]:
        """update_status（證券、期貨帳戶各自、各自保護）＋ list_trades → 最近 20 小時的委託，加上更早但還活著的
        （PendingSubmit／PreSubmitted／Submitted／PartFilled、剩餘量 > 0：預約單審查 2026-10-04）；
        order_datetime 是 None 的也回，由引擎判斷。所有帳戶都更新失敗才丟 BrokerError。"""
        kinds = [k for k in (KIND_STOCK, KIND_FUTURE) if self._account(k) is not None]
        ok, errors = self._refresh_trades(kinds)
        if (ok == 0 and errors) or not getattr(self, "_list_ok", True):
            self.last_sync_kinds = set()
            raise BrokerError("同步委託失敗：" + "；".join(errors))
        for e in errors:
            _log(f"同步委託部分失敗：{e}", "warn")
        # 只有 update_status 成功的帳戶才算「這次有同步到」：另一個帳戶失敗時，它的委託不在清單裡不代表不見了
        self.last_sync_kinds = set(getattr(self, "_refresh_ok", set(kinds)))
        cutoff = self._now() - SYNC_WINDOW
        out: list[OrderSnapshot] = []
        seen: set[str] = set()
        listed_keys = {(_trade_kind(x), str(getattr(getattr(x, "order", None), "id", "") or "")) for x in self._listed}
        # list_trades 為主；本連線送出但 list_trades 沒列到的（理論上不會）也補上，免得引擎以為委託消失
        extra = [t for key, t in self._placed.items() if key not in listed_keys]
        for t in list(self._listed) + extra:
            try:
                s = snapshot_from_trade(t)
            except Exception:  # noqa: BLE001
                s = None
            if s is None:
                continue
            if s.order_datetime is not None and s.order_datetime < cutoff and not _snapshot_alive(s):
                continue                    # 20 小時以前、而且已經結案（或剩餘量 0）的才不回
            key = f"{s.kind}|{s.broker_id}|{s.order_datetime}|{s.seqno}"   # 證券、期貨帳戶的編號會撞號（模擬環境）
            if key in seen:
                continue
            seen.add(key)
            out.append(s)
        return out

    def positions(self, kind: str) -> list[PositionRow]:
        """帳上部位。股票 unit=Common（張）、分 cond 並帶 yd_qty；期貨代號轉成月份代號。查詢失敗丟 BrokerError。"""
        api = self._require_api()
        acct = self._account(kind)
        if acct is None:
            return []
        try:
            if kind == KIND_STOCK:
                rows = api.list_positions(account=acct, unit=self._sj.Unit.Common, timeout=QUERY_TIMEOUT_MS)
            else:
                rows = api.list_positions(account=acct, timeout=QUERY_TIMEOUT_MS)
        except Exception as e:  # noqa: BLE001
            raise BrokerError(f"查{'證券' if kind == KIND_STOCK else '期貨'}庫存失敗：{order_error_message(e)}") from None
        conv = stock_position_row if kind == KIND_STOCK else future_position_row
        out: list[PositionRow] = []
        for p in rows or []:
            try:
                out.append(conv(p))
            except Exception:  # noqa: BLE001
                continue
        return out

    def stock_shares(self) -> dict[str, int] | None:
        """股票帳上部位的股數（含零股；庫存頁用，2026-10-04）：list_positions(unit=Unit.Share)（R1 §8：unit 是
        Common（張，預設）或 Share（股）；1.7.7 stub 的 UnitLiteral＝'Common'／'Share'）。{'代號|cond|direction': 股數}。
        沒有證券帳戶回 {}；這個版本沒有 Unit.Share 回 None；查詢失敗丟 BrokerError。
        研究（R2）：模擬環境不支援零股（GH#209），這裡查到的股數可能就是整股×1000；引擎會跟整股張數核對，
        對不起來（股數比整股少、或多出一張以上）就當成查不到零股。"""
        api = self._require_api()
        acct = self._account(KIND_STOCK)
        if acct is None:
            return {}
        share = getattr(getattr(self._sj, "Unit", None), "Share", None)
        if share is None:
            return None
        try:
            rows = api.list_positions(account=acct, unit=share, timeout=QUERY_TIMEOUT_MS)
        except Exception as e:  # noqa: BLE001
            raise BrokerError(f"查證券零股庫存失敗：{order_error_message(e)}") from None
        out: dict[str, int] = {}
        for p in rows or []:
            try:
                r = stock_position_row(p)
            except Exception:  # noqa: BLE001
                continue
            if not r.code:
                continue
            key = f"{r.code.upper()}|{r.cond or 'Cash'}|{r.direction or 'Buy'}"
            out[key] = out.get(key, 0) + max(0, int(r.qty or 0))
        return out

    # ── 歷史 K 線（回測用） ─────────────────────────────────────────────

    def kbars(self, info: ContractInfo, start: Any, end: Any) -> list[dict] | None:
        """歷史 1 分 K（start／end 是 date，含頭含尾）。用使用者填的代號（query_code）：期貨 TXFR1 這種是券商的
        近月連續序列（含夜盤 15:01～05:00）。只會被引擎執行緒呼叫；查詢失敗丟 BrokerError（中文）。"""
        api = self._require_api()
        kind = info.kind
        code = (info.query_code or info.code or "").strip().upper()
        if not code:
            raise BrokerError("請填商品代號")
        if kind == KIND_FUTURE:
            code = normalize_future_code(code)
        base = self._get_base(api, code)
        if base is None and kind == KIND_FUTURE and re.fullmatch(r"[A-Z0-9]{3}", code):
            base = self._get_base(api, code + "R1")     # 只填商品根（TXF）→ 近月連續
        if base is None:
            raise BrokerError(f"找不到代號 {code}")
        if _kind_of_sec(_sec_type(base)) != kind:
            raise BrokerError(f"{code} 不是{'股票' if kind == KIND_STOCK else '期貨'}")
        s, e = _date_text(start), _date_text(end)
        if not s or not e:
            raise BrokerError(f"歷史 K 線的日期不對：{start!r}～{end!r}")
        try:
            kb = api.kbars(base, start=s, end=e, timeout=KBARS_TIMEOUT_MS)
        except Exception as ex:  # noqa: BLE001
            raise BrokerError(f"取不到 {code} 的歷史 K 線（{s}～{e}）：{order_error_message(ex)}") from None
        try:
            return kbars_to_bars(kb)
        except Exception as ex:  # noqa: BLE001
            raise BrokerError(f"{code} 的歷史 K 線看不懂（{type(ex).__name__}）") from None

    # ── 其他 ─────────────────────────────────────────────────────────────

    def usage(self) -> dict:
        api = self._api
        if api is None:
            return {}
        try:
            u = api.usage(timeout=QUERY_TIMEOUT_MS)
            return {"connections": _int(getattr(u, "connections", None)),
                    "bytes": _int(getattr(u, "bytes", None)),
                    "limit_bytes": _int(getattr(u, "limit_bytes", None)),
                    "remaining_bytes": _int(getattr(u, "remaining_bytes", None))}
        except Exception as e:  # noqa: BLE001
            return {"error": order_error_message(e)}

    def account_flags(self) -> dict:
        """一鍵檢查用：環境、連線、憑證、各帳戶（遮蔽帳號、signed、委託快取健康度）。不丟例外。"""
        out: dict[str, Any] = {"env": self.env, "connected": self.is_connected(), "ca_activated": self._ca_ok,
                               "person_id_masked": self._login_info.get("person_id_masked", "")}
        api = self._api
        for kind in (KIND_STOCK, KIND_FUTURE):
            acct = self._account(kind)
            info = _acct_info(acct)
            if info is not None and api is not None:
                try:
                    h = api.trade_cache_health(acct)
                    info["trade_cache"] = _val(getattr(h, "state", None))
                    info["trade_cache_reasons"] = [_val(getattr(r, "reason", None))
                                                   for r in (getattr(h, "reasons", None) or [])]
                except Exception:  # noqa: BLE001
                    pass
            out[kind] = info
        if self.env == "prod" and api is not None:
            pid = str(self._creds.get("person_id") or "").strip().upper()
            if not pid:
                acct = self._account(KIND_STOCK) or self._account(KIND_FUTURE)
                pid = str(getattr(acct, "person_id", "") or "")
            if pid:
                try:
                    exp = api.get_ca_expiretime(pid)
                    out["ca_expire"] = exp.isoformat() if hasattr(exp, "isoformat") else str(exp)
                except Exception:  # noqa: BLE001
                    pass
        return out

    def account_quotas(self, *, limits: bool = True) -> dict:
        """帳戶額度（帳戶額度 2026-10-05；研究 R1 §帳務、R2、R7a；DESIGN §6.12）：
        證券 api.trading_limits（當日買賣額度／融資／融券的上限、已用、剩餘；永豐文件：只在交易日 08:30～15:00 查得到，
        limits=False 這次不查、標 skipped）＋ api.account_balance（銀行餘額）；期貨 api.margin（權益數、權益總值、可用保證金、
        原始／維持保證金、追繳、風險指標、今日餘額、未平倉損益、委託保證金）。
        每個查詢各自 try／except、各自 call_with_timeout（一個失敗不影響另一個）；**不丟例外**；沒有那種帳戶＝None；
        數字一律 Decimal 字串（同快照其他金額）；status 不是 Fetched 或 errmsg 非空 → ok False＋error 寫原因。
        模擬環境照樣呼叫（程式碼路徑有跑到）但回 'sim': True：永豐模擬環境只回預設值 0（R2），引擎不把 0 當真。
        回：{'ts', 'sim', 'error'（沒登入才有）,
             'stock': {'ok', 'status', 'skipped', 'error', trading_*／margin_*／short_* 九個, 'cash_balance', 'cash_date', 'cash_error'}|None,
             'future': {'ok', 'status', 'error', equity…order_margin_premium 十個}|None}"""
        out: dict[str, Any] = {"ts": self._now().isoformat(timespec="seconds"), "sim": self.env == "sim",
                               "stock": None, "future": None}
        api = self._api
        if api is None:
            out["error"] = "尚未登入永豐"
            return out
        acct = self._account(KIND_STOCK)
        if acct is not None:
            s: dict[str, Any] = {"ok": None, "status": "", "skipped": not limits, "error": "",
                                 "cash_balance": None, "cash_date": "", "cash_error": ""}
            for f in QUOTA_STOCK_FIELDS:
                s[f] = None
            if limits:
                try:
                    tl = call_with_timeout(lambda: api.trading_limits(account=acct, timeout=QUERY_TIMEOUT_MS),
                                           QUOTA_WATCHDOG_S, name="sj-quota-limits")
                    g = _getter(tl)
                    s["status"] = _val(g("status"))
                    for f in QUOTA_STOCK_FIELDS:
                        s[f] = _dec_text(g(f))
                    if tl is None:              # 審查 2026-10-05：api 回 None 不是查到（以前 ok True、數字全部 None）
                        s["ok"] = False
                        s["error"] = "查當日買賣額度失敗：券商沒有回資料"
                    elif s["status"] and s["status"] != "Fetched":
                        s["ok"] = False
                        s["error"] = f"當日買賣額度還沒查到（{s['status']}）"
                    else:
                        s["ok"] = True
                except Exception as e:  # noqa: BLE001
                    s["ok"] = False
                    s["error"] = f"查當日買賣額度失敗：{_quota_error(e)}"
            try:
                ab = call_with_timeout(lambda: api.account_balance(account=acct, timeout=QUERY_TIMEOUT_MS),
                                       QUOTA_WATCHDOG_S, name="sj-quota-balance")
                g = _getter(ab)
                st, errmsg = _val(g("status")), str(g("errmsg") or "")
                if ab is None:
                    s["cash_error"] = "查銀行餘額失敗：券商沒有回資料"
                elif errmsg or (st and st != "Fetched"):
                    s["cash_error"] = f"查銀行餘額失敗：{errmsg or st}"
                else:
                    s["cash_balance"] = _dec_text(g("acc_balance"))
                    s["cash_date"] = str(g("date") or "")
            except Exception as e:  # noqa: BLE001
                s["cash_error"] = f"查銀行餘額失敗：{_quota_error(e)}"
            out["stock"] = s
        facct = self._account(KIND_FUTURE)
        if facct is not None:
            fu: dict[str, Any] = {"ok": False, "status": "", "error": ""}
            for f in QUOTA_FUTURE_FIELDS:
                fu[f] = None
            try:
                m = call_with_timeout(lambda: api.margin(account=facct, timeout=QUERY_TIMEOUT_MS),
                                      QUOTA_WATCHDOG_S, name="sj-quota-margin")
                g = _getter(m)
                fu["status"] = _val(g("status"))
                for f in QUOTA_FUTURE_FIELDS:
                    fu[f] = _dec_text(g(f))
                if m is None:
                    fu["error"] = "查期貨保證金失敗：券商沒有回資料"
                elif fu["status"] and fu["status"] != "Fetched":
                    fu["error"] = f"期貨保證金還沒查到（{fu['status']}）"
                else:
                    fu["ok"] = True
            except Exception as e:  # noqa: BLE001
                fu["error"] = f"查期貨保證金失敗：{_quota_error(e)}"
            out["future"] = fu
        return out

    def catalog(self) -> dict | None:
        """商品表（畫面的代號搜尋用）：股票（上市 TSE＋上櫃 OTC）與期貨商品（各月份；不含近月／次月代號與週契約）。
        只讀登入時已經載入的合約資料（不另外查詢，不佔流量）。格式同 store.load_catalog（不含 updated／source，
        引擎存檔時補）。不丟例外：讀不到回 None（記日誌）。"""
        api = self._api
        if api is None:
            return None
        try:
            tree = api.Contracts
            try:
                status = _val(getattr(tree, "status", None))
            except Exception:  # noqa: BLE001  讀不到下載狀態就照樣讀（下面讀不到會回 None）
                status = ""
            if status in ("Unfetch", "Fetching"):
                _log(f"商品表：合約資料還沒下載完（{status}），稍後再讀", "warn")
                return None
            stocks: list[dict] = []
            sgroups = getattr(tree, "Stocks", None)
            for ex in ("TSE", "OTC"):
                grp = getattr(sgroups, ex, None) if sgroups is not None else None
                for info in (grp if grp is not None else ()):
                    row = catalog_stock_row(info, ex)
                    if row is not None:
                        stocks.append(row)
            names = {s["code"]: s["name"] for s in stocks}
            ftree = getattr(tree, "Futures", None)
            futures: list[dict] = []
            seen: set[str] = set()
            for item in api.contracts.futures_roots() or ():
                root, rname = _root_pair(item)
                if not root or root in seen:
                    continue
                seen.add(root)
                try:
                    grp = getattr(ftree, root, None)
                    row = catalog_future_row(root, rname, list(grp) if grp is not None else [], names)
                except Exception as e:  # noqa: BLE001  一個商品讀不到不影響其他商品
                    _log(f"商品表：期貨 {root} 讀不到（{type(e).__name__}），略過", "warn")
                    continue
                if row is not None:
                    futures.append(row)
            futures.sort(key=lambda f: f["root"])
            if not stocks or not futures:
                _log(f"商品表不完整（股票 {len(stocks)} 檔、期貨 {len(futures)} 種），這次不更新", "warn")
                return None
            return {"version": 1, "stocks": stocks, "futures": futures}
        except Exception as e:  # noqa: BLE001
            _log(f"商品表讀取失敗：{type(e).__name__}：{_short(_exc_text(e), 120)}", "warn")
            return None


# ── 商品表（代號搜尋用；BrokerSJ.catalog） ──────────────────────────────────

_FUT_NAME_SUFFIX = re.compile(r"[\s　]*(?:近月|次月|遠月|\d{6}(?:W\d)?)$")
_UK_FROM_SPEC = {"index_fut": "I", "stock_fut": "S", "etf_fut": "S", "fx": "E", "commodity": "C"}
_R_ALIAS_RE = re.compile(r"[A-Z0-9]{3}R[12]")


def fut_product_name(name: Any) -> str:
    """'臺股期貨 近月'／'臺股期貨 202610' → '臺股期貨'（期貨商品名稱去掉月份）。"""
    s = str(name or "").strip()
    return _FUT_NAME_SUFFIX.sub("", s).strip() or s


def catalog_uk(g: Callable[..., Any]) -> str:
    """商品表的 uk＝Shioaji 原本的 underlying_kind：I 指數、S 個股（ETF 期貨也是 S，標的代號 00 開頭）、E 外匯、C 商品。
    跟內建商品表 catalog_seed.json 一樣；**不是** ContractInfo.underlying_kind 那一套（那邊 E＝ETF、X＝外匯）。"""
    uk = _val(g("underlying_kind")).strip().upper()
    if uk in ("I", "S", "E", "C"):
        return uk
    return _UK_FROM_SPEC.get(str(g("spec_kind") or "").strip().lower(), uk)


def catalog_stock_row(info: Any, ex: str) -> dict | None:
    """StockInfo → 商品表的一列 {code, name, ex, cat}；沒有代號回 None。"""
    g = _getter(info)
    code = str(g("code") or "").strip()
    if not code:
        return None
    return {"code": code, "name": str(g("name") or "").strip(), "ex": ex, "cat": _val(g("category")).strip()}


def catalog_future_row(root: str, root_name: Any, items: Iterable[Any], names: dict[str, str]) -> dict | None:
    """一個期貨商品（FuturesInfo：含 R1/R2、各月份、週契約）→ 商品表的一列；沒有月份合約回 None。
    months 只列 6 位數交割月份（週契約 202610W1 不列），由近到遠；商品資訊（標的、乘數、跳動）取最近月份。"""
    months: list[dict] = []
    by_code: dict[str, Any] = {}
    for it in items:
        g = _getter(it)
        code = str(g("code") or "").strip().upper()
        if not code or _R_ALIAS_RE.fullmatch(code) or code in by_code:
            continue
        month = _val(g("delivery_month")).strip()
        if not re.fullmatch(r"\d{6}", month):
            continue
        ltd = _to_date(g("last_trading_date")) or _to_date(g("delivery_date"))
        by_code[code] = it
        months.append({"code": code, "month": month, "ltd": ltd.isoformat() if ltd else ""})
    if not months:
        return None
    months.sort(key=lambda m: (m["month"], m["code"]))
    g = _getter(by_code[months[0]["code"]])
    under = str(g("underlying_code") or "").strip()
    return {"root": root, "name": fut_product_name(root_name) or fut_product_name(g("name")), "uk": catalog_uk(g),
            "under": under, "under_name": names.get(under, ""), "mult": _float(g("multiplier")),
            "tick": _float(g("tick")), "months": months}


def _root_pair(item: Any) -> tuple[str, str]:
    """futures_roots() 的一項 → (商品根, 名稱)。1.7.7 是 (root, name) tuple；也接受字串或有 root/name 屬性的物件。"""
    if isinstance(item, (tuple, list)):
        root = item[0] if item else ""
        name = item[1] if len(item) > 1 else ""
    elif isinstance(item, str):
        root, name = item, ""
    else:
        root, name = getattr(item, "root", "") or "", getattr(item, "name", "") or ""
    return str(root or "").strip().upper(), str(name or "").strip()


# ── 歷史 K 線（BrokerSJ.kbars） ─────────────────────────────────────────────

_KBAR_COLS = ("ts", "Open", "High", "Low", "Close", "Volume")


def _date_text(x: Any) -> str:
    """date／datetime／'YYYY-MM-DD…' → 'YYYY-MM-DD'；看不懂回 ''。"""
    d = _to_date(x)
    return d.isoformat() if d is not None else ""


def _kbar_column(kb: Any, name: str) -> list:
    v = getattr(kb, name, None)
    if v is None:
        try:
            v = kb[name]
        except Exception:  # noqa: BLE001
            v = None
    if v is None:
        as_dict = getattr(kb, "dict", None)
        if callable(as_dict):
            try:
                v = as_dict().get(name)
            except Exception:  # noqa: BLE001
                v = None
    return list(v) if v is not None else []


def kbars_to_bars(kb: Any) -> list[dict]:
    """api.kbars() 的 KBars（ts＝台北牆上時間當成 UTC 的奈秒；Open/High/Low/Close/Volume 欄）→
    [{'t': 'YYYY-MM-DDTHH:MM'（K 棒結束那一分）, 'o','h','l','c': 價格字串, 'v': int}]，依時間排序、同一分鐘留最後一根。
    價格 Decimal(str(x)) 轉字串（不會有 float 誤差）；價格不對（0、NaN）的 K 棒略過；最高／最低包住開收。"""
    if kb is None:
        return []
    cols = {name: _kbar_column(kb, name) for name in _KBAR_COLS}
    n = min(len(cols[c]) for c in _KBAR_COLS[:5])
    vols = cols["Volume"]
    out: dict[str, dict] = {}
    for i in range(n):
        ts = snapshot_ts_to_naive(cols["ts"][i])
        o, h, l, c = (_dec_pos(cols[k][i]) for k in ("Open", "High", "Low", "Close"))
        if ts is None or o is None or h is None or l is None or c is None:
            continue
        hi, lo = max(o, h, l, c), min(o, h, l, c)
        t = ts.strftime("%Y-%m-%dT%H:%M")
        out[t] = {"t": t, "o": str(o), "h": str(hi), "l": str(lo), "c": str(c),
                  "v": max(0, _int(vols[i] if i < len(vols) else 0, 0) or 0)}
    return [out[k] for k in sorted(out)]


# ── 模組層小工具（需要 BrokerSJ 以外也能用的） ───────────────────────────

def _safe_attr(obj: Any, name: str) -> Any:
    try:
        return getattr(obj, name)
    except Exception:  # noqa: BLE001
        return None


def _quota_error(e: BaseException) -> str:
    """帳戶額度查詢的錯誤文字（看門狗逾時寫成人話；其他照 order_error_message：遮蔽、中文）。"""
    if isinstance(e, WatchdogTimeout):
        return f"券商 {int(QUOTA_WATCHDOG_S)} 秒沒有回應"
    return order_error_message(e)


def _acct_info(acct: Any) -> dict | None:
    if acct is None:
        return None
    return {"account_id": mask_id(getattr(acct, "account_id", "") or ""),
            "broker_id": str(getattr(acct, "broker_id", "") or ""),
            "signed": bool(getattr(acct, "signed", False))}


def _quiet_logout(api: Any) -> None:
    if api is None:
        return
    try:
        api.logout()
    except Exception:  # noqa: BLE001
        pass


def _background_logout(api: Any) -> None:
    """登入失敗時在背景登出（不等；避免失敗的連線佔名額）。"""
    if api is None:
        return
    threading.Thread(target=_quiet_logout, args=(api,), name="sj-logout-bg", daemon=True).start()
