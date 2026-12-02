"""event_participants.nudged_at; gift_card_attempts table

Revision ID: b4d1f7a2c839
Revises: a7c3e9d1f520
Create Date: 2026-12-01 21:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = 'b4d1f7a2c839'
down_revision = 'a7c3e9d1f520'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('event_participants', sa.Column('nudged_at', sa.DateTime(), nullable=True))
    op.create_table(
        'gift_card_attempts',
        sa.Column('id', sa.BigInteger().with_variant(sa.Integer(), 'sqlite'), nullable=False),
        sa.Column('event_id', sa.BigInteger(), nullable=False),
        sa.Column('user_id', sa.BigInteger(), nullable=False),
        sa.Column('typed', sa.String(length=500), nullable=False),
        sa.Column('created_at', sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(['event_id'], ['events.id'], ondelete='CASCADE'),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(op.f('ix_gift_card_attempts_event_id'), 'gift_card_attempts', ['event_id'], unique=False)
    op.create_index(op.f('ix_gift_card_attempts_user_id'), 'gift_card_attempts', ['user_id'], unique=False)


def downgrade():
    op.drop_index(op.f('ix_gift_card_attempts_user_id'), table_name='gift_card_attempts')
    op.drop_index(op.f('ix_gift_card_attempts_event_id'), table_name='gift_card_attempts')
    op.drop_table('gift_card_attempts')
    op.drop_column('event_participants', 'nudged_at')
