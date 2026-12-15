"""Uploaded documents: PDFs a user attached to an existing notice.

- uploaded_documents keeps the extracted text, so any later rebuild of the
  grounding document re-includes it. Unique per (notice, file bytes).
- source_sections.upload_id marks the sections an upload contributed, so they
  can be removed without touching text that cost SAM calls. Null = notice text.

Revision ID: 0013_uploaded_documents
Revises: 0012_pipeline_stages
"""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "0013_uploaded_documents"
down_revision = "0012_pipeline_stages"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "uploaded_documents",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column(
            "opportunity_id",
            sa.String(length=255),
            sa.ForeignKey("opportunities.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "user_id",
            sa.Integer(),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
            index=True,
        ),
        sa.Column("filename", sa.String(length=512), nullable=False),
        sa.Column("content_hash", sa.String(length=64), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("storage_key", sa.String(length=1024), nullable=False),
        sa.Column("uploaded_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index(
        "uq_uploaded_documents_opp_hash",
        "uploaded_documents",
        ["opportunity_id", "content_hash"],
        unique=True,
    )
    # batch mode: SQLite cannot ALTER-in a foreign-keyed column (see 0009).
    with op.batch_alter_table("source_sections") as batch:
        batch.add_column(sa.Column("upload_id", sa.Integer(), nullable=True))
        batch.create_foreign_key(
            "fk_source_sections_upload_id", "uploaded_documents",
            ["upload_id"], ["id"], ondelete="CASCADE",
        )
    op.create_index("ix_source_sections_upload_id", "source_sections", ["upload_id"])


def downgrade() -> None:
    # Upload text leaves with its table, and so do analyses that may cite it.
    op.execute(
        "DELETE FROM analyses WHERE opportunity_id IN "
        "(SELECT opportunity_id FROM uploaded_documents)"
    )
    op.execute("DELETE FROM source_sections WHERE upload_id IS NOT NULL")
    op.drop_index("ix_source_sections_upload_id", table_name="source_sections")
    with op.batch_alter_table("source_sections") as batch:
        batch.drop_constraint("fk_source_sections_upload_id", type_="foreignkey")
        batch.drop_column("upload_id")
    op.drop_table("uploaded_documents")
