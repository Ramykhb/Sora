"""Extend account detection watches with visual checks and durable delivery."""

from alembic import op
import sqlalchemy as sa

revision = "0013_sora_watch"
down_revision = "0012_voice_messages"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("capture_sessions", sa.Column("watches_enabled", sa.Boolean(), nullable=True))
    for column in (
        sa.Column("mode", sa.String(12), nullable=False, server_default="presence"),
        sa.Column("status", sa.String(16), nullable=False, server_default="waiting"),
        sa.Column("expires_at", sa.DateTime(timezone=True)),
        sa.Column("next_at", sa.DateTime(timezone=True)),
        sa.Column("version", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("details", sa.JSON()),
    ):
        op.add_column("detection_watches", column)
    op.create_index("ix_detection_watches_next_at", "detection_watches", ["next_at"])
    op.create_table(
        "watch_notices",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("owner_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("watch_id", sa.Uuid(), sa.ForeignKey("detection_watches.id", ondelete="SET NULL")),
        sa.Column("target", sa.String(200), nullable=False),
        sa.Column("language", sa.String(2), nullable=False),
        sa.Column("code", sa.String(24), nullable=False),
        sa.Column("message", sa.String(600), nullable=False),
        sa.Column("observed_at", sa.DateTime(timezone=True)),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("heard_at", sa.DateTime(timezone=True)),
    )
    op.create_index("ix_watch_notices_owner_id", "watch_notices", ["owner_id"])
    op.create_index("ix_watch_notices_watch_id", "watch_notices", ["watch_id"])


def downgrade():
    op.drop_table("watch_notices")
    op.drop_index("ix_detection_watches_next_at", table_name="detection_watches")
    for name in ("details", "version", "next_at", "expires_at", "status", "mode"):
        op.drop_column("detection_watches", name)
    op.drop_column("capture_sessions", "watches_enabled")
