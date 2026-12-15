"""Pipeline: a saved opportunity carries a capture stage and a note.

Saving (the star) and tracking are one concept: a bookmark IS a pipeline
entry, starting at "watching". Existing bookmarks become watching entries
with no note, so nothing a user saved is lost.

Revision ID: 0012_pipeline_stages
Revises: 0011_sam_bulk_import
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0012_pipeline_stages"
down_revision = "0011_sam_bulk_import"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "bookmarks",
        sa.Column("stage", sa.String(20), nullable=False, server_default="watching"),
    )
    op.add_column(
        "bookmarks", sa.Column("note", sa.Text(), nullable=False, server_default="")
    )
    op.add_column(
        "bookmarks", sa.Column("updated_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("bookmarks", "updated_at")
    op.drop_column("bookmarks", "note")
    op.drop_column("bookmarks", "stage")
