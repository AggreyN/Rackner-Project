"""Opportunity search, suggestions and detail.

    GET /opportunities/search?q=&kinds=&expiring_from=&expiring_to=
    GET /opportunities/suggested?kinds=&expiring_from=&expiring_to=
    GET /opportunities/{id}

These are what make the rest of the app reachable: /analysis and /document both
need an Opportunity row, and this is what creates them. Results are upserted
into the cache so a later detail request doesn't depend on the upstream still
being available.

Two sources behind one shape. Live notices come from SAM.gov; `expiring_award`
rows come from USAspending's recompete radar. `kinds` decides which are
queried, so asking only for expiring awards costs no SAM call and vice versa.

Filtering is server-side by contract — the recompete radar spans the whole
award set and cannot be paged into the browser.
"""

from __future__ import annotations

import datetime
import logging
import threading
import time

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, status
from sqlalchemy import case, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import config
from app.deps import current_user, ensure_visible, get_db
from app.llm import gateway
from app.models import Analysis as AnalysisModel
from app.models import FitEstimate, SearchFetch
from app.models import LifecycleProfile as LifecycleProfileModel
from app.models import Opportunity, User
from app.routes.analysis import warm_analysis
from app.schemas import OpportunitySummary
from app.services import fit, limits, sam_bulk, samgov, usaspending
from app.services.http import UpstreamError

log = logging.getLogger(__name__)

router = APIRouter(tags=["opportunities"])

SAM_KINDS = {"solicitation", "presolicitation", "sources_sought", "baa"}


def _fail(exc: UpstreamError) -> HTTPException:
    """Upstream trouble becomes a 503 naming the service — never a silent
    empty list, which the UI would render as 'nothing exists'."""
    return HTTPException(
        status.HTTP_503_SERVICE_UNAVAILABLE,
        f"{exc.service} is unavailable right now. {exc.detail}",
    )


def _spend_sam_call(user_id: int) -> None:
    """Charge one live SAM lookup to the user. Raised as UpstreamError so every
    caller degrades exactly as it does when SAM itself is out of quota."""
    if not limits.allow(user_id, "sam", config.USER_DAILY_SAM_CALLS):
        raise UpstreamError(samgov.SERVICE, "Your daily live-lookup limit is reached.")


def _parse_kinds(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [k.strip() for k in raw.split(",") if k.strip()]


def _lifecycle(db: Session, user: User) -> dict | None:
    row = db.scalar(
        select(LifecycleProfileModel)
        .where(LifecycleProfileModel.user_id == user.id)
        .order_by(LifecycleProfileModel.updated_at.desc())
    )
    if row is None:
        return None
    return {
        "capabilities": row.capabilities or [],
        "naics_codes": row.naics_codes or [],
        "target_agencies": row.target_agencies or [],
        "set_asides": row.set_aside_status or [],
    }


def _upsert_row(db: Session, s: dict) -> None:
    row = db.get(Opportunity, s["id"])
    if row is None:
        row = Opportunity(id=s["id"])
        db.add(row)
    _assign_row_fields(row, s)


def _cache(db: Session, summaries: list[dict]) -> None:
    """Upsert by id so detail/analysis work after the search that found them."""
    for s in summaries:
        if not s.get("id") or s.get("_replayed"):
            # Replayed rows came FROM this cache — re-upserting would bump
            # fetched_at on zero-cost reads and corrupt freshness semantics.
            continue
        _upsert_row(db, s)
    try:
        db.commit()
    except IntegrityError:
        # Two identical searches raced the same INSERTs. Retry once with the
        # FULL upsert — a minimal insert here left husk rows (blank agency,
        # wrong kind, no expiry: audit-2 finding).
        db.rollback()
        for s in summaries:
            if not s.get("id") or s.get("_replayed"):
                continue
            _upsert_row(db, s)
        db.commit()


def _assign_row_fields(row: Opportunity, s: dict) -> None:
    row.title = s.get("title") or ""
    row.agency = s.get("agency") or ""
    row.office = s.get("office")
    row.solicitation_number = s.get("solicitation_number")
    row.naics = s.get("naics")
    row.set_aside = s.get("set_aside")
    row.kind = s.get("kind") or "solicitation"
    # Only set when present: cache-replayed summaries don't carry the
    # internal key, and blanking a stored URL on every replay loses data.
    if s.get("_source_url"):
        row.source_url = s["_source_url"]
    row.est_value = s.get("est_value")
    row.incumbent = s.get("incumbent")
    row.current_award_value = s.get("current_award_value")
    for field, key in (("close_date", "close_date"), ("expiry_date", "expiry_date")):
        raw = s.get(key)
        setattr(row, field, datetime.date.fromisoformat(raw) if raw else None)
    # Only overwrite a stored description with a non-empty one: the search
    # payload has none, and blanking it would destroy the grounding text a
    # previous detail fetch already stored.
    if s.get("description"):
        row.description = s["description"]
    # Same guard for attachment links: cached-row fallbacks don't carry the
    # key, and blanking links would orphan an already-built full document.
    if s.get("_resource_links"):
        row.resource_links = s["_resource_links"]
    if s.get("_posted_date"):
        row.posted_date = datetime.date.fromisoformat(s["_posted_date"])
    if s.get("_point_of_contact"):
        row.point_of_contact = s["_point_of_contact"]
    # A live fetch that returns this row makes it fresh NOW — without this
    # the dashboard replay's freshness-window filter dropped rows a live
    # refresh had just paid for (audit 2026-08-19).
    row.fetched_at = datetime.datetime.now(datetime.timezone.utc)


def _to_summary(row: Opportunity, today: datetime.date | None = None) -> dict:
    """Cached row -> OpportunitySummary. The two derived fields are computed at
    serialization, never stored, so they can't go stale in the database."""
    today = today or datetime.date.today()
    months = (
        round((row.expiry_date - today).days / 30.44) if row.expiry_date else None
    )
    return {
        "id": row.id,
        "title": row.title,
        "agency": row.agency,
        "office": row.office,
        "solicitation_number": row.solicitation_number,
        "naics": row.naics,
        "set_aside": row.set_aside,
        "kind": row.kind,
        "description": row.description or "",
        "close_date": row.close_date.isoformat() if row.close_date else None,
        "days_to_close": (row.close_date - today).days if row.close_date else None,
        "est_value": row.est_value,
        "incumbent": row.incumbent,
        "fit_score": None,
        "expiry_date": row.expiry_date.isoformat() if row.expiry_date else None,
        "months_to_expiry": months,
        "current_award_value": (
            float(row.current_award_value) if row.current_award_value is not None else None
        ),
        # Derived from the award key (the row id), so cached rows need no column.
        "vehicle_piid": (
            usaspending.vehicle_piid(row.id) if row.kind == "expiring_award" else None
        ),
        "vehicle_name": None,
        "source_url": row.source_url or None,
    }


def _clean(summaries: list[dict]) -> list[OpportunitySummary]:
    """Drop the internal underscore keys before they reach the wire. Freshly
    fetched rows carry their URL only as `_source_url`; cached ones already
    have `source_url`."""
    return [
        OpportunitySummary(
            **{
                "source_url": s.get("_source_url") or None,
                **{k: v for k, v in s.items() if not k.startswith("_")},
            }
        )
        for s in summaries
    ]


def _row_recently_fetched(row: Opportunity) -> bool:
    """A notice with a GENUINELY empty description used to refetch SAM (2
    calls) on every detail view forever. Keyed off description_fetched_at —
    the record of an actual DETAIL attempt. (Keying off fetched_at, which any
    search bumps, blocked the crucial FIRST detail fetch of freshly searched
    rows: audit-2 regression.)"""
    fetched = row.description_fetched_at
    if fetched is None:
        return False
    if fetched.tzinfo is None:  # SQLite round-trips naive datetimes
        fetched = fetched.replace(tzinfo=datetime.timezone.utc)
    age = datetime.datetime.now(datetime.timezone.utc) - fetched
    return age.total_seconds() < config.SAM_SEARCH_TTL_HOURS * 3600


def _sam_query_key(query: str, sam_kinds: list[str] | None) -> str:
    """Bounded ledger key: sha256 of the normalized (query, kinds).

    Hashed because the raw query is user-controlled and unbounded — a long
    query overflowing the column would 500 AFTER the live call burned quota,
    and repeat forever since the ledger never stamps.
    """
    import hashlib

    kinds_part = ",".join(sorted(set(sam_kinds))) if sam_kinds else "all"
    raw = f"{(query or '').strip().lower()}|{kinds_part}"
    return hashlib.sha256(raw.encode()).hexdigest()


def _ledger_is_fresh(db: Session, key: str) -> bool:
    row = db.scalar(select(SearchFetch).where(SearchFetch.query_key == key))
    if row is None or row.fetched_at is None:
        return False
    fetched = row.fetched_at
    if fetched.tzinfo is None:  # SQLite round-trips naive datetimes
        fetched = fetched.replace(tzinfo=datetime.timezone.utc)
    age = datetime.datetime.now(datetime.timezone.utc) - fetched
    return age.total_seconds() < config.SAM_SEARCH_TTL_HOURS * 3600


def _sam_fetch_is_fresh(db: Session, query: str, sam_kinds: list[str] | None) -> bool:
    return _ledger_is_fresh(db, _sam_query_key(query, sam_kinds))


def _bulk_import_time(db: Session) -> datetime.datetime | None:
    """When the last completed SAM bulk import started, if it is still fresh.

    Not None = the imported extract IS the SAM catalog: search serves it and
    never calls SAM. A stalled import job ages out and live search resumes.
    """
    row = db.scalar(select(SearchFetch).where(SearchFetch.query_key == sam_bulk.LEDGER_KEY))
    if row is None or row.fetched_at is None:
        return None
    started = row.fetched_at
    if started.tzinfo is None:  # SQLite round-trips naive datetimes
        started = started.replace(tzinfo=datetime.timezone.utc)
    age = datetime.datetime.now(datetime.timezone.utc) - started
    return started if age.total_seconds() < config.SAM_BULK_MAX_AGE_HOURS * 3600 else None


def _fill_resource_links(db: Session, row: Opportunity, user_id: int) -> None:
    """The bulk extract carries no attachment links, so spend ONE SAM call the
    first time a notice is opened — the only quota a bulk-fed notice needs.
    None = never asked; [] = asked, SAM lists none. A failed call (quota
    spent) leaves None so a later view retries."""
    if (
        row.resource_links is not None
        or row.owner_id is not None
        or row.kind == "expiring_award"
        or not samgov.is_configured()
    ):
        return
    try:
        _spend_sam_call(user_id)
        fetched = samgov.get_opportunity(row.id)
    except UpstreamError as exc:
        log.info("attachment links for %s unavailable (%s); retry on a later view", row.id, exc.detail)
        return
    row.resource_links = (fetched or {}).get("_resource_links") or []
    db.commit()


# Fetched and cached per recompete search whatever the caller's limit, so the
# Overview and the Recompetes page share one fetch. One AI scoring call covers
# a page this long (config.FIT_PRESCREEN_MAX_ROWS).
_RADAR_ROWS = 60

# One recompete fetch at a time, and none for a while after a failure, instead
# of retrying on every page load. "*" pauses every search (USAspending refused
# us); otherwise only the search that failed.
# shortcut: per process, move to the ledger table if many workers are run.
_awards_lock = threading.Lock()
_AWARDS_WAIT_S = 20
_AWARDS_PAUSE_S = 600
_awards_paused: dict[str, float] = {}


def _fetch_awards(db: Session, key: str, **search) -> list[dict]:
    db.rollback()  # hold no connection while waiting; re-read the ledger after
    if not _awards_lock.acquire(timeout=_AWARDS_WAIT_S):
        raise UpstreamError("USAspending.gov", "Another search is still running.")
    try:
        if _ledger_is_fresh(db, key):
            cached = _replay_awards(db, key)
            if cached is not None:
                return cached  # another request fetched it while we waited
        now = time.monotonic()
        for paused in [k for k, until in _awards_paused.items() if until <= now]:
            del _awards_paused[paused]
        if "*" in _awards_paused or key in _awards_paused:
            raise UpstreamError("USAspending.gov", "A recent request failed; retrying soon.")
        db.rollback()
        try:
            awards = usaspending.expiring_awards(limit=_RADAR_ROWS, **search)
        except UpstreamError as exc:
            refused = exc.detail.startswith(("HTTP 403", "HTTP 429"))
            _awards_paused["*" if refused else key] = time.monotonic() + _AWARDS_PAUSE_S
            # What did arrive feeds the fallback, which reads newest first: save
            # the best row last.
            _cache(db, exc.partial[::-1])
            raise
        _cache(db, awards)
        _ledger_stamp(db, key, [a["id"] for a in awards])
        return awards
    finally:
        _awards_lock.release()


def _usaspending_key(from_m: int, to_m: int, keyword: str | None, lifecycle: dict | None) -> str:
    """Everything that changes which awards come back, or their order."""
    import hashlib
    import json

    raw = json.dumps(["usaspending", from_m, to_m, (keyword or "").lower(), lifecycle], sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()


def _replay_awards(db: Session, key: str) -> list[dict] | None:
    """The awards this exact search last returned, in order. None = never ran."""
    ledger = db.scalar(select(SearchFetch).where(SearchFetch.query_key == key))
    if ledger is None or ledger.result_ids is None:
        return None
    rows = {
        r.id: r
        for r in db.scalars(select(Opportunity).where(Opportunity.id.in_(ledger.result_ids)))
    }
    # _replayed: already cached, so _cache must not re-stamp them.
    today = datetime.date.today()
    return [
        {**_to_summary(rows[i]), "_replayed": True}
        for i in ledger.result_ids
        # A long outage replays old results: drop contracts that have since ended.
        if i in rows and rows[i].expiry_date and rows[i].expiry_date >= today
    ]


def _cached_award_rows(
    db: Session, from_m: int, to_m: int, limit: int, codes: list[str] | None
) -> list[dict]:
    """Cached awards that meet the search's own rules: the last resort when
    USAspending is down and this exact search has never run. No `codes` means
    every industry (a keyword search)."""
    today = datetime.date.today()
    rows = db.scalars(
        select(Opportunity)
        .where(
            Opportunity.owner_id.is_(None),
            Opportunity.kind == "expiring_award",
            Opportunity.expiry_date.is_not(None),
            Opportunity.current_award_value >= config.RECOMPETE_MIN_VALUE,
            *([or_(*(Opportunity.naics.startswith(c) for c in codes))] if codes else []),
        )
        .order_by(Opportunity.fetched_at.desc())
        .limit(500)
    ).all()
    out: list[dict] = []
    for row in rows:
        months = round((row.expiry_date - today).days / 30.44)
        if from_m <= months <= to_m:
            summary = _to_summary(row)
            summary["_replayed"] = True  # already cached; _cache must not re-stamp
            out.append(summary)
            if len(out) >= limit:
                break
    return out


def _record_sam_fetch(db: Session, query: str, sam_kinds: list[str] | None) -> None:
    key = _sam_query_key(query, sam_kinds)
    now = datetime.datetime.now(datetime.timezone.utc)
    _ledger_stamp(db, key)


def _ledger_stamp(db: Session, key: str, result_ids: list[str] | None = None) -> None:
    now = datetime.datetime.now(datetime.timezone.utc)
    row = db.scalar(select(SearchFetch).where(SearchFetch.query_key == key))
    if row is None:
        row = SearchFetch(query_key=key, fetched_at=now, result_ids=result_ids)
        db.add(row)
    else:
        row.fetched_at = now
        row.result_ids = result_ids
    try:
        db.commit()
    except IntegrityError:
        db.rollback()  # concurrent request recorded the same key — equally fresh


def _runway_ok(row: dict, today: datetime.date | None = None) -> bool:
    """Kaliza's runway floor: a notice closing sooner than SAM_MIN_RUNWAY_DAYS
    is not actionable — filtered before scoring and before persisting.
    Dateless notices (the common Sources Sought shape) are kept; the recompete
    radar and imported opportunities never pass through this predicate."""
    if config.SAM_MIN_RUNWAY_DAYS <= 0:
        return True
    close = row.get("close_date")
    if not close:
        return True
    if isinstance(close, str):
        try:
            close = datetime.date.fromisoformat(close[:10])
        except ValueError:
            return True  # unparseable — keep rather than silently hide
    today = today or datetime.date.today()
    return close >= today + datetime.timedelta(days=config.SAM_MIN_RUNWAY_DAYS)


def _cached_sam_rows(
    db: Session,
    *,
    query: str,
    kinds: list[str],
    limit: int,
    apply_runway_floor: bool = True,
    seen_since: datetime.datetime | None = None,
) -> list[dict]:
    """Serve SAM rows from the cache: the bulk-extract search, the
    freshness-window replay AND the SAM-down fallback.

    `seen_since` (bulk mode) keeps only rows the latest import touched, so
    notices SAM has archived drop out. Query matches rank title hits above
    description hits; the empty-query feed is newest-posted first.

    Matching is per-WORD (any token hits title/description/solicitation
    number, wildcards escaped) — SAM's own full-text search is looser than a
    literal phrase match, and an over-narrow replay would fabricate empty
    result pages. Notices already past their close date are excluded: serving
    a dead deadline from cache is worse than serving nothing. Empty-query
    replays (the dashboard) are limited to rows fetched inside the freshness
    window, so one user's old niche searches don't become everyone's feed.
    """
    # No explicit kinds -> mirror the live default (_DEFAULT_PTYPE o,k,r):
    # solicitation + sources_sought. Serving broader kinds from cache than the
    # live fetch returns made identical consecutive searches flip-flop
    # (review finding). Presolicitation/baa stay reachable by explicit filter.
    wanted = [k for k in kinds if k in SAM_KINDS] or ["solicitation", "sources_sought"]
    today = datetime.date.today()
    # Runway floor: with SAM_MIN_RUNWAY_DAYS=0 this degrades to exactly the
    # old closed-notice exclusion (close_date >= today). Dateless rows stay.
    # apply_runway_floor=False keeps only the closed-notice exclusion — used
    # to tell "nothing cached for this query" from "cached but all floored".
    floor = max(config.SAM_MIN_RUNWAY_DAYS, 0) if apply_runway_floor else 0
    cutoff = today + datetime.timedelta(days=floor)
    stmt = select(Opportunity).where(
        Opportunity.owner_id.is_(None),  # imported docs are private, never listed
        Opportunity.kind.in_(wanted),
        (Opportunity.close_date.is_(None)) | (Opportunity.close_date >= cutoff),
    )
    if seen_since is not None:
        stmt = stmt.where(Opportunity.fetched_at >= seen_since)
    if query:
        words = [w for w in query.split() if len(w) >= 3] or [query.strip()]
        clauses = []
        rank = None
        for word in words:
            needle = "%" + word.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
            in_title = Opportunity.title.ilike(needle, escape="\\")
            elsewhere = Opportunity.description.ilike(
                needle, escape="\\"
            ) | Opportunity.solicitation_number.ilike(needle, escape="\\")
            clauses.append(in_title | elsewhere)
            hit = case((in_title, 2), (elsewhere, 1), else_=0)
            rank = hit if rank is None else rank + hit
        combined = clauses[0]
        for clause in clauses[1:]:
            combined = combined | clause
        # shortcut: ILIKE scans every row (~77k in bulk mode, fine for one
        # team); move to Postgres full-text search if search gets slow.
        stmt = stmt.where(combined).order_by(rank.desc(), Opportunity.fetched_at.desc())
    else:
        if seen_since is None:
            window_start = datetime.datetime.now(datetime.timezone.utc) - datetime.timedelta(
                hours=config.SAM_SEARCH_TTL_HOURS
            )
            stmt = stmt.where(Opportunity.fetched_at >= window_start)
        stmt = stmt.order_by(
            Opportunity.posted_date.desc().nulls_last(), Opportunity.fetched_at.desc()
        )
    rows = db.scalars(stmt.limit(limit)).all()
    out = [_to_summary(row) for row in rows]
    for summary in out:
        summary["_replayed"] = True  # already cached; _cache must not re-stamp
    return out


def _collect(
    db: Session,
    *,
    user_id: int,
    query: str,
    kinds: list[str],
    expiring_from: int | None,
    expiring_to: int | None,
    limit: int,
    lifecycle: dict | None,
) -> list[dict]:
    """Query whichever sources the requested kinds imply — independently.

    One source being down must not blank the other (measured failure mode: a
    rate-limited SAM key 503'd the whole search while USAspending was
    healthy). Each source degrades on its own — SAM falls back to cached rows
    — and only when EVERY requested source produced nothing and at least one
    errored does the caller see a 503.
    """
    wants_expiring = (not kinds) or ("expiring_award" in kinds)
    wants_live = (not kinds) or bool(set(kinds) & SAM_KINDS)

    results: list[dict] = []
    failures: list[UpstreamError] = []

    if wants_live:
        sam_kinds = [k for k in kinds if k in SAM_KINDS] or None
        replayed = False
        bulk_since = _bulk_import_time(db)
        if bulk_since is not None:
            # The daily extract is the whole SAM catalog: zero quota, and
            # matches on description text, not just titles.
            results.extend(
                _cached_sam_rows(
                    db, query=query, kinds=kinds, limit=limit, seen_since=bulk_since
                )
            )
            replayed = True
        elif _sam_fetch_is_fresh(db, query, sam_kinds):
            # This query was asked live within the freshness window — the
            # cached rows ARE the answer. Zero SAM quota spent. If the replay
            # matcher finds nothing for a non-empty query (its ilike semantics
            # are narrower than SAM's), fall through to a live fetch rather
            # than serving a confident empty page.
            cached = _cached_sam_rows(db, query=query, kinds=kinds, limit=limit)
            if cached or not query:
                results.extend(cached)
                replayed = True
            elif _cached_sam_rows(
                db, query=query, kinds=kinds, limit=1, apply_runway_floor=False
            ):
                # Rows for this query ARE cached — every one just fails the
                # runway floor. That is a legitimately empty page, not an
                # ilike miss: falling through would burn a live SAM call on
                # every repeat of this query for the whole TTL.
                replayed = True
        if not replayed:
            try:
                # With the runway floor on, fetch a FULL page (one SAM call
                # costs the same regardless of limit): a small page could be
                # entirely near-close rows, leaving zero survivors.
                fetch_limit = 100 if config.SAM_MIN_RUNWAY_DAYS > 0 else limit
                _spend_sam_call(user_id)
                fetched = samgov.search(query, kinds=sam_kinds, limit=fetch_limit)
                # Persist the WHOLE page BEFORE the runway filter — the
                # freshness ledger's replay reads from the cache, and an
                # unpersisted page would make every repeat of this query a
                # fresh live call (review finding: quota burn). The floor is
                # a serve-time filter, never a cache filter; dateless notices
                # (the common Sources Sought shape) always survive it.
                _cache(db, fetched)
                results.extend([r for r in fetched if _runway_ok(r)][:limit])
                _record_sam_fetch(db, query, sam_kinds)
            except UpstreamError as exc:
                failures.append(exc)
                cached = _cached_sam_rows(db, query=query, kinds=kinds, limit=limit)
                if cached:
                    log.warning(
                        "%s unavailable (%s); serving %d cached solicitations",
                        exc.service,
                        exc.detail,
                        len(cached),
                    )
                    results.extend(cached)

    if wants_expiring:
        from_m = expiring_from if expiring_from is not None else 12
        to_m = expiring_to if expiring_to is not None else 18
        text = query.strip()
        keyword = text if len(text) >= usaspending.MIN_KEYWORD_CHARS else None
        usp_key = _usaspending_key(from_m, to_m, keyword, lifecycle)
        searched = keyword is not None  # did the source itself apply the query?
        expiring = _replay_awards(db, usp_key) if _ledger_is_fresh(db, usp_key) else None
        if expiring is None:
            try:
                expiring = _fetch_awards(
                    db,
                    usp_key,
                    from_months=from_m,
                    to_months=to_m,
                    keyword=keyword,
                    lifecycle=lifecycle,
                )
            except UpstreamError as exc:
                failures.append(exc)
                # Serve-stale, like the SAM path — an outage must not blank
                # the recompete radar.
                expiring = _replay_awards(db, usp_key)
                if expiring is None:
                    codes = None if keyword else usaspending.search_codes(lifecycle)
                    expiring = _cached_award_rows(db, from_m, to_m, 500, codes)
                    searched = False
        if text and not searched:
            needle = text.lower()
            expiring = [
                row
                for row in expiring
                if needle
                in " ".join(
                    str(row.get(field) or "")
                    for field in ("title", "description", "incumbent", "agency", "solicitation_number")
                ).lower()
            ]
        expiring = expiring[:limit]
        results.extend(expiring)

    if not results and failures:
        # Nothing from anywhere and at least one upstream is down — a clean
        # error beats an empty list the UI would render as "nothing exists".
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "; ".join(f"{f.service} is unavailable right now. {f.detail}" for f in failures),
        )
    return results


@router.get("/opportunities/search", response_model=list[OpportunitySummary])
def search_opportunities(
    q: str = Query("", description="free-text title search"),
    kinds: str | None = Query(None, description="comma-separated OpportunityKind list"),
    expiring_from: int | None = Query(None, description="months, expiring_award only"),
    expiring_to: int | None = Query(None, description="months, expiring_award only"),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[OpportunitySummary]:
    lifecycle = _lifecycle(db, user)
    results = _collect(
        db,
        user_id=user.id,
        query=q,
        kinds=_parse_kinds(kinds),
        expiring_from=expiring_from,
        expiring_to=expiring_to,
        limit=limit,
        lifecycle=lifecycle,
    )
    _cache(db, results)
    _apply_fit(db, user, results, lifecycle)
    return _clean(results)


@router.get("/opportunities/suggested", response_model=list[OpportunitySummary])
def suggested_opportunities(
    kinds: str | None = Query(None),
    expiring_from: int | None = Query(None),
    expiring_to: int | None = Query(None),
    limit: int = Query(25, ge=1, le=100),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> list[OpportunitySummary]:
    """Ranked against the user's lifecycle plan.

    With no plan on file this degrades to an unranked feed (every fit_score
    null) rather than erroring — a new user should still see the market.
    """
    lifecycle = _lifecycle(db, user)
    results = _collect(
        db,
        user_id=user.id,
        query="",
        kinds=_parse_kinds(kinds),
        expiring_from=expiring_from,
        expiring_to=expiring_to,
        limit=limit,
        lifecycle=lifecycle,
    )
    _cache(db, results)
    _apply_fit(db, user, results, lifecycle)
    return _clean(results)


def _apply_fit(db: Session, user: User, rows: list[dict], lifecycle: dict | None) -> list[dict]:
    """Attach fit_score + fit_source to every row; sort best-first with a plan.

    Precedence, most-truthful first:
      1. the user's cached ANALYSIS score — once the researched number exists,
         the card must agree with the analysis screen (fit_source="analysis");
      2. a cached AI pre-screen estimate (stable across pages and days);
      3. a fresh batched AI pre-screen — ONE model call for the whole page,
         persisted so it is never paid twice (bedrock mode only);
      4. the deterministic heuristic (mock mode, model failure, or ids the
         model skipped) — still an "estimate".
    With no plan on file everything stays null, unranked.
    """
    ids = [r["id"] for r in rows if r.get("id")]
    if not ids:
        return rows

    analysis_by = {
        a.opportunity_id: a.score
        for a in db.scalars(
            select(AnalysisModel).where(
                AnalysisModel.user_id == user.id,
                AnalysisModel.opportunity_id.in_(ids),
            )
        )
    }

    estimate_by: dict[str, float] = {}
    if lifecycle:
        estimate_by = {
            e.opportunity_id: e.score
            for e in db.scalars(
                select(FitEstimate).where(
                    FitEstimate.user_id == user.id,
                    FitEstimate.opportunity_id.in_(ids),
                )
            )
        }
        need = [
            r
            for r in rows
            if r.get("id")
            and r["id"] not in analysis_by
            and r["id"] not in estimate_by
        ]
        # Below the floor (a detail view's single row), skip the model: the
        # heuristic is instant and the analysis pre-warm supersedes any
        # estimate within a minute of the click anyway.
        if len(need) >= config.FIT_PRESCREEN_MIN_ROWS:
            try:
                fresh = gateway.prescreen_scores(lifecycle, need)
            except Exception:
                # The search page must never break because scoring hiccuped.
                log.warning("AI pre-screen failed; using heuristic", exc_info=True)
                fresh = {}
            if fresh:
                try:
                    for oid, score in fresh.items():
                        db.add(
                            FitEstimate(user_id=user.id, opportunity_id=oid, score=score)
                        )
                    db.commit()
                except IntegrityError:
                    # A concurrent request raced us on some row. Salvage the
                    # rest one-by-one instead of dropping the whole batch.
                    db.rollback()
                    for oid, score in fresh.items():
                        try:
                            db.add(
                                FitEstimate(
                                    user_id=user.id, opportunity_id=oid, score=score
                                )
                            )
                            db.commit()
                        except IntegrityError:
                            db.rollback()
                estimate_by.update(fresh)

    for r in rows:
        oid = r.get("id")
        if oid in analysis_by:
            r["fit_score"], r["fit_source"] = analysis_by[oid], "analysis"
        elif lifecycle and oid in estimate_by:
            r["fit_score"], r["fit_source"] = estimate_by[oid], "estimate"
        elif lifecycle:
            r["fit_score"], r["fit_source"] = fit.score(r, lifecycle), "estimate"
        else:
            r["fit_score"], r["fit_source"] = None, None

    if lifecycle:
        rows.sort(key=lambda o: (o.get("fit_score") or 0.0), reverse=True)
    return rows


def _maybe_prewarm(
    background: BackgroundTasks, *, opportunity_id: str, description: str | None, user: User
) -> None:
    """Queue a background analysis warm when there is text to ground in.

    Fired from the detail view — the moment we know the user is looking at
    this opportunity — so the analysis tab is a cache hit instead of a 30s+
    synchronous Bedrock call (SCHEMA_v2 question 3, option (a)). The task runs
    after the response is sent; warm_analysis dedupes and fails soft.
    """
    if config.ANALYSIS_PREWARM and (description or "").strip():
        background.add_task(warm_analysis, opportunity_id, user.id)


@router.get("/opportunities/{opportunity_id}", response_model=OpportunitySummary)
def get_opportunity(
    opportunity_id: str,
    background: BackgroundTasks,
    peek: bool = Query(False, description="card data only: no SAM call, no analysis"),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> OpportunitySummary:
    """Cached if we have it, otherwise fetched from SAM.gov and cached.

    `peek` is for lists of tracked notices: the user has not opened them, so
    it spends no SAM quota and starts no AI analysis.

    The description is fetched here and not during search: it is a second
    round-trip per notice, and it is what /document grounds obligations in.
    """
    row = db.get(Opportunity, opportunity_id)
    if row is not None:
        ensure_visible(row, user)
    if peek:
        if row is None:
            raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown opportunity.")
        summary = _to_summary(row)
        _apply_fit(db, user, [summary], _lifecycle(db, user))
        return OpportunitySummary(**summary)
    bulk_mode = _bulk_import_time(db) is not None
    if row is not None and (
        row.description
        or row.kind == "expiring_award"
        or row.owner_id is not None
        or _row_recently_fetched(row)
        or bulk_mode  # the extract already carried the description
    ):
        if bulk_mode:
            _fill_resource_links(db, row, user.id)
        summary = _to_summary(row)
        _apply_fit(db, user, [summary], _lifecycle(db, user))
        _maybe_prewarm(
            background, opportunity_id=row.id, description=row.description, user=user
        )
        return OpportunitySummary(**summary)

    if row is None and not limits.has_budget(
        user.id, "unknown_id", config.USER_DAILY_UNKNOWN_IDS
    ):
        # Made-up ids each cost a live SAM call; stop before spending another.
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown opportunity.")

    try:
        _spend_sam_call(user.id)
        fetched = samgov.get_opportunity(opportunity_id)
    except UpstreamError as exc:
        if row is not None:
            summary = _to_summary(row)  # serve stale rather than nothing
            _apply_fit(db, user, [summary], _lifecycle(db, user))
            _maybe_prewarm(
                background, opportunity_id=row.id, description=row.description, user=user
            )
            return OpportunitySummary(**summary)
        raise _fail(exc) from exc

    if fetched is None:
        if row is not None:
            summary = _to_summary(row)
            _apply_fit(db, user, [summary], _lifecycle(db, user))
            _maybe_prewarm(
                background, opportunity_id=row.id, description=row.description, user=user
            )
            return OpportunitySummary(**summary)
        limits.allow(user.id, "unknown_id", config.USER_DAILY_UNKNOWN_IDS)
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown opportunity.")

    fetched["description"] = samgov.fetch_description(fetched.get("_description_url", ""))
    _cache(db, [fetched])
    cached_row = db.get(Opportunity, fetched["id"])
    if cached_row is not None:
        # Record the ATTEMPT (even when the description came back empty) so
        # empty-description notices stop respending SAM per view — without
        # ever blocking a first attempt.
        cached_row.description_fetched_at = datetime.datetime.now(datetime.timezone.utc)
        db.commit()
    _apply_fit(db, user, [fetched], _lifecycle(db, user))
    _maybe_prewarm(
        background,
        opportunity_id=fetched["id"],
        description=fetched.get("description"),
        user=user,
    )
    return _clean([fetched])[0]
