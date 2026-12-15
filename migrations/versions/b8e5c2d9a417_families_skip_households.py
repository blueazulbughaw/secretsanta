"""families.skip_households: a clan (e.g. of friends) that doesn't use households

Revision ID: b8e5c2d9a417
Revises: a9d4f1c7e302
Create Date: 2026-12-15 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'b8e5c2d9a417'
down_revision = 'a9d4f1c7e302'
branch_labels = None
depends_on = None


def upgrade():
    # Every existing clan keeps using households
    op.add_column('families', sa.Column('skip_households', sa.Boolean(), nullable=False, server_default='0'))


def downgrade():
    with op.batch_alter_table('families') as batch:
        batch.drop_column('skip_households')
