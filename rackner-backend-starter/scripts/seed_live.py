"""Sample data for scripts/live.sh. Refuses to run on anything but SQLite."""

import datetime
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.auth import hash_password  # noqa: E402
from app.database import SessionLocal, engine  # noqa: E402
from app.models import Opportunity, SearchFetch, User  # noqa: E402
from app.services.sam_bulk import LEDGER_KEY  # noqa: E402

if engine.dialect.name != "sqlite":
    sys.exit("seed_live.py only seeds the throwaway SQLite database.")

# Throwaway login for the local app only.
EMAIL, PASSWORD = "demo@example.com", "local-demo-only"

now = datetime.datetime.now(datetime.timezone.utc)
today = now.date()


def days(n: int) -> datetime.date:
    return today + datetime.timedelta(days=n)


NOTICE = dict(posted_date=today, resource_links=[], description_fetched_at=now)

with SessionLocal() as db:
    db.add(User(email=EMAIL, password_hash=hash_password(PASSWORD)))
    # A fresh import stamp: search reads these rows and never calls SAM.
    db.add(SearchFetch(query_key=LEDGER_KEY, fetched_at=now))
    db.add_all([
        Opportunity(
            id="live-notice-1", title="Sample: Cloud Migration Support", agency="Dept. of the Army",
            solicitation_number="SAMPLE-26-R-0001", naics="541512",
            description="Sample notice. Cloud migration and DevSecOps support services.",
            source_url="https://sam.gov/opp/live-notice-1/view", close_date=days(30),
            point_of_contact=[{"type": "primary", "fullName": "Sample Officer", "email": "officer@example.com"}],
            **NOTICE,
        ),
        Opportunity(
            id="live-notice-2", title="Sample: Security Operations Center", agency="Dept. of Defense",
            solicitation_number="SAMPLE-26-R-0002", naics="541519", set_aside="HUBZone",
            description="Sample notice. The contractor shall provide 24/7 security monitoring.",
            source_url="", close_date=days(14), point_of_contact=[], **NOTICE,
        ),
        Opportunity(
            id="CONT_AWD_0005_9700_W52P1J07D0008_9700", kind="expiring_award",
            title="Sample: Network Operations (expiring)", agency="Dept. of Defense", naics="541513",
            description="Sample award ordered under a contract vehicle.", incumbent="Sample Corp",
            expiry_date=days(450), current_award_value=6_400_000,
        ),
    ])
    db.commit()
