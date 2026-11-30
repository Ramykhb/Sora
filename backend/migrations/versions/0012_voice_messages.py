"""Approved account contacts and the messages exchanged between them."""
from alembic import op
import sqlalchemy as sa

revision = "0012_voice_messages"
down_revision = "0011_normalized_frame_search"
branch_labels = None
depends_on = None


def reference(name, target):
    return sa.Column(name, sa.Uuid(), sa.ForeignKey(target, ondelete="CASCADE"), nullable=False)


def upgrade():
    op.create_table(
        "contacts",
        sa.Column("id", sa.Uuid(), nullable=False),
        reference("requester_id", "users.id"),
        reference("recipient_id", "users.id"),
        sa.Column("pair_key", sa.String(73), nullable=False),
        sa.Column("status", sa.String(10), nullable=False),
        sa.Column("requester_nickname", sa.String(80), nullable=False, server_default=""),
        sa.Column("recipient_nickname", sa.String(80), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("pair_key", name="uq_contact_pair"),
    )
    for column in ("requester_id", "recipient_id"):
        op.create_index(f"ix_contacts_{column}", "contacts", [column])
    op.create_table(
        "messages",
        sa.Column("id", sa.Uuid(), nullable=False),
        reference("contact_id", "contacts.id"),
        reference("sender_id", "users.id"),
        reference("recipient_id", "users.id"),
        sa.Column("client_id", sa.Uuid(), nullable=False),
        sa.Column("text", sa.String(1000), nullable=False),
        sa.Column("language", sa.String(2), nullable=False),
        sa.Column("audio_key", sa.String(1024), nullable=True),
        sa.Column("audio_type", sa.String(100), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("heard_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("replied_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("sender_id", "client_id", name="uq_message_sender_client"),
    )
    for column in ("contact_id", "recipient_id", "expires_at"):
        op.create_index(f"ix_messages_{column}", "messages", [column])


def downgrade():
    op.drop_table("messages")
    op.drop_table("contacts")
