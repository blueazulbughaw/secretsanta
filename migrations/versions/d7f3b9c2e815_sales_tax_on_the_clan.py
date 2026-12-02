"""sales tax moves from each event to the clan

Revision ID: d7f3b9c2e815
Revises: c5e2a8b1d704
Create Date: 2026-12-02 00:30:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'd7f3b9c2e815'
down_revision = 'c5e2a8b1d704'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('families', sa.Column('sales_tax_rate', sa.Numeric(5, 3), nullable=False, server_default='7.250'))
    with op.batch_alter_table('events') as batch:
        batch.drop_column('sales_tax_rate')


def downgrade():
    op.add_column('events', sa.Column('sales_tax_rate', sa.Numeric(5, 3), nullable=False, server_default='7.250'))
    with op.batch_alter_table('families') as batch:
        batch.drop_column('sales_tax_rate')
