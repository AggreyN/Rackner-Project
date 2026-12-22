"""Search ledger remembers which awards a recompete search returned, in order.

Recompete searches now differ by plan and keyword, so a repeat within the
freshness window must replay its own results, not every cached award.

Revision ID: 0014_search_fetch_results
Revises: 0013_uploaded_documents
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0014_search_fetch_results"
down_revision = "0013_uploaded_documents"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("search_fetches", sa.Column("result_ids", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("search_fetches", "result_ids")
