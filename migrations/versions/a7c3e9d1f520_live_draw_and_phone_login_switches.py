"""events: live_draw, reveal_at; families: allow_phone_login; app_settings table

Revision ID: a7c3e9d1f520
Revises: e8a2c4f6b915
Create Date: 2026-12-01 18:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'a7c3e9d1f520'
down_revision = 'e8a2c4f6b915'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('events', sa.Column('live_draw', sa.Boolean(), nullable=False,
                                      server_default=sa.false()))
    op.add_column('events', sa.Column('reveal_at', sa.DateTime(), nullable=True))
    # Existing clans keep signing in with texted codes
    op.add_column('families', sa.Column('allow_phone_login', sa.Boolean(), nullable=False,
                                        server_default=sa.true()))
    op.create_table('app_settings',
                    sa.Column('key', sa.String(length=40), primary_key=True),
                    sa.Column('value', sa.String(length=255), nullable=False))


def downgrade():
    op.drop_table('app_settings')
    op.drop_column('families', 'allow_phone_login')
    op.drop_column('events', 'reveal_at')
    op.drop_column('events', 'live_draw')
