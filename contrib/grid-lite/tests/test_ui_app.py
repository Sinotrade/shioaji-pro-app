"""畫面（ui/app.js）：用 node 內建的 node:test 跑 tests/ui_app_node.mjs（表單顯示規則、停損關掉沒有停損字、確認框流程、
試算會被呼叫、首頁與明細、別的模組的名字…）。假資料由 tests/ui_fixture.py 從 tests/fake_engine.py 產生到暫存資料夾、
用環境變數 GL_UI_FIXTURE 交給 node（不存進專案）。這台電腦沒有 node 就跳過（另外跑 node --test tests/ui_app_node.mjs）。"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import ui_fixture  # noqa: E402

NODE = shutil.which("node")


def test_ui_fixture_builds_every_kind():
    fx = json.loads(ui_fixture.text())
    assert set(fx["snapshots"]) == {"trading", "prod", "empty", "limits"}
    assert [g["id"] for g in fx["snapshots"]["trading"]["grids"]] == ["0001", "0002"]
    assert fx["need_start"]["need_confirm"]["token"] == "tok-start-0001"
    assert fx["preview"]["txf_new"]["ok"] is True and fx["preview"]["bad"]["ok"] is False


@pytest.mark.skipif(NODE is None, reason="這台電腦沒有 node：畫面的測試另外跑 node --test tests/ui_app_node.mjs")
def test_ui_node_tests(tmp_path):
    fx = tmp_path / "ui_fake.json"
    fx.write_bytes(ui_fixture.text().encode("utf-8"))
    env = dict(os.environ, GL_UI_FIXTURE=str(fx), GL_PYTHON=sys.executable)
    r = subprocess.run([NODE, "--test", str(HERE / "ui_app_node.mjs")], capture_output=True, text=True, encoding="utf-8",
                       errors="replace", timeout=80, cwd=str(HERE.parent), env=env)
    assert r.returncode == 0, (r.stdout or "")[-8000:] + (r.stderr or "")[-2000:]
