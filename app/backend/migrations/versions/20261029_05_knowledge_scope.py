"""Explicit shared knowledge and tenant configuration traces."""
from alembic import op
import sqlalchemy as sa
revision='20261029_05'
down_revision='20261029_04'
branch_labels=depends_on=None

def upgrade():
    with op.batch_alter_table('document') as b:
        b.add_column(sa.Column('scope',sa.String(16),nullable=False,server_default='STORE'))
    with op.batch_alter_table('question_trace') as b:
        b.alter_column('account_id',existing_type=sa.Integer(),nullable=True)

def downgrade():
    raise RuntimeError('Restore a verified backup before downgrading knowledge scopes.')
