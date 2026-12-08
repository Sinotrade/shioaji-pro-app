"""存檔與讀檔（通用段落）：原子寫檔、讀檔回退、當日委託 journal、DPAPI 機密、單一實例、商品表。
網格設定（grids.json）、帳本（ledger.json）的格式由 spec.py、engine.py 決定，這裡只管怎麼安全地寫檔、讀檔。

規則（DESIGN.md §7）：
- 所有寫檔：先寫同資料夾的暫存檔 → flush＋fsync → 取代正式檔（Windows 用 MoveFileExW＋WRITE_THROUGH），
  取代前把舊檔複製成 <檔名>.bak。舊檔如果本身已經損毀，就不蓋掉 .bak，改另存 <檔名>.corrupt-時間 留證。
- 讀檔：主檔壞了自動改讀 .bak；strict=True 時兩個都讀不出來就丟 StoreError（呼叫端要 fail closed：不送單）。
  檔案根本不存在（第一次使用）不算錯，回預設值。
- settings.json：跟 DEFAULT_CFG 逐層深度合併（缺的補預設、型別不對的用預設、不認得的鍵丟掉）。
  **新的設定鍵一定要先加進 DEFAULT_CFG**，否則存檔時會被丟掉。
- secrets.dat：Windows DPAPI（CryptProtectData，綁這台電腦這個 Windows 使用者）加密的 JSON，
  明文不落地；複製到別台電腦解不開 → 回 None（請使用者重新輸入）。
- 本模組不 import shioaji。
"""
from __future__ import annotations

import copy
import ctypes
import dataclasses
import datetime as dt
import hashlib
import json
import math
import os
import sys
import re
import tempfile
import threading
import time
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterable

from . import APP_NAME, APP_ZH, log as _log
from .paths import ENVS, state_dir


class StoreError(Exception):
    """讀寫檔錯誤（訊息是中文，可直接給使用者看）。引擎碰到要 fail closed（不送單）並警示。"""


# ── 設定預設值（新鍵一定要加在這裡） ──────────────────────────────────────

DEFAULT_CFG: dict = {
    "sessions": {
        "stock": {"enabled": True, "prep": "08:15", "start": "08:30", "end": "13:30", "end_cancel": True},
        "fut_day": {"enabled": True, "prep": "08:20", "start": "08:30", "end": "13:45", "end_cancel": True},
        "fut_night": {"enabled": True, "prep": "14:46", "start": "14:50", "end": "05:00", "end_cancel": True},
    },
    "account": {"can_daytrade": False, "can_daytrade_short": False, "offset_signed": False},
    "safety": {"max_orders_per_day": 1000, "confirm_prod_first_send": True, "allow_disposition": False,
               "pause_on_ref_jump": True},
    "engine": {"tick_s": 0.5, "sync_every_s": 60, "positions_every_s": 300, "max_per_sec": 20,
               "max_per_10s": 150, "login_timeout_s": 90},
    "autostart": {"enabled": False, "time": "08:10", "exit_time": "14:00", "weekdays_only": True,
                  "weekdays": [1, 2, 3, 4, 5],   # 排程自動啟動的星期（1＝週一…5＝週五）；weekdays_only 是舊設定，留著相容
                  "env": "sim",
                  "auto_run": True,
                  "prod_autologin": False},   # 排程啟動時是否自動登入「正式環境」：預設關（正式環境永不無聲登入）
    "ui": {"last_env": "sim"},
}

MARKETS: tuple[str, ...] = ("stock", "fut_day", "fut_night")
MARKET_LABEL = {"stock": "股票", "fut_day": "期貨日盤", "fut_night": "期貨夜盤"}
# 交易所允許的時段（分鐘）：(開始不得早於, 結束不得晚於, 結束是否在隔日)
EXCHANGE_WINDOWS = {"stock": (8 * 60 + 30, 13 * 60 + 30, False),
                    "fut_day": (8 * 60 + 30, 13 * 60 + 45, False),
                    "fut_night": (14 * 60 + 50, 5 * 60, True)}

SETTINGS_FILE = "settings.json"
GRIDS_FILE = "grids.json"
LEDGER_FILE = "ledger.json"
SECRETS_FILE = "secrets.dat"
SECRET_KEYS: tuple[str, ...] = ("api_key", "secret_key", "ca_path", "ca_passwd", "person_id", "finmind_token")


def default_settings() -> dict:
    """DEFAULT_CFG 的深複本（可以放心改）。"""
    return copy.deepcopy(DEFAULT_CFG)


# ── 時間字串 ──────────────────────────────────────────────────────────────

_HHMM = re.compile(r"^\s*(\d{1,2}):(\d{2})\s*$")


def parse_hhmm(s: Any) -> tuple[int, int] | None:
    """'08:30'／'8:30' → (8, 30)；格式不對回 None。"""
    if not isinstance(s, str):
        return None
    m = _HHMM.match(s)
    if not m:
        return None
    h, mi = int(m.group(1)), int(m.group(2))
    return (h, mi) if 0 <= h <= 23 and 0 <= mi <= 59 else None


def norm_hhmm(s: Any) -> str | None:
    """正規化成兩位數 'HH:MM'；格式不對回 None。"""
    p = parse_hhmm(s)
    return None if p is None else f"{p[0]:02d}:{p[1]:02d}"


def hhmm_minutes(s: Any) -> int | None:
    p = parse_hhmm(s)
    return None if p is None else p[0] * 60 + p[1]


def _fmt_min(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


# ── JSON 序列化 ───────────────────────────────────────────────────────────

def _json_default(o: Any) -> Any:
    if isinstance(o, Decimal):
        return str(o)
    if isinstance(o, dt.datetime):
        return o.isoformat(timespec="seconds")
    if isinstance(o, (dt.date, dt.time)):
        return o.isoformat()
    if isinstance(o, (set, frozenset)):
        try:
            return sorted(o)
        except TypeError:
            return list(o)
    if isinstance(o, Path):
        return str(o)
    to_dict = getattr(o, "to_dict", None)
    if callable(to_dict):
        return to_dict()
    if dataclasses.is_dataclass(o) and not isinstance(o, type):
        return dataclasses.asdict(o)
    raise TypeError(f"{type(o).__name__} 不能存成 JSON")


def _decode_json(b: bytes) -> Any:
    return json.loads(b.decode("utf-8-sig"))   # 容許記事本存檔加的 BOM


def _is_valid_json(b: bytes) -> bool:
    try:
        _decode_json(b)
        return True
    except (ValueError, UnicodeDecodeError):
        return False


# ── 原子寫檔 ──────────────────────────────────────────────────────────────

_path_locks: dict[str, threading.RLock] = {}
_path_locks_guard = threading.Lock()


def _lock_for(p: Path) -> threading.RLock:
    """同一個檔案的讀寫在本程式內排隊（不同檔案互不影響）。"""
    key = os.path.normcase(os.path.abspath(str(p)))
    with _path_locks_guard:
        lk = _path_locks.get(key)
        if lk is None:
            lk = _path_locks[key] = threading.RLock()
        return lk


def _bak_path(p: Path) -> Path:
    return p.with_name(p.name + ".bak")


_RETRY_WINERR = (5, 32, 33)    # 拒絕存取／共用違規／鎖定違規：防毒、索引程式暫時鎖檔，稍等再試


def _move_write_through(src: str, dst: str) -> None:
    """Windows：MoveFileExW(REPLACE_EXISTING | WRITE_THROUGH)，回傳前真的寫到磁碟。"""
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    fn = k32.MoveFileExW
    fn.argtypes = [ctypes.c_wchar_p, ctypes.c_wchar_p, ctypes.c_uint32]
    fn.restype = ctypes.c_int
    if not fn(src, dst, 0x1 | 0x8):
        err = ctypes.get_last_error()
        raise OSError(None, ctypes.FormatError(err).strip(), dst, err)


def _replace(src: str, dst: str, *, durable: bool) -> None:
    last: OSError | None = None
    for i in range(15):
        try:
            if durable and os.name == "nt":
                _move_write_through(src, dst)
            else:
                os.replace(src, dst)
            return
        except OSError as e:
            last = e
            if getattr(e, "winerror", None) in _RETRY_WINERR or isinstance(e, PermissionError):
                time.sleep(min(0.2, 0.02 * (i + 1)))
                continue
            raise
    assert last is not None
    raise last


def replace_patient(src, dst, tries: int = 40) -> None:
    """快取檔（日資料、K 線、逐筆）用的取代：防毒、索引程式暫時鎖檔時多等一下（最多約 10 秒）。
    2026-10-04 補歷史資料時遇過 WinError 32，下載整個停掉。"""
    last: OSError | None = None
    for i in range(tries):
        try:
            os.replace(str(src), str(dst))
            return
        except OSError as e:
            last = e
            if getattr(e, "winerror", None) in _RETRY_WINERR or isinstance(e, PermissionError):
                time.sleep(0.25)
                continue
            raise
    assert last is not None
    raise last


def _write_tmp_replace(dst: Path, data: bytes, *, durable: bool) -> None:
    fd, tmp = tempfile.mkstemp(prefix=dst.name + ".", suffix=".tmp", dir=str(dst.parent))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            if durable:
                os.fsync(f.fileno())
        _replace(tmp, str(dst), durable=durable)
    except BaseException:
        try:
            os.remove(tmp)
        except OSError:
            pass
        raise


def _atomic_write_bytes(p: Path, data: bytes, *, keep_bak: bool = True, validate_old=None) -> None:
    """tmp → fsync → 取代；keep_bak 時先把舊檔存成 .bak（舊檔壞了就另存 .corrupt-時間，不蓋 .bak）。"""
    p = Path(p)
    with _lock_for(p):
        try:
            p.parent.mkdir(parents=True, exist_ok=True)
        except OSError as e:
            raise StoreError(f"無法建立資料夾 {p.parent}：{e}") from e
        if keep_bak and p.exists():
            try:
                old = p.read_bytes()
                if validate_old is None or validate_old(old):
                    _write_tmp_replace(_bak_path(p), old, durable=False)
                else:
                    bad = p.with_name(f"{p.name}.corrupt-{dt.datetime.now():%Y%m%d-%H%M%S}")
                    _write_tmp_replace(bad, old, durable=False)
                    _log.log(f"{p.name} 原本就已損毀，另存為 {bad.name}，備份檔保留不動", "warn")
            except OSError as e:     # 備份失敗不擋主檔寫入（主檔才是重點）
                _log.log(f"{p.name} 備份失敗（{e}），仍繼續存檔", "warn")
        try:
            _write_tmp_replace(p, data, durable=True)
        except OSError as e:
            raise StoreError(f"{p.name} 存檔失敗：{e}") from e


def atomic_write_json(path: str | os.PathLike, obj: Any, *, indent: int | None = 1, keep_bak: bool = True) -> None:
    """把 obj 存成 JSON（UTF-8、不轉義中文）。Decimal→字串、日期→ISO、有 to_dict() 的物件用 to_dict()。
    indent=None → 緊湊格式（走 C 編碼器，快兩倍以上；journal 用）。失敗丟 StoreError（序列化錯誤或寫檔錯誤）。"""
    p = Path(path)
    try:
        text = json.dumps(obj, ensure_ascii=False, indent=indent, default=_json_default, allow_nan=False,
                          separators=(",", ":") if indent is None else None)
    except (TypeError, ValueError) as e:
        raise StoreError(f"{p.name} 無法存檔（資料格式不對）：{e}") from e
    _atomic_write_bytes(p, (text + "\n").encode("utf-8"), keep_bak=keep_bak, validate_old=_is_valid_json)


def _read_bytes(p: Path) -> bytes:
    """讀檔；被防毒／另一個程式暫時鎖住（拒絕存取、共用違規）就稍等重試，約 1 秒後才放棄。"""
    for i in range(12):
        try:
            return p.read_bytes()
        except FileNotFoundError:
            raise
        except OSError as e:
            if getattr(e, "winerror", None) in _RETRY_WINERR or isinstance(e, PermissionError):
                time.sleep(min(0.15, 0.02 * (i + 1)))
                continue
            raise
    return p.read_bytes()


def read_json(path: str | os.PathLike, default: Any = None, *, strict: bool = False, use_bak: bool = True,
              info: dict | None = None) -> Any:
    """讀 JSON。主檔讀不出來 → 改讀 .bak（記警告；info 有給就設 info['from_bak']=True）。
    - 主檔與 .bak 都不存在 → default（第一次使用）。
    - 有檔但都讀不出來 → strict：丟 StoreError；非 strict：記警告、回 default。
    暫時被鎖住會先重試；strict 時主檔「存在但一直打不開」（不是內容壞掉）直接丟 StoreError，
    不改讀可能比較舊的 .bak（journal 用舊版本可能重複下單）。
    use_bak=False（journal 用）：主檔壞掉或不見了（只剩 .bak）一律丟 StoreError，不改讀少了最後一筆
    「先寫檔再送單」委託的 .bak（那筆單其實已經送出，用舊版本會重複下單）。"""
    p = Path(path)
    bak = _bak_path(p)
    with _lock_for(p):
        main_exists, bak_exists = p.exists(), bak.exists()
        if not main_exists and not bak_exists:
            return default
        err: Exception | None = None
        if main_exists:
            try:
                return _decode_json(_read_bytes(p))
            except FileNotFoundError as e:
                err = e
            except OSError as e:
                if strict:
                    raise StoreError(f"{p.name} 暫時打不開（可能被其他程式鎖住）：{e}") from e
                err = e
            except (ValueError, UnicodeDecodeError) as e:
                err = e
        if bak_exists and not use_bak:
            why = f"內容壞掉了（{err}）" if main_exists else "不見了（只剩備份 .bak）"
            raise StoreError(f"{p.name} {why}；備份可能少了最後送出的委託，為了不重複下單不改用備份")
        if bak_exists:
            try:
                v = _decode_json(_read_bytes(bak))
                why = f"讀不出來（{err}）" if main_exists else "不見了"
                _log.log(f"{p.name} {why}，改用備份 {bak.name}", "warn")
                if info is not None:
                    info["from_bak"] = True
                return v
            except (OSError, ValueError, UnicodeDecodeError) as e:
                err = err or e
    msg = f"{p.name} 讀不出來，也沒有可用的備份（{err}）"
    if strict:
        raise StoreError(msg)
    _log.log(msg + "，改用預設值", "warn")
    return default


# ── 當日委託 journal ─────────────────────────────────────────────────────

_SESSION_ID = re.compile(r"^[0-9A-Za-z][0-9A-Za-z_\-]{0,63}$")


def journal_path(data: str | os.PathLike, env: str, session_id: str, acct: str | None = None) -> Path:
    if not isinstance(session_id, str) or not _SESSION_ID.match(session_id):
        raise StoreError(f"時段代號格式不對：{session_id!r}")
    try:
        return state_dir(Path(data), env, acct) / f"journal_{session_id}.json"
    except ValueError as e:
        raise StoreError(str(e)) from e


def load_journal(data: str | os.PathLike, env: str, session_id: str, *, acct: str | None = None) -> dict | None:
    """讀 state/<env>/journal_<session_id>.json（原始 dict；委託請用 LiveOrder.from_dict 轉）。
    不存在 → None；讀不出來（含主檔壞掉／不見了只剩 .bak）→ StoreError（不送單）。"""
    raw = read_json(journal_path(data, env, session_id, acct), None, strict=True, use_bak=False)
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise StoreError(f"journal_{session_id}.json 格式不對（應該是一個物件）")
    return raw


def save_journal(data: str | os.PathLike, env: str, session_id: str, journal: dict, *,
                 acct: str | None = None) -> None:
    """存 journal（裡面可以直接放 LiveOrder 等有 to_dict() 的物件、Decimal、日期）。失敗丟 StoreError。
    緊湊格式（每次送單前都要寫，1000 筆委託約 20 ms）。"""
    atomic_write_json(journal_path(data, env, session_id, acct), journal, indent=None)


def list_journals(data: str | os.PathLike, env: str, acct: str | None = None) -> list[str]:
    """這個環境已存在的 journal 時段代號（排序後）。"""
    try:
        d = state_dir(Path(data), env, acct)
    except ValueError as e:
        raise StoreError(str(e)) from e
    if not d.is_dir():
        return []
    out = []
    for p in d.glob("journal_*.json"):
        sid = p.name[len("journal_"):-len(".json")]
        if _SESSION_ID.match(sid):
            out.append(sid)
    return sorted(out)


# ── 商品表（broker_http.catalog() 的股票名稱、畫面的代號搜尋） ─────────────────

CATALOG_FILE = "catalog.json"


def seed_catalog_path() -> Path:
    """內建的商品表種子（跟這個檔放在一起的 catalog_seed.json）。"""
    return Path(__file__).resolve().with_name("catalog_seed.json")


def load_catalog(data: str | os.PathLike | None = None) -> dict:
    """商品表：先讀 <data>/catalog.json（上次從伺服器的合約資料整理的），沒有或壞了就用內建的種子。
    格式：{'version':1,'stocks':[{code,name,ex,cat}],'futures':[{root,name,uk,under,under_name,mult,tick,
    months:[{code,month,ltd}]}],'from_seed': bool}。都讀不到回空表（不丟例外）。"""
    seed = seed_catalog_path()
    for p in ([Path(data) / CATALOG_FILE] if data else []) + [seed]:
        try:
            raw = read_json(p, None)
        except StoreError:
            raw = None
        if isinstance(raw, dict) and isinstance(raw.get("stocks"), list) and isinstance(raw.get("futures"), list):
            raw.setdefault("from_seed", p == seed)
            return raw
    return {"version": 1, "stocks": [], "futures": [], "from_seed": True}


def save_catalog(data: str | os.PathLike, catalog: dict) -> None:
    """存 <data>/catalog.json（緊湊格式、不留 .bak：壞了就退回內建種子）。失敗丟 StoreError。"""
    atomic_write_json(Path(data) / CATALOG_FILE, catalog, indent=None, keep_bak=False)


# ── 機密（DPAPI） ─────────────────────────────────────────────────────────

_SECRETS_MAGIC = b"VWDPAPI1\n"
_SECRETS_ENTROPY = f"{APP_NAME}|Sinopac|secrets|v1".encode("utf-8")
_CRYPTPROTECT_UI_FORBIDDEN = 0x01


class _Blob(ctypes.Structure):
    _fields_ = [("cbData", ctypes.c_uint32), ("pbData", ctypes.POINTER(ctypes.c_char))]


def _dpapi_libs():
    if os.name != "nt":
        raise StoreError("加密儲存只支援 Windows")
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    for fn in (crypt32.CryptProtectData, crypt32.CryptUnprotectData):
        fn.argtypes = [ctypes.POINTER(_Blob), ctypes.c_void_p, ctypes.POINTER(_Blob), ctypes.c_void_p,
                       ctypes.c_void_p, ctypes.c_uint32, ctypes.POINTER(_Blob)]
        fn.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    return crypt32, kernel32


def _blob_of(b: bytes) -> tuple[_Blob, Any]:
    buf = ctypes.create_string_buffer(b, max(1, len(b)))
    return _Blob(len(b), ctypes.cast(buf, ctypes.POINTER(ctypes.c_char))), buf


def _dpapi(data: bytes, *, protect: bool) -> bytes:
    crypt32, kernel32 = _dpapi_libs()
    src, src_buf = _blob_of(data)
    ent, _ent_buf = _blob_of(_SECRETS_ENTROPY)
    out = _Blob()
    try:
        if protect:
            desc = ctypes.c_wchar_p(APP_ZH)
            ok = crypt32.CryptProtectData(ctypes.byref(src), ctypes.cast(desc, ctypes.c_void_p), ctypes.byref(ent),
                                          None, None, _CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(out))
        else:
            ok = crypt32.CryptUnprotectData(ctypes.byref(src), None, ctypes.byref(ent),
                                            None, None, _CRYPTPROTECT_UI_FORBIDDEN, ctypes.byref(out))
        if not ok:
            err = ctypes.get_last_error()
            raise StoreError(f"{'加密' if protect else '解密'}失敗（Windows 錯誤 {err}：{ctypes.FormatError(err).strip()}）")
        try:
            return ctypes.string_at(out.pbData, out.cbData)
        finally:
            if out.pbData:
                ctypes.memset(out.pbData, 0, out.cbData)   # 解出來的明文用完就清掉
                kernel32.LocalFree(ctypes.cast(out.pbData, ctypes.c_void_p))
    finally:
        if protect:
            ctypes.memset(src_buf, 0, len(data))           # 待加密的明文緩衝區清掉


def dpapi_available() -> tuple[bool, str]:
    """這台電腦能不能用 DPAPI 加解密（記憶體內試一次，不寫檔）。給 --selftest／一鍵檢查用。"""
    try:
        probe = os.urandom(16)
        if _dpapi(_dpapi(probe, protect=True), protect=False) != probe:
            return False, "加密後解不回原值"
        return True, "可以加密儲存登入資料"
    except Exception as e:  # noqa: BLE001
        return False, f"無法加密儲存登入資料：{e}"


def secrets_path(data: str | os.PathLike) -> Path:
    return Path(data) / SECRETS_FILE


def has_secrets(data: str | os.PathLike) -> bool:
    """有沒有存過登入資料（不解密）。"""
    return secrets_path(data).is_file()


def load_secrets(data: str | os.PathLike, *, strict: bool = False) -> dict | None:
    """解密 secrets.dat → {'api_key','secret_key','ca_path','ca_passwd','person_id'}（都是字串）。
    沒存過 → None。解不開（別台電腦／別的 Windows 帳號／檔案損毀）→ 記警告回 None；strict=True 時丟 StoreError。"""
    p = secrets_path(data)
    if not p.is_file():
        return None
    try:
        try:
            raw = p.read_bytes()
        except OSError as e:
            raise StoreError(f"讀不到加密的登入資料（{e}）") from e
        if not raw.startswith(_SECRETS_MAGIC):
            raise StoreError("加密的登入資料格式不對，請重新輸入")
        try:
            plain = _dpapi(raw[len(_SECRETS_MAGIC):], protect=False)
        except StoreError as e:
            raise StoreError("已儲存的登入資料無法在這台電腦解密（可能是從別台電腦或別的 Windows 帳號複製過來），"
                             f"請重新輸入。{e}") from e
        try:
            d = json.loads(plain.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            raise StoreError("加密的登入資料內容損毀，請重新輸入") from e
        if not isinstance(d, dict):
            raise StoreError("加密的登入資料內容損毀，請重新輸入")
        return {k: ("" if d.get(k) is None else str(d.get(k))) for k in SECRET_KEYS}
    except StoreError as e:
        _log.log(str(e), "warn")
        if strict:
            raise
        return None


def save_secrets(data: str | os.PathLike, d: dict) -> None:
    """用 DPAPI 加密後存 secrets.dat（只存 SECRET_KEYS；整份取代、不合併）。明文不寫到任何檔案。
    失敗丟 StoreError。"""
    payload = {k: ("" if d.get(k) is None else str(d.get(k))) for k in SECRET_KEYS}
    blob = _dpapi(json.dumps(payload, ensure_ascii=False).encode("utf-8"), protect=True)
    _atomic_write_bytes(secrets_path(data), _SECRETS_MAGIC + blob, keep_bak=False)


def clear_secrets(data: str | os.PathLike) -> bool:
    """刪除 secrets.dat（含可能殘留的 .bak、暫存檔）。回 True＝已經沒有機密檔。"""
    p = secrets_path(data)
    ok = True
    targets = [p, _bak_path(p)]
    try:
        targets += list(p.parent.glob(p.name + ".*.tmp"))
    except OSError:
        pass
    for t in targets:
        try:
            if t.exists():
                t.unlink()
        except OSError as e:
            ok = False
            _log.log(f"刪除 {t.name} 失敗：{e}", "error")
    return ok


# ── 單一實例（Windows 具名 mutex） ────────────────────────────────────────

_ERROR_ALREADY_EXISTS = 183
_ERROR_ACCESS_DENIED = 5


def _mutex_name(name: str, data: str | os.PathLike | None) -> str:
    key = os.path.normcase(os.path.abspath(str(data))) if data is not None else ""
    h = hashlib.sha1(key.encode("utf-8")).hexdigest()[:10]
    raw = str(name)
    suffix = re.sub(r"[^0-9A-Za-z_.\-]", "_", raw)[:40] or "app"
    if suffix != raw:
        suffix += "_" + hashlib.sha1(raw.encode("utf-8")).hexdigest()[:8]
    return f"Local\\{APP_NAME}_{h}_{suffix}"


class SingleInstance:
    """同一個資料夾＋同一個名稱（例如環境 'sim'／'prod'）只允許一個程式。

        inst = SingleInstance("prod", data)     # data 可省略（省略＝不分資料夾）
        if not inst.acquire(): 顯示「已經有一個在跑」並結束

    物件要一直留著（程式結束時 Windows 會自動釋放）；故意不寫 __del__，以免被回收就提早釋放。"""

    def __init__(self, name: str, data: str | os.PathLike | None = None) -> None:
        self.name = str(name)
        self.mutex_name = _mutex_name(self.name, data)
        self._handle: int | None = None
        self._fh: Any = None

    @property
    def held(self) -> bool:
        return self._handle is not None or self._fh is not None

    def acquire(self) -> bool:
        """拿到 → True；已經有別的程式（或同程式另一個物件）拿著 → False。"""
        if self.held:
            return True
        if os.name != "nt":
            return self._acquire_posix()
        try:
            k32 = ctypes.WinDLL("kernel32", use_last_error=True)
            k32.CreateMutexW.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_wchar_p]
            k32.CreateMutexW.restype = ctypes.c_void_p
            k32.CloseHandle.argtypes = [ctypes.c_void_p]
            k32.CloseHandle.restype = ctypes.c_int
            h = k32.CreateMutexW(None, False, self.mutex_name)
            err = ctypes.get_last_error()
            if not h:
                if err != _ERROR_ACCESS_DENIED:
                    _log.log(f"無法建立單一實例鎖（Windows 錯誤 {err}）", "error")
                return False
            if err == _ERROR_ALREADY_EXISTS:
                k32.CloseHandle(h)
                return False
            self._handle = h
            return True
        except Exception as e:  # noqa: BLE001
            _log.log(f"無法建立單一實例鎖：{e}", "error")
            return False

    def release(self) -> None:
        if self._handle is not None:
            try:
                k32 = ctypes.WinDLL("kernel32", use_last_error=True)
                k32.CloseHandle.argtypes = [ctypes.c_void_p]
                k32.CloseHandle.restype = ctypes.c_int
                k32.CloseHandle(self._handle)
            except Exception:  # noqa: BLE001
                pass
            self._handle = None
        if self._fh is not None:
            try:
                self._fh.close()
            except Exception:  # noqa: BLE001
                pass
            self._fh = None

    def _acquire_posix(self) -> bool:      # 非 Windows（只為了能匯入、測試）：flock
        try:
            import fcntl  # type: ignore[import-not-found]
            path = Path(tempfile.gettempdir()) / (self.mutex_name.replace("\\", "_") + ".lock")
            fh = open(path, "a+")
            try:
                fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                fh.close()
                return False
            self._fh = fh
            return True
        except Exception:  # noqa: BLE001
            return False

    def __enter__(self) -> "SingleInstance":
        if not self.acquire():
            raise StoreError(f"已經有另一個{APP_ZH}在使用同一個資料夾與環境")
        return self

    def __exit__(self, *exc: Any) -> None:
        self.release()
