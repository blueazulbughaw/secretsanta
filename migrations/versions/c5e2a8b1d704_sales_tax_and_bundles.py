"""events.sales_tax_rate; wishlists.bundle_parts

Revision ID: c5e2a8b1d704
Revises: b4d1f7a2c839
Create Date: 2026-12-01 23:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'c5e2a8b1d704'
down_revision = 'b4d1f7a2c839'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('events', sa.Column('sales_tax_rate', sa.Numeric(5, 3), nullable=False, server_default='7.250'))
    op.add_column('wishlists', sa.Column('bundle_parts', sa.Text(), nullable=True))


def downgrade():
    op.drop_column('wishlists', 'bundle_parts')
    op.drop_column('events', 'sales_tax_rate')
