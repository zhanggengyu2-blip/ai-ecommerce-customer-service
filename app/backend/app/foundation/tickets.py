"""Service tickets: staff confirmation, narrow permissions and durable idempotency."""
from typing import Literal
from fastapi import APIRouter, Depends, Query
from pydantic import Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models import (ServiceTicket, TicketNote, ServiceOrder, User, Message, ReceptionRequest, StaffAccountAccess, utcnow)
from .schemas import Input
from .security import Identity, staff, require_store, selected_store_ids, fail
from .reception import writing, conversation_for
from .views import iso
from . import orders as O, knowledge as K
from .channels import fingerprint

TicketType=Literal['LOGISTICS_EXCEPTION','SHIPMENT_DELAYED','PRODUCT_ISSUE','REFUND_ISSUE','OTHER']
Status=Literal['PENDING','PROCESSING','RESOLVED','CLOSED']
LABELS={'LOGISTICS_EXCEPTION':'物流异常','SHIPMENT_DELAYED':'发货延迟','PRODUCT_ISSUE':'商品问题','REFUND_ISSUE':'退款问题','OTHER':'其他售后问题'}

class TicketCreate(Input):
    request_id:str=Field(min_length=8,max_length=64)
    conversation_id:int=Field(gt=0,strict=True)
    order_id:int|None=Field(default=None,gt=0,strict=True)
    source_message_id:int|None=Field(default=None,gt=0,strict=True)
    ticket_type:TicketType
    description:str=Field(min_length=1,max_length=4000)
    priority:Literal['LOW','NORMAL','HIGH']='NORMAL'
    assignee_id:int|None=Field(default=None,gt=0,strict=True)
    source:Literal['MANUAL','AI_SUGGESTION']='MANUAL'

class TicketUpdate(Input):
    request_id:str=Field(min_length=8,max_length=64)
    expected_revision:int=Field(ge=1,strict=True)
    status:Status|None=None
    assignee_id:int|None=Field(default=None,gt=0,strict=True)
    resolution:str=Field(default='',max_length=4000)


def ticket_for(db,identity,ident):
    row=db.scalar(select(ServiceTicket).where(ServiceTicket.id==ident,ServiceTicket.tenant_id==identity.tenant_id))
    if not row:fail(404,'TICKET_NOT_FOUND','工单不存在')
    require_store(db,identity,row.account_id)
    return row


def assignee_for(db,identity,store_id,ident):
    if ident is None:return
    user=db.scalar(select(User).join(StaffAccountAccess,StaffAccountAccess.user_id==User.id).where(User.id==ident,
        User.tenant_id==identity.tenant_id,User.kind=='STAFF',User.active.is_(True),StaffAccountAccess.account_id==store_id))
    if not user:fail(422,'ASSIGNEE_UNAVAILABLE','处理人必须是有权访问该店铺的有效员工')


def ticket_view(db,t,detail=False):
    store=require_store_internal(db,t)
    assignee=db.get(User,t.assignee_id) if t.assignee_id else None
    result={k:getattr(t,k) for k in ['id','tenant_id','platform_code','conversation_id','order_id','source_message_id',
        'ticket_type','description','priority','status','assignee_id','source','resolution','revision']}
    result.update(store_id=t.account_id,store_name=store.name,number=f'AS-{t.id:06d}',
        assignee_name=assignee.display_name if assignee else None,created_at=iso(t.created_at),updated_at=iso(t.updated_at))
    if detail:
        result['notes']=[{'id':n.id,'actor_id':n.actor_id,'status':n.status,'content':n.content,'created_at':iso(n.created_at)}
            for n in db.scalars(select(TicketNote).where(TicketNote.ticket_id==t.id).order_by(TicketNote.id)).all()]
        result['order']=O.order_view(db,O.adapter.get_order(db,t.tenant_id,t.account_id,t.order_id)) if t.order_id else None
    return result


def require_store_internal(db,t):
    from app.models import ChannelAccount
    return db.get(ChannelAccount,t.account_id)

router=APIRouter(tags=['售后工单与订单'])

@router.get('/api/agent/conversations/{ident}/context')
def context(ident:int,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    _,c=conversation_for(db,identity,ident)
    tickets=db.scalars(select(ServiceTicket).where(ServiceTicket.tenant_id==identity.tenant_id,
        ServiceTicket.account_id==c.account_id,ServiceTicket.conversation_id==c.id).order_by(ServiceTicket.id.desc())).all()
    return {'orders':[O.order_view(db,o) for o in O.for_conversation(db,c)],'tickets':[ticket_view(db,t) for t in tickets]}

@router.get('/api/agent/stores/{store_id}/orders/{ident}')
def order(store_id:int,ident:int,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    require_store(db,identity,store_id)
    return O.order_view(db,O.adapter.get_order(db,identity.tenant_id,store_id,ident))


def assist_snapshot(db,c):
    orders=[O.order_view(db,o) for o in O.for_conversation(db,c)]
    source=db.scalar(select(Message).where(Message.conversation_id==c.id,Message.tenant_id==c.tenant_id,
        Message.sender_type=='CUSTOMER').order_by(Message.id.desc()).limit(1))
    text=source.content if source else ''
    referenced=[o for o in orders if o['external_order_id'] in text]
    order=referenced[0] if len(referenced)==1 else orders[0] if len(orders)==1 else None
    ticket_type='OTHER'
    if order and order['delayed']:ticket_type='SHIPMENT_DELAYED'
    elif order and order['shipment_status']=='EXCEPTION':ticket_type='LOGISTICS_EXCEPTION'
    elif '退款' in text:ticket_type='REFUND_ISSUE'
    elif any(t in text for t in ['破损','质量','商品问题']):ticket_type='PRODUCT_ISSUE'
    # This is an explicit rule demo, with effective published sources, not a fabricated LLM call.
    sources=[]
    for doc,version,category in K.active_documents(db,c.tenant_id,account_id=c.account_id):
        if ticket_type=='SHIPMENT_DELAYED' and not any(t in version.content for t in ['发货','售后','客服']):continue
        sources.append({'document_id':doc.id,'document_title':doc.title,'version_id':version.id,
            'version':version.version,'content':version.content[:600]})
    summary=('模拟订单 '+order['external_order_id']+'：'+('已超过约定发货时间，尚未发货。' if order['delayed']
        else '物流轨迹异常，需要人工核实。' if order['shipment_status']=='EXCEPTION' else '当前状态 '+order['status']+'。')) if order else '客户有多笔关联订单，请先核实本次咨询的订单。' if len(orders)>1 else '请由客服核实客户诉求及订单。'
    recommendation=('建议客服确认后创建'+LABELS[ticket_type]+'工单。' if ticket_type!='OTHER' else '可按实际诉求创建售后工单。')
    return {'mode':'RULE_DEMO','data_source':'MOCK' if orders else 'NO_ORDER_SOURCE','summary':summary,
        'recommendation':recommendation,'knowledge_sources':sources[:5],
        'draft':{'conversation_id':c.id,'order_id':order['id'] if order else None,
            'source_message_id':source.id if source else None,'ticket_type':ticket_type,
            'description':summary,'priority':'HIGH' if ticket_type in ('SHIPMENT_DELAYED','LOGISTICS_EXCEPTION') else 'NORMAL',
            'source':'AI_SUGGESTION'}}

@router.post('/api/agent/conversations/{ident}/after-sale-draft')
def draft(ident:int,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    _,c=conversation_for(db,identity,ident)
    return assist_snapshot(db,c)

@router.get('/api/agent/tickets')
def tickets(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=100),store_id:int|None=None,
            platform_code:str='',status:str='',keyword:str='',identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    where=[ServiceTicket.tenant_id==identity.tenant_id,ServiceTicket.account_id.in_(selected_store_ids(db,identity,store_id,platform_code))]
    if status:
        if status not in ('PENDING','PROCESSING','RESOLVED','CLOSED'):fail(422,'INVALID_STATUS','工单状态无效')
        where.append(ServiceTicket.status==status)
    if keyword.strip():where.append(ServiceTicket.description.contains(keyword.strip(),autoescape=True))
    total=db.scalar(select(func.count()).select_from(ServiceTicket).where(*where))
    rows=db.scalars(select(ServiceTicket).where(*where).order_by(ServiceTicket.updated_at.desc(),ServiceTicket.id.desc())
        .offset((page-1)*page_size).limit(page_size)).all()
    return {'items':[ticket_view(db,t) for t in rows],'total':total,'page':page,'page_size':page_size}

@router.get('/api/agent/tickets/{ident}')
def detail(ident:int,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    return ticket_view(db,ticket_for(db,identity,ident),True)

@router.post('/api/agent/tickets')
def create(body:TicketCreate,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    with writing(db,identity):
        thread,c=conversation_for(db,identity,body.conversation_id,locked=True)
        digest=fingerprint(body.model_dump(exclude={'request_id'}))
        old=db.scalar(select(ServiceTicket).where(ServiceTicket.tenant_id==identity.tenant_id,
            ServiceTicket.created_by==identity.user_id,ServiceTicket.request_id==body.request_id))
        if old:
            require_store(db,identity,old.account_id)
            if old.fingerprint!=digest:fail(409,'IDEMPOTENCY_MISMATCH','请求标识已用于不同工单')
            return ticket_view(db,old,True)
        if body.order_id:
            order=O.adapter.get_order(db,identity.tenant_id,c.account_id,body.order_id)
            if order.customer_id!=c.user_id:fail(422,'ORDER_CUSTOMER_MISMATCH','订单不属于当前会话客户')
        if body.source_message_id:
            message=db.get(Message,body.source_message_id)
            if not message or message.tenant_id!=c.tenant_id or message.conversation_id!=c.id or message.sender_type!='CUSTOMER':
                fail(422,'SOURCE_MESSAGE_MISMATCH','来源消息不属于该会话')
        if body.source=='AI_SUGGESTION' and not body.source_message_id:fail(422,'SOURCE_REQUIRED','建议工单需要客户来源消息')
        draft_key=fingerprint({'conversation':c.id,'message':body.source_message_id,'order':body.order_id,'type':body.ticket_type}) if body.source=='AI_SUGGESTION' else None
        if draft_key:
            old=db.scalar(select(ServiceTicket).where(ServiceTicket.tenant_id==identity.tenant_id,ServiceTicket.draft_key==draft_key))
            if old:return ticket_view(db,old,True)
        assignee_for(db,identity,c.account_id,body.assignee_id)
        values=body.model_dump(exclude={'request_id'})
        row=ServiceTicket(**values,tenant_id=identity.tenant_id,account_id=c.account_id,
            platform_code=require_store(db,identity,c.account_id).platform_code,created_by=identity.user_id,
            request_id=body.request_id,fingerprint=digest,draft_key=draft_key)
        db.add(row);db.flush()
        thread.revision+=1
        db.add(TicketNote(ticket_id=row.id,actor_id=identity.user_id,status='PENDING',content='客服确认创建工单'))
        from . import ticket_hooks
        ticket_hooks.created(db,row)
        result=ticket_view(db,row,True)
    return result

@router.patch('/api/agent/tickets/{ident}')
def update(ident:int,body:TicketUpdate,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    with writing(db,identity):
        row=ticket_for(db,identity,ident);thread,_=conversation_for(db,identity,row.conversation_id,locked=True);scope=f'ticket:{ident}'
        digest=fingerprint(body.model_dump(exclude={'request_id'}))
        old=db.scalar(select(ReceptionRequest).where(ReceptionRequest.tenant_id==identity.tenant_id,
            ReceptionRequest.actor_id==identity.user_id,ReceptionRequest.scope==scope,ReceptionRequest.request_key==body.request_id))
        if old:
            if old.fingerprint!=digest:fail(409,'IDEMPOTENCY_MISMATCH','请求标识已用于不同工单操作')
            return old.result
        if row.revision!=body.expected_revision:fail(409,'TICKET_CHANGED','工单已变化，请刷新后再操作')
        allowed={'PENDING':{'PROCESSING','CLOSED'},'PROCESSING':{'RESOLVED','CLOSED'},'RESOLVED':{'CLOSED'},'CLOSED':set()}
        if row.status=='CLOSED':fail(409,'TICKET_CLOSED','工单已关闭')
        if body.status and body.status!=row.status:
            if body.status not in allowed[row.status]:fail(409,'INVALID_TRANSITION','请按待处理、处理中、已解决、已关闭的顺序处理')
            if body.status in ('RESOLVED','CLOSED') and not (body.resolution.strip() or row.resolution):fail(422,'RESOLUTION_REQUIRED','请填写处理结果或关闭原因')
            row.status=body.status
        if 'assignee_id' in body.model_fields_set:
            assignee_for(db,identity,row.account_id,body.assignee_id);row.assignee_id=body.assignee_id
        if body.resolution:row.resolution=body.resolution
        row.revision+=1;row.updated_at=utcnow();thread.revision+=1
        db.add(TicketNote(ticket_id=row.id,actor_id=identity.user_id,status=row.status,content=body.resolution or '更新工单状态或指派'))
        db.flush();result=ticket_view(db,row,True)
        db.add(ReceptionRequest(tenant_id=identity.tenant_id,actor_id=identity.user_id,scope=scope,
            request_key=body.request_id,fingerprint=digest,result=result))
    return result
