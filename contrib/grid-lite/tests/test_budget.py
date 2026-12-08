"""帳務查詢計數（glite/budget.py）：本模組的次數存檔、台北日期換日、上限（本模組 300、整台 2000）、手動照查照記、
整台讀不到、畫面文字、執行緒安全。"""
from __future__ import annotations

import datetime as dt
import json
import threading

import pytest

from glite import budget as bmod
from glite.budget import ACCT_CAP_DEFAULT, ACCT_DAILY_LIMIT, ACCT_TOTAL_STOP_DEFAULT, Budget


class Clock:
    def __init__(self, t: dt.datetime) -> None:
        self.t = t

    def __call__(self) -> dt.datetime:
        return self.t


@pytest.fixture()
def clock():
    return Clock(dt.datetime(2026, 12, 2, 9, 0, 0))


def test_defaults_and_counting(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    assert (ACCT_CAP_DEFAULT, ACCT_TOTAL_STOP_DEFAULT, ACCT_DAILY_LIMIT) == (300, 2000, 3000)
    assert b.mine_today() == 0 and b.allow_auto() == (True, "")
    b.count("/api/v1/portfolio/position_unit")
    b.count("/api/v1/order/trades", manual=True)
    b.count("/api/v1/portfolio/position_unit?x=1")
    snap = b.snapshot()
    assert (snap["mine"], snap["manual"], snap["mine_cap"], snap["total"], snap["total_stop"], snap["auto_off"]) == \
        (3, 1, 300, None, 2000, False)
    raw = json.loads((tmp_path / "budget.json").read_text(encoding="utf-8"))
    assert raw["date"] == "2026-12-02" and raw["mine"] == 3 and raw["manual"] == 1
    assert raw["by_path"] == {"/api/v1/portfolio/position_unit": 2, "/api/v1/order/trades": 1}


def test_count_survives_a_restart_on_the_same_day_and_resets_the_next_day(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    for _ in range(5):
        b.count("/api/v1/portfolio/margin")
    b.set_total(1234, partial=True)
    b2 = Budget(tmp_path, clock=clock)                       # 主機重開：同一天接著算
    assert b2.mine_today() == 5 and b2.total_today() == (1234, True)
    clock.t = dt.datetime(2026, 12, 3, 0, 0, 1)              # 台北 00:00 換日
    assert b2.mine_today() == 0 and b2.total_today() == (None, False)
    b3 = Budget(tmp_path, clock=clock)
    assert b3.mine_today() == 0
    assert json.loads((tmp_path / "budget.json").read_text(encoding="utf-8"))["date"] == "2026-12-03"


def test_yesterdays_file_is_not_used(tmp_path, clock):
    (tmp_path / "budget.json").write_text(json.dumps({"date": "2026-12-01", "mine": 299, "total": 2500}),
                                          encoding="utf-8")
    b = Budget(tmp_path, clock=clock)
    assert b.mine_today() == 0 and b.total_today() == (None, False) and b.allow_auto()[0]


def test_bad_file_starts_from_zero(tmp_path, clock):
    (tmp_path / "budget.json").write_text("{壞掉", encoding="utf-8")
    b = Budget(tmp_path, clock=clock)
    assert b.mine_today() == 0
    (tmp_path / "budget.json").write_text(json.dumps({"date": "2026-12-02", "mine": "很多", "manual": -1,
                                                      "by_path": [], "total": True}), encoding="utf-8")
    b = Budget(tmp_path, clock=clock)
    assert b.mine_today() == 0 and b.total_today() == (None, False)


def test_mine_cap_stops_automatic_queries(tmp_path, clock):
    b = Budget(tmp_path, settings={"acct_cap": 3}, clock=clock)
    for _ in range(3):
        assert b.allow_auto()[0]
        b.count("/api/v1/portfolio/position_unit")
    ok, why = b.allow_auto()
    assert not ok and "本模組的帳務查詢已經 3 次" in why and "一天最多 3 次" in why and "手動按的照查" in why
    b.count("/api/v1/portfolio/position_unit", manual=True)  # 手動的照記
    assert b.mine_today() == 4 and b.snapshot()["auto_off"] is True
    assert b.text().endswith("（自動查詢已停）")


def test_whole_machine_stop_and_our_own_calls_are_added_between_readings(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    b.set_total(1998)
    b.count("/api/v1/portfolio/margin")
    assert b.total_today() == (1999, False) and b.allow_auto()[0]
    b.count("/api/v1/portfolio/margin")
    ok, why = b.allow_auto()
    assert not ok and "整台電腦的帳務查詢已經 2000 次" in why and "到 2000 次就停" in why and "3000" in why
    b.set_total(1500)                                        # 同一天只增不減：比較小的讀數不蓋掉，今天到過停止線就停到換日
    assert b.total_today()[0] == 2000 and not b.allow_auto()[0]
    b.set_total(2100, partial=True)
    ok, why = b.allow_auto()
    assert not ok and "至少 2100 次" in why


def test_unknown_total_only_uses_our_own_cap(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    b.set_total(None)
    b.count("/api/v1/portfolio/margin")
    assert b.total_today() == (None, False) and b.allow_auto()[0]
    assert b.text() == "今天帳務查詢：本模組 1、整台讀不到"


def test_text_like_the_design(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    b.count("/api/v1/portfolio/margin")
    b.set_total(812)
    assert b.text() == "今天帳務查詢：本模組 1、整台 812／3000"
    b.set_total(812, partial=True)
    assert b.text() == "今天帳務查詢：本模組 1、整台至少 812／3000"
    assert b.snapshot()["text"] == b.text()


@pytest.mark.parametrize("settings,cap,stop", [
    (None, 300, 2000),
    ({}, 300, 2000),
    ({"acct_cap": 120, "acct_total_stop": 1500}, 120, 1500),
    ({"acct_cap": 0, "acct_total_stop": 5000}, 300, 2000),
    ({"acct_cap": True, "acct_total_stop": "1800"}, 300, 2000),
    ({"acct_cap": 3000, "acct_total_stop": 1}, 3000, 1),
])
def test_caps_from_module_settings(tmp_path, clock, settings, cap, stop):
    b = Budget(None, settings=settings, clock=clock)
    s = b.snapshot()
    assert (s["mine_cap"], s["total_stop"]) == (cap, stop)


def test_caps_are_read_from_settings_json_and_can_change(tmp_path, clock):
    (tmp_path / "settings.json").write_text(json.dumps({"acct_cap": 50, "acct_total_stop": 1000, "order_cap": 9}),
                                            encoding="utf-8")
    b = Budget(tmp_path, clock=clock)
    assert (b.snapshot()["mine_cap"], b.snapshot()["total_stop"]) == (50, 1000)
    b.configure({"acct_cap": 60})
    assert (b.snapshot()["mine_cap"], b.snapshot()["total_stop"]) == (60, 2000)


def test_no_folder_counts_in_memory(clock):
    b = Budget(None, clock=clock)
    b.count("/api/v1/portfolio/margin")
    assert b.mine_today() == 1 and b.path is None


def test_save_failure_keeps_counting_in_memory(tmp_path, clock, monkeypatch):
    b = Budget(tmp_path, settings={"acct_cap": 2}, clock=clock)

    def boom(*a, **k):
        raise OSError("磁碟滿了")

    monkeypatch.setattr(bmod, "atomic_write_json", boom)
    b.count("/api/v1/portfolio/margin")
    b.count("/api/v1/portfolio/margin")
    assert b.mine_today() == 2 and not b.allow_auto()[0]       # 存不進去：上限照擋


def test_thread_safe_counting(tmp_path, clock):
    b = Budget(tmp_path, clock=clock)
    n_threads, per = 8, 25

    def work():
        for _ in range(per):
            b.count("/api/v1/portfolio/position_unit")
            b.allow_auto()
            b.text()

    ts = [threading.Thread(target=work) for _ in range(n_threads)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert b.mine_today() == n_threads * per
    raw = json.loads((tmp_path / "budget.json").read_text(encoding="utf-8"))
    assert raw["mine"] == n_threads * per


def test_taipei_now_is_naive():
    t = bmod.taipei_now()
    assert t.tzinfo is None
    utc = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    assert abs((t - utc).total_seconds() - 8 * 3600) < 120
