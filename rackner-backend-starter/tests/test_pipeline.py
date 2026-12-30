"""Pipeline: a saved opportunity carries a capture stage and a note."""

from __future__ import annotations

from app.database import SessionLocal
from app.models import Opportunity


def _seed(oid: str) -> str:
    db = SessionLocal()
    try:
        if db.get(Opportunity, oid) is None:
            db.add(Opportunity(id=oid, title="Pipeline target", agency="DoD"))
            db.commit()
    finally:
        db.close()
    return oid


def _entry(client, auth_headers, oid):
    return next(e for e in client.get("/pipeline", headers=auth_headers).json() if e["opportunity_id"] == oid)


def test_starred_opportunity_enters_as_watching(client, auth_headers):
    oid = _seed("PL-STAR")
    client.put(f"/profile/bookmarks/{oid}", headers=auth_headers)
    assert _entry(client, auth_headers, oid)["stage"] == "watching"
    client.delete(f"/profile/bookmarks/{oid}", headers=auth_headers)


def test_patch_saves_moves_and_notes(client, auth_headers):
    oid = _seed("PL-MOVE")
    r = client.patch(f"/pipeline/{oid}", json={"stage": "pursuing"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert oid in client.get("/profile/bookmarks", headers=auth_headers).json(), "tracking implies saved"

    client.patch(f"/pipeline/{oid}", json={"note": "Teaming call with Beacon Fri"}, headers=auth_headers)
    entry = _entry(client, auth_headers, oid)
    assert entry["stage"] == "pursuing", "a note-only patch keeps the stage"
    assert entry["note"] == "Teaming call with Beacon Fri"
    client.delete(f"/profile/bookmarks/{oid}", headers=auth_headers)


def test_bad_stage_and_unknown_opportunity_are_rejected(client, auth_headers):
    oid = _seed("PL-BAD")
    assert client.patch(f"/pipeline/{oid}", json={"stage": "maybe"}, headers=auth_headers).status_code == 422
    assert client.patch("/pipeline/NOPE-404", json={"stage": "watching"}, headers=auth_headers).status_code == 404


def test_peeking_at_a_tracked_notice_spends_nothing(client, auth_headers, monkeypatch):
    """The Overview and Pipeline load every tracked notice. Opening them all
    for real would start an AI analysis and a SAM call for each one."""
    from app.database import SessionLocal
    from app.models import Opportunity
    from app.routes import opportunities

    db = SessionLocal()
    try:
        db.merge(Opportunity(id="PEEK-1", title="Peek", agency="DoD", description="text"))
        db.commit()
    finally:
        db.close()
    spent = []
    monkeypatch.setattr(opportunities, "warm_analysis", lambda *a, **k: spent.append("analysis"))
    monkeypatch.setattr(opportunities, "_fill_resource_links", lambda *a, **k: spent.append("sam"))
    monkeypatch.setattr(opportunities.samgov, "get_opportunity", lambda *a, **k: spent.append("sam"))
    monkeypatch.setattr(opportunities.config, "ANALYSIS_PREWARM", True)

    r = client.get("/opportunities/PEEK-1?peek=true", headers=auth_headers)
    assert r.status_code == 200 and r.json()["title"] == "Peek"
    assert client.get("/opportunities/PEEK-NONE?peek=true", headers=auth_headers).status_code == 404
    assert spent == []

    client.get("/opportunities/PEEK-1", headers=auth_headers)
    assert "analysis" in spent, "really opening it still prepares the analysis"
