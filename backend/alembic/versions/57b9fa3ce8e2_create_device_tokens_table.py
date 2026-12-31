"""create_device_tokens_table

Revision ID: 57b9fa3ce8e2
Revises: b9dd57761a1b
Create Date: 2026-12-31

Device tokens (V3): one permanent, named, revocable credential per
device of the house. Only the token's SHA-256 is stored. The name is
unique among ACTIVE tokens (partial index on `revoked_at IS NULL`),
so a revoked device's name can be issued again.
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
import backend
import backend.app.core.database



# revision identifiers, used by Alembic.
revision: str = '57b9fa3ce8e2'
down_revision: Union[str, Sequence[str], None] = 'b9dd57761a1b'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table('device_tokens',
    sa.Column('id', backend.app.core.database.GUID(), nullable=False),
    sa.Column('name', sa.String(length=120), nullable=False),
    sa.Column('token_hash', sa.String(length=64), nullable=False),
    sa.Column('created_at', sa.DateTime(), server_default=sa.func.now(), nullable=False),
    sa.Column('last_used_at', sa.DateTime(), nullable=True),
    sa.Column('revoked_at', sa.DateTime(), nullable=True),
    sa.PrimaryKeyConstraint('id')
    )
    op.create_index('ix_device_tokens_token_hash', 'device_tokens', ['token_hash'], unique=False)
    op.create_index('uq_device_tokens_active_name', 'device_tokens', ['name'], unique=True, sqlite_where=sa.text('revoked_at IS NULL'))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index('uq_device_tokens_active_name', table_name='device_tokens')
    op.drop_index('ix_device_tokens_token_hash', table_name='device_tokens')
    op.drop_table('device_tokens')
