"""存檔（glite/store.py、paths.py）：原子寫入與 .bak／.corrupt、讀檔退回、journal（主檔壞了不退回 .bak）、單一實例
（鎖名用 APP_NAME、訊息用 APP_ZH）、商品表、行事曆要用的常數、資料夾分層。"""
from __future__ import annotations

import datetime as dt
import json
import os
from decimal import Decimal
from pathlib import Path

import pytest

from glite import APP_NAME, APP_ZH, paths, store
from glite.models import LiveOrder
from glite.store import StoreError


# ── 原子寫入、讀檔 ─────────────────────────────────────────────────────────

def test_atomic_write_keeps_a_backup_of_the_previous_good_file(tmp_path):
    p = tmp_path / "grids.json"
    store.atomic_write_json(p, {"v": 1})
    store.atomic_write_json(p, {"v": 2, "px": Decimal("46000.5"), "d": dt.date(2026, 12, 2)})
    assert json.loads(p.read_text(encoding="utf-8")) == {"v": 2, "px": "46000.5", "d": "2026-12-02"}
    assert json.loads((tmp_path / "grids.json.bak").read_text(encoding="utf-8")) == {"v": 1}
    assert not list(tmp_path.glob("*.tmp"))


def test_a_corrupt_old_file_is_kept_aside_and_the_backup_is_not_overwritten(tmp_path):
    p = tmp_path / "ledger.json"
    store.atomic_write_json(p, {"v": 1})
    store.atomic_write_json(p, {"v": 2})
    p.write_text("{壞掉", encoding="utf-8")
    store.atomic_write_json(p, {"v": 3})
    assert json.loads(p.read_text(encoding="utf-8")) == {"v": 3}
    assert json.loads((tmp_path / "ledger.json.bak").read_text(encoding="utf-8")) == {"v": 1}
    corrupt = list(tmp_path.glob("ledger.json.corrupt-*"))
    assert len(corrupt) == 1 and corrupt[0].read_text(encoding="utf-8") == "{壞掉"


def test_unserializable_data_raises_store_error_and_leaves_the_file(tmp_path):
    p = tmp_path / "x.json"
    store.atomic_write_json(p, {"ok": True})
    with pytest.raises(StoreError, match="無法存檔"):
        store.atomic_write_json(p, {"bad": object()})
    assert json.loads(p.read_text(encoding="utf-8")) == {"ok": True}


def test_read_json_falls_back_to_the_backup_and_says_so(tmp_path):
    p = tmp_path / "ledger.json"
    assert store.read_json(p, {"default": 1}) == {"default": 1}          # 第一次使用
    store.atomic_write_json(p, {"v": 1})
    store.atomic_write_json(p, {"v": 2})
    p.write_text("{壞掉", encoding="utf-8")
    info: dict = {}
    assert store.read_json(p, None, info=info) == {"v": 1} and info == {"from_bak": True}
    (tmp_path / "ledger.json.bak").write_text("也壞了", encoding="utf-8")
    assert store.read_json(p, "預設") == "預設"
    with pytest.raises(StoreError):
        store.read_json(p, None, strict=True)


def test_read_json_accepts_a_bom(tmp_path):
    p = tmp_path / "settings.json"
    p.write_bytes(b"\xef\xbb\xbf" + json.dumps({"acct_cap": 300}).encode("utf-8"))
    assert store.read_json(p, None) == {"acct_cap": 300}


# ── journal：先寫檔再送單，主檔壞了絕不退回 .bak ──────────────────────────────

def test_journal_round_trip_per_env_account_and_session(tmp_path):
    o = LiveOrder(cid="L000001", grid_id="0001", session="2026-12-02_FD", kind="future", code="TMFL6", side="Sell",
                  price=Decimal("46000"), qty=2, cond="New", chase=1, attempt=2)
    store.save_journal(tmp_path, "sim", "2026-12-02_FD", {"orders": [o]}, acct="abc123")
    p = tmp_path / "state" / "sim" / "abc123" / "journal_2026-12-02_FD.json"
    assert p.is_file()
    raw = store.load_journal(tmp_path, "sim", "2026-12-02_FD", acct="abc123")
    back = LiveOrder.from_dict(raw["orders"][0])
    assert back == o
    assert store.list_journals(tmp_path, "sim", "abc123") == ["2026-12-02_FD"]
    assert store.load_journal(tmp_path, "sim", "2026-12-02_FN", acct="abc123") is None
    assert store.list_journals(tmp_path, "prod", "abc123") == []


def test_journal_never_falls_back_to_the_backup(tmp_path):
    store.save_journal(tmp_path, "sim", "2026-12-02_S", {"orders": [1]}, acct="a1")
    store.save_journal(tmp_path, "sim", "2026-12-02_S", {"orders": [1, 2]}, acct="a1")
    p = store.journal_path(tmp_path, "sim", "2026-12-02_S", "a1")
    p.write_text("{壞掉", encoding="utf-8")
    with pytest.raises(StoreError, match="不重複下單"):
        store.load_journal(tmp_path, "sim", "2026-12-02_S", acct="a1")
    p.unlink()                                                   # 只剩 .bak：一樣不用
    with pytest.raises(StoreError, match="不見了"):
        store.load_journal(tmp_path, "sim", "2026-12-02_S", acct="a1")


@pytest.mark.parametrize("env,sid,acct", [("sim", "../x", None), ("live", "2026-12-02_S", None),
                                          ("sim", "2026-12-02_S", "A B"), ("sim", "", None)])
def test_journal_path_rejects_bad_names(tmp_path, env, sid, acct):
    with pytest.raises(StoreError):
        store.journal_path(tmp_path, env, sid, acct)


# ── 資料夾 ────────────────────────────────────────────────────────────────

def test_state_dir_layout_and_fallback_folder(tmp_path):
    assert paths.state_dir(tmp_path, "prod", "abc") == tmp_path / "state" / "prod" / "abc"
    assert paths.state_dir(tmp_path, "paper") == tmp_path / "state" / "paper"
    with pytest.raises(ValueError):
        paths.state_dir(tmp_path, "real")
    # 退路資料夾跟著 APP_NAME（測試的 LOCALAPPDATA 是暫存資料夾）
    assert paths.local_appdata_dir() == Path(os.environ["LOCALAPPDATA"]) / APP_NAME / "data"
    d = paths.data_dir(tmp_path / "mydata")
    assert d == tmp_path / "mydata" and (d / "state" / "sim").is_dir() and (d / "logs").is_dir()


# ── 單一實例 ──────────────────────────────────────────────────────────────

def test_single_instance_uses_the_module_names(tmp_path):
    assert APP_NAME == "gridlite" and APP_ZH == "簡易蛛網"
    a = store.SingleInstance("web", tmp_path)
    assert a.mutex_name.startswith(f"Local\\{APP_NAME}_")
    try:
        assert a.acquire()
        b = store.SingleInstance("web", tmp_path)
        assert not b.acquire()
        with pytest.raises(StoreError, match=APP_ZH):
            with store.SingleInstance("web", tmp_path):
                pass
        other = store.SingleInstance("web", tmp_path / "other")   # 別的資料夾：可以
        assert other.acquire()
        other.release()
    finally:
        a.release()
    c = store.SingleInstance("web", tmp_path)
    assert c.acquire()
    c.release()


def test_no_other_program_names_are_hard_coded():
    """鎖名、加密用的名字都跟著 APP_NAME／APP_ZH（照搬的 store.py 原本寫死別的程式的名字）。"""
    assert APP_NAME.encode() in store._SECRETS_ENTROPY
    src = Path(store.__file__).read_text(encoding="utf-8")
    for word in ("均價當沖空機", "VwapShortMachine", "SpiderGrid", "CondTplWeb", "vws/"):
        assert word not in src


# ── 商品表、行事曆要用的常數 ────────────────────────────────────────────────

def test_catalog_seed_and_cache(tmp_path):
    seed = store.load_catalog(None)
    assert seed["from_seed"] is True and seed["stocks"] and seed["futures"]
    assert any(s.get("code") == "2330" for s in seed["stocks"])
    assert store.load_catalog(tmp_path)["from_seed"] is True                 # 還沒有快取：用種子
    store.save_catalog(tmp_path, {"version": 1, "stocks": [{"code": "9999", "name": "測試"}], "futures": []})
    got = store.load_catalog(tmp_path)
    assert got["from_seed"] is False and got["stocks"] == [{"code": "9999", "name": "測試"}]
    (tmp_path / "catalog.json").write_text("{壞掉", encoding="utf-8")
    assert store.load_catalog(tmp_path)["from_seed"] is True                 # 壞了：退回種子


def test_calendar_constants_live_in_store():
    from glite import calendar_tw
    assert store.MARKETS == ("stock", "fut_day", "fut_night")
    assert set(store.DEFAULT_CFG["sessions"]) == set(store.MARKETS)
    assert store.MARKET_LABEL["fut_night"] == "期貨夜盤"
    w = calendar_tw.session_windows(dt.date(2026, 12, 2), store.DEFAULT_CFG)
    assert w["fut_night"][2] == dt.datetime(2026, 12, 3, 5, 0)


def test_hhmm_helpers():
    assert store.parse_hhmm("8:30") == (8, 30) and store.norm_hhmm("8:05") == "08:05"
    assert store.parse_hhmm("24:00") is None and store.hhmm_minutes("13:45") == 825
