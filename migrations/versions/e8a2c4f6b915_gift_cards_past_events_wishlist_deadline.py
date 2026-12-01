"""families: allow_gift_cards, show_past_events; events: wishlist_deadline

Revision ID: e8a2c4f6b915
Revises: d1f4a7b9c302
Create Date: 2026-12-01 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'e8a2c4f6b915'
down_revision = 'd1f4a7b9c302'
branch_labels = None
depends_on = None


def upgrade():
    # Existing clans keep today's behaviour: gift cards allowed, past events shown.
    op.add_column('families', sa.Column('allow_gift_cards', sa.Boolean(),
                                        nullable=False, server_default=sa.true()))
    op.add_column('families', sa.Column('show_past_events', sa.Boolean(),
                                        nullable=False, server_default=sa.true()))
    op.add_column('events', sa.Column('wishlist_deadline', sa.Date(), nullable=True))


def downgrade():
    op.drop_column('events', 'wishlist_deadline')
    op.drop_column('families', 'show_past_events')
    op.drop_column('families', 'allow_gift_cards')
