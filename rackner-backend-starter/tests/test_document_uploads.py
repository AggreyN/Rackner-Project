"""PDFs uploaded onto an existing notice become part of its grounding document.

The invariants under test:
  * upload and delete never call SAM, and never drop SAM text already fetched;
  * an upload survives every later rebuild, including one already in flight;
  * any text change deletes stored analyses and defeats mid-generation ones;
  * a rejected file rejects the whole request.
"""

from __future__ import annotations

import os
import subprocess
import sys
import uuid
from pathlib import Path

import fitz
import pytest
import sqlalchemy as sa

from app.database import SessionLocal
from app.llm import gateway
from app.models import Analysis, Opportunity, SourceDocument, UploadedDocument, User
from app.routes import documents
from app.services import attachments, http, ingest, storage

LINK = "https://api.sam.gov/x/files/1/download"
SAM_TEXT = "SECTION C - SAM WORK\nThe Contractor shall deliver SAM widgets monthly."


def _pdf(*pages: str) -> bytes:
    with fitz.open() as doc:
        for text in pages:
            doc.new_page().insert_text((40, 60), text, fontsize=9)
        return doc.tobytes()


SOW = _pdf("SECTION C - UPLOADED WORK\nThe Contractor shall submit an uploaded weekly report.")
TERMS = _pdf("SECTION C - TERMS\nThe Contractor shall retain all uploaded records.")


@pytest.fixture(autouse=True)
def sam_calls(monkeypatch):
    """Any SAM download fails the test unless it stubs fetch_all itself."""
    calls: list = []

    def refuse(*args, **kwargs):
        calls.append(args)
        raise AssertionError("SAM.gov was called")

    monkeypatch.setattr(attachments, "fetch_all", refuse)
    monkeypatch.setattr(http, "get_bytes", refuse)
    monkeypatch.setattr(http, "get_json", refuse)
    return calls


@pytest.fixture()
def make_opp(client):
    def make(**fields) -> str:
        opp_id = f"UP-{uuid.uuid4().hex}"
        values = {"title": "Upload target", "agency": "DoD", "description": "Widget summary."}
        db = SessionLocal()
        try:
            db.add(Opportunity(id=opp_id, **{**values, **fields}))
            db.commit()
        finally:
            db.close()
        return opp_id

    return make


@pytest.fixture()
def other_headers(client):
    creds = {"email": "upload-other@rackner.com", "password": "upload-other-pw-1"}
    client.post("/auth/register", json=creds)
    token = client.post("/auth/login", json=creds).json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _upload(client, headers, opp_id, *files):
    return client.post(
        f"/opportunities/{opp_id}/documents",
        headers=headers,
        files=[("files", (name, data, "application/pdf")) for name, data in files],
    )


def _document(client, headers, opp_id) -> dict:
    r = client.get(f"/opportunities/{opp_id}/document", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _text(doc: dict) -> str:
    return "\n".join(s["text"] for s in doc["sections"])


def _add_analysis(opp_id: str) -> None:
    db = SessionLocal()
    try:
        db.add(
            Analysis(
                opportunity_id=opp_id, user_id=db.query(User).first().id,
                score=50.0, band="conditional", verdict="stale",
            )
        )
        db.commit()
    finally:
        db.close()


def _count(model, opp_id: str) -> int:
    db = SessionLocal()
    try:
        return db.query(model).filter_by(opportunity_id=opp_id).count()
    finally:
        db.close()


def _stub_sam(monkeypatch, blobs=(SAM_TEXT.encode(),), exhausted=True):
    monkeypatch.setattr(attachments, "fetch_all", lambda links: (list(blobs), exhausted))


# --- upload --------------------------------------------------------------------


def test_upload_then_get_document(client, auth_headers, make_opp):
    opp_id = make_opp()
    r = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW), ("terms.pdf", TERMS))
    assert r.status_code == 200, r.text
    body = r.json()
    assert [(u["filename"], u["mine"]) for u in body["uploads"]] == [
        ("sow.pdf", True), ("terms.pdf", True),
    ]
    assert "Widget summary." in _text(body)
    assert "uploaded weekly report" in _text(body)
    assert "retain all uploaded records" in _text(body)
    refs = [s["ref"] for s in body["sections"]]
    assert len(refs) == len(set(refs)), refs
    assert {"C", "C #2"} <= set(refs)
    assert body["attachments_ingested"] == body["attachments_accounted"] == 0
    assert _document(client, auth_headers, opp_id) == body


def test_uploads_are_shared_but_not_mine_for_others(
    client, auth_headers, other_headers, make_opp
):
    opp_id = make_opp()
    _upload(client, auth_headers, opp_id, ("sow.pdf", SOW))
    doc = _document(client, other_headers, opp_id)
    assert "uploaded weekly report" in _text(doc)
    assert [u["mine"] for u in doc["uploads"]] == [False]


@pytest.mark.parametrize("fields", [{"description": ""}, {"kind": "expiring_award"}])
def test_analysis_grounds_on_uploads(client, auth_headers, make_opp, fields):
    """An empty description, or a recompete, still gets a cached analysis."""
    opp_id = make_opp(**fields)
    assert _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).status_code == 200
    r = client.get(f"/opportunities/{opp_id}/analysis", headers=auth_headers)
    assert r.status_code == 200, r.text
    quotes = [o["citation"]["section"] for o in r.json()["obligations"]]
    assert "C" in quotes
    assert _count(Analysis, opp_id) == 1


def test_upload_onto_an_empty_stored_document(client, auth_headers, make_opp, monkeypatch):
    opp_id = make_opp(description="")
    with monkeypatch.context() as mp:
        _stub_sam(mp, blobs=())
        assert _document(client, auth_headers, opp_id)["sections"] == []
    doc = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()
    assert "uploaded weekly report" in _text(doc)


def test_extracted_text_fits_postgres():
    """NUL bytes and over-long headings fail the INSERT there, not on SQLite."""
    assert ingest.canonicalize("a\x00b") == "ab"
    raw = "C.1 " + "x" * 3000
    (section,) = ingest.split_sections(raw)
    assert section["text"] == raw and len(section["heading"]) == 1000


def test_duplicate_bytes_add_nothing(client, auth_headers, other_headers, make_opp):
    opp_id = make_opp()
    first = _upload(client, auth_headers, opp_id, ("a.pdf", SOW), ("a-copy.pdf", SOW)).json()
    assert [u["filename"] for u in first["uploads"]] == ["a.pdf"]
    _add_analysis(opp_id)
    again = _upload(client, other_headers, opp_id, ("renamed.pdf", SOW))
    assert again.status_code == 200
    assert again.json()["sections"] == first["sections"]
    assert len(again.json()["uploads"]) == 1
    assert _count(Analysis, opp_id) == 1, "nothing changed, so nothing is invalidated"


# --- rejection -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("bad", "status"),
    [(b"", 400), (b"PK\x03\x04 a docx", 400), (_pdf(""), 422), (b"%PDF-1.7 garbage", 422)],
)
def test_one_bad_file_rejects_them_all(client, auth_headers, make_opp, bad, status):
    opp_id = make_opp()
    _add_analysis(opp_id)
    r = _upload(client, auth_headers, opp_id, ("good.pdf", SOW), ("bad.pdf", bad))
    assert r.status_code == status, r.text
    assert "bad.pdf" in r.json()["detail"]
    assert _count(UploadedDocument, opp_id) == 0
    assert _count(Analysis, opp_id) == 1


def test_encrypted_pdf_is_422(client, auth_headers, make_opp):
    with fitz.open(stream=SOW, filetype="pdf") as doc:
        locked = doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, user_pw="x", owner_pw="y")
    r = _upload(client, auth_headers, make_opp(), ("locked.pdf", locked))
    assert r.status_code == 422, r.text
    assert "locked.pdf" in r.json()["detail"]


def test_count_and_size_limits(client, auth_headers, make_opp, monkeypatch):
    opp_id = make_opp()
    assert _upload(client, auth_headers, opp_id).status_code == 400
    nine = [(f"{i}.pdf", SOW) for i in range(9)]
    assert _upload(client, auth_headers, opp_id, *nine).status_code == 400
    monkeypatch.setattr(documents, "MAX_UPLOAD_BYTES", len(SOW) - 1)
    assert _upload(client, auth_headers, opp_id, ("big.pdf", SOW)).status_code == 413
    assert _count(UploadedDocument, opp_id) == 0


def test_storage_failure_saves_nothing(client, auth_headers, make_opp, monkeypatch):
    opp_id = make_opp()
    real_put, stored, deleted = storage.put, [], []

    def flaky(data, **kw):
        if stored:
            raise OSError("bucket unavailable")
        stored.append(real_put(data, **kw))
        return stored[0]

    monkeypatch.setattr(storage, "put", flaky)
    monkeypatch.setattr(storage, "delete", deleted.append)
    with pytest.raises(OSError):
        _upload(client, auth_headers, opp_id, ("a.pdf", SOW), ("b.pdf", TERMS))
    assert _count(UploadedDocument, opp_id) == 0
    assert deleted == stored


# --- delete and access ----------------------------------------------------------


def test_delete_removes_only_its_own_sections(client, auth_headers, make_opp, monkeypatch):
    opp_id = make_opp(resource_links=[LINK])
    with monkeypatch.context() as mp:
        _stub_sam(mp)
        before = _document(client, auth_headers, opp_id)
    doc = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW), ("terms.pdf", TERMS)).json()
    sow, terms = doc["uploads"]
    _add_analysis(opp_id)

    url = f"/opportunities/{opp_id}/documents"
    after = client.delete(f"{url}/{sow['id']}", headers=auth_headers)
    assert after.status_code == 200, after.text
    assert after.json()["uploads"] == [terms]
    assert "uploaded weekly report" not in _text(after.json())
    assert "retain all uploaded records" in _text(after.json())
    assert _count(Analysis, opp_id) == 0

    # SAM text survives untouched, and no read re-fetches it (the stub raises).
    assert client.delete(f"{url}/{terms['id']}", headers=auth_headers).json() == before
    assert _document(client, auth_headers, opp_id) == before
    assert client.delete(f"{url}/{terms['id']}", headers=auth_headers).status_code == 404


def test_access_rules(client, auth_headers, other_headers, make_opp):
    opp_id = make_opp()
    upload = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()["uploads"][0]
    url = f"/opportunities/{opp_id}/documents/{upload['id']}"
    assert client.delete(url, headers=other_headers).status_code == 403
    wrong_notice = f"/opportunities/{make_opp()}/documents/{upload['id']}"
    assert client.delete(wrong_notice, headers=auth_headers).status_code == 404
    assert _upload(client, auth_headers, "NOPE", ("sow.pdf", SOW)).status_code == 404

    db = SessionLocal()
    try:
        owner = db.query(User).filter_by(email="pytest@rackner.com").one().id
    finally:
        db.close()
    private = make_opp(owner_id=owner)
    mine = _upload(client, auth_headers, private, ("sow.pdf", SOW)).json()["uploads"][0]
    assert _upload(client, other_headers, private, ("t.pdf", TERMS)).status_code == 404
    url = f"/opportunities/{private}/documents/{mine['id']}"
    assert client.delete(url, headers=other_headers).status_code == 404


# --- rebuilds -------------------------------------------------------------------


def test_late_attachment_and_description_keep_uploads(
    client, auth_headers, make_opp, monkeypatch
):
    opp_id = make_opp(description="", resource_links=[LINK])
    _upload(client, auth_headers, opp_id, ("sow.pdf", SOW))
    _add_analysis(opp_id)

    _stub_sam(monkeypatch)  # quota is back: the notice's own attachment arrives
    doc = _document(client, auth_headers, opp_id)
    assert "SAM widgets" in _text(doc) and "uploaded weekly report" in _text(doc)
    assert (doc["attachments_ingested"], doc["attachments_accounted"]) == (1, 1)
    assert _count(Analysis, opp_id) == 0
    refs = [s["ref"] for s in doc["sections"]]
    assert len(refs) == len(set(refs))

    db = SessionLocal()
    try:
        db.get(Opportunity, opp_id).description = "Late description."
        db.commit()
    finally:
        db.close()
    doc = _document(client, auth_headers, opp_id)
    for text in ("Late description.", "SAM widgets", "uploaded weekly report"):
        assert text in _text(doc)
    assert len(doc["uploads"]) == 1


def test_upload_does_not_count_as_a_sam_attachment(
    client, auth_headers, make_opp, monkeypatch
):
    """A dead-quota pass after an upload changes nothing and stays retryable."""
    opp_id = make_opp(resource_links=[LINK])
    body = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()
    _add_analysis(opp_id)
    _stub_sam(monkeypatch, blobs=(), exhausted=False)
    assert _document(client, auth_headers, opp_id) == body
    assert body["attachments_expected"] == 1 and body["attachments_accounted"] == 0
    assert _count(Analysis, opp_id) == 1


@pytest.mark.parametrize("prebuilt", [False, True])
def test_upload_during_a_build_is_not_lost(
    client, auth_headers, make_opp, monkeypatch, prebuilt
):
    opp_id = make_opp(resource_links=[LINK])
    if prebuilt:
        with monkeypatch.context() as mp:
            _stub_sam(mp, blobs=(), exhausted=False)
            _document(client, auth_headers, opp_id)

    def upload_mid_download(links):
        assert _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).status_code == 200
        return [SAM_TEXT.encode()], True

    monkeypatch.setattr(attachments, "fetch_all", upload_mid_download)
    doc = _document(client, auth_headers, opp_id)
    assert "SAM widgets" in _text(doc) and "uploaded weekly report" in _text(doc)
    assert len(doc["uploads"]) == 1


@pytest.mark.parametrize("first", ["upload", "sam"])
def test_same_pdf_from_sam_and_upload_appears_once(
    client, auth_headers, make_opp, monkeypatch, first
):
    both = _pdf("Cover page of the shared file.", "Shared file page two.")
    opp_id = make_opp(resource_links=[LINK])
    fetches = []

    def sam(links):
        fetches.append(len(links))
        return [both, SOW][: len(links)], True

    monkeypatch.setattr(attachments, "fetch_all", sam)
    if first == "upload":
        shown = _upload(client, auth_headers, opp_id, ("both.pdf", both)).json()
        _add_analysis(opp_id)
        doc = _document(client, auth_headers, opp_id)
    else:
        shown = _document(client, auth_headers, opp_id)
        _add_analysis(opp_id)
        doc = _upload(client, auth_headers, opp_id, ("both.pdf", both)).json()

    assert _text(doc).count("Shared file page two.") == 1
    assert doc["sections"] == shown["sections"]
    assert doc["attachments_ingested"] == doc["attachments_accounted"] == 1
    assert len(doc["uploads"]) == 1
    assert _count(Analysis, opp_id) == 1, "the text did not change"
    assert _document(client, auth_headers, opp_id) == doc
    assert fetches == [1], "the link is accounted for, never downloaded again"

    # Removing the upload leaves the notice's own copy, and the analyses.
    url = f"/opportunities/{opp_id}/documents/{doc['uploads'][0]['id']}"
    after = client.delete(url, headers=auth_headers).json()
    assert after == {**doc, "uploads": []}
    assert _count(Analysis, opp_id) == 1

    # A rebuild for a genuinely new attachment still includes each file once.
    _upload(client, auth_headers, opp_id, ("both.pdf", both))
    db = SessionLocal()
    try:
        db.get(Opportunity, opp_id).resource_links = [LINK, LINK + "2"]
        db.commit()
    finally:
        db.close()
    doc = _document(client, auth_headers, opp_id)
    assert _text(doc).count("Shared file page two.") == 1
    assert _text(doc).count("uploaded weekly report") == 1
    assert doc["attachments_ingested"] == 2
    assert _count(Analysis, opp_id) == 0


def test_build_uses_the_description_that_landed_during_its_downloads(
    client, auth_headers, make_opp, monkeypatch
):
    opp_id = make_opp(description="", resource_links=[LINK])
    fetches = []

    def land_mid_download(links):
        fetches.append(links)
        db = SessionLocal()
        try:
            db.get(Opportunity, opp_id).description = "Late description."
            db.commit()
        finally:
            db.close()
        assert _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).status_code == 200
        return [SAM_TEXT.encode()], True

    monkeypatch.setattr(attachments, "fetch_all", land_mid_download)
    doc = _document(client, auth_headers, opp_id)
    for text in ("Late description.", "SAM widgets", "uploaded weekly report"):
        assert text in _text(doc)
    assert _document(client, auth_headers, opp_id) == doc
    assert len(fetches) == 1, "a complete document is not downloaded again"


@pytest.mark.parametrize("action", ["upload", "delete"])
def test_document_replaced_right_after_the_commit(client, auth_headers, make_opp, action):
    """A build waiting on the lock may replace the row before we respond."""
    opp_id = make_opp()
    url = f"/opportunities/{opp_id}/documents"
    uploads = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()["uploads"]
    expected = 2 if action == "upload" else 0
    replaced = []

    def replace_document(session):
        if replaced or _count(UploadedDocument, opp_id) != expected:
            return
        replaced.append(True)
        db = SessionLocal()
        try:
            db.delete(db.query(SourceDocument).filter_by(opportunity_id=opp_id).one())
            db.commit()
        finally:
            db.close()

    sa.event.listen(SessionLocal, "after_commit", replace_document)
    try:
        if action == "upload":
            r = _upload(client, auth_headers, opp_id, ("terms.pdf", TERMS))
        else:
            r = client.delete(f"{url}/{uploads[0]['id']}", headers=auth_headers)
    finally:
        sa.event.remove(SessionLocal, "after_commit", replace_document)
    assert replaced and r.status_code == 200, r.text
    assert len(r.json()["uploads"]) == expected
    assert ("uploaded weekly report" in _text(r.json())) == (action == "upload")


def test_duplicate_removed_while_parsing_is_saved_again(
    client, auth_headers, other_headers, make_opp, monkeypatch
):
    opp_id = make_opp()
    first = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()["uploads"][0]
    real = ingest.load_text

    def remove_then_parse(data, name=""):
        if name == "terms.pdf":
            url = f"/opportunities/{opp_id}/documents/{first['id']}"
            assert client.delete(url, headers=auth_headers).status_code == 200
        return real(data, name)

    monkeypatch.setattr(ingest, "load_text", remove_then_parse)
    r = _upload(client, other_headers, opp_id, ("sow.pdf", SOW), ("terms.pdf", TERMS))
    assert r.status_code == 200, r.text
    assert [u["filename"] for u in r.json()["uploads"]] == ["sow.pdf", "terms.pdf"]
    assert "uploaded weekly report" in _text(r.json())


def test_lone_surrogate_from_a_pdf_font_map(client, auth_headers, make_opp, monkeypatch):
    assert ingest.canonicalize("a\ud835b \ud83d\ude00 c\udc00") == "a\ufffdb \U0001f600 c\ufffd"
    monkeypatch.setattr(ingest, "_pypdf_page_texts", lambda data: ["Broken \ud835 glyph"])
    r = _upload(client, auth_headers, make_opp(), ("math.pdf", SOW))
    assert r.status_code == 200, r.text
    assert "Broken \ufffd glyph" in _text(r.json())


def test_long_refs_fit_the_column_and_stay_unique():
    raw = ("C.1" + "." * 300 + " 4\n") * 12
    sections = ingest.split_sections(raw, taken=["C.1"])
    refs = [s["ref"] for s in sections]
    assert len(set(refs)) == 12 and max(map(len, refs)) <= 255
    assert "".join(s["text"] for s in sections) == raw


def test_two_uploads_with_the_same_text_show_it_once(
    client, auth_headers, make_opp, monkeypatch
):
    opp_id = make_opp(resource_links=[LINK])
    resaved = SOW + b"\n% saved again\n"  # other bytes, same text
    doc = _upload(client, auth_headers, opp_id, ("a.pdf", SOW), ("b.pdf", resaved)).json()
    assert len(doc["uploads"]) == 2
    assert _text(doc).count("uploaded weekly report") == 1
    _add_analysis(opp_id)

    def remove(upload) -> dict:
        url = f"/opportunities/{opp_id}/documents/{upload['id']}"
        return client.delete(url, headers=auth_headers).json()

    # The other copy takes over the shown sections; nothing changed on screen.
    assert remove(doc["uploads"][0])["sections"] == doc["sections"]
    assert _count(Analysis, opp_id) == 1

    _upload(client, auth_headers, opp_id, ("a.pdf", SOW))
    _stub_sam(monkeypatch, blobs=(SOW,))
    doc = _document(client, auth_headers, opp_id)
    assert doc["attachments_ingested"] == 1
    for upload in doc["uploads"]:
        doc = remove(upload)
    assert doc["uploads"] == []
    assert _text(doc).count("uploaded weekly report") == 1


# --- analyses -------------------------------------------------------------------


@pytest.mark.parametrize("change", ["upload", "delete"])
def test_change_mid_generation_is_not_cached(
    client, auth_headers, make_opp, monkeypatch, change
):
    opp_id = make_opp()
    upload = _upload(client, auth_headers, opp_id, ("sow.pdf", SOW)).json()["uploads"][0]
    real = gateway.analyze

    def change_then_analyze(*args):
        if change == "upload":
            r = _upload(client, auth_headers, opp_id, ("terms.pdf", TERMS))
        else:
            r = client.delete(
                f"/opportunities/{opp_id}/documents/{upload['id']}", headers=auth_headers
            )
        assert r.status_code == 200, r.text
        return real(*args)

    monkeypatch.setattr(gateway, "analyze", change_then_analyze)
    url = f"/opportunities/{opp_id}/analysis"
    assert client.get(url, headers=auth_headers).status_code == 200
    assert _count(Analysis, opp_id) == 0
    monkeypatch.setattr(gateway, "analyze", real)
    assert client.get(url, headers=auth_headers).status_code == 200
    assert _count(Analysis, opp_id) == 1


# --- source_url and migration ------------------------------------------------------


def test_source_url_on_cached_and_fresh_summaries(client, auth_headers, make_opp):
    from app.routes.opportunities import _clean

    url = "https://sam.gov/opp/X/view"
    for stored, served in ((url, url), ("", None)):
        opp_id = make_opp(source_url=stored)
        r = client.get(f"/opportunities/{opp_id}", headers=auth_headers)
        assert r.json()["source_url"] == served
        fresh = {"id": "X", "title": "t", "agency": "a", "_source_url": stored}
        assert _clean([fresh])[0].source_url == served


def test_migration_0013_round_trips_on_sqlite(tmp_path):
    url = f"sqlite:///{tmp_path / 'm.db'}"

    def alembic(*args):
        subprocess.run(
            [sys.executable, "-m", "alembic", *args],
            cwd=Path(__file__).resolve().parent.parent,
            env={**os.environ, "DATABASE_URL": url},
            check=True, capture_output=True,
        )

    engine = sa.create_engine(url)
    alembic("upgrade", "head")
    with engine.begin() as c:
        c.execute(sa.text(
            "INSERT INTO source_sections (document_id, ref, heading, text, page, position, upload_id)"
            " VALUES (1, 'A', '', 'notice', 1, 0, NULL), (1, 'B', '', 'upload', 1, 1, 7)"
        ))
    alembic("downgrade", "0012_pipeline_stages")
    with engine.connect() as c:
        assert c.execute(sa.text("SELECT ref FROM source_sections")).scalars().all() == ["A"]
    assert not sa.inspect(engine).has_table("uploaded_documents")
    alembic("upgrade", "head")
    assert "upload_id" in {c["name"] for c in sa.inspect(engine).get_columns("source_sections")}
    engine.dispose()


def _post(client, headers, opp_id, *bodies):
    files = [("files", (f"{i}.pdf", b, "application/pdf")) for i, b in enumerate(bodies)]
    return client.post(f"/opportunities/{opp_id}/documents", headers=headers, files=files)


def test_an_upload_may_exceed_the_json_body_cap(client, auth_headers, make_opp):
    big = SOW + b"\n%" + b"x" * (2 * 1024 * 1024)
    assert _post(client, auth_headers, make_opp(), big).status_code == 200


def test_each_uploaded_file_spends_the_daily_upload_budget(client, auth_headers, make_opp, monkeypatch):
    from app import config

    monkeypatch.setattr(config, "USER_DAILY_UPLOADS", 2)
    opp_id = make_opp()
    assert _post(client, auth_headers, opp_id, SOW, TERMS).status_code == 200
    assert _post(client, auth_headers, opp_id, _pdf("SECTION C\nA third file.")).status_code == 429


def test_a_busy_parser_answers_503(client, auth_headers, make_opp, monkeypatch):
    import threading

    from app import config
    from app.services import limits

    full = threading.BoundedSemaphore(1)
    full.acquire()
    monkeypatch.setattr(limits, "_upload_slots", full)
    monkeypatch.setattr(config, "UPLOAD_SLOT_WAIT_S", 0.01)
    assert _post(client, auth_headers, make_opp(), SOW).status_code == 503
