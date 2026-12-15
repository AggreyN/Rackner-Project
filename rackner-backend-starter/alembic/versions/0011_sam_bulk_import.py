"""SAM bulk import: posted date + stored point of contact on opportunities.

The daily public extract (services/sam_bulk) replaces live SAM search, so two
things the live path fetched on demand now have to be stored: `posted_date`
(the dashboard orders newest-first, as SAM's own search did) and
`point_of_contact` (the contacts route reads it instead of spending a SAM call
per opportunity). Both nullable — existing rows keep working unchanged.

Revision ID: 0011_sam_bulk_import
Revises: 0010_contact_verification
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0011_sam_bulk_import"
down_revision = "0010_contact_verification"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("opportunities", sa.Column("posted_date", sa.Date(), nullable=True))
    op.create_index("ix_opportunities_posted_date", "opportunities", ["posted_date"])
    op.add_column("opportunities", sa.Column("point_of_contact", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("opportunities", "point_of_contact")
    op.drop_index("ix_opportunities_posted_date", table_name="opportunities")
    op.drop_column("opportunities", "posted_date")
