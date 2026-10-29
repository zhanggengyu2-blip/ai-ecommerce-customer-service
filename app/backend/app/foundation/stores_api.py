"""Explicit store selection and grants; tenant membership alone never grants chat access."""
from typing import Literal
from pydantic import Field
from fastapi import APIRouter, Depends
from sqlalchemy import select, delete
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models import ChannelAccount, StaffAccountAccess, User, Conversation, ChatThread
from .schemas import Input
from .security import Identity, staff, administrator, require_store, require_admin, selected_store_ids, fail
from .reception import writing
from .views import iso

router = APIRouter(tags=['多平台店铺'])
Platform = Literal['TAOBAO', 'JD', 'DOUYIN', 'SELF']


class StoreCreate(Input):
    name: str = Field(min_length=1, max_length=128)
    platform_code: Platform
    entry_code: str = Field(min_length=3, max_length=32, pattern=r'^[a-z0-9_-]+$')
    external_account_id: str | None = Field(default=None, min_length=1, max_length=128)


class StoreUpdate(Input):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    active: bool | None = None
    external_account_id: str | None = Field(default=None, min_length=1, max_length=128)


class AccessInput(Input):
    store_ids: list[int] = Field(max_length=100)


def store_view(row):
    return {'id': row.id, 'store_id': row.id, 'tenant_id': row.tenant_id, 'name': row.name,
            'platform_code': row.platform_code, 'entry_code': row.entry_code, 'active': row.active,
            'external_account_id': row.external_account_id, 'created_at': iso(row.created_at),
            'data_source': 'LOCAL_SIMULATION', 'connection_status': 'NOT_CONNECTED'}


@router.get('/api/admin/stores')
def stores(management: bool = False, identity: Identity = Depends(staff), db: Session = Depends(get_db)):
    query = select(ChannelAccount).where(ChannelAccount.tenant_id == identity.tenant_id)
    if management:
        require_admin(db, identity)
    else:
        query = query.where(ChannelAccount.id.in_(selected_store_ids(db, identity)))
    return {'items': [store_view(s) for s in db.scalars(query.order_by(ChannelAccount.id)).all()]}


@router.post('/api/admin/stores')
def create(body: StoreCreate, identity: Identity = Depends(administrator), db: Session = Depends(get_db)):
    with writing(db, identity):
        require_admin(db, identity)
        row = ChannelAccount(tenant_id=identity.tenant_id, name=body.name, platform_code=body.platform_code,
            entry_code=body.entry_code, external_account_id=body.external_account_id,
            category='SELF' if body.platform_code == 'SELF' else 'ECOMMERCE', commerce_enabled=True)
        db.add(row); db.flush()
        db.add(StaffAccountAccess(user_id=identity.user_id, account_id=row.id))
        result = store_view(row)
    return result


@router.patch('/api/admin/stores/{ident}')
def update(ident: int, body: StoreUpdate, identity: Identity = Depends(administrator), db: Session = Depends(get_db)):
    with writing(db, identity):
        require_admin(db, identity)
        row = db.scalar(select(ChannelAccount).where(ChannelAccount.id == ident,
            ChannelAccount.tenant_id == identity.tenant_id).with_for_update())
        if not row: fail(404, 'STORE_NOT_FOUND', '店铺不存在')
        for key, value in body.model_dump(exclude_unset=True).items():
            if key != 'external_account_id' and value is None: fail(422, 'INVALID_STORE', '名称与状态不能为空')
            setattr(row, key, value)
        result = store_view(row)
    return result


@router.get('/api/admin/users/{ident}/stores')
def access(ident: int, identity: Identity = Depends(administrator), db: Session = Depends(get_db)):
    user = db.get(User, ident)
    if not user or user.tenant_id != identity.tenant_id or user.kind != 'STAFF':
        fail(404, 'STAFF_NOT_FOUND', '客服不存在')
    return {'store_ids': list(db.scalars(select(StaffAccountAccess.account_id).join(ChannelAccount,
        ChannelAccount.id == StaffAccountAccess.account_id).where(StaffAccountAccess.user_id == ident,
        ChannelAccount.tenant_id == identity.tenant_id)).all())}


@router.put('/api/admin/users/{ident}/stores')
def set_access(ident: int, body: AccessInput, identity: Identity = Depends(administrator), db: Session = Depends(get_db)):
    with writing(db, identity):
        require_admin(db, identity)
        user = db.scalar(select(User).where(User.id == ident, User.tenant_id == identity.tenant_id,
            User.kind == 'STAFF').with_for_update())
        if not user: fail(404, 'STAFF_NOT_FOUND', '客服不存在')
        ids = set(body.store_ids)
        valid = set(db.scalars(select(ChannelAccount.id).where(ChannelAccount.tenant_id == identity.tenant_id,
            ChannelAccount.id.in_(ids))).all())
        if valid != ids: fail(404, 'STORE_NOT_FOUND', '授权范围包含不存在的店铺')
        # Prevent orphaned human ownership when an operator loses a store grant.
        for c in db.scalars(select(Conversation).where(Conversation.tenant_id == identity.tenant_id,
                Conversation.current_agent_id == ident, Conversation.status == 'HUMAN_ACTIVE',
                Conversation.account_id.not_in(ids)).with_for_update()).all():
            c.status = 'WAITING_USER'; c.current_agent_id = None; c.reception_epoch += 1; c.revision += 1
            db.get(ChatThread, c.thread_id).revision += 1
        db.execute(delete(StaffAccountAccess).where(StaffAccountAccess.user_id == ident))
        for store_id in ids: db.add(StaffAccountAccess(user_id=ident, account_id=store_id))
    return {'store_ids': sorted(ids)}


@router.get('/api/agent/stores/{ident}/staff')
def staff_for_store(ident: int, identity: Identity = Depends(staff), db: Session = Depends(get_db)):
    require_store(db, identity, ident)
    rows = db.scalars(select(User).join(StaffAccountAccess, StaffAccountAccess.user_id == User.id).where(
        StaffAccountAccess.account_id == ident, User.tenant_id == identity.tenant_id,
        User.kind == 'STAFF', User.active.is_(True))).all()
    return {'items': [{'id': u.id, 'display_name': u.display_name} for u in rows]}
