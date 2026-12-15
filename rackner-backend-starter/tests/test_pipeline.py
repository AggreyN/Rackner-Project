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
