import type {WorkbenchOrder} from '../workbench/types';
export const ticketLabels:Record<string,string>={LOGISTICS_EXCEPTION:'物流异常',SHIPMENT_DELAYED:'发货延迟',PRODUCT_ISSUE:'商品问题',REFUND_ISSUE:'退款问题',OTHER:'其他售后'};
export const ticketStatuses:Record<string,string>={PENDING:'待处理',PROCESSING:'处理中',RESOLVED:'已解决',CLOSED:'已关闭'};
export const orderStatuses:Record<string,string>={PENDING_SHIPMENT:'待发货',SHIPPED:'已发货',DELIVERED:'已签收',COMPLETED:'已完成'};
export const shipmentLabels:Record<string,string>={NOT_SHIPPED:'尚未发货',IN_TRANSIT:'运输中',EXCEPTION:'物流异常',DELIVERED:'已签收'};
export interface ServiceOrder {
  id:number;store_id:number;external_order_id:string;data_source:string;product_name:string;amount:string;
  status:string;shipment_status:string;promised_ship_at:string;delayed:boolean;created_at:string;
  tracking:{time:string;description:string}[];
  variant?:string;quantity?:number;thumbnail?:WorkbenchOrder['thumbnail'];receiver?:string;address?:string;
  carrier?:string;tracking_number?:string;
}
export interface ServiceTicket {id:number;number:string;store_id:number;store_name:string;platform_code:string;conversation_id:number;order_id:number|null;ticket_type:string;description:string;priority:string;status:string;assignee_id:number|null;assignee_name:string|null;source:string;resolution:string;revision:number;created_at:string;updated_at:string;order?:ServiceOrder|null;notes?:{id:number;actor_id:number;status:string;content:string;created_at:string}[]}
export interface Draft {conversation_id:number;order_id:number|null;source_message_id:number|null;ticket_type:string;description:string;priority:string;source:string}
export interface Assistance {mode:string;summary:string;recommendation:string;knowledge_sources:{document_title:string;version:number;content:string}[];draft:Draft}
export function orderView(o:ServiceOrder):WorkbenchOrder{
  const local = o.data_source === 'LOCAL';
  return {
    id:o.id, number:o.external_order_id, product:o.product_name, amount:Number(o.amount),
    status:o.delayed?'超时未发货':orderStatuses[o.status]||o.status, paidAt:o.created_at,
    thumbnail:o.thumbnail||'shirt', quantity:o.quantity??1, isMock:!local,
    variant:o.variant||(local?'标准规格':'模拟数据'), receiver:o.receiver||(local?'未填写':'演示客户'),
    address:o.address||(local?'未填写':'演示数据不包含个人地址'),
    carrier:o.carrier||shipmentLabels[o.shipment_status]||o.shipment_status,
    tracking:local?(o.tracking_number||'—'):(o.tracking.map(t=>t.description).join('；')||'尚无物流轨迹'),
    ...(local ? { promisedShipAt:o.promised_ship_at,
      shipmentStatus:shipmentLabels[o.shipment_status]||o.shipment_status, logisticsHistory:o.tracking } : {}),
  };
}
