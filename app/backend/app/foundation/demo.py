"""Opt-in, repeatable demo records; existing stores, chats and keys are never reset."""
from datetime import timedelta
from fastapi import APIRouter, Depends
from sqlalchemy import select
from sqlalchemy.orm import Session
from app.core.database import get_db
from app.models import ChannelAccount, StaffAccountAccess, ServiceOrder, KnowledgeCategory, Document, DocumentVersion, Chunk, utcnow
from .security import Identity, administrator, require_admin
from .reception import writing
from .channels import ingest
from .views import iso

router=APIRouter(tags=['可重复演示'])

def seed(db,identity):
    with writing(db,identity):
        require_admin(db,identity)
        stores=[]
        for platform,name,code in [('TAOBAO','淘宝演示店 A','demo-tb'),('JD','京东演示店 B','demo-jd')]:
            entry=f'{code}-{identity.tenant_id}'
            store=db.scalar(select(ChannelAccount).where(ChannelAccount.entry_code==entry,ChannelAccount.tenant_id==identity.tenant_id))
            if not store:
                store=ChannelAccount(tenant_id=identity.tenant_id,name=name,platform_code=platform,entry_code=entry,
                    external_account_id=entry,category='ECOMMERCE',commerce_enabled=True)
                db.add(store);db.flush()
            if not db.scalar(select(StaffAccountAccess.id).where(StaffAccountAccess.user_id==identity.user_id,StaffAccountAccess.account_id==store.id)):
                db.add(StaffAccountAccess(user_id=identity.user_id,account_id=store.id))
            stores.append(store)
        category=db.scalar(select(KnowledgeCategory).where(KnowledgeCategory.tenant_id==identity.tenant_id,KnowledgeCategory.name=='V2 演示知识'))
        if not category:
            category=KnowledgeCategory(tenant_id=identity.tenant_id,name='V2 演示知识',description='仅用于本地模拟场景',created_by_user_id=identity.user_id,updated_by_user_id=identity.user_id)
            db.add(category);db.flush()
        for store in stores:
            title=store.name+'发货与售后规则（模拟）'
            doc=db.scalar(select(Document).where(Document.tenant_id==identity.tenant_id,Document.account_id==store.id,Document.title==title))
            if not doc:
                text=('本演示店约定付款后 48 小时内发货。' if store.platform_code=='TAOBAO' else '本演示店约定付款后 24 小时内发货。')+'发生发货延迟或物流异常时，由客服核对订单事实、确认创建售后工单并指派处理。客服不能在未核实前声称完成退款或已经解决问题。'
                doc=Document(tenant_id=identity.tenant_id,account_id=store.id,title=title,category_id=category.id,scope='STORE',updated_by_user_id=identity.user_id)
                db.add(doc);db.flush()
                version=DocumentVersion(document_id=doc.id,version=1,status='PUBLISHED',content=text,purpose='模拟售后政策',published_at=utcnow())
                db.add(version);db.flush();doc.current_version_id=version.id
                db.add(Chunk(tenant_id=identity.tenant_id,account_id=store.id,document_version_id=version.id,ordinal=1,content=text))
        cases=[(stores[0],'demo-delay','PENDING_SHIPMENT','NOT_SHIPPED',-24,'为什么订单迟迟没发货？'),
               (stores[1],'demo-exception','SHIPPED','EXCEPTION',-12,'物流好几天没动了，请帮我核实。'),
               (stores[0],'demo-normal','PENDING_SHIPMENT','NOT_SHIPPED',24,'订单什么时候发货？'),
               (stores[1],'demo-transit','SHIPPED','IN_TRANSIT',-6,'请问我的包裹现在是什么状态？')]
        for store,external,status,shipment,hours,text in cases:
            if not db.scalar(select(ServiceOrder.id).where(ServiceOrder.account_id==store.id,ServiceOrder.external_order_id==external)):
                db.add(ServiceOrder(tenant_id=identity.tenant_id,account_id=store.id,external_order_id=external,status=status,
                    shipment_status=shipment,product_name='演示款休闲衬衫',amount='129.00',promised_ship_at=utcnow()+timedelta(hours=hours),
                    tracking=[{'time':iso(utcnow()),'description':'模拟物流停滞，待承运方核实' if shipment=='EXCEPTION' else '模拟包裹运输中'}] if status=='SHIPPED' else []))
        db.flush()
        store_ids=[s.id for s in stores]
    results=[]
    for store,external,status,shipment,hours,text in cases:
        if store.platform_code=='TAOBAO':
            payload={'msg_id':'initial-'+external,'buyer_id':external,'session_id':external,'text':text,'order_no':external}
        else:
            payload={'event_id':'initial-'+external,'customer':external,'chat_id':external,'content':text,'trade_id':external}
        results.append(ingest(db,identity,store.id,payload))
    return {'stores':store_ids,'conversations':[r['conversation_id'] for r in results],'data_source':'LOCAL_SIMULATION',
        'assistant_mode':'RULE_DEMO','note':'已创建四类模拟订单与两个平台的咨询；重复初始化不重复创建。演示知识未向量化，真实 AI 使用前请在知识管理重新发布。'}

@router.post('/api/admin/demo/multichannel')
def initialize(identity:Identity=Depends(administrator),db:Session=Depends(get_db)):
    return seed(db,identity)
