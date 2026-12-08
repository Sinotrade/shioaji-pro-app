"""2026-12-07 使用者：「正式版蛛網簡易的版本 好像會跳出確認正式環境小泡泡 會卡住 且UI感覺很卡」。

紀錄（12-07 15:38）：按「確認連正式環境」→ 馬上連上 → 同一輪在引擎執行緒讀整份商品表 5 秒 → 這 5 秒快照沒更新、
畫面還是「要確認」、按什麼都要等 → 又按了一次確認。修正：
- 畫面的指令做完馬上更新快照（不等這一輪後面的連線、讀帳務）。
- 商品表在背景執行緒讀（引擎執行緒照常處理畫面的指令），同一天讀過（啟動器重開）不再讀。
- 確認連正式環境按第二次不重記。
"""
from __future__ import annotations

import threading
import time

import datetime as dt

from engine_rig import Rig

from glite import pricing, sessions
from glite.store import load_catalog

CAT = {"version": 1, "stocks": [{"code": "9999", "name": "測試股", "ex": "TSE", "cat": "24"}],
       "futures": [{"root": "TMF", "name": "微型臺指期貨", "uk": "I", "under": "", "under_name": "", "mult": 10,
                    "tick": 1, "months": [{"code": "TMFA7", "month": "202701", "ltd": "2027-01-20"}]}]}


def wait_for(cond, rig=None, secs: float = 5.0) -> None:
    """等背景執行緒（真的時間）；給 rig 就邊等邊跑引擎的一輪（讀完的結果經佇列交回）。"""
    end = time.monotonic() + secs
    while not cond():
        assert time.monotonic() < end, "等太久"
        time.sleep(0.02)
        if rig is not None:
            rig.step()


def _trading(d):
    return d.weekday() < 5


def test_futures_opening_seconds_only_take_limit_rod():
    """12-04 08:45:00 補部位的範圍市價 IOC 被退「集合競價時段不可輸入 FOK／一定範圍市價委託」：期貨開盤後 5 秒內只送限價 ROD。"""
    for t in (dt.datetime(2026, 12, 4, 8, 45, 0), dt.datetime(2026, 12, 4, 8, 45, 4, 900000),
              dt.datetime(2026, 12, 4, 15, 0, 0)):
        p = sessions.phase(t, "future", "TMF", _trading)
        assert p.state == "continuous" and p.opening is True
        assert p.can_limit and not p.can_mkp and not p.can_market and not p.can_ioc
        assert pricing.allowed(p, pricing.PT_LMT, pricing.OT_ROD, "future") == ""
        for pt, ot in ((pricing.PT_MKP, pricing.OT_IOC), (pricing.PT_MKT, pricing.OT_IOC), (pricing.PT_LMT, pricing.OT_IOC)):
            assert pricing.allowed(p, pt, ot, "future").startswith("剛開盤")
    p = sessions.phase(dt.datetime(2026, 12, 4, 8, 45, 5), "future", "TMF", _trading)
    assert p.opening is False and p.can_mkp and p.can_market and p.can_ioc
    assert pricing.allowed(p, pricing.PT_MKP, pricing.OT_IOC, "future") == ""
    p = sessions.phase(dt.datetime(2026, 12, 4, 9, 0, 0), "stock", "", _trading)     # 股票不受影響
    assert p.opening is False and p.can_market and p.can_ioc


def test_command_result_is_in_snapshot_before_the_round_ends(tmp_path):
    """畫面的指令從佇列做完就更新快照：按完確認馬上問 state，橫幅就不見（不用等這一輪做完）。"""
    rig = Rig(tmp_path)
    rig.login("prod")
    assert rig.snap()["need_prod_confirm"] is True
    eng = rig.eng
    box = {"done": threading.Event(), "result": None}
    eng._q.put(("cmd", "confirm_prod", {}, box, eng._api_fn("confirm_prod")))
    eng._drain(rig.clock())                      # 只做佇列（這一輪後面的連線還沒做）
    assert box["done"].is_set() and box["result"]["ok"] is True
    s = eng.snapshot()
    assert s["need_prod_confirm"] is False
    assert s["conn_text"] == "正在連正式環境…"


def test_confirm_prod_twice_is_logged_once(tmp_path):
    rig = Rig(tmp_path)
    rig.login("prod")
    assert rig.call("confirm_prod")["msg"] == "確認了：正在連正式環境"
    r = rig.call("confirm_prod")
    assert r["ok"] is True and r["msg"].startswith("已經確認過了")
    rig.step()
    assert rig.snap()["connected"] is True
    assert rig.call("confirm_prod")["msg"] == "已經確認過了"
    assert sum(1 for _lv, m in rig.logs if m == "使用者確認連正式環境") == 1


def test_catalog_is_read_in_background_and_commands_keep_working(tmp_path):
    """商品表在背景讀：讀的時候引擎每一輪照跑、畫面的指令馬上有回覆；讀完下一輪存檔。"""
    rig = Rig(tmp_path)
    rig.eng._catalog_thread = True
    gate = threading.Event()
    calls = []

    def slow_catalog():
        calls.append(1)
        gate.wait(5)
        return CAT

    rig.broker.catalog = slow_catalog
    t0 = time.monotonic()
    rig.login()
    rig.step(3)
    assert time.monotonic() - t0 < 2                             # 沒有等商品表
    wait_for(lambda: len(calls) == 1)
    assert rig.eng._catalog_job is not None
    assert rig.call("get_settings")["ok"] is True                 # 指令照常
    rig.step(2)
    assert len(calls) == 1                                        # 讀的中間不會再開一個
    gate.set()
    wait_for(lambda: rig.eng._catalog_job is None, rig)
    assert any("商品表更新了" in m for _lv, m in rig.logs)
    assert load_catalog(rig.data)["day"] == rig.clock().date().isoformat()
    assert rig.call("search", q="9999")[0]["name"] == "測試股"


def test_catalog_read_failure_in_background_retries_later(tmp_path):
    rig = Rig(tmp_path)
    rig.eng._catalog_thread = True
    calls = []

    def boom():
        calls.append(1)
        raise RuntimeError("伺服器沒回")

    rig.broker.catalog = boom
    rig.login()
    wait_for(lambda: rig.eng._catalog_job is None and len(calls) == 1, rig)
    rig.step(3)
    assert len(calls) == 1
    assert any("商品表讀不到（照用舊的）：伺服器沒回" in m for _lv, m in rig.logs)
    rig.step(1, secs=1801)                                        # 30 分鐘後再試（一次）
    wait_for(lambda: len(calls) >= 2)
    assert len(calls) == 2


def test_catalog_saved_today_is_not_read_again_after_restart(tmp_path):
    rig = Rig(tmp_path)
    calls = []
    rig.broker.catalog = lambda: (calls.append(1), CAT)[1]
    rig.login()
    rig.step(2)
    assert len(calls) == 1
    rig.restart()                                                 # 啟動器重開：同一天
    rig.login()
    rig.step(3)
    assert len(calls) == 1
    rig.step(1, secs=86400)                                       # 隔天再讀
    assert len(calls) == 2
    rig.step(3)
    assert len(calls) == 2
