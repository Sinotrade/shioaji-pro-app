import asyncio
import base64
import json
from pathlib import Path
from unittest.mock import AsyncMock

from fastapi.testclient import TestClient
import httpx
import pytest

from fubon_bridge.app import create_app
from fubon_bridge.chart_analysis import (
    MAX_SCREENSHOT_BYTES,
    ChartAnalysisError,
    ChartAnalysisRequest,
    ChartAnalyzer,
    ChartCandle,
    ChartDrawingAnchor,
    ChartDrawingSnapshot,
    ChartIndicatorSnapshot,
    ChartIndicatorValue,
    ChartQuoteSummary,
    ChartVisibleRange,
    build_chart_prompt,
    decode_png_data_url,
)
from fubon_bridge.config import Config
from fubon_bridge.passkeys import PasskeyStore

SAMPLE_PNG_BYTES = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
)
SAMPLE_PNG_DATA_URL = f"data:image/png;base64,{base64.b64encode(SAMPLE_PNG_BYTES).decode('ascii')}"


def _sample_candles(count: int = 25, start_ts: int = 1765674000) -> list[dict]:
    candles = []
    price = 1000.0
    for i in range(count):
        open_p = price
        close_p = price + (5.0 if i % 3 != 0 else -3.0)
        high_p = max(open_p, close_p) + 4.0
        low_p = min(open_p, close_p) - 4.0
        candles.append(
            {
                "time": start_ts + i * 300,
                "open": open_p,
                "high": high_p,
                "low": low_p,
                "close": close_p,
                "volume": 1000 + i * 50,
            }
        )
        price = close_p
    return candles


def _sample_payload(**overrides) -> dict:
    payload = {
        "symbol": "2330",
        "name": "台積電",
        "security_type": "STK",
        "exchange": "TSE",
        "interval": "5m",
        "session_mode": "all",
        "provider": "auto",
        "model": "",
        "effort": "low",
        "focus": "overview",
        "custom_prompt": "",
        "candles": _sample_candles(),
        "indicators": [],
        "drawings": [],
        "screenshot_data_url": None,
    }
    payload.update(overrides)
    return payload


class _FakeProcess:
    def __init__(self, returncode: int | None, stdout: bytes, stderr: bytes = b"", *, hang: bool = False):
        self.returncode = returncode
        self._stdout = stdout
        self._stderr = stderr
        self._hang = hang
        self.killed = False

    async def communicate(self):
        if self._hang:
            await asyncio.sleep(5)
        return self._stdout, self._stderr

    def kill(self):
        self.killed = True
        self.returncode = -9

    async def wait(self):
        return self.returncode


def test_ai_routes_enforce_session_origin_content_type_and_model_validation(tmp_path):
    analyzer = ChartAnalyzer(binary_finder=lambda _n, _e: None)
    app = create_app(
        Config(),
        launch_token="launch",
        passkey_store=PasskeyStore(tmp_path / "passkeys.db"),
        chart_analyzer=analyzer,
    )
    with TestClient(app) as client:
        assert client.get("/api/v1/ai/providers").status_code == 401
        assert client.post("/api/v1/ai/chart-analysis", json=_sample_payload()).status_code == 401

        token = app.state.session.issue()
        auth = {"Authorization": f"Bearer {token}"}

        assert client.get("/api/v1/ai/providers", headers=auth | {"Origin": "http://127.0.0.1:9999"}).status_code == 403
        assert client.post("/api/v1/ai/chart-analysis", headers=auth, content="plain").status_code == 415

        bad_model = client.post(
            "/api/v1/ai/chart-analysis",
            headers=auth,
            json=_sample_payload(model="../secret"),
        )
        assert bad_model.status_code == 422

        bad_slash = client.post(
            "/api/v1/ai/chart-analysis",
            headers=auth,
            json=_sample_payload(model="models/gemini-pro"),
        )
        assert bad_slash.status_code == 422


def test_provider_detection_priority_and_agy_models_parsing(monkeypatch):
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("GOOGLE_API_KEY", raising=False)

    async def fake_subproc(*_args, **_kwargs):
        out = (
            "Fetching available models...\n"
            "gemini-4-neon-medium\tGemini 4 Neon (Medium)\n"
            "gemini-4-neon-medium\tDuplicate Ignored\n"
            "bad/model\tBad\n"
            "claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)\n"
        ).encode("utf-8")
        return _FakeProcess(0, out)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_subproc)

    # 1. All available -> auto chooses agy first
    analyzer_all = ChartAnalyzer(binary_finder=lambda name, _e: f"/usr/local/bin/{name}")
    monkeypatch.setenv("GEMINI_API_KEY", "AIzaDummySecretKey12345")
    res = asyncio.run(analyzer_all.list_providers())
    assert res["default_provider"] == "agy"
    agy_info = next(p for p in res["providers"] if p["id"] == "agy")
    assert [m["id"] for m in agy_info["models"]] == ["gemini-4-neon-medium", "claude-sonnet-5-5-medium"]

    # 2. agy missing, key set -> gemini_api
    analyzer_api = ChartAnalyzer(binary_finder=lambda name, _e: "/usr/local/bin/gemini" if name == "gemini" else None)
    res_api = asyncio.run(analyzer_api.list_providers())
    assert res_api["default_provider"] == "gemini_api"

    # 3. agy missing, no key, gemini cli present -> gemini_cli
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    res_cli = asyncio.run(analyzer_api.list_providers())
    assert res_cli["default_provider"] == "gemini_cli"

    # 4. None available -> default None and analyze fails with 503
    analyzer_none = ChartAnalyzer(binary_finder=lambda _n, _e: None)
    res_none = asyncio.run(analyzer_none.list_providers())
    assert res_none["default_provider"] is None
    with pytest.raises(ChartAnalysisError) as exc:
        asyncio.run(analyzer_none.analyze(ChartAnalysisRequest.model_validate(_sample_payload())))
    assert exc.value.status_code == 503


def test_decode_png_data_url_validation():
    raw, b64 = decode_png_data_url(SAMPLE_PNG_DATA_URL)
    assert raw == SAMPLE_PNG_BYTES
    assert b64

    with pytest.raises(ChartAnalysisError) as bad_prefix:
        decode_png_data_url("data:image/jpeg;base64,/9j/4AAQ")
    assert bad_prefix.value.status_code == 400

    fake_png = "data:image/png;base64," + base64.b64encode(b"NOT_A_PNG").decode("ascii")
    with pytest.raises(ChartAnalysisError) as bad_magic:
        decode_png_data_url(fake_png)
    assert bad_magic.value.status_code == 400

    oversized = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * MAX_SCREENSHOT_BYTES).decode("ascii")
    with pytest.raises(ChartAnalysisError) as too_big:
        decode_png_data_url(oversized)
    assert too_big.value.status_code == 400


def test_build_chart_prompt_includes_stats_indicators_drawings_and_instructions():
    candles = [ChartCandle.model_validate(c) for c in _sample_candles(25)]
    req = ChartAnalysisRequest(
        symbol="2330",
        name="台積電",
        security_type="STK",
        exchange="TSE",
        interval="5m",
        session_mode="day",
        focus="entry_exit",
        custom_prompt="請確認是否適合突破進場？",
        quote=ChartQuoteSummary(close=1050.0, change_price=15.0, change_rate=1.45, high=1055.0, low=1020.0),
        visible_range=ChartVisibleRange(from_time=candles[0].time, to_time=candles[-1].time, bar_count=25, high=1060.0, low=995.0),
        candles=candles,
        indicators=[
            ChartIndicatorSnapshot(
                type="sma",
                label="MA(20)",
                category="overlay",
                params={"period": 20},
                values=[ChartIndicatorValue(label="MA", latest="1028.5", recent=[1020.0, 1024.0, 1028.5])],
            )
        ],
        drawings=[
            ChartDrawingSnapshot(
                tool="horizontal",
                label="壓力線",
                text="前高壓力",
                anchors=[ChartDrawingAnchor(time=candles[-1].time, price=1055.0)],
            )
        ],
    )

    sys_shot, user_shot = build_chart_prompt(req, screenshot_path="/tmp/fake/chart.png")
    assert "繁體中文" in sys_shot
    assert "read_file" in user_shot and "/tmp/fake/chart.png" in user_shot
    assert "2330 台積電" in user_shot
    assert "僅日盤" in user_shot
    assert "ATR(14)" in user_shot
    assert "MA(20)" in user_shot
    assert "壓力線「前高壓力」" in user_shot
    assert "進出場條件與風險報酬檢視" in user_shot
    assert "請確認是否適合突破進場？" in user_shot
    assert "時間,開,高,低,收,量" in user_shot

    _, user_data_only = build_chart_prompt(req)
    assert "請勿呼叫任何工具或讀取任何檔案" in user_data_only


def test_agy_execution_writes_temp_screenshot_parses_warning_prefixed_json_and_kills_on_timeout(monkeypatch):
    seen_cmd: list[str] = []
    seen_cwd: list[str] = []
    saw_png_during_run = False

    async def fake_exec(*cmd, cwd=None, **_kwargs):
        nonlocal saw_png_during_run
        seen_cmd.extend(cmd)
        seen_cwd.append(str(cwd))
        chart_path = Path(cwd) / "chart.png"
        saw_png_during_run = chart_path.is_file() and chart_path.read_bytes() == SAMPLE_PNG_BYTES
        stdout = (
            'warning: --mode plan has no effect while slash command expansion is disabled.\n'
            + json.dumps(
                {
                    "status": "SUCCESS",
                    "response": "## 盤勢分析\n- 多頭排列",
                    "duration_seconds": 3.21,
                    "usage": {"total_tokens": 123},
                }
            )
        ).encode("utf-8")
        return _FakeProcess(0, stdout)

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_exec)
    analyzer = ChartAnalyzer(binary_finder=lambda name, _e: "/usr/local/bin/agy" if name == "agy" else None)
    req = ChartAnalysisRequest.model_validate(
        _sample_payload(provider="agy", model="gemini-4-neon-medium", effort="medium", screenshot_data_url=SAMPLE_PNG_DATA_URL)
    )
    result = asyncio.run(analyzer.analyze(req))

    assert saw_png_during_run is True
    assert not Path(seen_cwd[0]).exists()
    assert "--disable-slash-commands" in seen_cmd and "--mode" not in seen_cmd
    assert "--model" in seen_cmd and "gemini-4-neon-medium" in seen_cmd
    assert "--effort" in seen_cmd and "medium" in seen_cmd
    assert result["provider"] == "agy"
    assert result["used_screenshot"] is True
    assert result["analysis"] == "## 盤勢分析\n- 多頭排列"

    # Timeout path kills child process and returns 504
    hanging_proc = _FakeProcess(None, b"", hang=True)

    async def fake_hang(*_cmd, **_kwargs):
        return hanging_proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", fake_hang)
    monkeypatch.setattr("fubon_bridge.chart_analysis._timeout_seconds", lambda: 1)

    orig_wait_for = asyncio.wait_for

    async def fast_wait_for(coro, timeout=None):
        return await orig_wait_for(coro, timeout=0.05)

    monkeypatch.setattr("fubon_bridge.chart_analysis.asyncio.wait_for", fast_wait_for)
    with pytest.raises(ChartAnalysisError) as timeout_err:
        asyncio.run(analyzer.analyze(ChartAnalysisRequest.model_validate(_sample_payload(provider="agy"))))
    assert timeout_err.value.status_code == 504
    assert hanging_proc.killed is True


def test_gemini_api_uses_header_key_supports_inline_image_and_redacts_errors(monkeypatch):
    secret = "AIzaSecretTokenForTesting999999"
    monkeypatch.setenv("GEMINI_API_KEY", secret)
    captured_request: dict = {}

    def ok_handler(request: httpx.Request) -> httpx.Response:
        captured_request["url"] = str(request.url)
        captured_request["headers"] = dict(request.headers)
        captured_request["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(
            200,
            json={
                "candidates": [{"content": {"parts": [{"text": "### 結構結論\n支撐穩固"}]}}],
                "usageMetadata": {"totalTokenCount": 456},
            },
        )

    analyzer = ChartAnalyzer(
        binary_finder=lambda _n, _e: None,
        http_client_factory=lambda timeout: httpx.AsyncClient(
            transport=httpx.MockTransport(ok_handler),
            timeout=timeout,
        ),
    )
    req = ChartAnalysisRequest.model_validate(
        _sample_payload(provider="gemini_api", model="gemini-2.5-flash", screenshot_data_url=SAMPLE_PNG_DATA_URL)
    )
    res = asyncio.run(analyzer.analyze(req))

    assert secret not in captured_request["url"]
    assert captured_request["headers"]["x-goog-api-key"] == secret
    parts = captured_request["body"]["contents"][0]["parts"]
    assert parts[1]["inline_data"]["mime_type"] == "image/png"
    assert res["provider"] == "gemini_api"
    assert res["used_screenshot"] is True
    assert "支撐穩固" in res["analysis"]

    # 401 and 429 never leak secret
    for status_code, expected_status in [(401, 502), (429, 429)]:
        err_analyzer = ChartAnalyzer(
            binary_finder=lambda _n, _e: None,
            http_client_factory=lambda timeout: httpx.AsyncClient(
                transport=httpx.MockTransport(
                    lambda _r: httpx.Response(status_code, json={"error": {"message": f"bad key {secret}"}})
                ),
                timeout=timeout,
            ),
        )
        with pytest.raises(ChartAnalysisError) as err:
            asyncio.run(err_analyzer.analyze(req))
        assert err.value.status_code == expected_status
        assert secret not in err.value.detail


def test_gemini_cli_handles_warning_and_ineligible_tier_error(monkeypatch):
    async def ok_cli(*_cmd, **_kwargs):
        return _FakeProcess(0, json.dumps({"response": "短線偏多震盪"}).encode("utf-8"))

    monkeypatch.setattr(asyncio, "create_subprocess_exec", ok_cli)
    analyzer = ChartAnalyzer(binary_finder=lambda name, _e: "/usr/local/bin/gemini" if name == "gemini" else None)
    res = asyncio.run(
        analyzer.analyze(
            ChartAnalysisRequest.model_validate(_sample_payload(provider="gemini_cli", screenshot_data_url=SAMPLE_PNG_DATA_URL))
        )
    )
    assert res["used_screenshot"] is False
    assert any("未附截圖" in w for w in res["warnings"])
    assert res["analysis"] == "短線偏多震盪"

    async def ineligible_cli(*_cmd, **_kwargs):
        return _FakeProcess(
            55,
            b"",
            b"Error authenticating: IneligibleTierError: UNSUPPORTED_CLIENT",
        )

    monkeypatch.setattr(asyncio, "create_subprocess_exec", ineligible_cli)
    with pytest.raises(ChartAnalysisError) as err:
        asyncio.run(analyzer.analyze(ChartAnalysisRequest.model_validate(_sample_payload(provider="gemini_cli"))))
    assert err.value.status_code == 502
    assert "AGY" in err.value.detail and "GEMINI_API_KEY" in err.value.detail
