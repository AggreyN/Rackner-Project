"""The grounding document.

    GET    /opportunities/{id}/document              -> SourceDocument
    POST   /opportunities/{id}/documents             -> SourceDocument (add PDFs)
    DELETE /opportunities/{id}/documents/{upload_id} -> SourceDocument

Serves the persisted sections byte-for-byte. This endpoint and the analysis
path read the same rows, which is what makes the UI's
`section.text.indexOf(quote)` succeed for every verified obligation.

Building is idempotent: the first request for an opportunity parses and
persists; later requests replay the stored rows. Never re-parse on read — a
re-parse could produce different text than the quotes were verified against.

Uploads edit the document in place: only the upload's own sections are added
or removed, because the SAM text around them cost quota and its bytes are not
kept. Every edit that changes the text deletes the stored analyses and moves
`created_at`. A file that is both uploaded and a SAM attachment appears once,
as the notice's own text, so removing the upload leaves it in place.
"""

from __future__ import annotations

import datetime
import hashlib
import logging
import time

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import config
from app.deps import current_user, get_db, ensure_visible
from app.models import Analysis as AnalysisModel
from app.models import Opportunity
from app.models import SourceDocument as SourceDocumentModel
from app.models import SourceSection as SourceSectionModel
from app.models import UploadedDocument as UploadedDocumentModel
from app.models import User
from app.schemas import SourceDocument, SourceSection, UploadedDocument
from app.services import attachments, ingest, limits, storage

log = logging.getLogger(__name__)

router = APIRouter(tags=["document"])

MAX_UPLOAD_FILES = 8
MAX_UPLOAD_BYTES = 50 * 1024 * 1024  # 50 MB each, same as Import PDF

# Single-flight per opportunity: concurrent first-builds each downloaded every
# attachment (N x SAM quota for the same files — audit 2026-08-19). The loser
# serves whatever exists rather than blocking a request thread for minutes.
import threading as _threading

_builds_inflight: set[str] = set()
_builds_lock = _threading.Lock()

# opp.id -> (monotonic deadline, link count attempted). A pass that could not
# resolve every link (dead host, quota stop) keeps attachments_accounted low,
# which made EVERY subsequent read — document view, chat turn, analysis — re-run
# the full pass, re-billing every good attachment against SAM quota forever.
# Suppress whole passes for a TTL instead. Process-local and never persisted:
# the DB still says "unresolved", so retry intent survives restarts and the
# TTL window — transient blips recover, just not on every read.
_fetch_backoff: dict[str, tuple[float, int]] = {}


def _in_backoff(opp_id: str, n_links: int) -> bool:
    entry = _fetch_backoff.get(opp_id)
    if entry is None:
        return False
    deadline, seen = entry
    if time.monotonic() >= deadline:
        _fetch_backoff.pop(opp_id, None)
        return False
    return n_links <= seen  # links added since the failed pass break through


def lock_document(db: Session, opp: Opportunity) -> None:
    """Serialize writers of one opportunity's document until this transaction
    ends, and reload `opp`, which may have changed while we waited. A no-op
    UPDATE rather than FOR UPDATE: SQLite ignores the latter, while a write
    takes the lock on both databases."""
    db.execute(
        update(Opportunity)
        .where(Opportunity.id == opp.id)
        .values(kind=Opportunity.kind)
        .execution_options(synchronize_session=False)
    )
    db.refresh(opp)


def _stored_document(db: Session, opp_id: str) -> SourceDocumentModel | None:
    """The document as it is in the database now, not as this session saw it."""
    return db.scalar(
        select(SourceDocumentModel)
        .where(SourceDocumentModel.opportunity_id == opp_id)
        .execution_options(populate_existing=True)
    )


def _delete_analyses(db: Session, opp_id: str) -> None:
    db.query(AnalysisModel).filter(AnalysisModel.opportunity_id == opp_id).delete(
        synchronize_session=False
    )


def _append_uploads(
    db: Session, doc: SourceDocumentModel, uploads: list[UploadedDocumentModel]
) -> bool:
    """Add each upload's sections after whatever the document already holds,
    skipping text the notice itself or another upload already shows. True if
    anything was added."""
    db.flush()  # autoflush is off; the query below must see pending sections
    existing = db.scalars(
        select(SourceSectionModel)
        .where(SourceSectionModel.document_id == doc.id)
        .order_by(SourceSectionModel.position)
    ).all()
    refs = {s.ref for s in existing}
    first = position = max((s.position for s in existing), default=-1) + 1
    # Sections are contiguous slices, so joining them restores each whole file.
    notice_text = "".join(s.text for s in existing if s.upload_id is None)
    shown = set(
        db.scalars(
            select(UploadedDocumentModel.text).where(
                UploadedDocumentModel.id.in_({s.upload_id for s in existing} - {None})
            )
        )
    )
    for upload in uploads:
        if upload.text in shown or upload.text.strip() in notice_text:
            continue
        shown.add(upload.text)
        for sec in ingest.split_sections(upload.text, refs):
            refs.add(sec["ref"])
            db.add(
                SourceSectionModel(
                    document_id=doc.id, upload_id=upload.id, position=position, **sec
                )
            )
            position += 1
    return position > first


def _adopt_uploads(
    db: Session, doc: SourceDocumentModel, attachment_texts: list[str]
) -> int:
    """SAM delivered files users had already uploaded: hand those sections to
    the notice. The text does not change, so citations stay valid. Returns how
    many attachments that accounts for."""
    shown = db.scalars(
        select(UploadedDocumentModel).where(
            UploadedDocumentModel.id.in_(
                select(SourceSectionModel.upload_id).where(
                    SourceSectionModel.document_id == doc.id
                )
            ),
            UploadedDocumentModel.text.in_(attachment_texts),
        )
    ).all()
    db.execute(
        update(SourceSectionModel)
        .where(SourceSectionModel.upload_id.in_([u.id for u in shown]))
        .values(upload_id=None)
        .execution_options(synchronize_session=False)
    )
    return len(shown)


def _insert_document(
    db: Session, opp: Opportunity, attachment_texts: list[str], accounted: int
) -> SourceDocumentModel:
    """Description + SAM attachments + every stored upload. The attachment
    counters cover SAM attachments only. Caller holds the lock and commits."""
    payload = ingest.build_source_document(opp, attachment_texts=attachment_texts)
    doc = SourceDocumentModel(
        opportunity_id=opp.id,
        label=payload["label"],
        attachments_ingested=len(attachment_texts),
        attachments_accounted=accounted,
        has_description=bool((opp.description or "").strip()),
    )
    db.add(doc)
    db.flush()  # assign doc.id before attaching sections
    for position, sec in enumerate(payload["sections"]):
        # sec["text"] is canonical: stored exactly as sliced
        db.add(SourceSectionModel(document_id=doc.id, position=position, **sec))
    uploads = db.scalars(
        select(UploadedDocumentModel)
        .where(UploadedDocumentModel.opportunity_id == opp.id)
        .order_by(UploadedDocumentModel.id)
    ).all()
    _append_uploads(db, doc, uploads)
    return doc


def get_or_build_document(db: Session, opp: Opportunity) -> SourceDocumentModel:
    """Return the stored SourceDocument for this opportunity, building it once.

    The document is description + every fetchable attachment (the notice's
    resourceLinks — where the real solicitation lives). Build-once, with two
    exceptions, both of which only ever GROW the document:

    1. Built before any source text existed (search caches rows without
       descriptions; the description arrives on the detail path). Once text
       exists, an empty document is rebuilt — nothing can have verified
       against zero sections.
    2. Built with fewer attachments than the notice advertises (a download
       429'd mid-build, or links arrived after the first build). When a later
       request fetches strictly MORE attachments than the stored build has,
       the document is rebuilt — and the opportunity's stored analyses are
       deleted with it. Their citations were verified against the old text;
       a grounding document must never change underneath a stored citation.
       They regenerate against the fuller document on next view.

    If fetching yields nothing new (quota dead, links broken), the stored
    document is returned untouched — no thrash, no invalidation. One bounded
    exception to grow-only: a late-arriving description rebuilds even when
    the quota is dead, which can temporarily shrink attachment content to
    description-only; `attachments_accounted` stays low, so the next
    good-quota read regrows it, with analyses correctly invalidated both
    times.

    User uploads are stored separately and re-included by every build.
    """
    doc = db.scalar(
        select(SourceDocumentModel).where(
            SourceDocumentModel.opportunity_id == opp.id
        )
    )

    links = list(opp.resource_links or [])[: config.SAM_MAX_ATTACHMENTS]
    description = (opp.description or "").strip()

    if doc is not None:
        needs_description = bool(description) and not doc.has_description
        wants_more = len(links) > (doc.attachments_accounted or 0)
        if not needs_description and not wants_more:
            return doc  # the common case: zero fetching, zero SAM calls
        if not needs_description and _in_backoff(opp.id, len(links)):
            return doc  # a recent pass already failed on these links

    with _builds_lock:
        if opp.id in _builds_inflight:
            # Another request is mid-build (downloads can take a while). Serve
            # the current state; the winner's build lands shortly. With no
            # stored doc yet, return a TRANSIENT empty one — persisting a
            # placeholder raced the winner's insert and could discard its
            # paid-for downloads (audit-2 finding).
            if doc is not None:
                return doc
            return SourceDocumentModel(
                opportunity_id=opp.id, label="", attachments_ingested=0,
                attachments_accounted=0, has_description=False,
            )
        _builds_inflight.add(opp.id)
        blobs = None  # sentinel: we own the build
    if blobs is None:
        try:
            blobs, exhausted = attachments.fetch_all(links)
        finally:
            with _builds_lock:
                _builds_inflight.discard(opp.id)
        if exhausted:
            _fetch_backoff.pop(opp.id, None)
        else:
            _fetch_backoff[opp.id] = (
                time.monotonic() + config.ATTACHMENT_RETRY_BACKOFF_MINUTES * 60,
                len(links),
            )
    # exhausted: every link resolved (fetched, or dead in a way retrying won't
    # fix) — record them all so no future read re-attempts them. A quota-stop
    # accounts only the successes, leaving the rest for a fresh-quota day.
    accounted = len(links) if exhausted else len(blobs)

    # Parse once, here: "grew" must mean MORE GROUNDING TEXT, not more bytes.
    # Comparing blob counts let a text-less attachment trigger a rebuild with
    # byte-identical sections that deleted every user's analyses for nothing
    # (audit 2026-08-19).
    attachment_texts: list[str] = []
    for blob in blobs:
        try:
            text = ingest.load_text(blob)
        except Exception:
            text = ""
        if text.strip():
            attachment_texts.append(text)

    # An upload (or another process's build) may have landed during the
    # downloads, or the description, so decide against the current rows.
    lock_document(db, opp)
    description = (opp.description or "").strip()
    doc = _stored_document(db, opp.id)

    if doc is not None:
        needs_description = bool(description) and not doc.has_description
        doc.attachments_ingested = (doc.attachments_ingested or 0) + _adopt_uploads(
            db, doc, attachment_texts
        )
        grew = len(attachment_texts) > doc.attachments_ingested
        # Nothing new to build: either the document has text and gained none,
        # or it is empty and there is still nothing to build from.
        if (doc.sections and not grew and not needs_description) or (
            not doc.sections and not blobs and not description
        ):
            # Remember what got resolved, so dead links stop being retried
            # on every read.
            if accounted > (doc.attachments_accounted or 0):
                doc.attachments_accounted = accounted
            db.commit()  # also releases the lock
            return doc
        if doc.sections:
            # The document is about to change: stored citations were verified
            # against the old build, so the analyses carrying them go too.
            _delete_analyses(db, opp.id)
        db.delete(doc)
        db.flush()

    # The INSERT executes at flush, not commit — the unique-index violation
    # from a concurrent builder raises there, so the whole insert lives
    # inside the try.
    try:
        doc = _insert_document(db, opp, attachment_texts, accounted)
        db.commit()
    except IntegrityError:
        # Backstop for a writer that bypassed the lock (PDF import, or an
        # older task still running during a deploy). Their
        # document is as good as ours — serve it. Rolling back also undoes our
        # analyses-delete, which was never valid for the winner's build.
        db.rollback()
        return db.scalar(
            select(SourceDocumentModel).where(
                SourceDocumentModel.opportunity_id == opp.id
            )
        )
    db.refresh(doc)
    return doc


def to_schema(
    db: Session, doc: SourceDocumentModel, opp: Opportunity, user: User
) -> SourceDocument:
    db.flush()  # upload and delete build their response before committing
    # Columns, not rows: the stored text is already in the sections.
    uploads = db.execute(
        select(
            UploadedDocumentModel.id,
            UploadedDocumentModel.filename,
            UploadedDocumentModel.uploaded_at,
            UploadedDocumentModel.user_id,
        )
        .where(UploadedDocumentModel.opportunity_id == opp.id)
        .order_by(UploadedDocumentModel.id)
    ).all()
    return SourceDocument(
        opportunity_id=doc.opportunity_id,
        label=doc.label or "",
        sections=[
            SourceSection(ref=s.ref, heading=s.heading, text=s.text, page=s.page)
            for s in doc.sections
        ],
        attachments_ingested=doc.attachments_ingested or 0,
        attachments_accounted=doc.attachments_accounted or 0,
        attachments_expected=min(
            len(opp.resource_links or []), config.SAM_MAX_ATTACHMENTS
        ),
        uploads=[
            UploadedDocument(
                id=u.id,
                filename=u.filename,
                uploaded_at=u.uploaded_at,
                mine=u.user_id == user.id,
            )
            for u in uploads
        ],
    )


def _visible_opportunity(db: Session, opportunity_id: str, user: User) -> Opportunity:
    opp = db.get(Opportunity, opportunity_id)
    if opp is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown opportunity.")
    ensure_visible(opp, user)
    return opp


@router.get("/opportunities/{opportunity_id}/document", response_model=SourceDocument)
def get_document(
    opportunity_id: str,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceDocument:
    opp = _visible_opportunity(db, opportunity_id, user)
    return to_schema(db, get_or_build_document(db, opp), opp, user)


def _read_pdf(file: UploadFile) -> tuple[str, bytes]:
    """(filename, bytes) of one upload, or the contract's 400/413."""
    name = (file.filename or "document.pdf")[:512]
    data = file.file.read(MAX_UPLOAD_BYTES + 1)
    if not data:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{name} is empty.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            f"{name} exceeds the {MAX_UPLOAD_BYTES // (1024 * 1024)} MB limit.",
        )
    if not data.startswith(b"%PDF-"):
        raise HTTPException(status.HTTP_400_BAD_REQUEST, f"{name} is not a PDF.")
    return name, data


# Plain `def`: PDF parsing takes seconds and must run off the event loop.
@router.post("/opportunities/{opportunity_id}/documents", response_model=SourceDocument)
def upload_documents(
    opportunity_id: str,
    files: list[UploadFile] = File(default=[]),
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceDocument:
    """Add PDFs to a notice. All or nothing; never calls SAM.gov."""
    opp = _visible_opportunity(db, opportunity_id, user)
    if not files:
        raise HTTPException(status.HTTP_400_BAD_REQUEST, "Choose at least one PDF.")
    if len(files) > MAX_UPLOAD_FILES:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST,
            f"Upload at most {MAX_UPLOAD_FILES} files at a time.",
        )
    db.commit()  # release the pooled connection while the PDFs are parsed

    parsed: dict[str, tuple[UploadFile, str, str]] = {}  # hash -> file, name, text
    for file in files:
        name, data = _read_pdf(file)
        content_hash = hashlib.sha256(data).hexdigest()
        if content_hash in parsed:
            continue
        limits.require(user.id, "upload", config.USER_DAILY_UPLOADS, "uploads")
        try:
            with limits.upload_slot():
                text = ingest.load_text(data, name)
        except HTTPException:  # every slot is busy
            raise
        except Exception:  # e.g. an encrypted PDF
            log.info("uploaded PDF could not be parsed", exc_info=True)
            text = ""
        if not text.strip():
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_ENTITY,
                f"No text could be read from {name}. If it is a scanned or "
                "protected PDF, upload a text-based version.",
            )
        parsed[content_hash] = (file, name, text)

    lock_document(db, opp)
    # File bytes the notice already holds, its own imported PDF included. Only
    # checked here: an earlier answer could be stale once the PDFs are parsed.
    known = {
        opp.import_hash,
        *db.scalars(
            select(UploadedDocumentModel.content_hash).where(
                UploadedDocumentModel.opportunity_id == opp.id
            )
        ),
    }
    uploads: list[UploadedDocumentModel] = []
    stored_keys: list[str] = []
    try:
        for content_hash, (file, name, text) in parsed.items():
            if content_hash in known:
                continue
            file.file.seek(0)
            key = storage.put(file.file.read(), filename=name, prefix="uploaded")
            stored_keys.append(key)
            uploads.append(
                UploadedDocumentModel(
                    opportunity_id=opp.id,
                    user_id=user.id,
                    filename=name,
                    content_hash=content_hash,
                    text=text,
                    storage_key=key,
                )
            )
        db.add_all(uploads)
        db.flush()

        doc = _stored_document(db, opp.id)
        if doc is None:
            # No attachments counted yet, so the next read still fetches them.
            doc = _insert_document(db, opp, [], 0)
            _delete_analyses(db, opp.id)
        elif _append_uploads(db, doc, uploads):
            doc.created_at = datetime.datetime.now(datetime.timezone.utc)
            _delete_analyses(db, opp.id)
        # Read before the commit: it releases the lock, and a waiting build may
        # replace this document at once.
        response = to_schema(db, doc, opp, user)
        db.commit()
    except Exception:
        db.rollback()
        for key in stored_keys:
            storage.delete(key)
        raise
    return response


@router.delete(
    "/opportunities/{opportunity_id}/documents/{upload_id}",
    response_model=SourceDocument,
)
def delete_uploaded_document(
    opportunity_id: str,
    upload_id: int,
    db: Session = Depends(get_db),
    user: User = Depends(current_user),
) -> SourceDocument:
    """Remove one upload and only its sections. Never calls SAM.gov."""
    opp = _visible_opportunity(db, opportunity_id, user)
    lock_document(db, opp)
    upload = db.get(UploadedDocumentModel, upload_id)
    if upload is None or upload.opportunity_id != opp.id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "Unknown document.")
    if upload.user_id != user.id:
        raise HTTPException(
            status.HTTP_403_FORBIDDEN, "Only the person who uploaded this can remove it."
        )
    key = upload.storage_key
    sections = db.query(SourceSectionModel).filter(
        SourceSectionModel.upload_id == upload.id
    )
    twin = db.scalar(
        select(UploadedDocumentModel.id).where(
            UploadedDocumentModel.opportunity_id == opp.id,
            UploadedDocumentModel.id != upload.id,
            UploadedDocumentModel.text == upload.text,
        )
    )
    removed = 0
    if twin is not None:  # the same text, uploaded twice: it stays on show
        sections.update({"upload_id": twin}, synchronize_session=False)
    else:
        removed = sections.delete(synchronize_session=False)
    db.delete(upload)
    db.flush()
    doc = _stored_document(db, opp.id)
    if doc is None:
        doc = _insert_document(db, opp, [], 0)
        _delete_analyses(db, opp.id)
    elif removed:  # 0 when the text stays: notice's own copy, or a twin
        doc.created_at = datetime.datetime.now(datetime.timezone.utc)
        _delete_analyses(db, opp.id)
    response = to_schema(db, doc, opp, user)  # before the commit, as in upload
    db.commit()
    storage.delete(key)
    return response
