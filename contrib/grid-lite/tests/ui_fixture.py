"""產生畫面的 node 測試（tests/ui_app_node.mjs）用的假資料：tests/fake_engine.py 的每一種快照、搜尋、月份、試算、確認框的回覆。

不存檔進專案：tests/test_ui_app.py 產生到暫存資料夾、用環境變數 GL_UI_FIXTURE 交給 node；
單獨跑 `node --test tests/ui_app_node.mjs` 時，那支會自己叫這支（python tests/ui_fixture.py --print）拿資料。
"""
from __future__ import annotations

import copy
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from fake_engine import KINDS, SPEC_2330, SPEC_TXF, FakeEngine, fake_snapshot  # noqa: E402


def build() -> dict:
    eng = FakeEngine()
    txf = copy.deepcopy(SPEC_TXF)
    txf_new = {k: v for k, v in copy.deepcopy(SPEC_TXF).items() if k != "id"}
    bad = dict(copy.deepcopy(SPEC_TXF), lower="25000")
    outside = dict(copy.deepcopy(SPEC_2330), upper="900", lower="800", stop_on=False)
    return {
        "_說明": "tests/ui_fixture.py 產生的（不要手改）",
        "snapshots": {k: fake_snapshot(k) for k in KINDS},
        "search": {"": eng._c_search(""), "TX": eng._c_search("TX"), "2330": eng._c_search("2330"), "DHF": eng._c_search("DHF")},
        "months": {"TXF": eng._c_months("TXF")},
        "preview": {
            "txf_short": eng._c_preview(spec=txf),
            "txf_new": eng._c_preview(spec=txf_new),
            "stock_long": eng._c_preview(spec=copy.deepcopy(SPEC_2330)),
            "bad": eng._c_preview(spec=bad),
            "outside": eng._c_preview(spec=outside),
        },
        "need_start": eng._c_start_grid(id="0001"),
        "need_exit": eng._c_exit_grid(id="0002"),
        "settings": eng._c_get_settings(),
    }


def text() -> str:
    return json.dumps(build(), ensure_ascii=False, indent=1, sort_keys=True) + "\n"


if __name__ == "__main__":
    if "--print" in sys.argv:
        sys.stdout.buffer.write(text().encode("utf-8"))
    elif len(sys.argv) > 1:
        Path(sys.argv[1]).write_bytes(text().encode("utf-8"))
    else:
        print("用法：python tests/ui_fixture.py --print（印出來）或 python tests/ui_fixture.py 輸出檔", file=sys.stderr)
        sys.exit(2)
