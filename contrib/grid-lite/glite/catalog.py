"""商品選單（DESIGN §13 的 search、months）：股票搜尋、可用的期貨商品與月份。純函式，不碰網路、檔案、券商。

輸入格式（跟 catalog_seed.json、broker_http.catalog() 一樣）：
- 股票列 {code, name, ex, cat}；期貨列 {root, name, uk, under, under_name, mult, tick, months: [{code, month, ltd}]}。
  uk 是伺服器的原值：I 指數、S 個股（ETF 期也是 S）、E 外匯、C 商品；也認得 X（外匯）。
- 合約列（可省略）{code, root?, month 或 delivery_month, ltd 或 last_trading_date}：有給就用它的月份，不用期貨列的 months。

API 一覽：
- futures_choices(roots, contracts=None, *, today=None) -> list[dict]：可以選的期貨商品，只收台指大／小／微、
  電子、金融與小型、其他國內指數期、個股期、小型個股期、國內 ETF 期；排除週契約、調整型契約（商品根第三碼是數字）、
  海外指數、匯率、黃金、原油。每項 {root, name, short, label, group, group_label, has_night, under, mult,
  months: [{code, month, label, last_trading_date}]}，依 群組→（指數：固定順序｜個股、ETF：標的代號）排好。
- months_for(choice, *, today=None) -> list[dict]：months 方法的回傳：近月（R1）、次月（R2）、再列各月份，
  label 例「微台 12月（近月）」。
- search_stocks(seed, q, limit=30) -> list[dict]：股票搜尋（代號開頭或名稱含字），[{code, name, kind, label, ex}]。
- search_futures(choices, q, limit=30) -> list[dict]：期貨搜尋（商品根、名稱、標的代號），[{code, name, kind, root, label}]。
- classify(row) -> str|None：期貨列屬於哪一群（None＝不收）。
- short_name(root, name="") -> str：白話簡稱（TMF→微台、CDF「台積電期貨」→台積電期）。
- month_label(yyyymm, today=None) -> str：「12月」，跟 today 不同年寫「2027年3月」。
- is_weekly_or_adjusted(root_or_code) -> bool：商品根第三碼是數字（MX1 週契約、DC1 調整型契約）。
- has_night(root) -> bool：同 sessions.has_night。
"""
from __future__ import annotations

import datetime as dt
import re
from typing import Any, Iterable

from . import sessions

SHORT_NAMES = {"TXF": "大台", "MXF": "小台", "TMF": "微台", "EXF": "電子期", "FXF": "金融期",
               "ZEF": "小型電子期", "ZFF": "小型金融期"}
INDEX_MAIN = ("TXF", "MXF", "TMF")
INDEX_SECTOR = ("EXF", "FXF", "ZEF", "ZFF")
OVERSEAS_INDEX = frozenset({"UDF", "SPF", "UNF", "SXF", "F1F", "TJF"})
FX_ROOTS = frozenset({"RHF", "RTF", "XJF", "XEF", "XAF", "XBF"})
COMMODITY_ROOTS = frozenset({"GDF", "TGF", "BRF"})
# 國內指數期（標的代號空白時用這張表認；不在表上又沒有標的代號的指數期一律不收）
DOMESTIC_INDEX = frozenset({"TXF", "MXF", "TMF", "EXF", "FXF", "ZEF", "ZFF", "GTF", "XIF", "SOF", "M1F", "BTF",
                            "SHF", "E4F", "G2F"})

G_INDEX_MAIN = "index_main"
G_INDEX_SECTOR = "index_sector"
G_INDEX_OTHER = "index_other"
G_STOCK = "stock"
G_STOCK_SMALL = "stock_small"
G_ETF = "etf"
GROUP_LABEL = {G_INDEX_MAIN: "台指", G_INDEX_SECTOR: "電子、金融", G_INDEX_OTHER: "其他指數",
               G_STOCK: "個股期", G_STOCK_SMALL: "小型個股期", G_ETF: "ETF 期"}
_GROUP_ORDER = {G_INDEX_MAIN: 0, G_INDEX_SECTOR: 1, G_INDEX_OTHER: 2, G_STOCK: 3, G_STOCK_SMALL: 3, G_ETF: 4}
_ALIAS_RE = re.compile(r"^[A-Z0-9]{3}R[12]$")      # TXFR1／TXFR2 連續代號
SEARCH_LIMIT = 30


def has_night(root: Any) -> bool:
    return sessions.has_night(root)


def _g(o: Any, *names: str, default: Any = None) -> Any:
    """dict 或物件都能讀；多個名字取第一個有值的。"""
    for n in names:
        v = o.get(n) if isinstance(o, dict) else getattr(o, n, None)
        if v is not None and v != "":
            return v
    return default


def is_weekly_or_adjusted(root_or_code: Any) -> bool:
    """週契約（MX1、MX2…）與調整型契約（DC1、PV1…）：商品根第三碼是數字。"""
    r = str(root_or_code or "").strip().upper()
    return len(r) >= 3 and r[2].isdigit()


def _date(v: Any) -> dt.date | None:
    if v is None or v == "":
        return None
    if isinstance(v, dt.datetime):
        return v.date()
    if isinstance(v, dt.date):
        return v
    s = str(v).strip().replace("/", "-")
    try:
        return dt.date.fromisoformat(s[:10])
    except ValueError:
        return None


def classify(row: Any) -> str | None:
    """期貨列 → 群組；不收的回 None（週契約、調整型契約、海外指數、匯率、黃金、原油、認不得的）。"""
    root = str(_g(row, "root", default="") or "").strip().upper()
    if not root or len(root) != 3 or is_weekly_or_adjusted(root):
        return None
    if root in FX_ROOTS or root in COMMODITY_ROOTS or root in OVERSEAS_INDEX:
        return None
    uk = str(_g(row, "uk", "underlying_kind", default="") or "").strip().upper()
    under = str(_g(row, "under", "underlying_code", default="") or "").strip()
    name = str(_g(row, "name", default="") or "")
    if uk in ("X", "C"):
        return None
    if uk == "I" or root in DOMESTIC_INDEX:
        if root in INDEX_MAIN:
            return G_INDEX_MAIN
        if root in INDEX_SECTOR:
            return G_INDEX_SECTOR
        if root in DOMESTIC_INDEX or under:
            return G_INDEX_OTHER
        return None                         # 沒有標的代號又不在表上：當成海外指數，不收
    etf = under.startswith("00") or "ETF" in name.upper()
    if uk == "E" and not etf:
        return None                         # 伺服器原值 E＝外匯
    if uk in ("S", "E", ""):
        if not under and not name:
            return None
        small = name.startswith("小型")
        if etf:
            return G_ETF
        if uk == "" and not under:
            return None                     # 看不出是什麼商品：不收
        return G_STOCK_SMALL if small else G_STOCK
    return None


def short_name(root: Any, name: Any = "") -> str:
    """白話簡稱：台指三兄弟、電子金融用固定名稱；其他「XX期貨」→「XX期」。"""
    r = str(root or "").strip().upper()
    if r in SHORT_NAMES:
        return SHORT_NAMES[r]
    n = str(name or "").strip()
    if n.endswith("期貨"):
        return n[:-2] + "期"
    return n or r


def month_label(yyyymm: Any, today: dt.date | None = None) -> str:
    """'202612' → '12月'；跟 today 不同年 → '2027年3月'（沒給 today 就只寫月份）。認不得原樣回。"""
    s = str(yyyymm or "").strip()
    if not re.fullmatch(r"\d{6}", s):
        return s
    y, m = int(s[:4]), int(s[4:])
    if today is not None and y != today.year:
        return f"{y}年{m}月"
    return f"{m}月"


def _month_rows(items: Iterable[Any], today: dt.date | None) -> list[dict]:
    """月份清單正規化：去掉連續代號、不是 6 碼月份的（週契約 202610W1）、週／調整型的代號、已經過了最後交易日的。"""
    out: dict[str, dict] = {}
    for it in items or []:
        code = str(_g(it, "code", default="") or "").strip().upper()
        month = str(_g(it, "month", "delivery_month", default="") or "").strip()
        if not code or _ALIAS_RE.fullmatch(code) or is_weekly_or_adjusted(code):
            continue
        if not re.fullmatch(r"\d{6}", month):
            continue
        ltd = _date(_g(it, "ltd", "last_trading_date", "delivery_date"))
        if today is not None and ltd is not None and ltd < today:
            continue
        if code not in out:
            out[code] = {"code": code, "month": month, "last_trading_date": ltd.isoformat() if ltd else ""}
    rows = list(out.values())
    rows.sort(key=lambda m: (m["month"], m["last_trading_date"] or "9999", m["code"]))
    return rows


def futures_choices(roots: Any, contracts: Iterable[Any] | None = None, *,
                    today: dt.date | None = None) -> list[dict]:
    """可以選的期貨商品（見模組說明）。roots 可以是期貨列的 list，或整份商品表 dict（取 'futures'）。
    contracts 有給：月份用合約列（依 root 或代號前三碼分組）；沒給：用期貨列自己的 months。沒有月份的商品不列。"""
    if isinstance(roots, dict):
        roots = roots.get("futures") or []
    by_root: dict[str, list[Any]] | None = None
    if contracts is not None:
        by_root = {}
        for c in contracts:
            code = str(_g(c, "code", default="") or "").strip().upper()
            r = str(_g(c, "root", default="") or "").strip().upper() or code[:3]
            if r:
                by_root.setdefault(r, []).append(c)
    out: list[dict] = []
    seen: set[str] = set()
    for row in roots or []:
        group = classify(row)
        if group is None:
            continue
        root = str(_g(row, "root", default="")).strip().upper()
        if root in seen:
            continue
        months_src = by_root.get(root, []) if by_root is not None else (_g(row, "months", default=[]) or [])
        months = _month_rows(months_src, today)
        if not months:
            continue
        seen.add(root)
        name = str(_g(row, "name", default="") or "")
        short = short_name(root, name)
        for m in months:
            m["label"] = f"{short} {month_label(m['month'], today)}"
        out.append({"root": root, "name": name, "short": short, "label": f"{short}（{root}）",
                    "group": group, "group_label": GROUP_LABEL[group], "has_night": has_night(root),
                    "under": str(_g(row, "under", "underlying_code", default="") or ""),
                    "mult": _g(row, "mult", "multiplier"), "months": months})

    def sort_key(c: dict) -> tuple:
        g = c["group"]
        if g == G_INDEX_MAIN:
            sub: tuple = (INDEX_MAIN.index(c["root"]),)
        elif g == G_INDEX_SECTOR:
            sub = (INDEX_SECTOR.index(c["root"]),)
        elif g == G_INDEX_OTHER:
            sub = (c["root"],)
        else:
            sub = (c["under"] or "~", 1 if c["name"].startswith("小型") else 0, c["root"])
        return (_GROUP_ORDER[g],) + sub

    out.sort(key=sort_key)
    return out


def months_for(choice: dict, *, today: dt.date | None = None) -> list[dict]:
    """months 方法的回傳：[{code, month, label, last_trading_date}]。
    先列近月（month='R1'，code＝商品根+R1，另附 actual＝實際代號）、次月（R2），再列各月份（month＝YYYYMM）。"""
    root = str(choice.get("root") or "").upper()
    short = choice.get("short") or short_name(root, choice.get("name", ""))
    months = _month_rows(choice.get("months") or [], today)
    out: list[dict] = []
    for alias, word, idx in (("R1", "近月", 0), ("R2", "次月", 1)):
        if len(months) > idx:
            m = months[idx]
            out.append({"code": f"{root}{alias}", "month": alias, "actual": m["code"],
                        "label": f"{short} {month_label(m['month'], today)}（{word}）",
                        "last_trading_date": m["last_trading_date"]})
    for m in months:
        out.append({"code": m["code"], "month": m["month"], "actual": m["code"],
                    "label": f"{short} {month_label(m['month'], today)}",
                    "last_trading_date": m["last_trading_date"]})
    return out


def search_stocks(seed: Any, q: Any, limit: int = SEARCH_LIMIT) -> list[dict]:
    """股票搜尋：seed＝整份商品表或股票列 list。排序：代號完全相同 → 代號開頭 → 名稱開頭 → 名稱含字（同一級照代號）。"""
    rows = seed.get("stocks") if isinstance(seed, dict) else seed
    text = str(q or "").strip()
    if not text or not rows:
        return []
    up = text.upper()
    hits: list[tuple[int, str, dict]] = []
    for s in rows:
        code = str(_g(s, "code", default="") or "").strip()
        name = str(_g(s, "name", default="") or "").strip()
        if not code:
            continue
        cu = code.upper()
        if cu == up:
            lvl = 0
        elif cu.startswith(up):
            lvl = 1
        elif name.startswith(text):
            lvl = 2
        elif text in name:
            lvl = 3
        else:
            continue
        hits.append((lvl, code, {"code": code, "name": name, "kind": "stock",
                                 "label": f"{code} {name}".strip(), "ex": str(_g(s, "ex", default="") or "")}))
    hits.sort(key=lambda h: (h[0], h[1]))
    return [h[2] for h in hits[:max(0, int(limit))]]


def search_futures(choices: Iterable[dict], q: Any, limit: int = SEARCH_LIMIT) -> list[dict]:
    """期貨搜尋（futures_choices 的結果）：商品根開頭、簡稱或名稱含字、標的代號開頭（打 2330 找得到台積電期）。"""
    text = str(q or "").strip()
    if not text:
        return []
    up = text.upper()
    hits: list[tuple[int, int, dict]] = []
    for i, c in enumerate(choices or []):
        root = c.get("root", "")
        if root == up:
            lvl = 0
        elif root.startswith(up):
            lvl = 1
        elif (c.get("under") or "").upper().startswith(up):
            lvl = 2
        elif text in (c.get("short") or "") or text in (c.get("name") or ""):
            lvl = 3
        else:
            continue
        hits.append((lvl, i, {"code": root, "name": c.get("short") or root, "kind": "future", "root": root,
                              "label": c.get("label") or root}))
    hits.sort(key=lambda h: (h[0], h[1]))
    return [h[2] for h in hits[:max(0, int(limit))]]
