"""Local simulation adapters. A real channel must verify provider signatures before normalize()."""
from dataclasses import dataclass
from datetime import datetime
import hashlib
import json
from typing import Protocol
from fastapi import APIRouter, Depends
from pydantic import Field, ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models import (User, ExternalCustomerIdentity, ChatThread, Message, ChannelEnvelope, ServiceOrder, utcnow)
from .schemas import Input
from .security import Identity, staff, require_store, fail
from .reception import writing, current_reception
from .views import message_view, conversation_view


class NormalizedMessage(Input):
    external_platform: str
    external_store_id: str = Field(min_length=1,max_length=128)
    external_conversation_id: str = Field(min_length=1,max_length=128)
    external_message_id: str = Field(min_length=1,max_length=128)
    external_customer_id: str = Field(min_length=1,max_length=128)
    external_order_id: str | None = Field(default=None,min_length=1,max_length=128)
    content: str = Field(min_length=1,max_length=10000)


class ChannelAdapter(Protocol):
    def normalize(self, external_store_id: str, payload: dict) -> NormalizedMessage: ...


@dataclass(frozen=True)
class SimulationAdapter:
    platform: str
    fields: tuple[str,...]

    def normalize(self, external_store_id, payload):
        msg,customer,conversation,text,order=self.fields
        try:
            return NormalizedMessage(external_platform=self.platform,external_store_id=external_store_id,
                external_message_id=payload.get(msg),external_customer_id=payload.get(customer),
                external_conversation_id=payload.get(conversation),content=payload.get(text),external_order_id=payload.get(order))
        except ValidationError:
            fail(422,'INVALID_CHANNEL_MESSAGE','模拟消息缺少标识、客户、会话或有效正文')


ADAPTERS={
    'TAOBAO':SimulationAdapter('TAOBAO',('msg_id','buyer_id','session_id','text','order_no')),
    'JD':SimulationAdapter('JD',('event_id','customer','chat_id','content','trade_id')),
    'DOUYIN':SimulationAdapter('DOUYIN',('message_id','buyer','conversation_id','content','order_id')),
    'SELF':SimulationAdapter('SELF',('message_id','buyer','conversation_id','content','order_id')),
}


def fingerprint(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,ensure_ascii=False,separators=(',',':')).encode()).hexdigest()


def ingest(db,identity,store_id,payload):
    with writing(db,identity):
        store=require_store(db,identity,store_id)
        adapter=ADAPTERS.get(store.platform_code)
        if not adapter:fail(422,'ADAPTER_UNAVAILABLE','该平台没有模拟适配器')
        n=adapter.normalize(store.external_account_id or store.entry_code,payload)
        digest=fingerprint(n.model_dump())
        old=db.scalar(select(ChannelEnvelope).where(ChannelEnvelope.tenant_id==identity.tenant_id,
            ChannelEnvelope.account_id==store.id,ChannelEnvelope.external_message_id==n.external_message_id).with_for_update())
        if old:
            if old.fingerprint!=digest:fail(409,'IDEMPOTENCY_MISMATCH','外部消息标识已被不同内容使用')
            message=db.get(Message,old.message_id)
            return {'message':message_view(db,message),'conversation_id':message.conversation_id,'duplicate':True,'data_source':'LOCAL_SIMULATION'}
        external=db.scalar(select(ExternalCustomerIdentity).where(ExternalCustomerIdentity.account_id==store.id,
            ExternalCustomerIdentity.external_user_id==n.external_customer_id))
        if external:
            user=db.get(User,external.user_id)
            if not user or not user.active or user.tenant_id!=identity.tenant_id or user.account_id!=store.id:
                fail(409,'INVALID_EXTERNAL_CUSTOMER','渠道客户映射无效')
        else:
            user=User(tenant_id=identity.tenant_id,account_id=store.id,kind='CUSTOMER',user_type='C',role='CUSTOMER',
                display_name='模拟客户 '+n.external_customer_id[:20])
            db.add(user);db.flush()
            db.add(ExternalCustomerIdentity(account_id=store.id,external_user_id=n.external_customer_id,user_id=user.id))
        thread=db.scalar(select(ChatThread).where(ChatThread.tenant_id==identity.tenant_id,
            ChatThread.account_id==store.id,ChatThread.customer_id==user.id).with_for_update())
        if not thread:
            thread=ChatThread(tenant_id=identity.tenant_id,account_id=store.id,customer_id=user.id)
            db.add(thread);db.flush()
        c=current_reception(db,thread);c.external_conversation_id=n.external_conversation_id
        if n.external_order_id:
            order=db.scalar(select(ServiceOrder).where(ServiceOrder.tenant_id==identity.tenant_id,
                ServiceOrder.account_id==store.id,ServiceOrder.external_order_id==n.external_order_id).with_for_update())
            if order:
                if order.customer_id not in (None,user.id):fail(409,'ORDER_CUSTOMER_MISMATCH','订单已关联其他客户')
                order.customer_id=user.id;order.conversation_id=c.id
        now=utcnow()
        message=Message(tenant_id=identity.tenant_id,thread_id=thread.id,conversation_id=c.id,
            sender_type='CUSTOMER',sender_user_id=user.id,content=n.content,
            external_message_id='external:'+fingerprint({'store':store.id,'message':n.external_message_id}),created_at=now)
        db.add(message);db.flush()
        thread.last_message_id=message.id;thread.last_message_at=now;thread.revision+=1
        c.last_message_at=now;c.last_customer_message_at=now;c.revision+=1
        db.add(ChannelEnvelope(tenant_id=identity.tenant_id,account_id=store.id,external_platform=n.external_platform,
            external_store_id=n.external_store_id,external_conversation_id=n.external_conversation_id,
            external_message_id=n.external_message_id,external_order_id=n.external_order_id,
            payload=payload,fingerprint=digest,message_id=message.id,received_time=now))
        if c.status=='AI_ACTIVE':
            from .workers import enqueue_reply
            enqueue_reply(db,c,message)
        result={'message':message_view(db,message),'conversation_id':c.id,'duplicate':False,'data_source':'LOCAL_SIMULATION'}
    return result


class Incoming(Input):
    payload: dict

router=APIRouter(tags=['模拟渠道'])

@router.post('/api/agent/stores/{store_id}/simulate-message')
def simulate(store_id:int,body:Incoming,identity:Identity=Depends(staff),db:Session=Depends(get_db)):
    if len(json.dumps(body.payload))>20000:fail(422,'PAYLOAD_TOO_LARGE','模拟消息过长')
    return ingest(db,identity,store_id,body.payload)
