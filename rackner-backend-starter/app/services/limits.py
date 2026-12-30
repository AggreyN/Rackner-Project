"""Per-user abuse limits: daily budgets, upload slots, request-body caps.

Every paid dependency (Bedrock, Textract, the SAM.gov key) sits behind a
signed-in route, but "signed in" is not "unlimited": one account could spend
the whole day's SAM quota or an arbitrary Bedrock bill. These caps bound that.

Counters are process-local and reset at UTC midnight, like the email-verify
cap: with several ECS tasks the worst case is one budget per task, which is
still a bound. A cap of 0 disables that limit.
"""

from __future__ import annotations

import contextlib
import datetime
import re
import threading

from fastapi import HTTPException, status
from starlette.datastructures import Headers
from starlette.responses import JSONResponse

from app import config

_lock = threading.Lock()
_day: datetime.date | None = None
_counts: dict[tuple[int, str], int] = {}


def reset() -> None:
    global _day
    with _lock:
        _day = None
        _counts.clear()


def allow(user_id: int, bucket: str, cap: int) -> bool:
    """Spend one unit of this user's daily budget. False once it is gone."""
    global _day
    if cap <= 0:
        return True
    today = datetime.datetime.now(datetime.timezone.utc).date()
    with _lock:
        if _day != today:
            _day = today
            _counts.clear()
        used = _counts.get((user_id, bucket), 0)
        if used >= cap:
            return False
        _counts[(user_id, bucket)] = used + 1
        return True


def has_budget(user_id: int, bucket: str, cap: int) -> bool:
    """Whether allow() would succeed, without spending anything."""
    today = datetime.datetime.now(datetime.timezone.utc).date()
    with _lock:
        return cap <= 0 or _day != today or _counts.get((user_id, bucket), 0) < cap


def require(user_id: int, bucket: str, cap: int, what: str) -> None:
    """allow(), as a 429 the UI can show verbatim."""
    if not allow(user_id, bucket, cap):
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            f"Daily limit reached: {cap} {what} per user. It resets at midnight UTC.",
            headers={"Retry-After": "3600"},
        )


# Parsing holds the whole file plus its extracted text in memory, so a burst of
# large uploads could exhaust the task even though each one is under the cap.
_upload_slots = threading.BoundedSemaphore(config.UPLOAD_CONCURRENCY)


@contextlib.contextmanager
def upload_slot():
    if not _upload_slots.acquire(timeout=config.UPLOAD_SLOT_WAIT_S):
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE,
            "Other documents are still being processed. Try again in a moment.",
            headers={"Retry-After": "15"},
        )
    try:
        yield
    finally:
        _upload_slots.release()


class BodyLimitMiddleware:
    """Reject oversized bodies before they are spooled or parsed.

    Content-Length is checked up front; chunked bodies, which declare no
    length, are counted as they arrive.
    """

    def __init__(self, app, *, default_bytes: int, upload_bytes: dict[str, int]):
        self.app = app
        self.default_bytes = default_bytes
        self.upload_bytes = upload_bytes  # path pattern -> cap

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope["path"].rstrip("/")
        limit = next(
            (cap for pattern, cap in self.upload_bytes.items() if re.fullmatch(pattern, path)),
            self.default_bytes,
        )
        detail = f"Request body exceeds the {limit // (1024 * 1024)} MB limit."

        declared = Headers(scope=scope).get("content-length", "")
        if declared.isdigit() and int(declared) > limit:
            response = JSONResponse({"detail": detail}, status_code=413)
            await response(scope, receive, send)
            return

        seen = 0

        async def counted_receive():
            nonlocal seen
            message = await receive()
            if message["type"] == "http.request":
                seen += len(message.get("body", b""))
                if seen > limit:
                    raise HTTPException(413, detail)
            return message

        await self.app(scope, counted_receive, send)
