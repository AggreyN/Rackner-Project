"""SAM.gov's daily public Contract Opportunities extract -> the opportunities table.

Why: our SAM API key is 10 calls/day and a higher tier needs a SAM role we
can't get. The public extract needs no key and no quota, and carries what
search, detail and contacts need — including the description TEXT (SAM caps
it near 32k chars) and the published contacts. It does NOT carry attachment
links: the detail route spends one API call per notice for those, the first
time someone opens it.

Run once a day (SAM regenerates the file overnight, ~210 MB):
    python -m app.services.sam_bulk              # download + import
    python -m app.services.sam_bulk extract.csv  # import a local copy

A completed import stamps the `sam-bulk-import` ledger row with the time it
STARTED. While that stamp is fresh (SAM_BULK_MAX_AGE_HOURS), search serves
only rows that import touched — archived notices drop out — and never calls
SAM. If the job stops running, search falls back to the live API by itself.

Field names below were read off the real file header (2026-10-27). The file
is Windows-1252, not UTF-8.
"""

from __future__ import annotations

import csv
import datetime
import io
import logging
import sys
import tempfile
from typing import IO, Iterable

import requests
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Opportunity, SearchFetch
from app.services import samgov

log = logging.getLogger(__name__)

URL = (
    "https://sam.gov/api/prod/fileextractservices/v1/api/download/"
    "Contract%20Opportunities/datagov/ContractOpportunitiesFullCSV.csv?privacy=Public"
)
ENCODING = "cp1252"
LEDGER_KEY = "sam-bulk-import"
BATCH = 1000
# A real extract holds tens of thousands of servable notices. Far fewer means
# a truncated or error-page download, and stamping the ledger then would hide
# every notice the bad file missed.
MIN_ROWS = 1000


def to_summary(row: dict) -> dict | None:
    """One CSV row -> the shape samgov.to_summary produces, or None for rows
    search never serves (inactive, award notices, J&As, surplus sales...)."""
    kind = samgov._KIND_BY_TYPE.get((row.get("Type") or "").strip().lower())
    if kind is None or row.get("Active") != "Yes" or not row.get("NoticeId"):
        return None
    close = samgov._parse_date(row.get("ResponseDeadLine"))
    posted = samgov._parse_date(row.get("PostedDate"))
    contacts = [
        {
            "type": role,
            "fullName": row.get(f"{prefix}ContactFullname") or "",
            "title": row.get(f"{prefix}ContactTitle") or "",
            "email": row.get(f"{prefix}ContactEmail") or "",
            "phone": row.get(f"{prefix}ContactPhone") or "",
        }
        for prefix, role in (("Primary", "primary"), ("Secondary", "secondary"))
        if row.get(f"{prefix}ContactEmail") or row.get(f"{prefix}ContactFullname")
    ]
    summary = {
        "id": row["NoticeId"],
        "title": (row.get("Title") or "").strip(),
        # Title-cased like the API path, so lifecycle agency matching and the
        # cards look the same whichever source a row came from.
        "agency": (row.get("Department/Ind.Agency") or "").title(),
        "office": (row.get("Office") or "").title() or None,
        "solicitation_number": row.get("Sol#") or None,
        "naics": row.get("NaicsCode") or None,
        "set_aside": row.get("SetASide") or row.get("SetASideCode") or None,
        "kind": kind,
        "description": (row.get("Description") or "").strip(),
        "close_date": close.isoformat() if close else None,
        "_posted_date": posted.isoformat() if posted else None,
        "_source_url": row.get("Link") or "",
        "_point_of_contact": contacts,
    }
    # Postgres rejects an over-long value, and one bad row would stop the whole
    # import every day until SAM fixed it.
    for field in ("title", "agency", "office", "solicitation_number", "naics", "set_aside"):
        if summary[field]:
            summary[field] = summary[field][: Opportunity.__table__.c[field].type.length]
    if len(summary["_source_url"]) > Opportunity.__table__.c.source_url.type.length:
        summary["_source_url"] = ""  # a cut-off link is worse than none
    return summary


def _upsert(db: Session, batch: dict[str, dict]) -> int:
    # One row writer for every source, so bulk rows can't drift from API rows.
    from app.routes.opportunities import _assign_row_fields

    existing = {
        r.id: r
        for r in db.scalars(select(Opportunity).where(Opportunity.id.in_(list(batch))))
    }
    for oid, s in batch.items():
        row = existing.get(oid)
        if row is None:
            row = Opportunity(id=oid)
            db.add(row)
        elif row.description:
            # Keep the text a built document / analysis was grounded in (the
            # API's description is also the uncapped one).
            s = {**s, "description": ""}
        _assign_row_fields(row, s)
        row.point_of_contact = s["_point_of_contact"]  # [] = SAM lists none
    db.commit()
    return len(batch)


def import_csv(db: Session, lines: Iterable[str]) -> int:
    """Upsert every servable row; mark the import fresh only after a full,
    sane file. Returns the number of notices imported."""
    started = datetime.datetime.now(datetime.timezone.utc)
    csv.field_size_limit(sys.maxsize)  # one oversized field must not kill the daily job
    count = 0
    batch: dict[str, dict] = {}  # keyed by id: a repeated notice can't double-insert
    for row in csv.DictReader(line.replace("\x00", "") for line in lines):
        s = to_summary(row)
        if s:
            batch[s["id"]] = s
        if len(batch) >= BATCH:
            count += _upsert(db, batch)
            batch = {}
    if batch:
        count += _upsert(db, batch)
    if count < MIN_ROWS:
        raise RuntimeError(
            f"SAM extract had only {count} servable notices; not marking the import fresh"
        )
    ledger = db.scalar(select(SearchFetch).where(SearchFetch.query_key == LEDGER_KEY))
    if ledger is None:
        db.add(SearchFetch(query_key=LEDGER_KEY, fetched_at=started))
    else:
        ledger.fetched_at = started
    db.commit()
    return count


def download(dest: IO[bytes]) -> None:
    """Stream the extract to `dest`. requests/urllib3 raise on a short read,
    and MIN_ROWS catches an error page served as 200."""
    with requests.get(URL, stream=True, timeout=(10, 120)) as resp:
        resp.raise_for_status()
        for chunk in resp.iter_content(1 << 20):
            dest.write(chunk)


def main(argv: list[str]) -> int:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    from app.database import SessionLocal

    db = SessionLocal()
    try:
        if argv:
            with open(argv[0], encoding=ENCODING, errors="replace", newline="") as f:
                count = import_csv(db, f)
        else:
            with tempfile.TemporaryFile() as raw:
                download(raw)
                raw.seek(0)
                count = import_csv(
                    db, io.TextIOWrapper(raw, encoding=ENCODING, errors="replace", newline="")
                )
    finally:
        db.close()
    log.info("imported %d SAM notices", count)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
