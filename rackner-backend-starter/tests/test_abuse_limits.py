"""One account, or one upload, must not be able to take the service down or
run up an unbounded bill."""

from __future__ import annotations

import asyncio
import inspect
import io
import threading
import time

import pytest

from app import config
from app.routes import imports, profile
from app.services import ingest, limits, samgov

TXT = "SECTION C - WORK\nThe contractor shall deliver reports quarterly.\n"


def _upload(client, headers, body: bytes, name="a.txt"):
    return client.post(
        "/opportunities/import", headers=headers, files={"file": (name, body, "text/plain")}
    )


@pytest.mark.parametrize(
    "handler", [imports.import_opportunity, profile.upload_lifecycle_plan]
)
def test_upload_handlers_run_off_the_event_loop(handler):
    assert not inspect.iscoroutinefunction(handler)


def test_slow_parse_does_not_block_health(client, auth_headers, monkeypatch):
    """Drive the ASGI app on ONE event loop, as uvicorn does."""
    import httpx

    from app.main import app

    started = threading.Event()

    def slow(data, filename=""):
        started.set()
        time.sleep(1.5)
        return TXT

    monkeypatch.setattr(ingest, "load_text", slow)

    async def go():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as c:
            upload = asyncio.create_task(
                c.post(
                    "/opportunities/import",
                    headers=auth_headers,
                    files={"file": ("slow.txt", b"slow-parse", "text/plain")},
                )
            )
            while not started.is_set():
                await asyncio.sleep(0.01)
            t = time.perf_counter()
            health = await c.get("/health")
            waited = time.perf_counter() - t
            assert not upload.done()
            return health.status_code, waited, (await upload).status_code

    health, waited, upload = asyncio.run(go())
    assert (health, upload) == (200, 200)
    assert waited < 1.0


def test_upload_cap(client, auth_headers, monkeypatch):
    monkeypatch.setattr(config, "USER_DAILY_UPLOADS", 2)
    codes = [_upload(client, auth_headers, f"{TXT}{i}".encode()).status_code for i in range(3)]
    assert codes == [200, 200, 429]


def test_busy_upload_slots_answer_503(client, auth_headers, monkeypatch):
    full = threading.BoundedSemaphore(1)
    full.acquire()
    monkeypatch.setattr(limits, "_upload_slots", full)
    monkeypatch.setattr(config, "UPLOAD_SLOT_WAIT_S", 0.01)
    assert _upload(client, auth_headers, b"anything").status_code == 503


def test_file_over_the_cap_is_413(client, auth_headers, monkeypatch):
    monkeypatch.setattr(imports, "MAX_UPLOAD_BYTES", 10)
    assert _upload(client, auth_headers, b"x" * 11).status_code == 413


def test_json_body_cap_declared_and_chunked(client, auth_headers):
    big = b'{"question": "' + b"a" * (2 * 1024 * 1024) + b'"}'
    headers = {**auth_headers, "Content-Type": "application/json", "Origin": "http://localhost:3000"}
    declared = client.post("/llm/extract", headers=headers, content=big)
    assert declared.status_code == 413
    assert "access-control-allow-origin" in declared.headers  # readable cross-origin

    chunks = (big[i : i + 65536] for i in range(0, len(big), 65536))
    assert client.post("/llm/extract", headers=headers, content=chunks).status_code == 413


def test_extract_text_is_bounded_and_budgeted(client, auth_headers, monkeypatch):
    def post(text):
        return client.post("/llm/extract", headers=auth_headers, json={"chunk_text": text})

    assert post("a" * 100_001).status_code == 422
    monkeypatch.setattr(config, "USER_DAILY_EXTRACTS", 1)
    assert [post(TXT).status_code for _ in range(2)] == [200, 429]


def test_chat_and_analysis_budgets(client, auth_headers, monkeypatch):
    monkeypatch.setattr(config, "USER_DAILY_CHATS", 1)
    monkeypatch.setattr(config, "USER_DAILY_ANALYSES", 1)
    ids = [_upload(client, auth_headers, f"{TXT}budget{i}".encode()).json()["id"] for i in range(2)]
    ask = [
        client.post(f"/opportunities/{ids[0]}/chat", headers=auth_headers, json={"question": "due?"})
        for _ in range(2)
    ]
    assert [r.status_code for r in ask] == [200, 429]

    def analysis(i):
        return client.get(f"/opportunities/{i}/analysis", headers=auth_headers).status_code

    assert analysis(ids[0]) == 200
    assert analysis(ids[1]) == 429
    assert analysis(ids[0]) == 200  # cached reads are never charged


def test_unknown_ids_stop_costing_sam_calls(client, auth_headers, monkeypatch):
    calls = []
    monkeypatch.setattr(samgov, "get_opportunity", lambda i, **k: calls.append(i))
    codes = {
        client.get(f"/opportunities/made-up-{i}", headers=auth_headers).status_code
        for i in range(30)
    }
    assert codes == {404}
    assert len(calls) == config.USER_DAILY_UNKNOWN_IDS


def test_search_over_the_sam_cap_degrades(client, auth_headers, monkeypatch):
    calls = []
    monkeypatch.setattr(config, "USER_DAILY_SAM_CALLS", 3)
    monkeypatch.setattr(samgov, "search", lambda q, **k: calls.append(q) or [])
    for i in range(10):
        client.get(f"/opportunities/search?kinds=solicitation&q=zzcap{i}", headers=auth_headers)
    assert len(calls) == 3


def test_budgets_are_per_user_and_reset_daily(monkeypatch):
    assert limits.allow(1, "b", 1)
    assert not limits.allow(1, "b", 1)
    assert limits.allow(2, "b", 1)
    monkeypatch.setattr(limits, "_day", None)  # the stored day is no longer today
    assert limits.allow(1, "b", 1)


def test_ocr_pages_are_capped(monkeypatch):
    from pypdf import PdfWriter

    writer = PdfWriter()
    for _ in range(12):
        writer.add_blank_page(100, 100)
    buf = io.BytesIO()
    writer.write(buf)
    calls = []
    monkeypatch.setattr(config, "OCR_MODE", "textract")
    monkeypatch.setattr(config, "OCR_MAX_PAGES", 5)
    monkeypatch.setattr(ingest, "_textract_lines", lambda png: calls.append(1) or "text")
    ingest.pdf_to_text(buf.getvalue())
    assert len(calls) == 5
