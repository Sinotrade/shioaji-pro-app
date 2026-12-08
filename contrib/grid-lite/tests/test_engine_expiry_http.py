"""券商層（broker_http）列期貨合約：簡易蛛網找下個月合約用（DESIGN §8）。假伺服器（tests/fake_sidecar.py，只綁 127.0.0.1
的隨機埠）；不連網、不碰正式埠、不算帳務查詢。"""
from __future__ import annotations

import pytest

from fake_sidecar import FakeSidecar
from glite import expiry
from glite.broker_base import BrokerError
from glite.broker_http import BrokerHTTP

ROWS = [
    {"code": "TMFR1", "root": "TMF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
    {"code": "TMFL6", "root": "TMF", "delivery_month": "202612", "last_trading_date": "2026-12-16"},
    {"code": "TMFA7", "root": "TMF", "delivery_month": "202701", "delivery_date": "2027-01-20"},
    {"code": "TM1L6", "root": "TM1", "delivery_month": "202612", "last_trading_date": "2026-12-09"},
    {"code": "TXFA7", "root": "TXF", "delivery_month": "202701", "last_trading_date": "2027-01-20"},
    "看不懂的一列",
]


@pytest.fixture
def fs():
    s = FakeSidecar().start()
    yield s
    s.stop()


def connected(fs):
    b = BrokerHTTP("sim", base=fs.base)
    b.connect()
    return b


def test_futures_contracts_lists_one_root_without_budget(fs):
    fs.contracts["futures"] = list(ROWS)
    b = connected(fs)
    try:
        rows = b.futures_contracts("tmf")
        assert [r["code"] for r in rows] == ["TMFR1", "TMFL6", "TMFA7", "TM1L6"]     # 別的商品不要、看不懂的不要
        assert rows[2]["last_trading_date"] == "2027-01-20"                         # 沒有最後交易日用交割日
        req = [r for r in fs.requests if r["path"] == "/api/v1/data/contracts/futures"]
        assert req and req[-1]["query"].get("root") == ["TMF"] and req[-1]["query"].get("region") == ["TW"]
        nxt = expiry.next_contract(rows, "TMFL6")                                   # 排除連續代號與週契約
        assert nxt["code"] == "TMFA7"
        assert b.futures_contracts("") == [] and b.futures_contracts("TMF; DROP") == []
    finally:
        b.close()


def test_futures_contracts_not_found_and_errors(fs):
    b = connected(fs)
    try:
        assert b.futures_contracts("TMF") == []                                    # 404：沒有
        fs.fail["/api/v1/data/contracts/futures"] = (500, "boom", "Internal")
        with pytest.raises(BrokerError):
            b.futures_contracts("TMF")
    finally:
        b.close()
