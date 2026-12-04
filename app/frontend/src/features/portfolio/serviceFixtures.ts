import type { Reception, StoredMessage } from '../live/api';
import type { ServiceOrder, ServiceTicket } from '../live/service';

export type LocalConversation = Omit<Reception, 'store_name' | 'platform_code' | 'agent_name' | 'thread_revision'>;
export interface LocalMessage extends StoredMessage {
  clientId?: string;
  senderId?: number;
  seedQuestion?: string;
}
export interface LocalThread {
  id: number;
  storeId: number;
  customerId: number;
  customerName: string;
  revision: number;
  guest?: { visitorId: string; proof: string; token: string };
}
export interface LocalOrder extends ServiceOrder {
  customerId: number;
  variant: string;
  quantity: number;
  thumbnail: 'shirt' | 'trousers' | 'knit';
  receiver: string;
  address: string;
  carrier: string;
  tracking_number: string;
}
export type EventStatus = 'WAITING_COO' | 'ACKNOWLEDGED';
export interface LocalException {
  event_id: string;
  store_id: number;
  ticket_id: number;
  order_id: number | null;
  exception_type: string;
  summary: string;
  status: EventStatus;
  occurred_at: string;
  acknowledged_at: string | null;
}
export interface LocalTicket extends Omit<ServiceTicket, 'store_name' | 'platform_code' | 'assignee_name' | 'order'> {
  notes: NonNullable<ServiceTicket['notes']>;
  source_message_id: number | null;
}
export interface ServiceState {
  threads: LocalThread[];
  conversations: LocalConversation[];
  messages: LocalMessage[];
  orders: LocalOrder[];
  tickets: LocalTicket[];
  events: LocalException[];
  requests: Record<string, { itemId: number; fingerprint: string }>;
  next: { thread: number; conversation: number; customer: number; message: number; ticket: number; note: number; event: number };
}

export function createServiceState(anchor = Date.now()): ServiceState {
  const when = (minutes: number) => new Date(anchor + minutes * 60_000).toISOString();
  const state: ServiceState = {
    threads: [], conversations: [], messages: [], orders: [], tickets: [], events: [], requests: {},
    next: { thread: 220, conversation: 120, customer: 1100, message: 1, ticket: 3004, note: 1, event: 4004 },
  };
  const customers = [
    { id: 201, storeId: 1, customerId: 1001, customerName: '程女士' },
    { id: 202, storeId: 2, customerId: 1002, customerName: '罗先生' },
    { id: 203, storeId: 3, customerId: 1003, customerName: '小满' },
    { id: 204, storeId: 1, customerId: 1004, customerName: '顾女士' },
    { id: 205, storeId: 2, customerId: 1005, customerName: '宋先生' },
    { id: 206, storeId: 1, customerId: 1006, customerName: '许女士' },
  ];
  customers.forEach(customer => state.threads.push({ ...customer, revision: 1 }));

  type SeedMessage = [minutes: number, sender: 'CUSTOMER' | 'AI' | 'AGENT', content: string, seedQuestion?: string];
  function conversation(
    id: number, customerIndex: number, status: Reception['status'], messages: SeedMessage[],
    agent: { id: number; name: string } | null = null, summary: string | null = null,
  ) {
    const customer = customers[customerIndex];
    const last = messages.at(-1)!;
    const lastTime = when(last[0]);
    state.conversations.push({
      id, thread_id: customer.id, user_id: customer.customerId, store_id: customer.storeId,
      customer_name: customer.customerName, status, latest_message: last[2],
      current_agent_id: agent?.id ?? null, started_at: when(messages[0][0]), last_message_at: lastTime,
      reception_epoch: 1, revision: 1, closed_at: status === 'CLOSED' ? lastTime : null,
      handoff_requested_at: status === 'WAITING_USER' ? lastTime : null, consultation_summary: summary,
    });
    for (const [minutes, sender, content, seedQuestion] of messages) {
      state.messages.push({
        id: state.next.message++, conversation_id: id, thread_id: customer.id,
        sender_type: sender, sender_name: sender === 'CUSTOMER' ? customer.customerName : sender === 'AI' ? '云屿客服助手' : agent?.name || '客服',
        content, created_at: when(minutes), citations: [], trace_id: null, seedQuestion,
      });
    }
  }
  conversation(100, 0, 'CLOSED', [
    [-4320, 'CUSTOMER', '你好，米白色开衫是偏宽松的版型吗？'],
    [-4318, 'AGENT', '您好，这款是落肩版型。建议先参考商品详情里的胸围和衣长尺寸。'],
    [-4316, 'CUSTOMER', '好的，谢谢。'],
  ], { id: 2, name: '陈佳' }, '咨询开衫版型，已说明落肩设计并提供尺码选择指引。');

  conversation(101, 0, 'WAITING_USER', [
    [-12, 'CUSTOMER', '我前天买的米白色针织开衫，现在还没发货。周五要穿，还能赶上吗？'],
    [-11, 'AI', '这笔订单已超过约定发货时间，目前仍待发货。我帮您转人工核实库存和预计发出时间。', '米白色针织开衫什么时候发货？'],
    [-8, 'CUSTOMER', '麻烦帮忙确认，如果周五到不了也请告诉我。'],
  ]);
  conversation(102, 1, 'HUMAN_ACTIVE', [
    [-74, 'CUSTOMER', '风衣显示已经发货了，物流怎么两天都停在南京分拨中心？'],
    [-73, 'AI', '这笔订单的物流轨迹暂未更新。我已转人工客服核实包裹的最新位置。', '物流两天没有更新怎么办？'],
    [-62, 'AGENT', '您好，已记录这笔订单，正在核对物流停滞的原因。'],
    [-26, 'CUSTOMER', '好的，我希望今天能知道大概什么时候到。'],
  ], { id: 3, name: '周宁' });
  conversation(103, 2, 'AI_ACTIVE', [
    [-52, 'CUSTOMER', '日常衬衫试穿后不合适，可以申请退货吗？'],
    [-51, 'AI', '可先检查商品是否保持完好，并在订单页查看可申请的售后服务及条件。如有疑问，也可以转人工核对该订单。', '试穿的衬衫不合适能退货吗？'],
  ]);
  conversation(104, 3, 'CLOSED', [
    [-148, 'CUSTOMER', '这款通勤裤的 M 码裤长是多少？'],
    [-147, 'AGENT', '您好，M 码裤长约 98 厘米，建议与您常穿的裤子平铺尺寸对比。'],
    [-144, 'CUSTOMER', '明白了，我先量一下。'],
  ], { id: 1, name: '林晓' }, '已答复通勤裤 M 码裤长，客户确认收到。');
  conversation(105, 4, 'HUMAN_ACTIVE', [
    [-132, 'CUSTOMER', '今天买的两件短袖会一起发吗？'],
    [-122, 'AGENT', '您好，订单当前待发货。我会先核实仓库的打包安排。'],
    [-92, 'CUSTOMER', '好的，那我等你确认。'],
  ], { id: 1, name: '林晓' });
  conversation(106, 5, 'CLOSED', [
    [-2940, 'CUSTOMER', '燕麦色针织衫收到后发现袖口有一处抽丝。'],
    [-2928, 'AGENT', '收到，麻烦保留照片和包装，我来协助提交商品问题工单。'],
    [-1528, 'CUSTOMER', '换货已收到，这件没有问题了，谢谢。'],
  ], { id: 2, name: '陈佳' }, '针织衫袖口抽丝，已完成换货并由客户确认。');

  function order(index: number, details: Omit<LocalOrder, 'id'|'store_id'|'customerId'|'receiver'|'data_source'|'created_at'|'promised_ship_at'|'tracking'>,
    paid: number, promised: number, tracking: [number, string][] = []) {
    const customer = customers[index];
    state.orders.push({
      ...details, id: 2001 + index, store_id: customer.storeId, customerId: customer.customerId, receiver: customer.customerName,
      data_source: 'LOCAL', created_at: when(paid), promised_ship_at: when(promised),
      tracking: tracking.map(([minutes, description]) => ({ time: when(minutes), description })),
    });
  }
  order(0, {
    external_order_id: 'TB-120400082', product_name: '软糯罗纹针织开衫', variant: '米白色 / M', quantity: 1,
    thumbnail: 'knit', amount: '269.00', status: 'PENDING_SHIPMENT', shipment_status: 'NOT_SHIPPED', delayed: true,
    address: '上海市浦东新区 · 地址已脱敏', carrier: '待分配', tracking_number: '',
  }, -3200, -320);
  order(1, {
    external_order_id: 'JD-120300153', product_name: '轻量翻领通勤风衣', variant: '卡其色 / L', quantity: 1,
    thumbnail: 'shirt', amount: '389.00', status: 'SHIPPED', shipment_status: 'EXCEPTION', delayed: false,
    address: '江苏省南京市建邺区 · 地址已脱敏', carrier: '京东物流', tracking_number: 'JD******0153',
  }, -3600, -2160, [
    [-3400, '仓库已出库，包裹由承运商揽收'],
    [-3030, '包裹到达南京分拨中心'],
    [-71, '轨迹超过常规时效未更新，需核查'],
  ]);
  order(2, {
    external_order_id: 'DY-120300217', product_name: '纯棉日常衬衫', variant: '雾蓝色 / S', quantity: 1,
    thumbnail: 'shirt', amount: '169.00', status: 'DELIVERED', shipment_status: 'DELIVERED', delayed: false,
    address: '浙江省杭州市滨江区 · 地址已脱敏', carrier: '中通快递', tracking_number: 'ZT******0217',
  }, -2350, -910, [
    [-1660, '仓库已出库，包裹已揽收'],
    [-400, '配送站正在派件'],
    [-260, '包裹已签收'],
  ]);
  order(3, {
    external_order_id: 'TB-120400096', product_name: '高腰直筒通勤裤', variant: '深黑色 / M', quantity: 1,
    thumbnail: 'trousers', amount: '239.00', status: 'SHIPPED', shipment_status: 'IN_TRANSIT', delayed: false,
    address: '上海市徐汇区 · 地址已脱敏', carrier: '顺丰速运', tracking_number: 'SF******0096',
  }, -980, -250, [[-555, '包裹已揽收'], [-90, '包裹离开上海转运中心']]);
  order(4, {
    external_order_id: 'JD-120400061', product_name: '基础圆领棉质短袖', variant: '浅灰色 / XL', quantity: 2,
    thumbnail: 'shirt', amount: '158.00', status: 'PENDING_SHIPMENT', shipment_status: 'NOT_SHIPPED', delayed: false,
    address: '广东省深圳市南山区 · 地址已脱敏', carrier: '待分配', tracking_number: '',
  }, -150, 1290);
  order(5, {
    external_order_id: 'TB-120100147', product_name: '燕麦色圆领针织衫', variant: '燕麦色 / M', quantity: 1,
    thumbnail: 'knit', amount: '289.00', status: 'DELIVERED', shipment_status: 'DELIVERED', delayed: false,
    address: '浙江省杭州市西湖区 · 地址已脱敏', carrier: '顺丰速运', tracking_number: 'SF******0147',
  }, -8880, -7440, [[-8190, '包裹已揽收'], [-3140, '包裹已签收']]);

  function ticket(id: number, conversationId: number, orderId: number, type: string, description: string,
    assignee: number, priority: string, created: number, updates: [number, string, string][]) {
    const conversation = state.conversations.find(row => row.id === conversationId)!;
    const last = updates.at(-1)!;
    const notes = updates.map(([minutes, status, content]) => ({
      id: state.next.note++, actor_id: assignee, status, content, created_at: when(minutes),
    }));
    state.tickets.push({
      id, number: 'AS-' + String(id).padStart(6, '0'), store_id: conversation.store_id,
      conversation_id: conversation.id, order_id: orderId, status: last[1], description,
      ticket_type: type, revision: notes.length, priority, source: 'MANUAL',
      assignee_id: assignee, source_message_id: null,
      created_at: when(created), updated_at: when(last[0]), resolution: last[2], notes,
    });
  }
  ticket(3001, 102, 2002, 'LOGISTICS_EXCEPTION', '物流轨迹在南京分拨中心停留超过 48 小时，客户希望核实到货时间。', 3, 'HIGH', -65, [
    [-65, 'PENDING', '登记物流轨迹停滞，需核实包裹节点。'],
    [-61, 'PROCESSING', '已指派周宁，等待承运商核查反馈。'],
  ]);
  ticket(3002, 106, 2006, 'PRODUCT_ISSUE', '针织衫袖口抽丝，客户申请换货。', 2, 'NORMAL', -2927, [
    [-2927, 'PENDING', '已登记客户提供的商品问题。'],
    [-2760, 'PROCESSING', '核对商品问题后安排换货。'],
    [-1525, 'RESOLVED', '客户已签收换货，确认商品完好。'],
    [-1490, 'CLOSED', '客户确认完成售后，工单归档。'],
  ]);
  ticket(3003, 103, 2003, 'REFUND_ISSUE', '客户咨询试穿后退货条件，待确认是否需要登记退货申请。', 3, 'LOW', -48, [
    [-48, 'PENDING', '先核对退货条件，等待客户确认意向。'],
  ]);
  state.events.push(
    { event_id: 'EV-004001', store_id: 2, ticket_id: 3001, order_id: 2002, exception_type: 'LOGISTICS_EXCEPTION',
      summary: '客服登记物流轨迹停滞，等待核查和确认。', status: 'WAITING_COO', occurred_at: when(-65), acknowledged_at: null },
    { event_id: 'EV-004002', store_id: 1, ticket_id: 3002, order_id: 2006, exception_type: 'PRODUCT_ISSUE',
      summary: '客服登记商品质量问题，相关售后工单已归档。', status: 'ACKNOWLEDGED', occurred_at: when(-2927), acknowledged_at: when(-2760) },
    { event_id: 'EV-004003', store_id: 3, ticket_id: 3003, order_id: 2003, exception_type: 'REFUND_ISSUE',
      summary: '客服登记退款咨询，等待核实订单售后条件。', status: 'WAITING_COO', occurred_at: when(-48), acknowledged_at: null },
  );
  return state;
}
