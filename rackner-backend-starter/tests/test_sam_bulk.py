"""SAM bulk extract: search, detail and contacts without spending SAM quota.

The daily public extract (services/sam_bulk) replaces live SAM search. While
an import is fresh, search must make ZERO SAM calls and match description
text; a detail view spends exactly one call, once, for attachment links; and
contacts come from the stored row. A stalled import falls back to live search.
"""

from __future__ import annotations

import csv
import datetime
import io

import pytest

from app import config
from app.database import SessionLocal
from app.models import Opportunity, SearchFetch
from app.routes import opportunities as opp_routes
from app.services import sam_bulk, samgov

FIELDS = [
    "NoticeId", "Title", "Sol#", "Department/Ind.Agency", "Office", "PostedDate",
    "Type", "Active", "ResponseDeadLine", "NaicsCode", "SetASide",
    "PrimaryContactTitle", "PrimaryContactFullname", "PrimaryContactEmail",
    "PrimaryContactPhone", "Link", "Description",
]


def _row(nid: str, **overrides) -> dict:
    row = {
        "NoticeId": nid,
        "Title": f"Bulk notice {nid}",
        "Sol#": f"SOL-{nid}",
        "Department/Ind.Agency": "DEPT OF DEFENSE",
        "Office": "W072 ENDIST CHICAGO",
        "PostedDate": "2026-10-01 12:00:00",
        "Type": "Solicitation",
        "Active": "Yes",
        "ResponseDeadLine": "",
        "NaicsCode": "541512",
        "SetASide": "",
        "PrimaryContactTitle": "",
        "PrimaryContactFullname": "",
        "PrimaryContactEmail": "",
        "PrimaryContactPhone": "",
        "Link": f"https://sam.gov/workspace/contract/opp/{nid}/view",
        "Description": "routine office supplies",
    }
    row.update(overrides)
    return row


def _import(*rows: dict) -> int:
    buf = io.StringIO()
    writer = csv.DictWriter(buf, fieldnames=FIELDS)
    writer.writeheader()
    writer.writerows(rows)
    buf.seek(0)
    db = SessionLocal()
    try:
        return sam_bulk.import_csv(db, buf)
    finally:
        db.close()


@pytest.fixture()
def sam(monkeypatch):
    """Count every SAM API call. MIN_ROWS=1 so tiny fixture files count as a
    complete extract."""
    calls = {"search": 0, "detail": 0, "description": 0}

    def fake_search(query, kinds=None, limit=25, **kw):
        calls["search"] += 1
        return []

    def fake_detail(notice_id, **kw):
        calls["detail"] += 1
        return {"id": notice_id, "_resource_links": ["https://sam.gov/files/sow.pdf"]}

    def fake_description(url):
        calls["description"] += 1
        return ""

    monkeypatch.setattr(sam_bulk, "MIN_ROWS", 1)
    monkeypatch.setattr(samgov, "search", fake_search)
    monkeypatch.setattr(samgov, "get_opportunity", fake_detail)
    monkeypatch.setattr(samgov, "fetch_description", fake_description)
    monkeypatch.setattr(samgov, "is_configured", lambda: True)
    yield calls
    db = SessionLocal()
    try:
        for row in db.query(Opportunity).filter(Opportunity.id.like("BULK-%")):
            db.delete(row)  # ORM cascade clears contacts/documents too
        db.commit()
    finally:
        db.close()


def test_to_summary_maps_servable_rows_and_skips_the_rest():
    s = sam_bulk.to_summary(
        _row(
            "BULK-MAP",
            Type="Combined Synopsis/Solicitation",
            ResponseDeadLine="2026-11-06T15:00:00-06:00",
            PrimaryContactFullname="Sample Officer",
            PrimaryContactEmail="officer@example.mil",
        )
    )
    assert s["kind"] == "solicitation"
    assert s["agency"] == "Dept Of Defense"
    assert s["close_date"] == "2026-11-06"
    assert s["_posted_date"] == "2026-10-01"
    assert s["_point_of_contact"] == [
        {
            "type": "primary",
            "fullName": "Sample Officer",
            "title": "",
            "email": "officer@example.mil",
            "phone": "",
        }
    ]
    assert sam_bulk.to_summary(_row("BULK-X", Type="Sources Sought"))["kind"] == "sources_sought"
    assert sam_bulk.to_summary(_row("BULK-X", Type="Award Notice")) is None
    assert sam_bulk.to_summary(_row("BULK-X", Type="Justification")) is None
    assert sam_bulk.to_summary(_row("BULK-X", Active="No")) is None


def test_import_keeps_grounded_description_and_stamps_ledger(sam):
    db = SessionLocal()
    try:
        db.add(Opportunity(id="BULK-OLD", title="old", agency="x", description="API text"))
        db.commit()
    finally:
        db.close()

    assert _import(_row("BULK-OLD", Description="csv text"), _row("BULK-NEW", Description="csv text")) == 2

    db = SessionLocal()
    try:
        assert db.get(Opportunity, "BULK-OLD").description == "API text"
        new = db.get(Opportunity, "BULK-NEW")
        assert new.description == "csv text"
        assert new.point_of_contact == []  # captured: SAM lists none
        assert new.posted_date == datetime.date(2026, 10, 1)
        assert opp_routes._bulk_import_time(db) is not None
    finally:
        db.close()


def test_short_file_raises_and_never_marks_the_import_fresh(sam, monkeypatch):
    monkeypatch.setattr(sam_bulk, "MIN_ROWS", 5)
    with pytest.raises(RuntimeError):
        _import(_row("BULK-A"), _row("BULK-B"))
    db = SessionLocal()
    try:
        assert db.query(SearchFetch).filter_by(query_key=sam_bulk.LEDGER_KEY).count() == 0
    finally:
        db.close()


def test_bulk_search_spends_no_quota_and_matches_descriptions(client, auth_headers, sam):
    _import(
        _row("BULK-T", Title="Kubernetes platform support"),
        _row("BULK-D", Title="Facilities upkeep", Description="Requires Kubernetes expertise"),
        _row("BULK-N", Title="Janitorial services"),
    )
    r = client.get("/opportunities/search?q=kubernetes&kinds=solicitation", headers=auth_headers)
    assert r.status_code == 200, r.text
    ids = [o["id"] for o in r.json()]
    assert set(ids) == {"BULK-T", "BULK-D"}
    assert sam["search"] == 0


def test_title_match_ranks_above_description_match(sam):
    # Title hit imported FIRST, so recency order alone would put it last.
    _import(
        _row("BULK-T", Title="Kubernetes platform support"),
        _row("BULK-D", Title="Facilities upkeep", Description="Requires Kubernetes expertise"),
    )
    db = SessionLocal()
    try:
        rows = opp_routes._cached_sam_rows(
            db,
            query="kubernetes",
            kinds=[],
            limit=10,
            seen_since=opp_routes._bulk_import_time(db),
        )
    finally:
        db.close()
    assert [r["id"] for r in rows] == ["BULK-T", "BULK-D"]


def test_archived_notices_drop_out_and_feed_is_newest_first(sam):
    _import(_row("BULK-GONE", PostedDate="2026-10-20 09:00:00"))
    _import(
        _row("BULK-OLDER", PostedDate="2026-09-01 09:00:00"),
        _row("BULK-NEWER", PostedDate="2026-10-15 09:00:00"),
    )
    db = SessionLocal()
    try:
        rows = opp_routes._cached_sam_rows(
            db, query="", kinds=[], limit=100, seen_since=opp_routes._bulk_import_time(db)
        )
    finally:
        db.close()
    ids = [r["id"] for r in rows if r["id"].startswith("BULK-")]
    assert ids == ["BULK-NEWER", "BULK-OLDER"], "archived notice must not be served"


def test_detail_spends_one_call_once_for_attachment_links(client, auth_headers, sam):
    _import(_row("BULK-DET"))
    for _ in range(2):
        r = client.get("/opportunities/BULK-DET", headers=auth_headers)
        assert r.status_code == 200, r.text
    assert sam["detail"] == 1
    assert sam["description"] == 0
    db = SessionLocal()
    try:
        assert db.get(Opportunity, "BULK-DET").resource_links == ["https://sam.gov/files/sow.pdf"]
    finally:
        db.close()


def test_contacts_come_from_the_import(client, auth_headers, sam):
    _import(
        _row(
            "BULK-POC",
            PrimaryContactFullname="Sample Officer",
            PrimaryContactEmail="officer@example.mil",
        )
    )
    r = client.get("/opportunities/BULK-POC/contact", headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["email"] == "officer@example.mil"
    assert sam["detail"] == 0


def test_stale_import_falls_back_to_live_search(client, auth_headers, sam):
    _import(_row("BULK-STALE"))
    db = SessionLocal()
    try:
        ledger = db.query(SearchFetch).filter_by(query_key=sam_bulk.LEDGER_KEY).one()
        ledger.fetched_at = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(
            hours=config.SAM_BULK_MAX_AGE_HOURS + 1
        )
        db.commit()
    finally:
        db.close()
    client.get("/opportunities/search?q=anything", headers=auth_headers)
    assert sam["search"] == 1


def test_values_postgres_would_reject_are_made_safe(sam):
    long = _row(
        "BULK-LONG", Title="T" * 1500, NaicsCode="5" * 30, Description="a\x00b", Link="https://sam.gov/" + "x" * 1000,
        **{"Sol#": "S" * 400},
    )
    assert _import(long, _row("BULK-AFTER")) == 2
    db = SessionLocal()
    try:
        row = db.get(Opportunity, "BULK-LONG")
        assert (len(row.title), len(row.solicitation_number), len(row.naics)) == (1000, 255, 20)
        assert row.description == "ab"
        assert row.source_url == ""
    finally:
        db.close()
