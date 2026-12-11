"""events.dishes_enabled: the clan admin chooses whether people bring dishes

Revision ID: a9d4f1c7e302
Revises: d7f3b9c2e815
Create Date: 2026-12-11 23:30:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'a9d4f1c7e302'
down_revision = 'd7f3b9c2e815'
branch_labels = None
depends_on = None


def upgrade():
    # Existing events keep dish sign-up on (it used to be on for every event)
    op.add_column('events', sa.Column('dishes_enabled', sa.Boolean(), nullable=False, server_default='1'))


def downgrade():
    with op.batch_alter_table('events') as batch:
        batch.drop_column('dishes_enabled')
