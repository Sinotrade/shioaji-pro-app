"""calendar_tw（照搬網頁版蛛網的 tests/test_calendar.py）：休市表解析／快取／種子／人工指定、交易日查詢、時段時間與代號。
測試不連網：_http_get_json 一律換成假的（預設丟例外並記錄呼叫）。"""
from __future__ import annotations

import datetime as dt
import json

import pytest

from glite import calendar_tw as ct
from glite import log
from glite.store import DEFAULT_CFG

D = dt.date

# 2026-10-02 證交所 rwd 端點實際回傳（27 列，含 3 列「開始交易日／最後交易日」）
RWD_2026 = {
    "stat": "ok", "date": "20260101", "title": "115 年市場開休市日期", "fields": ["日期", "名稱", "說明"],
    "queryYear": 2026, "total": 27,
    "data": [
        ["2026-01-01", "中華民國開國紀念日", "依規定放假1日。"],
        ["2026-01-02", "國曆新年開始交易日", "國曆新年開始交易。"],
        ["2026-02-11", "農曆春節前最後交易日", "農曆春節前最後交易。\r\n"],
        ["2026-02-12", "市場無交易，僅辦理結算交割作業", ""],
        ["2026-02-13", "市場無交易，僅辦理結算交割作業", ""],
        ["2026-02-15", "農曆除夕及春節", "依規定於2月15日至2月19日放假5日。"],
        ["2026-02-16", "農曆除夕及春節", "依規定於2月15日至2月19日放假5日。"],
        ["2026-02-17", "農曆除夕及春節", "依規定於2月15日至2月19日放假5日。\r\n\r\n\r\n"],
        ["2026-02-18", "農曆除夕及春節", "依規定於2月15日至2月19日放假5日。"],
        ["2026-02-19", "農曆除夕及春節", "依規定於2月15日至2月19日放假5日。"],
        ["2026-02-20", "農曆除夕及春節", "2月15日適逢星期日，於2月20日（星期五）補假。"],
        ["2026-02-23", "農曆春節後開始交易日", "農曆春節後開始交易。"],
        ["2026-02-27", "和平紀念日", "和平紀念日為2月28日適逢星期六，於2月27日（星期五）補假。"],
        ["2026-02-28", "和平紀念日", "依規定放假1日。"],
        ["2026-04-03", "兒童節及民族掃墓節", "兒童節為4月4日適逢星期六，於4月3日（星期五）補假。"],
        ["2026-04-04", "兒童節及民族掃墓節", "依規定放假1日。"],
        ["2026-04-05", "兒童節及民族掃墓節", "依規定放假1日。"],
        ["2026-04-06", "兒童節及民族掃墓節", "民族掃墓節為4月5日適逢星期日，於4月6日（星期一）補假。"],
        ["2026-05-01", "勞動節", "依規定放假1日。"],
        ["2026-06-19", "端午節", "依規定放假1日。"],
        ["2026-09-25", "中秋節", "依規定放假1日。"],
        ["2026-09-28", "孔子誕辰紀念日/ 教師節", "依規定放假1日。"],
        ["2026-10-09", "國慶日", "國慶日為10月10日適逢星期六，於10月9日（星期五）補假。"],
        ["2026-10-10", "國慶日", "依規定放假1日。"],
        ["2026-10-25", "臺灣光復暨金門古寧頭大捷紀念日", "依規定放假1日。"],
        ["2026-10-26", "臺灣光復暨金門古寧頭大捷紀念日", "於10月26日（星期一）補假。"],
        ["2026-12-25", "行憲紀念日", "依規定放假1日。"],
    ],
}

# openapi 端點：民國日期、說明欄用 <br>
OPENAPI_2026 = [
    {"Name": "中華民國開國紀念日", "Date": "1150101", "Weekday": "四", "Description": "依規定放假1日。"},
    {"Name": "國曆新年開始交易日", "Date": "1150102", "Weekday": "五", "Description": "國曆新年開始交易。"},
    {"Name": "農曆春節前最後交易日", "Date": "1150211", "Weekday": "三", "Description": "農曆春節前最後交易。<br>"},
    {"Name": "市場無交易，僅辦理結算交割作業", "Date": "1150212", "Weekday": "四", "Description": ""},
    {"Name": "農曆除夕及春節", "Date": "1150216", "Weekday": "一", "Description": "放假。<br><br><br>"},
    {"Name": "勞動節", "Date": "1150501", "Weekday": "五", "Description": "依規定放假1日。"},
    {"Name": "國慶日", "Date": "1151009", "Weekday": "五", "Description": "補假。"},
    {"Name": "行憲紀念日", "Date": "1151225", "Weekday": "五", "Description": "依規定放假1日。"},
]

SEED_EXPECTED_CLOSED = ["2026-01-01", "2026-02-12", "2026-02-13", "2026-02-16", "2026-02-17", "2026-02-18",
                        "2026-02-19", "2026-02-20", "2026-02-27", "2026-04-03", "2026-04-06", "2026-05-01",
                        "2026-06-19", "2026-09-25", "2026-09-28", "2026-10-09", "2026-10-26", "2026-12-25"]


class FakeNet:
    """假的 _http_get_json：依網址回資料或丟例外，記錄每次呼叫。"""

    def __init__(self, responses: dict | None = None):
        self.responses = responses or {}
        self.calls: list[str] = []

    def __call__(self, url: str, timeout: float):
        self.calls.append(url)
        r = self.responses.get(url)
        if r is None or isinstance(r, Exception):
            raise r or OSError("測試不連網")
        return r


@pytest.fixture(autouse=True)
def net(monkeypatch):
    fake = FakeNet()
    monkeypatch.setattr(ct, "_http_get_json", fake)

    def no_urlopen(*a, **k):
        raise AssertionError("測試不能真的連網")
    monkeypatch.setattr(ct.urllib.request, "urlopen", no_urlopen)
    log.setup(None, echo=False)
    yield fake
    log.setup(None)
    log.clear_recent()


class Clock:
    def __init__(self, now: dt.datetime):
        self.now = now

    def __call__(self) -> dt.datetime:
        return self.now


# ── 種子與基本判斷 ────────────────────────────────────────────────────────

def test_seed_list_is_exactly_the_verified_2026_closures():
    assert sorted(ct.SEED_CLOSED[2026]) == SEED_EXPECTED_CLOSED
    assert all(D.fromisoformat(d).weekday() < 5 for d in SEED_EXPECTED_CLOSED)


def test_seed_2026_without_cache(tmp_path, net):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    for d in SEED_EXPECTED_CLOSED:
        assert cal.is_trading_day(D.fromisoformat(d)) is False, d
    assert cal.is_trading_day(D(2026, 10, 2)) is True          # 週五
    assert cal.is_trading_day(D(2026, 10, 5)) is True          # 週一
    assert cal.is_trading_day(D(2026, 10, 3)) is False         # 週六
    assert cal.is_trading_day(D(2026, 10, 4)) is False         # 週日
    assert cal.is_trading_day(D(2026, 1, 2)) is True           # 開始交易日是交易日
    assert cal.is_trading_day(D(2026, 2, 11)) is True          # 最後交易日是交易日
    assert cal.is_trading_day(D(2026, 2, 23)) is True
    assert cal.is_trading_day("2026-10-09") is False           # 也吃字串
    assert cal.is_trading_day(dt.datetime(2026, 10, 9, 9, 0)) is False
    assert cal.status()["years"][2026]["source"] == "seed"
    assert net.calls == []


def test_unknown_year_is_none_but_weekend_is_closed(tmp_path):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal.is_trading_day(D(2027, 1, 4)) is None           # 週一、沒有休市表 → 不知道
    assert cal.is_trading_day(D(2025, 6, 2)) is None
    assert cal.is_trading_day(D(2027, 1, 2)) is False          # 週六一定休市


def test_refresh_disabled_never_touches_network(tmp_path, net):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal.refresh() is False and cal.refresh(force=True) is False
    assert net.calls == []


# ── 連網更新（假網路） ────────────────────────────────────────────────────

def test_refresh_parses_rwd_and_writes_cache(tmp_path, net):
    payload = json.loads(json.dumps(RWD_2026))
    payload["data"].append(["2026-11-02", "測試用臨時休市", ""])     # 證明快取蓋過種子
    net.responses[ct.TWSE_RWD_URL] = payload
    cal = ct.TradingCalendar(tmp_path, fetch=True, clock=Clock(dt.datetime(2026, 10, 2, 8, 0)))
    assert cal.is_trading_day(D(2026, 11, 2)) is True
    assert cal.refresh() is True
    assert net.calls == [ct.TWSE_RWD_URL]
    cache = json.loads((tmp_path / "calendar" / "holidays_2026.json").read_text(encoding="utf-8"))
    assert cache["year"] == 2026 and cache["source"] == "證交所" and cache["fetched"].startswith("2026-10-02")
    closed = cache["closed"]
    assert len(closed) == 25                                    # 27 列 − 3 列交易日標記 ＋ 1 列測試
    for marker in ("2026-01-02", "2026-02-11", "2026-02-23"):
        assert marker not in closed
    assert closed["2026-02-12"] == "市場無交易，僅辦理結算交割作業"
    assert cal.is_trading_day(D(2026, 11, 2)) is False
    # 新的實例（不連網）直接讀快取
    cal2 = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal2.is_trading_day(D(2026, 11, 2)) is False
    assert cal2.is_trading_day(D(2026, 1, 2)) is True
    assert cal2.status()["years"][2026]["source"] == "證交所"


def test_refresh_falls_back_to_openapi_with_roc_dates(tmp_path, net):
    net.responses[ct.TWSE_RWD_URL] = OSError("連線逾時")
    net.responses[ct.TWSE_OPENAPI_URL] = OPENAPI_2026
    cal = ct.TradingCalendar(tmp_path, fetch=True)
    assert cal.refresh() is True
    assert net.calls == [ct.TWSE_RWD_URL, ct.TWSE_OPENAPI_URL]
    cache = json.loads((tmp_path / "calendar" / "holidays_2026.json").read_text(encoding="utf-8"))
    assert cache["source"] == "證交所開放資料"
    assert sorted(cache["closed"]) == ["2026-01-01", "2026-02-12", "2026-02-16", "2026-05-01", "2026-10-09",
                                       "2026-12-25"]
    assert cal.is_trading_day(D(2026, 1, 2)) is True and cal.is_trading_day(D(2026, 10, 9)) is False


def test_refresh_failure_keeps_seed_and_backs_off(tmp_path, net, monkeypatch):
    t = [1000.0]
    monkeypatch.setattr(ct.time, "monotonic", lambda: t[0])
    cal = ct.TradingCalendar(tmp_path, fetch=True)
    assert cal.refresh() is False
    assert net.calls == [ct.TWSE_RWD_URL, ct.TWSE_OPENAPI_URL]
    assert "證交所" in cal.last_error and "證交所開放資料" in cal.last_error
    assert cal.is_trading_day(D(2026, 10, 9)) is False          # 種子照用
    assert not (tmp_path / "calendar" / "holidays_2026.json").exists()
    assert cal.refresh() is False and len(net.calls) == 2      # 60 秒內不重試
    t[0] += 61
    assert cal.refresh() is False and len(net.calls) == 4
    assert cal.refresh(force=True) is False and len(net.calls) == 6


def test_refresh_rejects_incomplete_payloads(tmp_path, net):
    net.responses[ct.TWSE_RWD_URL] = {"stat": "ok", "queryYear": 2026, "data": [["2026-01-02", "國曆新年開始交易日", ""]]}
    net.responses[ct.TWSE_OPENAPI_URL] = []
    cal = ct.TradingCalendar(tmp_path, fetch=True)
    assert cal.refresh() is False
    assert "資料不完整" in cal.last_error
    assert not (tmp_path / "calendar" / "holidays_2026.json").exists()
    net.responses[ct.TWSE_RWD_URL] = {"stat": "很抱歉，沒有符合條件的資料!", "data": RWD_2026["data"]}
    assert cal.refresh(force=True) is False


def test_refresh_once_a_day_unless_forced(tmp_path, net):
    net.responses[ct.TWSE_RWD_URL] = RWD_2026
    clock = Clock(dt.datetime(2026, 10, 2, 8, 0))
    cal = ct.TradingCalendar(tmp_path, fetch=True, clock=clock)
    assert cal.refresh() is True and len(net.calls) == 1
    assert cal.refresh() is True and len(net.calls) == 1        # 今天成功過 → 不再連網
    assert cal.refresh(force=True) is True and len(net.calls) == 2
    clock.now = dt.datetime(2026, 10, 5, 8, 0)
    assert cal.refresh() is True and len(net.calls) == 3


def test_refresh_in_background(tmp_path, net):
    net.responses[ct.TWSE_RWD_URL] = RWD_2026
    cal = ct.TradingCalendar(tmp_path, fetch=True)
    th = cal.refresh_in_background()
    th.join(5)
    assert not th.is_alive() and net.calls == [ct.TWSE_RWD_URL]
    assert cal.status()["years"][2026]["source"] == "證交所"


def test_corrupt_or_tiny_cache_falls_back_to_seed(tmp_path):
    d = tmp_path / "calendar"
    d.mkdir()
    (d / "holidays_2026.json").write_bytes(b"{garbage")
    (d / "holidays_2027.json").write_text(json.dumps({"year": 2027, "closed": {"2027-01-01": "x"}}),
                                          encoding="utf-8")
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal.status()["years"][2026]["source"] == "seed"
    assert cal.is_trading_day(D(2026, 10, 9)) is False
    assert 2027 not in cal.known_years()                        # 只有一天的資料不採用
    assert cal.is_trading_day(D(2027, 1, 4)) is None


def test_old_cache_format_with_days_list_is_accepted(tmp_path):
    d = tmp_path / "calendar"
    d.mkdir()
    (d / "holidays_2027.json").write_text(json.dumps({"year": 2027, "days": ["2027-01-01", "2027-02-05",
                                                                              "2027-02-08", "2027-02-09"]}),
                                          encoding="utf-8")
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal.is_trading_day(D(2027, 1, 1)) is False
    assert cal.is_trading_day(D(2027, 1, 4)) is True


# ── 解析 ──────────────────────────────────────────────────────────────────

def test_parse_rwd_picks_query_year_and_uses_name_for_markers():
    payload = {"stat": "ok", "queryYear": 2026, "data": [
        ["2026-01-01", "元旦", ""],
        ["2026-05-01", "勞動節", "隔天開始交易。"],          # 說明提到「開始交易」但名稱是假日 → 仍是休市
        ["2026-06-19", "端午節", ""],
        ["2027-01-01", "明年元旦", ""],                      # 別年的零星日期不收
        ["2026-02-23", "農曆春節後開始交易日", ""],
        ["壞日期", "x", ""],
        "不是列",
    ]}
    year, closed = ct.parse_rwd(payload)
    assert year == 2026
    assert closed == {"2026-01-01": "元旦", "2026-05-01": "勞動節", "2026-06-19": "端午節"}
    assert ct.parse_rwd("not a dict") == (None, {})
    assert ct.parse_openapi({"not": "list"}) == (None, {})


@pytest.mark.parametrize("s,expect", [
    ("2026-01-01", D(2026, 1, 1)), ("20260101", D(2026, 1, 1)), ("1150101", D(2026, 1, 1)),
    ("115/01/01", D(2026, 1, 1)), ("115-1-1", D(2026, 1, 1)), (" 2026-10-09 ", D(2026, 10, 9)),
    ("abc", None), ("1151332", None), ("2026-02-30", None), ("", None),
])
def test_parse_day(s, expect):
    assert ct.parse_day(s) == expect


# ── 人工指定、前後交易日、名稱 ────────────────────────────────────────────

def test_overrides_persist_and_take_precedence(tmp_path):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    cal.set_override(D(2026, 10, 9), True)                      # 國慶補假 → 人工指定照常交易
    cal.set_override("2026-10-05", False)                       # 颱風停班 → 人工指定休市
    cal.set_override(dt.datetime(2027, 1, 4, 7, 0), True)       # 休市表還沒有的年份
    assert cal.is_trading_day(D(2026, 10, 9)) is True
    assert cal.is_trading_day(D(2026, 10, 5)) is False
    assert cal.is_trading_day(D(2027, 1, 4)) is True
    raw = json.loads((tmp_path / "calendar" / "overrides.json").read_text(encoding="utf-8"))
    assert raw == {"2026-10-05": False, "2026-10-09": True, "2027-01-04": True}
    cal2 = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal2.overrides() == raw
    assert cal2.is_trading_day(D(2026, 10, 9)) is True
    cal2.set_override(D(2026, 10, 9), None)                     # 取消指定
    assert cal2.is_trading_day(D(2026, 10, 9)) is False
    assert ct.TradingCalendar(tmp_path, fetch=False).is_trading_day(D(2026, 10, 9)) is False
    assert cal2.holiday_name(D(2026, 10, 5)) == "人工指定休市"


def test_weekend_cannot_be_overridden_to_trading(tmp_path):
    """預約單審查 2026-10-04：台股週末不交易（補班日也不交易）。人工指定不能把週六、週日變成交易日：
    set_override(週末, True) 拒絕（ValueError、不存檔）；舊版留在 overrides.json 的週末 True 也不算。指定休市、取消指定照舊。"""
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    with pytest.raises(ValueError, match="週末交易所不開盤，不能設成照常交易"):
        cal.set_override(D(2026, 10, 4), True)                      # 週日
    with pytest.raises(ValueError):
        cal.set_override("2026-10-10", True)                        # 週六
    assert cal.is_trading_day(D(2026, 10, 4)) is False and cal.overrides() == {}
    assert not (tmp_path / "calendar" / "overrides.json").exists()
    cal.set_override(D(2026, 10, 4), False)                         # 週末指定休市：沒意義但不算錯
    cal.set_override(D(2026, 10, 4), None)
    assert cal.overrides() == {}
    # 舊版程式存下來的週末 True：讀進來也不算交易日
    (tmp_path / "calendar").mkdir(exist_ok=True)
    (tmp_path / "calendar" / "overrides.json").write_text(json.dumps({"2026-10-04": True, "2026-10-09": True}),
                                                           encoding="utf-8")
    cal2 = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal2.is_trading_day(D(2026, 10, 4)) is False and cal2.holiday_name(D(2026, 10, 4)) == "週末"
    assert cal2.is_trading_day(D(2026, 10, 9)) is True              # 平日型休市的人工指定照舊有效
    assert cal2.next_trading_day(D(2026, 10, 2)) == D(2026, 10, 5)


def test_next_and_prev_trading_day(tmp_path):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert cal.next_trading_day(D(2026, 10, 8)) == D(2026, 10, 12)    # 跳過週五補假＋週末
    assert cal.next_trading_day(D(2026, 10, 2)) == D(2026, 10, 5)
    assert cal.next_trading_day(D(2026, 10, 23)) == D(2026, 10, 27)   # 跳過 10/26 補假
    assert cal.next_trading_day(D(2026, 12, 31)) is None              # 2027 年還不知道 → None
    assert cal.prev_trading_day(D(2026, 10, 12)) == D(2026, 10, 8)
    assert cal.prev_trading_day(D(2026, 2, 23)) == D(2026, 2, 11)     # 春節前最後交易日
    assert cal.prev_trading_day(D(2026, 1, 2)) is None                # 2025 年不知道


def test_holiday_name(tmp_path):
    cal = ct.TradingCalendar(tmp_path, fetch=False)
    assert "國慶" in cal.holiday_name(D(2026, 10, 9))
    assert cal.holiday_name(D(2026, 10, 3)) == "週末"
    assert cal.holiday_name(D(2026, 10, 5)) == ""
    assert cal.holiday_name(D(2027, 1, 4)) == ""


# ── 時段 ──────────────────────────────────────────────────────────────────

def test_session_windows_defaults():
    w = ct.session_windows(D(2026, 10, 2), DEFAULT_CFG["sessions"])
    t = dt.datetime
    assert w["stock"] == (t(2026, 10, 2, 8, 15), t(2026, 10, 2, 8, 30), t(2026, 10, 2, 13, 30))
    assert w["fut_day"] == (t(2026, 10, 2, 8, 20), t(2026, 10, 2, 8, 30), t(2026, 10, 2, 13, 45))
    assert w["fut_night"] == (t(2026, 10, 2, 14, 46), t(2026, 10, 2, 14, 50), t(2026, 10, 3, 5, 0))  # 週五夜盤到週六 05:00
    assert ct.session_windows(dt.datetime(2026, 10, 2, 23, 59), DEFAULT_CFG) == w   # 整份設定、datetime 也可以
    assert ct.session_windows("2026-10-02", {}) == w                                 # 缺的用預設


def test_session_windows_custom_night_end_same_day_or_next_day():
    cfg = {"fut_night": {"prep": "14:50", "start": "15:00", "end": "23:00"}}
    w = ct.session_windows(D(2026, 10, 5), cfg)["fut_night"]
    assert w == (dt.datetime(2026, 10, 5, 14, 50), dt.datetime(2026, 10, 5, 15, 0), dt.datetime(2026, 10, 5, 23, 0))
    cfg["fut_night"]["end"] = "00:30"
    assert ct.session_windows(D(2026, 10, 5), cfg)["fut_night"][2] == dt.datetime(2026, 10, 6, 0, 30)
    cfg = {"stock": {"prep": "8:00", "start": "9:05", "end": "12:00"}}
    assert ct.session_windows(D(2026, 10, 5), cfg)["stock"] == (
        dt.datetime(2026, 10, 5, 8, 0), dt.datetime(2026, 10, 5, 9, 5), dt.datetime(2026, 10, 5, 12, 0))


def test_session_windows_prep_after_start_is_clamped():
    w = ct.session_windows(D(2026, 10, 5), {"stock": {"prep": "08:40", "start": "08:30", "end": "13:30"}})
    assert w["stock"][0] == w["stock"][1] == dt.datetime(2026, 10, 5, 8, 30)


def test_session_windows_bad_time_raises():
    with pytest.raises(ValueError, match="股票"):
        ct.session_windows(D(2026, 10, 5), {"stock": {"start": "8點半"}})


def test_session_id_and_parse():
    assert ct.session_id(D(2026, 10, 2), "stock") == "2026-10-02_S"
    assert ct.session_id(D(2026, 10, 2), "fut_day") == "2026-10-02_FD"
    assert ct.session_id(dt.datetime(2026, 10, 2, 15, 0), "fut_night") == "2026-10-02_FN"
    assert ct.session_id("2026-10-02", "fut_night") == "2026-10-02_FN"
    with pytest.raises(ValueError):
        ct.session_id(D(2026, 10, 2), "night")
    assert ct.parse_session_id("2026-10-02_FN") == (D(2026, 10, 2), "fut_night")
    assert ct.parse_session_id("2026-10-02_S") == (D(2026, 10, 2), "stock")
    assert ct.parse_session_id("2026-13-02_S") is None
    assert ct.parse_session_id("x") is None


def test_session_phase():
    w = ct.session_windows(D(2026, 10, 2), DEFAULT_CFG)["stock"]
    t = dt.datetime
    assert ct.session_phase(t(2026, 10, 2, 8, 0), w) == "waiting"
    assert ct.session_phase(t(2026, 10, 2, 8, 15), w) == "prep"
    assert ct.session_phase(t(2026, 10, 2, 8, 30), w) == "active"
    assert ct.session_phase(t(2026, 10, 2, 13, 29, 59), w) == "active"
    assert ct.session_phase(t(2026, 10, 2, 13, 30), w) == "ended"


def test_night_start_day():
    cfg = DEFAULT_CFG["sessions"]
    t = dt.datetime
    assert ct.night_start_day(t(2026, 10, 3, 2, 0), cfg) == D(2026, 10, 2)     # 凌晨：昨晚的夜盤
    assert ct.night_start_day(t(2026, 10, 3, 4, 59, 59), cfg) == D(2026, 10, 2)
    assert ct.night_start_day(t(2026, 10, 3, 5, 0), cfg) == D(2026, 10, 3)
    assert ct.night_start_day(t(2026, 10, 2, 10, 0), cfg) == D(2026, 10, 2)    # 白天：今晚的夜盤
    assert ct.night_start_day(t(2026, 10, 2, 16, 0), cfg) == D(2026, 10, 2)
