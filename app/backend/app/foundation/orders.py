"""Read-only fact adapter. Replace this boundary with authorized OMS / ERPNext calls."""
from typing import Protocol
from sqlalchemy import select, or_
from app.models import ServiceOrder, ChannelAccount, utcnow
from app.services.knowledge_lifecycle import utc_naive
from .security import fail
from .views import iso

class OrderAdapter(Protocol):
    def get_order(self,db,tenant_id,store_id,order_id): ...
    def get_order_status(self,db,tenant_id,store_id,order_id): ...
    def get_shipment_status(self,db,tenant_id,store_id,order_id): ...

class MockOrderAdapter:
    def get_order(self,db,tenant_id,store_id,order_id):
        row=db.scalar(select(ServiceOrder).where(ServiceOrder.id==order_id,
            ServiceOrder.tenant_id==tenant_id,ServiceOrder.account_id==store_id))
        if not row:fail(404,'ORDER_NOT_FOUND','当前店铺没有该订单')
        return row
    def get_order_status(self,db,tenant_id,store_id,order_id):
        row=self.get_order(db,tenant_id,store_id,order_id)
        return {'status':row.status,'delayed':row.status=='PENDING_SHIPMENT' and utc_naive(row.promised_ship_at)<utc_naive()}
    def get_shipment_status(self,db,tenant_id,store_id,order_id):
        row=self.get_order(db,tenant_id,store_id,order_id)
        return {'status':row.shipment_status,'tracking':row.tracking}

adapter=MockOrderAdapter()

def for_conversation(db,c):
    return db.scalars(select(ServiceOrder).where(ServiceOrder.tenant_id==c.tenant_id,ServiceOrder.account_id==c.account_id,
        or_(ServiceOrder.conversation_id==c.id,ServiceOrder.customer_id==c.user_id)).order_by(ServiceOrder.id)).all()

def order_view(db,row):
    status=adapter.get_order_status(db,row.tenant_id,row.account_id,row.id)
    store=db.get(ChannelAccount,row.account_id)
    return {'id':row.id,'store_id':row.account_id,'platform_code':store.platform_code,'external_order_id':row.external_order_id,
        'data_source':row.data_source,'product_name':row.product_name,'amount':row.amount,'status':row.status,
        'shipment_status':row.shipment_status,'promised_ship_at':iso(row.promised_ship_at),'delayed':status['delayed'],
        'created_at':iso(row.created_at),'tracking':row.tracking}
