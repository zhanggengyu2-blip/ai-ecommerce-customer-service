"""Sanitized outbox and scoped pull/ack credentials for future Coo integration."""
import hashlib
import secrets
import uuid
from typing import Protocol
from fastapi import APIRouter, Depends, Query
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models import ExceptionEvent,IntegrationCredential,ChannelAccount,Tenant,ServiceTicket,utcnow
from .schemas import Input
from .security import Identity,staff,administrator,require_admin,require_store,selected_store_ids,bearer,fail
from .reception import writing
from .views import iso

SUMMARIES={'SHIPMENT_DELAYED':'客服确认登记发货延迟，等待进一步核实',
 'LOGISTICS_EXCEPTION':'客服确认登记物流异常，等待进一步核实',
 'PRODUCT_ISSUE':'客服确认登记商品问题，等待进一步核实',
 'REFUND_ISSUE':'客服确认登记退款问题，等待进一步核实',
 'OTHER':'客服确认登记其他售后问题，等待进一步核实'}

class EventNotifier(Protocol):
    """Future webhook delivery must reuse event_id as the consumer deduplication key."""
    def notify(self,event:dict) -> None: ...


def record(db,ticket):
    existing=db.scalar(select(ExceptionEvent).where(ExceptionEvent.tenant_id==ticket.tenant_id,
        ExceptionEvent.ticket_id==ticket.id,ExceptionEvent.event_type=='after_sale.exception_detected'))
    if existing:return existing
    event=ExceptionEvent(event_id=str(uuid.uuid4()),tenant_id=ticket.tenant_id,account_id=ticket.account_id,
        ticket_id=ticket.id,order_id=ticket.order_id,exception_type=ticket.ticket_type,
        summary=SUMMARIES[ticket.ticket_type])
    db.add(event);db.flush();return event


def event_view(db,row):
    store=db.get(ChannelAccount,row.account_id)
    return {'sequence':row.id,'event_id':row.event_id,'event_type':row.event_type,'source_system':'ai_customer_service',
        'tenant_id':row.tenant_id,'platform_code':store.platform_code,'store_id':row.account_id,
        'ticket_id':row.ticket_id,'order_id':row.order_id,'exception_type':row.exception_type,'summary':row.summary,
        'occurred_at':iso(row.occurred_at),'status':row.status,'acknowledged_at':iso(row.acknowledged_at),
        'data_source':'LOCAL_SIMULATION','delivery_mode':'PULL','webhook_status':'NOT_CONFIGURED'}


def integration(credentials:HTTPAuthorizationCredentials|None=Depends(bearer),db:Session=Depends(get_db)):
    if not credentials or not credentials.credentials.startswith('coo_'):
        fail(401,'INTEGRATION_AUTH_REQUIRED','需要专用系统对接凭证')
    digest=hashlib.sha256(credentials.credentials.encode()).hexdigest()
    key=db.scalar(select(IntegrationCredential).where(IntegrationCredential.key_hash==digest,IntegrationCredential.active.is_(True)))
    if not key or not db.get(Tenant,key.tenant_id).active:fail(401,'INTEGRATION_AUTH_REQUIRED','对接凭证已失效')
    return key


def integration_stores(db,key):
    return list(db.scalars(select(ChannelAccount.id).where(ChannelAccount.tenant_id==key.tenant_id,
        ChannelAccount.id.in_(key.store_ids),ChannelAccount.active.is_(True))).all())


class CredentialInput(Input):
    name:str=Field(min_length=1,max_length=100)
    store_ids:list[int]=Field(min_length=1,max_length=100)
    can_ack:bool=False

router=APIRouter(tags=['售后异常与 Coo 接口'])

@router.get('/api/agent/exception-events')
def events(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=100),store_id:int|None=None,
           platform_code:str='',status:str='',ticket_id:int|None=None,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    where=[ExceptionEvent.tenant_id==identity.tenant_id,ExceptionEvent.account_id.in_(selected_store_ids(db,identity,store_id,platform_code))]
    if status:
        if status not in ('WAITING_COO','ACKNOWLEDGED'):fail(422,'INVALID_STATUS','事件状态无效')
        where.append(ExceptionEvent.status==status)
    if ticket_id is not None:where.append(ExceptionEvent.ticket_id==ticket_id)
    total=db.scalar(select(func.count()).select_from(ExceptionEvent).where(*where))
    rows=db.scalars(select(ExceptionEvent).where(*where).order_by(ExceptionEvent.id.desc()).offset((page-1)*page_size).limit(page_size)).all()
    return {'items':[event_view(db,e) for e in rows],'total':total,'page':page,'page_size':page_size}


def credential_view(row):
    return {'id':row.id,'name':row.name,'store_ids':row.store_ids,'can_ack':row.can_ack,'active':row.active,'created_at':iso(row.created_at)}

@router.get('/api/admin/integration-credentials')
def credentials(identity:Identity=Depends(administrator),db:Session=Depends(get_db)):
    return {'items':[credential_view(k) for k in db.scalars(select(IntegrationCredential).where(
        IntegrationCredential.tenant_id==identity.tenant_id).order_by(IntegrationCredential.id)).all()]}

@router.post('/api/admin/integration-credentials')
def create_credential(body:CredentialInput,identity:Identity=Depends(administrator),db:Session=Depends(get_db)):
    with writing(db,identity):
        require_admin(db,identity)
        ids=sorted(set(body.store_ids))
        for store_id in ids:require_store(db,identity,store_id)
        raw='coo_'+secrets.token_urlsafe(36)
        row=IntegrationCredential(tenant_id=identity.tenant_id,name=body.name,store_ids=ids,can_ack=body.can_ack,
            key_hash=hashlib.sha256(raw.encode()).hexdigest(),created_by=identity.user_id)
        db.add(row);db.flush();result=credential_view(row)|{'access_token':raw}
    return result

@router.delete('/api/admin/integration-credentials/{ident}')
def revoke(ident:int,identity:Identity=Depends(administrator),db:Session=Depends(get_db)):
    with writing(db,identity):
        require_admin(db,identity)
        key=db.scalar(select(IntegrationCredential).where(IntegrationCredential.id==ident,IntegrationCredential.tenant_id==identity.tenant_id))
        if not key:fail(404,'CREDENTIAL_NOT_FOUND','对接凭证不存在')
        key.active=False
    return {'ok':True}

@router.get('/api/integrations/coo/events')
def pull(after_sequence:int=Query(0,ge=0),limit:int=Query(50,ge=1,le=100),key:IntegrationCredential=Depends(integration),db:Session=Depends(get_db)):
    rows=db.scalars(select(ExceptionEvent).where(ExceptionEvent.tenant_id==key.tenant_id,
        ExceptionEvent.account_id.in_(integration_stores(db,key)),ExceptionEvent.id>after_sequence)
        .order_by(ExceptionEvent.id).limit(limit+1)).all()
    items=rows[:limit]
    return {'items':[event_view(db,e) for e in items],'has_more':len(rows)>limit,
        'next_sequence':items[-1].id if items else after_sequence}

@router.post('/api/integrations/coo/events/{event_id}/ack')
def acknowledge(event_id:str,key:IntegrationCredential=Depends(integration),db:Session=Depends(get_db)):
    # Lock tenant before rechecking credential revocation, sharing the admin write fence.
    with writing(db):
        from .model_runtime import lock_tenant
        lock_tenant(db,key.tenant_id)
        key=db.scalar(select(IntegrationCredential).where(IntegrationCredential.id==key.id).with_for_update().execution_options(populate_existing=True))
        if not key.active:fail(401,'INTEGRATION_AUTH_REQUIRED','对接凭证已失效')
        if not key.can_ack:fail(403,'INTEGRATION_READ_ONLY','该凭证仅允许读取事件')
        event=db.scalar(select(ExceptionEvent).where(ExceptionEvent.event_id==event_id,
            ExceptionEvent.tenant_id==key.tenant_id,ExceptionEvent.account_id.in_(integration_stores(db,key))).with_for_update())
        if not event:fail(404,'EVENT_NOT_FOUND','异常事件不存在')
        if event.status!='ACKNOWLEDGED':event.status='ACKNOWLEDGED';event.acknowledged_at=utcnow()
        result=event_view(db,event)
    return result
