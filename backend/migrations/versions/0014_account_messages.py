"""Distinguish dashboard and mobile messages within the same account."""
from alembic import op
import sqlalchemy as sa

revision = '0014_account_messages'
down_revision = '0013_sora_watch'
branch_labels = None
depends_on = None


def upgrade():
    # Existing cross-account conversations and their recordings stay intact.
    op.add_column('messages', sa.Column('sender_client', sa.String(10), nullable=True))


def downgrade():
    op.drop_column('messages', 'sender_client')
