"""Expand existing channel accounts and backfill only verified legacy ownership."""
from alembic import op
import sqlalchemy as sa
revision = '20261029_04'
down_revision = '20261021_03'
branch_labels = depends_on = None


def upgrade():
    # Name the frozen unnamed unique so SQLite's batch recreation can remove it.
    legacy_name=next((u['name'] for u in sa.inspect(op.get_bind()).get_unique_constraints('channel_account')
        if u['column_names']==['platform_code','name']),None) or 'uq_channel_account_platform_code'
    with op.batch_alter_table('channel_account', naming_convention={'uq': 'uq_%(table_name)s_%(column_0_name)s'}) as b:
        b.drop_constraint('uq_channel_tenant', type_='unique')
        b.drop_constraint(legacy_name, type_='unique')
        b.create_unique_constraint('uq_channel_store_name', ['tenant_id', 'platform_code', 'name'])
        b.create_unique_constraint('uq_channel_external', ['tenant_id', 'platform_code', 'external_account_id'])
        b.add_column(sa.Column('created_at', sa.DateTime(timezone=True), nullable=False, server_default=sa.func.current_timestamp()))
    with op.batch_alter_table('user') as b:
        b.add_column(sa.Column('account_id', sa.Integer(), nullable=True))
        b.add_column(sa.Column('is_admin', sa.Boolean(), nullable=False, server_default='0'))
        b.create_foreign_key('fk_user_store', 'channel_account', ['account_id'], ['id'])
    connection = op.get_bind()
    # Preserve legacy single-store access. Future stores receive no implicit grants.
    connection.execute(sa.text("""INSERT INTO staff_account_access (user_id, account_id)
        SELECT u.id, c.id FROM user u JOIN channel_account c ON c.tenant_id=u.tenant_id
        WHERE u.kind='STAFF' AND NOT EXISTS (SELECT 1 FROM staff_account_access a WHERE a.user_id=u.id AND a.account_id=c.id)"""))
    connection.execute(sa.text("""UPDATE user SET is_admin=1 WHERE id IN
        (SELECT first_id FROM (SELECT MIN(id) AS first_id FROM user WHERE kind='STAFF' GROUP BY tenant_id) first_staff)"""))
    connection.execute(sa.text("""UPDATE user SET account_id=(SELECT MIN(c.id) FROM channel_account c WHERE c.tenant_id=user.tenant_id)
        WHERE kind IN ('CUSTOMER','GUEST') AND (SELECT COUNT(*) FROM channel_account c WHERE c.tenant_id=user.tenant_id)=1"""))


def downgrade():
    raise RuntimeError('Multi-store data cannot be collapsed safely; restore a verified backup.')
