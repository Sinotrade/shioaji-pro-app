from __future__ import annotations

import base64
from datetime import datetime
import json
import math
import re
import threading
from typing import Any, Literal
import uuid

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .chart_analysis import (
    MAX_CUSTOM_PROMPT_LEN,
    MAX_TIMESTAMP,
    MIN_TIMESTAMP,
    PNG_DATA_URL_PREFIX,
    TAIPEI_TZ,
    ChartAnalysisError,
    ChartAnalysisRequest,
    decode_png_data_url,
    validate_model_name,
)

RECORD_ID_RE = re.compile(r"^[a-f0-9-]{8,64}$")
MAX_NOTE_LEN = 2000
MAX_ANALYSIS_LEN = 100_000
MAX_UNPINNED_RECORDS = 300
MAX_LIST_LIMIT = 200
MAX_LIST_OFFSET = 100_000
MAX_USAGE_BYTES = 16_384
MAX_PAYLOAD_BYTES = 2 * 1024 * 1024
MAX_WARNING_LEN = 240
VALID_BIASES = frozenset({"bullish", "bearish", "neutral"})


def validate_record_id(record_id: str) -> str:
    """Validate record ID format to prevent malformed lookups."""
    cleaned = str(record_id or "").strip()
    if not RECORD_ID_RE.fullmatch(cleaned):
        raise ChartAnalysisError(400, "無效的分析記錄編號")
    return cleaned


def _escape_like(value: str) -> str:
    """Escape SQLite LIKE wildcards so user queries match literal text."""
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _sanitize_summary(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("summary 必須為物件")
    raw_bias = str(value.get("bias") or "neutral").strip().lower()
    if raw_bias not in VALID_BIASES:
        raise ValueError("summary.bias 必須為 bullish、bearish 或 neutral")
    direction = str(value.get("direction") or "").strip()[:500]
    short_plan = str(value.get("short_plan") or "").strip()[:500]
    long_plan = str(value.get("long_plan") or "").strip()[:500]
    if not direction and not short_plan and not long_plan:
        return None
    return {
        "bias": raw_bias,
        "direction": direction,
        "short_plan": short_plan,
        "long_plan": long_plan,
    }


def _sanitize_fib_anchor(value: Any, label_name: str) -> dict[str, Any]:
    if not isinstance(value, dict):
        raise ValueError(f"fib_retracement.{label_name} 必須為物件")
    raw_time = value.get("time")
    raw_price = value.get("price")
    if (
        isinstance(raw_time, bool)
        or not isinstance(raw_time, (int, float))
        or not math.isfinite(raw_time)
    ):
        raise ValueError(f"fib_retracement.{label_name}.time 必須為有限數值")
    if (
        isinstance(raw_price, bool)
        or not isinstance(raw_price, (int, float))
        or not math.isfinite(raw_price)
        or float(raw_price) <= 0
    ):
        raise ValueError(f"fib_retracement.{label_name}.price 必須為大於 0 的有限數值")
    ts = int(round(raw_time))
    if not (MIN_TIMESTAMP <= ts <= MAX_TIMESTAMP):
        raise ValueError(f"fib_retracement.{label_name}.time 超出有效範圍")
    out: dict[str, Any] = {
        "time": ts,
        "price": float(raw_price),
    }
    if value.get("label") is not None:
        anchor_label = str(value.get("label") or "").strip()[:64]
        if anchor_label:
            out["label"] = anchor_label
    return out


def _sanitize_fib_retracement(value: Any) -> dict[str, Any] | None:
    if value is None:
        return None
    if not isinstance(value, dict):
        raise ValueError("fib_retracement 必須為物件")
    trend = str(value.get("trend") or "").strip().lower()
    if trend not in {"up", "down"}:
        raise ValueError("fib_retracement.trend 必須為 up 或 down")
    start = _sanitize_fib_anchor(value.get("start"), "start")
    end = _sanitize_fib_anchor(value.get("end"), "end")
    reason = str(value.get("reason") or "").strip()[:240]
    out: dict[str, Any] = {
        "trend": trend,
        "start": start,
        "end": end,
    }
    if reason:
        out["reason"] = reason
    return out


def _validate_finite_json(value: Any, depth: int = 0) -> None:
    if depth > 4:
        raise ValueError("usage 巢狀層數過深")
    if value is None or isinstance(value, (bool, str, int)):
        return
    if isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError("usage 數值必須為有限數")
        return
    if isinstance(value, list):
        if len(value) > 100:
            raise ValueError("usage 陣列長度過大")
        for item in value:
            _validate_finite_json(item, depth + 1)
        return
    if isinstance(value, dict):
        if len(value) > 50:
            raise ValueError("usage 欄位過多")
        for k, v in value.items():
            if not isinstance(k, str) or len(k) > 80:
                raise ValueError("usage 欄位鍵格式無效")
            _validate_finite_json(v, depth + 1)
        return
    raise ValueError("usage 包含不支援的資料型別")


class ChartAnalysisRecordCreate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    symbol: str = Field(min_length=1, max_length=32)
    name: str = Field(default="", max_length=80)
    security_type: str = Field(default="", max_length=16)
    exchange: str = Field(default="", max_length=16)
    interval: str = Field(min_length=1, max_length=16)
    session_mode: Literal["all", "day"] = "all"
    provider: Literal["agy", "gemini_api"]
    provider_label: str = Field(default="", max_length=80)
    model: str = Field(default="", max_length=80)
    effort: Literal["low", "medium", "high", "xhigh"] = "low"
    focus: Literal["overview", "entry_exit", "structure", "risk"] = "overview"
    custom_prompt: str = Field(default="", max_length=MAX_CUSTOM_PROMPT_LEN)
    quote_close: float | None = None
    quote_change_rate: float | None = None
    summary: dict[str, Any] | None = None
    fib_retracement: dict[str, Any] | None = None
    analysis: str = Field(default="", max_length=MAX_ANALYSIS_LEN)
    used_screenshot: bool = False
    bar_count: int = Field(default=0, ge=0, le=10000)
    duration_seconds: float = Field(default=0.0, ge=0, le=3600)
    generated_at: str = Field(default="", max_length=64)
    usage: dict[str, Any] | None = None
    warnings: list[str] = Field(default_factory=list, max_length=20)
    screenshot_data_url: str | None = Field(default=None, max_length=6_000_000)
    note: str = Field(default="", max_length=MAX_NOTE_LEN)
    pinned: bool = False

    @field_validator("symbol", "interval")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("必要欄位不可為空白")
        return cleaned

    @field_validator("model")
    @classmethod
    def _validate_model(cls, value: str) -> str:
        return validate_model_name(value)

    @field_validator("note")
    @classmethod
    def _clean_note(cls, value: str) -> str:
        return value.strip()

    @field_validator("summary")
    @classmethod
    def _validate_summary(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _sanitize_summary(value)

    @field_validator("fib_retracement")
    @classmethod
    def _validate_fib(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        return _sanitize_fib_retracement(value)

    @field_validator("warnings")
    @classmethod
    def _validate_warnings(cls, value: list[str]) -> list[str]:
        cleaned: list[str] = []
        for item in value:
            if not isinstance(item, str):
                raise ValueError("warnings 項目必須為字串")
            text = item.strip()
            if len(text) > MAX_WARNING_LEN:
                raise ValueError(f"warnings 單筆不可超過 {MAX_WARNING_LEN} 字元")
            if text:
                cleaned.append(text)
        return cleaned

    @field_validator("usage")
    @classmethod
    def _validate_usage(cls, value: dict[str, Any] | None) -> dict[str, Any] | None:
        if value is None:
            return None
        _validate_finite_json(value)
        encoded = json.dumps(value, ensure_ascii=False, allow_nan=False)
        if len(encoded.encode("utf-8")) > MAX_USAGE_BYTES:
            raise ValueError("usage 資料大小超出上限")
        return value


class ChartAnalysisRecordUpdate(BaseModel):
    model_config = ConfigDict(allow_inf_nan=False)

    note: str | None = Field(default=None, max_length=MAX_NOTE_LEN)
    pinned: bool | None = None

    @field_validator("note")
    @classmethod
    def _clean_note(cls, value: str | None) -> str | None:
        return None if value is None else value.strip()


def _row_to_summary(row: tuple[Any, ...]) -> dict[str, Any]:
    (
        record_id,
        created_at,
        updated_at,
        symbol,
        name,
        interval,
        session_mode,
        context_key,
        provider,
        model,
        focus,
        bias,
        pinned,
        note,
        has_screenshot,
        raw_payload,
    ) = row
    try:
        payload_data = json.loads(raw_payload)
        if not isinstance(payload_data, dict):
            payload_data = {}
    except (ValueError, TypeError):
        payload_data = {}

    analysis_text = str(payload_data.get("analysis") or "")
    warnings_raw = payload_data.get("warnings")
    warnings = [str(w) for w in warnings_raw] if isinstance(warnings_raw, list) else []

    return {
        "id": record_id,
        "created_at": created_at,
        "updated_at": updated_at,
        "symbol": symbol,
        "name": name,
        "security_type": str(payload_data.get("security_type") or ""),
        "exchange": str(payload_data.get("exchange") or ""),
        "interval": interval,
        "session_mode": session_mode,
        "context_key": context_key,
        "provider": provider,
        "provider_label": str(payload_data.get("provider_label") or ""),
        "model": model,
        "effort": str(payload_data.get("effort") or "low"),
        "focus": focus,
        "bias": bias,
        "custom_prompt": str(payload_data.get("custom_prompt") or ""),
        "quote_close": payload_data.get("quote_close"),
        "quote_change_rate": payload_data.get("quote_change_rate"),
        "summary": payload_data.get("summary") if isinstance(payload_data.get("summary"), dict) else None,
        "fib_retracement": (
            payload_data.get("fib_retracement")
            if isinstance(payload_data.get("fib_retracement"), dict)
            else None
        ),
        "has_analysis": bool(analysis_text.strip()),
        "used_screenshot": bool(payload_data.get("used_screenshot", False)),
        "has_screenshot": bool(has_screenshot),
        "bar_count": int(payload_data.get("bar_count") or 0),
        "duration_seconds": float(payload_data.get("duration_seconds") or 0.0),
        "generated_at": str(payload_data.get("generated_at") or created_at),
        "warnings": warnings,
        "pinned": bool(pinned),
        "note": note,
    }


def _row_to_detail(row: tuple[Any, ...]) -> dict[str, Any]:
    summary_dict = _row_to_summary(row[:-1])
    raw_payload = row[-2]
    screenshot_png = row[-1]
    try:
        payload_data = json.loads(raw_payload)
        if not isinstance(payload_data, dict):
            payload_data = {}
    except (ValueError, TypeError):
        payload_data = {}

    screenshot_data_url: str | None = None
    if isinstance(screenshot_png, (bytes, bytearray, memoryview)) and len(screenshot_png) > 0:
        encoded = base64.b64encode(bytes(screenshot_png)).decode("ascii")
        screenshot_data_url = f"{PNG_DATA_URL_PREFIX}{encoded}"

    usage = payload_data.get("usage")
    return summary_dict | {
        "analysis": str(payload_data.get("analysis") or ""),
        "usage": usage if isinstance(usage, dict) else None,
        "screenshot_data_url": screenshot_data_url,
    }


class ChartAnalysisStore:
    """SQLite persistence for chart AI analysis records inside ResearchStore."""

    _SUMMARY_COLUMNS = (
        "id, created_at, updated_at, symbol, name, interval, session_mode, "
        "context_key, provider, model, focus, bias, pinned, note, has_screenshot, payload"
    )

    def __init__(self, research, *, max_unpinned: int = MAX_UNPINNED_RECORDS):
        self.research = research
        self.max_unpinned = max(0, int(max_unpinned))
        self._table_lock = threading.Lock()
        self._table_ready = False

    def _ensure_table(self, db) -> None:
        if self._table_ready:
            return
        with self._table_lock:
            if self._table_ready:
                return
            db.executescript(
                """
                CREATE TABLE IF NOT EXISTS chart_analysis_records (
                    id TEXT PRIMARY KEY,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    symbol TEXT NOT NULL,
                    name TEXT NOT NULL,
                    interval TEXT NOT NULL,
                    session_mode TEXT NOT NULL,
                    context_key TEXT NOT NULL,
                    provider TEXT NOT NULL,
                    model TEXT NOT NULL,
                    focus TEXT NOT NULL,
                    bias TEXT NOT NULL,
                    pinned INTEGER NOT NULL DEFAULT 0,
                    note TEXT NOT NULL DEFAULT '',
                    has_screenshot INTEGER NOT NULL DEFAULT 0,
                    payload TEXT NOT NULL,
                    screenshot_png BLOB
                );
                CREATE INDEX IF NOT EXISTS idx_chart_analysis_created
                    ON chart_analysis_records(created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_chart_analysis_symbol
                    ON chart_analysis_records(symbol, created_at DESC);
                CREATE INDEX IF NOT EXISTS idx_chart_analysis_context
                    ON chart_analysis_records(context_key, created_at DESC);
                """
            )
            self._table_ready = True

    def _prune_unpinned(self, db) -> None:
        db.execute(
            """DELETE FROM chart_analysis_records
               WHERE pinned = 0 AND id IN (
                   SELECT id FROM chart_analysis_records
                   WHERE pinned = 0
                   ORDER BY created_at DESC, rowid DESC
                   LIMIT -1 OFFSET ?
               )""",
            (self.max_unpinned,),
        )

    def _insert_record(
        self,
        *,
        symbol: str,
        name: str,
        interval: str,
        session_mode: str,
        provider: str,
        model: str,
        focus: str,
        bias: str,
        pinned: bool,
        note: str,
        payload_dict: dict[str, Any],
        screenshot_bytes: bytes | None,
    ) -> tuple[tuple[Any, ...], bytes | None]:
        record_id = uuid.uuid4().hex
        now_iso = datetime.now(tz=TAIPEI_TZ).isoformat()
        context_key = f"{symbol}|{interval}|{session_mode}"
        has_screenshot = 1 if screenshot_bytes else 0
        pinned_int = 1 if pinned else 0
        clean_note = note.strip()[:MAX_NOTE_LEN]
        encoded_payload = json.dumps(payload_dict, ensure_ascii=False, allow_nan=False)
        if len(encoded_payload.encode("utf-8")) > MAX_PAYLOAD_BYTES:
            raise ChartAnalysisError(413, "分析記錄內容過大，無法儲存")

        with self.research.connect() as db:
            self._ensure_table(db)
            db.execute(
                """INSERT INTO chart_analysis_records (
                    id, created_at, updated_at, symbol, name, interval, session_mode,
                    context_key, provider, model, focus, bias, pinned, note,
                    has_screenshot, payload, screenshot_png
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    record_id,
                    now_iso,
                    now_iso,
                    symbol,
                    name,
                    interval,
                    session_mode,
                    context_key,
                    provider,
                    model,
                    focus,
                    bias,
                    pinned_int,
                    clean_note,
                    has_screenshot,
                    encoded_payload,
                    screenshot_bytes,
                ),
            )
            if not pinned:
                self._prune_unpinned(db)

        row = (
            record_id,
            now_iso,
            now_iso,
            symbol,
            name,
            interval,
            session_mode,
            context_key,
            provider,
            model,
            focus,
            bias,
            pinned_int,
            clean_note,
            has_screenshot,
            encoded_payload,
        )
        return row, screenshot_bytes

    def save_from_exchange(
        self,
        req: ChartAnalysisRequest,
        result: dict[str, Any],
        *,
        note: str = "",
        pinned: bool = False,
    ) -> dict[str, Any]:
        screenshot_bytes: bytes | None = None
        if req.screenshot_data_url:
            screenshot_bytes, _ = decode_png_data_url(req.screenshot_data_url)

        summary = result.get("summary") if isinstance(result.get("summary"), dict) else None
        raw_bias = summary.get("bias") if summary else None
        bias = raw_bias if raw_bias in VALID_BIASES else "neutral"

        quote_close = (
            req.quote.close
            if req.quote and req.quote.close is not None
            else (req.candles[-1].close if req.candles else None)
        )
        quote_change_rate = req.quote.change_rate if req.quote else None

        fib = result.get("fib_retracement")
        warnings_raw = result.get("warnings")
        warnings = [str(w) for w in warnings_raw] if isinstance(warnings_raw, list) else []

        payload_dict = {
            "security_type": req.security_type,
            "exchange": req.exchange,
            "provider_label": str(result.get("provider_label") or ""),
            "effort": req.effort,
            "custom_prompt": req.custom_prompt,
            "quote_close": quote_close,
            "quote_change_rate": quote_change_rate,
            "summary": summary,
            "fib_retracement": fib if isinstance(fib, dict) else None,
            "analysis": str(result.get("analysis") or "")[:MAX_ANALYSIS_LEN],
            "used_screenshot": bool(result.get("used_screenshot", False)),
            "bar_count": int(result.get("bar_count") or len(req.candles)),
            "duration_seconds": float(result.get("duration_seconds") or 0.0),
            "generated_at": str(result.get("generated_at") or ""),
            "usage": result.get("usage") if isinstance(result.get("usage"), dict) else None,
            "warnings": warnings,
        }
        row, _ = self._insert_record(
            symbol=req.symbol,
            name=req.name,
            interval=req.interval,
            session_mode=req.session_mode,
            provider=str(result.get("provider") or req.provider),
            model=str(result.get("model") or req.model or ""),
            focus=req.focus,
            bias=bias,
            pinned=pinned,
            note=note,
            payload_dict=payload_dict,
            screenshot_bytes=screenshot_bytes,
        )
        return _row_to_summary(row)

    def save_manual(self, body: ChartAnalysisRecordCreate) -> dict[str, Any]:
        screenshot_bytes: bytes | None = None
        if body.screenshot_data_url:
            screenshot_bytes, _ = decode_png_data_url(body.screenshot_data_url)

        raw_bias = body.summary.get("bias") if body.summary else None
        bias = raw_bias if raw_bias in VALID_BIASES else "neutral"
        warnings = [str(w).strip()[:240] for w in body.warnings if str(w).strip()]

        payload_dict = {
            "security_type": body.security_type.strip(),
            "exchange": body.exchange.strip(),
            "provider_label": body.provider_label.strip(),
            "effort": body.effort,
            "custom_prompt": body.custom_prompt.strip(),
            "quote_close": body.quote_close,
            "quote_change_rate": body.quote_change_rate,
            "summary": body.summary,
            "fib_retracement": body.fib_retracement,
            "analysis": body.analysis,
            "used_screenshot": bool(body.used_screenshot),
            "bar_count": body.bar_count,
            "duration_seconds": float(body.duration_seconds),
            "generated_at": body.generated_at.strip(),
            "usage": body.usage,
            "warnings": warnings,
        }
        row, raw_png = self._insert_record(
            symbol=body.symbol,
            name=body.name.strip(),
            interval=body.interval,
            session_mode=body.session_mode,
            provider=body.provider,
            model=body.model,
            focus=body.focus,
            bias=bias,
            pinned=body.pinned,
            note=body.note,
            payload_dict=payload_dict,
            screenshot_bytes=screenshot_bytes,
        )
        return _row_to_detail((*row, raw_png))

    def list_records(
        self,
        *,
        symbol: str | None = None,
        interval: str | None = None,
        context_key: str | None = None,
        bias: str | None = None,
        pinned_only: bool = False,
        q: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> dict[str, Any]:
        capped_limit = max(1, min(MAX_LIST_LIMIT, int(limit)))
        safe_offset = max(0, min(MAX_LIST_OFFSET, int(offset)))

        clauses: list[str] = []
        params: list[Any] = []

        if symbol and symbol.strip():
            clauses.append("symbol = ?")
            params.append(symbol.strip())
        if interval and interval.strip():
            clauses.append("interval = ?")
            params.append(interval.strip())
        if context_key and context_key.strip():
            clauses.append("context_key = ?")
            params.append(context_key.strip())
        if bias and bias.strip():
            cleaned_bias = bias.strip().lower()
            if cleaned_bias not in VALID_BIASES:
                raise ChartAnalysisError(400, "bias 篩選僅允許 bullish、bearish 或 neutral")
            clauses.append("bias = ?")
            params.append(cleaned_bias)
        if pinned_only:
            clauses.append("pinned = 1")
        if q and q.strip():
            pattern = f"%{_escape_like(q.strip().lower())}%"
            clauses.append(
                "(LOWER(symbol) LIKE ? ESCAPE '\\' "
                "OR LOWER(name) LIKE ? ESCAPE '\\' "
                "OR LOWER(note) LIKE ? ESCAPE '\\' "
                "OR LOWER(payload) LIKE ? ESCAPE '\\')"
            )
            params.extend([pattern, pattern, pattern, pattern])

        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self.research.connect() as db:
            self._ensure_table(db)
            total_row = db.execute(
                f"SELECT COUNT(*) FROM chart_analysis_records {where_sql}",
                params,
            ).fetchone()
            total = int(total_row[0]) if total_row else 0
            rows = db.execute(
                f"""SELECT {self._SUMMARY_COLUMNS}
                    FROM chart_analysis_records
                    {where_sql}
                    ORDER BY created_at DESC, rowid DESC
                    LIMIT ? OFFSET ?""",
                [*params, capped_limit, safe_offset],
            ).fetchall()

        return {
            "total": total,
            "items": [_row_to_summary(row) for row in rows],
        }

    def get(self, record_id: str) -> dict[str, Any] | None:
        cleaned_id = validate_record_id(record_id)
        with self.research.connect() as db:
            self._ensure_table(db)
            row = db.execute(
                f"SELECT {self._SUMMARY_COLUMNS}, screenshot_png FROM chart_analysis_records WHERE id = ?",
                (cleaned_id,),
            ).fetchone()
        if not row:
            return None
        return _row_to_detail(row)

    def update(self, record_id: str, body: ChartAnalysisRecordUpdate) -> dict[str, Any] | None:
        cleaned_id = validate_record_id(record_id)
        now_iso = datetime.now(tz=TAIPEI_TZ).isoformat()
        updates: list[str] = ["updated_at = ?"]
        params: list[Any] = [now_iso]

        if body.note is not None:
            updates.append("note = ?")
            params.append(body.note[:MAX_NOTE_LEN])
        if body.pinned is not None:
            updates.append("pinned = ?")
            params.append(1 if body.pinned else 0)

        with self.research.connect() as db:
            self._ensure_table(db)
            cursor = db.execute(
                f"UPDATE chart_analysis_records SET {', '.join(updates)} WHERE id = ?",
                [*params, cleaned_id],
            )
            if cursor.rowcount <= 0:
                return None
            row = db.execute(
                f"SELECT {self._SUMMARY_COLUMNS} FROM chart_analysis_records WHERE id = ?",
                (cleaned_id,),
            ).fetchone()
        return _row_to_summary(row) if row else None

    def delete(self, record_id: str) -> bool:
        cleaned_id = validate_record_id(record_id)
        with self.research.connect() as db:
            self._ensure_table(db)
            cursor = db.execute("DELETE FROM chart_analysis_records WHERE id = ?", (cleaned_id,))
            return cursor.rowcount > 0
