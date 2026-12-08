"""商品選單（catalog.py）：只收台指大小微、電子金融與小型、其他國內指數、個股期、小型個股期、國內 ETF 期；
排除週契約、調整型契約、海外指數、匯率、黃金、原油；排序、白話標籤、月份、搜尋。"""
import datetime as dt
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from glite import catalog  # noqa: E402

SEED = Path(__file__).resolve().parents[1] / "glite" / "catalog_seed.json"
TODAY = dt.date(2026, 12, 2)


def months(root, *ms):
    letters = "ABCDEFGHIJKL"
    out = []
    for m, ltd in ms:
        out.append({"code": f"{root}{letters[int(m[4:]) - 1]}{m[3]}", "month": m, "ltd": ltd})
    return out


IDX = [("202612", "2026-12-16"), ("202701", "2027-01-20"), ("202702", "2027-02-17"), ("202703", "2027-03-17")]


def frow(root, name, uk, under="", mult=1, ms=None):
    return {"root": root, "name": name, "uk": uk, "under": under, "under_name": "", "mult": mult, "tick": None,
            "months": ms if ms is not None else months(root, *IDX)}


ROWS = [
    frow("CDF", "台積電期貨", "S", "2330", 2000), frow("QFF", "小型台積電期貨", "S", "2330", 100),
    frow("MX1", "小型臺指期貨 202612 W1", "I", "IX0001", 50), frow("TMF", "微型臺指期貨", "I", "IX0001", 10),
    frow("DC1", "彰銀期貨", "S", "2801", 2050), frow("DCF", "彰銀期貨", "S", "2801", 2000),
    frow("SPF", "美國標普500期貨", "I", "", 200), frow("F1F", "英國富時100期貨", "I", "", 50),
    frow("RHF", "美元兌人民幣期貨", "E", "", 10), frow("GDF", "黃金期貨", "C", "", 1), frow("BRF", "布蘭特原油期貨", "C"),
    frow("TXF", "臺股期貨", "I", "IX0001", 200), frow("ZFF", "小型金融期貨", "I", "IX0039", 250),
    frow("EXF", "電子期貨", "I", "IX0027", 4000), frow("XIF", "非金電期貨", "I", "IX0009", 100),
    frow("ZZF", "不認得的指數期貨", "I", "", 10), frow("NYF", "元大台灣50ETF期貨", "S", "0050", 10000),
    frow("SRF", "小型元大台灣50ETF期貨", "S", "0050", 1000), frow("MXF", "小型臺指期貨", "I", "IX0001", 50),
    frow("FXF", "金融期貨", "I", "IX0039", 1000), frow("ZEF", "小型電子期貨", "I", "IX0027", 500),
    frow("GTF", "櫃買期貨", "I", "IX0043", 4000), frow("XXF", "沒有月份期貨", "S", "1234", 2000, ms=[]),
]


def test_choices_filter_and_order():
    ch = catalog.futures_choices(ROWS, today=TODAY)
    assert [c["root"] for c in ch] == ["TXF", "MXF", "TMF", "EXF", "FXF", "ZEF", "ZFF", "GTF", "XIF",
                                       "CDF", "QFF", "DCF", "NYF", "SRF"]
    by = {c["root"]: c for c in ch}
    assert by["TMF"]["label"] == "微台（TMF）" and by["TMF"]["group"] == "index_main"
    assert by["CDF"]["short"] == "台積電期" and by["QFF"]["group"] == "stock_small"
    assert by["NYF"]["group"] == "etf" and by["XIF"]["group"] == "index_other"
    assert by["TXF"]["has_night"] and by["CDF"]["has_night"] and not by["DCF"]["has_night"]
    assert by["TMF"]["months"][0] == {"code": "TMFL6", "month": "202612", "last_trading_date": "2026-12-16",
                                      "label": "微台 12月"}


def test_choices_drop_expired_months():
    ch = catalog.futures_choices(ROWS, today=dt.date(2026, 12, 17))
    tmf = next(c for c in ch if c["root"] == "TMF")
    assert tmf["months"][0]["code"] == "TMFA7" and tmf["months"][0]["label"] == "微台 2027年1月"


def test_choices_from_contract_rows():
    contracts = [{"code": "TMFR1", "root": "TMF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
                 {"code": "TMFL6", "root": "TMF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
                 {"code": "TMFA7", "delivery_month": "202701", "last_trading_date": "2027-01-20"},
                 {"code": "MX1L6", "root": "MX1", "delivery_month": "202612", "last_trading_date": "2026-12-02"}]
    ch = catalog.futures_choices([frow("TMF", "微型臺指期貨", "I", "IX0001", 10), frow("MX1", "週", "I", "IX0001")],
                                 contracts, today=TODAY)
    assert [c["root"] for c in ch] == ["TMF"]
    assert [m["code"] for m in ch[0]["months"]] == ["TMFL6", "TMFA7"]


def test_months_for_labels():
    tmf = next(c for c in catalog.futures_choices(ROWS, today=TODAY) if c["root"] == "TMF")
    ms = catalog.months_for(tmf, today=TODAY)
    assert ms[0] == {"code": "TMFR1", "month": "R1", "actual": "TMFL6", "label": "微台 12月（近月）",
                     "last_trading_date": "2026-12-16"}
    assert ms[1]["month"] == "R2" and ms[1]["label"] == "微台 2027年1月（次月）" and ms[1]["actual"] == "TMFA7"
    assert [m["month"] for m in ms[2:]] == ["202612", "202701", "202702", "202703"]


def test_classify_variants():
    assert catalog.classify({"root": "NYF", "uk": "E", "under": "0050", "name": "元大台灣50ETF期貨"}) == "etf"
    assert catalog.classify({"root": "XEF", "uk": "E", "name": "歐元兌美元期貨"}) is None
    assert catalog.classify({"root": "ABC", "uk": "X"}) is None
    assert catalog.classify({"root": "TXF", "uk": ""}) == "index_main"
    assert catalog.classify({"root": "PV1", "uk": "S", "under": "6669"}) is None
    assert catalog.is_weekly_or_adjusted("MX2") and catalog.is_weekly_or_adjusted("DC1C7")
    assert not catalog.is_weekly_or_adjusted("E4F") and not catalog.is_weekly_or_adjusted("G2F")


def test_real_seed_rules():
    seed = json.loads(SEED.read_text(encoding="utf-8"))
    ch = catalog.futures_choices(seed)
    roots = [c["root"] for c in ch]
    assert roots[:7] == ["TXF", "MXF", "TMF", "EXF", "FXF", "ZEF", "ZFF"]
    assert not [r for r in roots if r[2].isdigit()]                         # 週契約、調整型契約
    for bad in ("SPF", "UDF", "UNF", "SXF", "F1F", "TJF", "RHF", "RTF", "XJF", "XEF", "XAF", "XBF", "GDF", "TGF",
                "BRF"):
        assert bad not in roots
    for good in ("GTF", "XIF", "E4F", "G2F", "M1F", "CDF", "QFF", "NYF", "SRF", "OLF"):
        assert good in roots
    assert len(roots) == len(set(roots))


def test_search_stocks():
    stocks = [{"code": "2330", "name": "台積電", "ex": "TSE"}, {"code": "2303", "name": "聯電", "ex": "TSE"},
              {"code": "23300", "name": "測試", "ex": "OTC"}, {"code": "6770", "name": "力積電", "ex": "TSE"},
              {"code": "3711", "name": "日月光投控", "ex": "TSE"}]
    res = catalog.search_stocks({"stocks": stocks}, "2330")
    assert [r["code"] for r in res] == ["2330", "23300"] and res[0]["label"] == "2330 台積電"
    assert [r["code"] for r in catalog.search_stocks(stocks, "23")] == ["2303", "2330", "23300"]
    assert [r["code"] for r in catalog.search_stocks(stocks, "積電")] == ["2330", "6770"]
    assert catalog.search_stocks(stocks, "  ") == []
    assert len(catalog.search_stocks(stocks * 20, "2", limit=30)) == 30


def test_search_futures():
    ch = catalog.futures_choices(ROWS, today=TODAY)
    assert catalog.search_futures(ch, "tx")[0]["code"] == "TXF"
    assert [r["code"] for r in catalog.search_futures(ch, "2330")] == ["CDF", "QFF"]
    r = catalog.search_futures(ch, "微台")
    assert r[0] == {"code": "TMF", "name": "微台", "kind": "future", "root": "TMF", "label": "微台（TMF）"}


def test_short_name_and_month_label():
    assert catalog.short_name("TXF", "臺股期貨") == "大台"
    assert catalog.short_name("GTF", "櫃買期貨") == "櫃買期"
    assert catalog.month_label("202612") == "12月"
    assert catalog.month_label("202703", TODAY) == "2027年3月"
    assert catalog.has_night("TMF") and not catalog.has_night("ZEF")
