import type { KnowledgeSource, Reception, StoredMessage } from '../live/api';
import { orderStatuses, shipmentLabels, ticketLabels, ticketStatuses, type Assistance, type ServiceTicket } from '../live/service.ts';
import { addLocalTrace, allowedStoreIds, currentStaff, knowledgeSources, paginate, requireStore as requireActiveStore } from './admin.ts';
import { portfolioError, type PortfolioRequest, type PortfolioState } from './transport.ts';
import type { LocalConversation, LocalException, LocalMessage, LocalOrder, LocalThread, LocalTicket, ServiceState } from './serviceFixtures';

export { createServiceState } from './serviceFixtures.ts';

type Input = Record<string, unknown>;
const now = () => new Date().toISOString();

function objectBody(body: unknown): Input {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return portfolioError(422, 'INVALID_INPUT', '请填写完整的业务信息。');
  }
  return body as Input;
}
function field(body: Input, key: string, label: string, max = 10_000): string {
  const value = typeof body[key] === 'string' ? body[key].trim() : '';
  if (!value || value.length > max) {
    return portfolioError(422, 'INVALID_INPUT', label + '不能为空，且最多 ' + max + ' 个字符。');
  }
  return value;
}
function intField(value: unknown, label: string): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result <= 0) return portfolioError(422, 'INVALID_INPUT', '请选择' + label + '。');
  return result;
}
function optionalId(value: unknown, label: string): number | null {
  return value === null || value === undefined || value === '' ? null : intField(value, label);
}
function choice(value: unknown, values: readonly string[], label: string): string {
  if (typeof value !== 'string' || !values.includes(value)) return portfolioError(422, 'INVALID_INPUT', '请选择有效的' + label + '。');
  return value;
}
function includesKeyword(query: string, ...values: (string | undefined)[]) {
  return !query || values.some(value => value?.toLocaleLowerCase().includes(query));
}
function matches(params: URLSearchParams, name: string, value: string | number) {
  const selected = params.get(name);
  return !selected || selected === String(value);
}
function keyword(params: URLSearchParams) { return (params.get('keyword') || '').trim().toLocaleLowerCase(); }
function findStore(db: PortfolioState, id: number) {
  const store = db.admin.stores.find(row => row.id === id);
  if (!store) return portfolioError(404, 'STORE_NOT_FOUND', '店铺不存在。');
  return store;
}
function requireStore(db: PortfolioState, id: number) {
  return requireActiveStore(db.admin, id);
}
function filterByScope<T extends { store_id: number }>(db: PortfolioState, params: URLSearchParams, rows: T[]): T[] {
  const ids = new Set(allowedStoreIds(db.admin));
  const platform = params.get('platform_code');
  const allowed = new Set(db.admin.stores.filter(store => ids.has(store.id) && store.active
    && (!platform || store.platform_code === platform)).map(store => store.id));
  return rows.filter(row => allowed.has(row.store_id) && matches(params, 'store_id', row.store_id));
}
function threadFor(state: ServiceState, id: number) {
  const thread = state.threads.find(row => row.id === id);
  if (!thread) return portfolioError(404, 'THREAD_NOT_FOUND', '会话入口不存在。');
  return thread;
}
function conversationFor(state: ServiceState, id: number) {
  const conversation = state.conversations.find(row => row.id === id);
  if (!conversation) return portfolioError(404, 'CONVERSATION_NOT_FOUND', '接待记录不存在。');
  return conversation;
}
function latestConversation(state: ServiceState, threadId: number): LocalConversation | undefined {
  return lastWhere(state.conversations, row => row.thread_id === threadId);
}
function lastWhere<T>(rows: T[], predicate: (row: T) => boolean): T | undefined {
  for (let i = rows.length - 1; i >= 0; i--) {
    if (predicate(rows[i])) return rows[i];
  }
  return undefined;
}
function conversationView(db: PortfolioState, row: LocalConversation): Reception {
  const store = findStore(db, row.store_id);
  const agent = db.admin.staff.find(staff => staff.id === row.current_agent_id);
  return { ...row, store_name: store.name, platform_code: store.platform_code, agent_name: agent?.display_name || null,
    thread_revision: threadFor(db.service, row.thread_id).revision };
}
function ticketView(db: PortfolioState, row: LocalTicket, detail = false): ServiceTicket {
  const store = findStore(db, row.store_id);
  const assignee = db.admin.staff.find(staff => staff.id === row.assignee_id);
  const { notes, ...target } = row;
  const result: ServiceTicket = { ...target, store_name: store.name, platform_code: store.platform_code,
    assignee_name: assignee?.display_name || null };
  if (detail) {
    const order = db.service.orders.find(order => order.id === row.order_id);
    result.notes = notes.map(note => ({ ...note }));
    result.order = order ? orderView(order) : null;
  }
  return result;
}
function eventView(db: PortfolioState, row: LocalException) {
  const store = findStore(db, row.store_id);
  return { ...row, platform_code: store.platform_code, store_name: store.name };
}
function orderView({ customerId: _customerId, ...order }: LocalOrder) {
  return { ...order, delayed: order.status === 'PENDING_SHIPMENT' && Date.parse(order.promised_ship_at) < Date.now() };
}
function guestThread(db: PortfolioState, token: string | null, expectedId?: number): LocalThread {
  const thread = token && db.service.threads.find(row => row.guest?.token === token);
  if (!thread) return portfolioError(401, 'INVALID_VISITOR', '访客会话已失效，请重新连接。');
  if ((expectedId && thread.id !== expectedId) || !findStore(db, thread.storeId).active) {
    return portfolioError(403, 'CONVERSATION_FORBIDDEN', '当前访客无权访问这段会话。');
  }
  return thread;
}
function guestSession(db: PortfolioState, body: Input) {
  const entry = field(body, 'entry_code', '店铺入口', 100);
  const visitorId = field(body, 'visitor_id', '访客标识', 100);
  const proof = field(body, 'visitor_proof', '访客凭据', 100);
  const store = db.admin.stores.find(row => row.active && row.entry_code === entry);
  if (!store) return portfolioError(404, 'STORE_NOT_FOUND', '该店铺的客服入口暂时不可用。');
  const state = db.service;
  let thread = state.threads.find(row => row.storeId === store.id && row.guest?.visitorId === visitorId);
  if (!thread) {
    const customerId = state.next.customer++;
    thread = {
      id: state.next.thread++, storeId: store.id, customerId, customerName: '访客 ' + String(customerId),
      revision: 1, guest: { visitorId, proof, token: crypto.randomUUID() },
    };
    state.threads.push(thread);
  }
  if (thread.guest?.proof !== proof) return portfolioError(403, 'INVALID_VISITOR', '访客凭据不匹配。');
  return { access_token: thread.guest.token, visitor_proof: thread.guest.proof };
}

function touch(state: ServiceState, conversation: LocalConversation) {
  conversation.revision++;
  threadFor(state, conversation.thread_id).revision++;
}
function transition(state: ServiceState, row: LocalConversation, status: Reception['status'], agentId: number | null = null) {
  row.status = status;
  row.current_agent_id = agentId;
  row.reception_epoch++;
  if (status === 'CLOSED') row.closed_at = now();
  if (status === 'WAITING_USER') row.handoff_requested_at = now();
  touch(state, row);
}
function newConversation(db: PortfolioState, thread: LocalThread, staffId: number | null = null) {
  const time = now();
  const status: Reception['status'] = staffId ? 'HUMAN_ACTIVE' : db.admin.reception.enabled ? 'AI_ACTIVE' : 'WAITING_USER';
  const row: LocalConversation = {
    id: db.service.next.conversation++, thread_id: thread.id, user_id: thread.customerId, store_id: thread.storeId,
    customer_name: thread.customerName, status, latest_message: '', current_agent_id: staffId,
    started_at: time, last_message_at: time, reception_epoch: 1, revision: 1, closed_at: null,
    handoff_requested_at: status === 'WAITING_USER' ? time : null, consultation_summary: null,
  };
  thread.revision++;
  db.service.conversations.push(row);
  return row;
}
function messagesFor(state: ServiceState, params: URLSearchParams, thread: number, conversation?: number) {
  const after = Number(params.get('after_id')) || 0;
  const limit = Math.min(100, Math.max(1, Number(params.get('page_size')) || 25));
  const available = state.messages.filter(row => row.thread_id === thread && row.id > after
    && (conversation === undefined || row.conversation_id === conversation));
  const items = available.slice(0, limit).map(messageView);
  return { items, next_cursor: items.at(-1)?.id ?? after, has_more: available.length > items.length };
}
function messageView({ clientId: _clientId, senderId: _senderId, seedQuestion: _seed, ...message }: LocalMessage): StoredMessage {
  return message;
}
function appendMessage(state: ServiceState, row: LocalConversation, actor: 'CUSTOMER' | 'AGENT' | 'AI',
  name: string, content: string, options: { senderId?: number; clientId?: string; citations?: KnowledgeSource[]; traceId?: string } = {}) {
  const message: LocalMessage = {
    id: state.next.message++, conversation_id: row.id, thread_id: row.thread_id, sender_type: actor,
    sender_name: name, content, created_at: now(), citations: options.citations || [],
    trace_id: options.traceId || null, clientId: options.clientId, senderId: options.senderId,
  };
  row.last_message_at = message.created_at;
  row.latest_message = content;
  state.messages.push(message);
  touch(state, row);
  return message;
}
function existingMessage(state: ServiceState, threadId: number, actor: 'CUSTOMER' | 'AGENT', senderId: number, key: string, content: string) {
  const found = state.messages.find(row => row.thread_id === threadId && row.sender_type === actor
    && row.senderId === senderId && row.clientId === key);
  if (found && found.content !== content) {
    return portfolioError(409, 'IDEMPOTENCY_MISMATCH', '同一消息标识不能用于不同的内容。');
  }
  return found;
}
function ordersFor(db: PortfolioState, row: LocalConversation) {
  return db.service.orders.filter(order => order.store_id === row.store_id && order.customerId === row.user_id).map(orderView);
}
function pickOrder(orders: ReturnType<typeof ordersFor>, text: string) {
  return orders.find(o => text.toLocaleLowerCase().includes(o.external_order_id.toLocaleLowerCase()))
    || (orders.length === 1 ? orders[0] : undefined);
}
function orderInfo(order: ReturnType<typeof orderView>) {
  if (order.delayed) return '订单已超过约定发货时间，当前仍待发货。';
  if (order.shipment_status === 'EXCEPTION') return '订单物流轨迹有异常，需要人工核查。';
  return '订单状态为' + (orderStatuses[order.status] || '待核实')
    + '，物流状态为' + (shipmentLabels[order.shipment_status] || '待核实') + '。';
}
function localReply(db: PortfolioState, row: LocalConversation, text: string) {
  const askForAgent = /转人工|找人工|人工客服|投诉/.test(text);
  const addressedOrder = pickOrder(ordersFor(db, row), text);
  const sources = knowledgeSources(db.admin, row.store_id, text).slice(0, 2);
  let reply: string;
  let handoff = false;
  let citations: KnowledgeSource[] = [];
  if (askForAgent) {
    reply = '好的，已为您转接人工客服，请稍候。';
    handoff = true;
  } else if (addressedOrder && /订单|快递|物流|发货|包裹/.test(text)) {
    handoff = addressedOrder.delayed || addressedOrder.shipment_status === 'EXCEPTION';
    reply = '我查到' + orderInfo(addressedOrder) + (handoff ? '已转人工继续核实。' : '');
  } else if (sources.length) {
    citations = sources;
    reply = sources[0].content + ' 如需核对具体订单，可选择转人工。';
  } else if (/您好|你好|有人吗|在吗/.test(text)) {
    reply = '您好，我是店铺客服助手。您可以咨询商品、发货、物流或售后。';
  } else {
    reply = '我还没有找到足够的信息回答这个问题，已为您转接人工客服。';
    handoff = true;
  }
  const traceId = addLocalTrace(db.admin, {
    kind: 'question', query: text, store_id: row.store_id, conversation_id: row.id,
    reply, outcome: handoff ? 'HANDOFF' : 'ANSWERED', sources: citations,
  });
  appendMessage(db.service, row, 'AI', '云屿客服助手', reply, { citations, traceId });
  if (handoff) transition(db.service, row, 'WAITING_USER');
}
function sendCustomer(db: PortfolioState, thread: LocalThread, body: Input) {
  const state = db.service;
  const content = field(body, 'content', '消息');
  const key = field(body, 'client_message_id', '消息标识', 64);
  const existing = existingMessage(state, thread.id, 'CUSTOMER', thread.customerId, key, content);
  if (existing) return { message: messageView(existing), conversation: conversationView(db, conversationFor(state, existing.conversation_id)) };
  let row = latestConversation(state, thread.id);
  if (!row || row.status === 'CLOSED') row = newConversation(db, thread);
  const message = appendMessage(state, row, 'CUSTOMER', thread.customerName, content, { senderId: thread.customerId, clientId: key });
  if (row.status === 'AI_ACTIVE') {
    if (db.admin.reception.enabled) localReply(db, row, content);
    else transition(state, row, 'WAITING_USER');
  }
  return { message: messageView(message), conversation: conversationView(db, row) };
}
function sendAgent(db: PortfolioState, row: LocalConversation, body: Input) {
  const staff = currentStaff(db.admin);
  const content = field(body, 'content', '消息');
  const key = field(body, 'client_message_id', '消息标识', 64);
  const old = existingMessage(db.service, row.thread_id, 'AGENT', staff.id, key, content);
  if (old) {
    if (old.conversation_id !== row.id) return portfolioError(409, 'IDEMPOTENCY_MISMATCH', '该消息属于另一段接待。');
    return messageView(old);
  }
  if (row.status !== 'HUMAN_ACTIVE' || row.current_agent_id !== staff.id) {
    return portfolioError(403, 'NOT_RECEPTION_OWNER', '仅当前接待客服可以回复。');
  }
  return messageView(appendMessage(db.service, row, 'AGENT', staff.display_name, content, { senderId: staff.id, clientId: key }));
}
function checkEpoch(row: LocalConversation, body: Input) {
  if (Number(body.expected_epoch) !== row.reception_epoch) {
    return portfolioError(409, 'RECEPTION_CHANGED', '接待状态已变化，请刷新后确认。');
  }
}
function replay(state: ServiceState, key: string, payload: Input): number | undefined {
  const old = state.requests[key];
  if (old && old.fingerprint !== fingerprint(payload)) {
    return portfolioError(409, 'IDEMPOTENCY_MISMATCH', '同一请求标识不能用于不同操作。');
  }
  return old?.itemId;
}
function fingerprint(payload: Input) {
  return JSON.stringify(Object.fromEntries(Object.entries(payload).sort(([a], [b]) => a.localeCompare(b))));
}
function remember(state: ServiceState, key: string, payload: Input, itemId: number) {
  state.requests[key] = { itemId, fingerprint: fingerprint(payload) };
}
function agentTransition(db: PortfolioState, row: LocalConversation, action: string, body: Input) {
  const staff = currentStaff(db.admin);
  const state = db.service;
  if (action === 'close') {
    if (row.current_agent_id !== staff.id) return portfolioError(403, 'NOT_RECEPTION_OWNER', '仅当前接待客服可以关闭会话。');
    if (row.status === 'HUMAN_ACTIVE') {
      checkEpoch(row, body);
      transition(state, row, 'CLOSED', staff.id);
    }
    return conversationView(db, row);
  }
  if (action === 'claim' && row.status === 'HUMAN_ACTIVE' && row.current_agent_id === staff.id) return conversationView(db, row);
  if (staff.work_status !== 'ONLINE') return portfolioError(409, 'STAFF_OFFLINE', '请先切换为在线，再接入会话。');
  if (action === 'reopen') {
    const key = ['reopen', staff.id, row.id, field(body, 'request_id', '请求标识', 64)].join(':');
    const previous = replay(state, key, body);
    if (previous) return conversationView(db, conversationFor(state, previous));
    checkEpoch(row, body);
    if (row.status !== 'CLOSED' || latestConversation(state, row.thread_id)?.id !== row.id) {
      return portfolioError(409, 'RECEPTION_CHANGED', '只有最新的已结束接待可以重新开启。');
    }
    const fresh = newConversation(db, threadFor(state, row.thread_id), staff.id);
    remember(state, key, body, fresh.id);
    return conversationView(db, fresh);
  }
  checkEpoch(row, body);
  if (row.status !== 'WAITING_USER' && row.status !== 'AI_ACTIVE') {
    return portfolioError(409, 'RECEPTION_CHANGED', '该会话当前不可接入。');
  }
  transition(state, row, 'HUMAN_ACTIVE', staff.id);
  return conversationView(db, row);
}
function assistDraft(db: PortfolioState, row: LocalConversation): Assistance {
  const source = lastWhere(db.service.messages, m => m.conversation_id === row.id && m.sender_type === 'CUSTOMER');
  const orders = ordersFor(db, row);
  const query = source?.content || '';
  const order = pickOrder(orders, query);
  let type = 'OTHER';
  let summary = source ? '客户反馈：' + source.content.slice(0, 250) : '请核实客户诉求及订单。';
  if (order) {
    summary = order.external_order_id + '：' + orderInfo(order);
    if (order.delayed) type = 'SHIPMENT_DELAYED';
    else if (order.shipment_status === 'EXCEPTION') type = 'LOGISTICS_EXCEPTION';
  } else if (orders.length > 1) summary = '客户有多笔关联订单，请先核实本次咨询的订单。';
  if (type === 'OTHER' && /退款|退货/.test(query)) type = 'REFUND_ISSUE';
  else if (type === 'OTHER' && /质量|破损|抽丝|商品问题/.test(query)) type = 'PRODUCT_ISSUE';
  const sources = knowledgeSources(db.admin, row.store_id, query + ' ' + (ticketLabels[type] || '')).slice(0, 4);
  const urgent = type === 'SHIPMENT_DELAYED' || type === 'LOGISTICS_EXCEPTION';
  const recommendation = type === 'OTHER' ? '请核实后按实际诉求创建售后工单。'
    : '建议客服确认后创建' + ticketLabels[type] + '工单。';
  addLocalTrace(db.admin, {
    kind: 'assist', query: query || '检查订单与售后', store_id: row.store_id, conversation_id: row.id,
    outcome: 'CHECKED', sources, output: { summary, recommendation, order_id: order?.id ?? null, ticket_type: type },
  });
  return {
    mode: 'LOCAL_RULES', summary, recommendation, knowledge_sources: sources,
    draft: { conversation_id: row.id, order_id: order?.id || null, description: summary, source_message_id: source?.id || null,
      priority: urgent ? 'HIGH' : 'NORMAL', ticket_type: type, source: source ? 'AI_SUGGESTION' : 'MANUAL' },
  };
}
function ticketFor(db: PortfolioState, id: number) {
  const ticket = db.service.tickets.find(row => row.id === id);
  if (!ticket) return portfolioError(404, 'TICKET_NOT_FOUND', '工单不存在。');
  requireStore(db, ticket.store_id);
  return ticket;
}
function assigneeFor(db: PortfolioState, assigneeId: number | null, storeId: number) {
  if (assigneeId === null) return;
  const assignee = db.admin.staff.find(staff => staff.id === assigneeId);
  if (!assignee?.active || !assignee.store_ids.includes(storeId)) {
    return portfolioError(422, 'ASSIGNEE_UNAVAILABLE', '请选择拥有此店铺权限的在职员工。');
  }
}
function note(state: ServiceState, ticket: LocalTicket, staffId: number, content: string, time = now()) {
  ticket.notes.push({ id: state.next.note++, actor_id: staffId, status: ticket.status, created_at: time, content });
}
function createTicket(db: PortfolioState, body: Input) {
  const state = db.service;
  const staff = currentStaff(db.admin);
  const conversation = conversationFor(state, intField(body.conversation_id, '关联会话'));
  requireStore(db, conversation.store_id);
  const key = ['ticket-create', staff.id, field(body, 'request_id', '请求标识', 64)].join(':');
  const previous = replay(state, key, body);
  if (previous) return ticketView(db, ticketFor(db, previous), true);
  const description = field(body, 'description', '问题描述', 4000);
  const ticketType = choice(body.ticket_type, Object.keys(ticketLabels), '售后类型');
  const priority = choice(body.priority ?? 'NORMAL', ['LOW', 'NORMAL', 'HIGH'], '优先级');
  const source = choice(body.source ?? 'MANUAL', ['MANUAL', 'AI_SUGGESTION'], '工单来源');
  const orderId = optionalId(body.order_id, '关联订单');
  if (orderId && !ordersFor(db, conversation).some(row => row.id === orderId)) {
    return portfolioError(422, 'ORDER_CUSTOMER_MISMATCH', '所选订单不属于当前会话客户。');
  }
  const sourceMessage = optionalId(body.source_message_id, '来源消息');
  if ((source === 'AI_SUGGESTION' || sourceMessage !== null) && !state.messages.some(row => row.id === sourceMessage
      && row.conversation_id === conversation.id && row.sender_type === 'CUSTOMER')) {
    return portfolioError(422, 'SOURCE_MESSAGE_MISMATCH', '工单来源消息应属于本段客户咨询。');
  }
  const assignee = optionalId(body.assignee_id, '处理人');
  assigneeFor(db, assignee, conversation.store_id);
  const oldSuggestion = source === 'AI_SUGGESTION' && state.tickets.find(row => row.conversation_id === conversation.id
    && row.source === source && row.order_id === orderId && row.source_message_id === sourceMessage
    && row.ticket_type === ticketType && row.status !== 'CLOSED');
  if (oldSuggestion) {
    remember(state, key, body, oldSuggestion.id);
    return ticketView(db, oldSuggestion, true);
  }
  const id = state.next.ticket++;
  const time = now();
  const row: LocalTicket = {
    id, number: 'AS-' + String(id).padStart(6, '0'), store_id: conversation.store_id,
    conversation_id: conversation.id, order_id: orderId, source_message_id: sourceMessage,
    description, ticket_type: ticketType, priority, status: 'PENDING', assignee_id: assignee, source,
    resolution: '', revision: 1, created_at: time, updated_at: time, notes: [],
  };
  state.tickets.push(row);
  note(state, row, staff.id, '客服确认创建工单。', time);
  state.events.push({
    event_id: 'EV-' + String(state.next.event++).padStart(6, '0'), store_id: row.store_id,
    order_id: orderId, ticket_id: id, exception_type: ticketType,
    summary: '客服已登记' + ticketLabels[ticketType] + '，等待核查。', status: 'WAITING_COO',
    occurred_at: time, acknowledged_at: null,
  });
  touch(state, conversation);
  remember(state, key, body, id);
  return ticketView(db, row, true);
}
const ticketTransitions: Record<string, string[]> = { PENDING: ['PROCESSING', 'CLOSED'], PROCESSING: ['RESOLVED', 'CLOSED'], RESOLVED: ['CLOSED'] };
function editTicket(db: PortfolioState, row: LocalTicket, body: Input) {
  const staff = currentStaff(db.admin);
  const state = db.service;
  const key = ['ticket-update', staff.id, row.id, field(body, 'request_id', '请求标识', 64)].join(':');
  if (replay(state, key, body)) return ticketView(db, row, true);
  if (row.revision !== Number(body.expected_revision)) return portfolioError(409, 'TICKET_CHANGED', '工单已变化，请刷新后再操作。');
  if (row.status === 'CLOSED') return portfolioError(409, 'TICKET_CLOSED', '工单已关闭。');
  const next = choice(body.status ?? row.status, Object.keys(ticketStatuses), '工单状态');
  if (next !== row.status && !ticketTransitions[row.status]?.includes(next)) {
    return portfolioError(409, 'INVALID_TRANSITION', '请先完成工单的前置处理阶段。');
  }
  const resolution = typeof body.resolution === 'string' ? body.resolution.trim() : '';
  if (resolution.length > 4000) return portfolioError(422, 'INVALID_INPUT', '处理记录最多 4000 个字符。');
  if (next !== row.status && ['RESOLVED', 'CLOSED'].includes(next) && !resolution && !row.resolution) {
    return portfolioError(422, 'RESOLUTION_REQUIRED', '请填写处理结果或关闭原因。');
  }
  const assignee = body.assignee_id === undefined ? row.assignee_id : optionalId(body.assignee_id, '处理人');
  if (assignee !== row.assignee_id) assigneeFor(db, assignee, row.store_id);
  row.revision++;
  row.status = next;
  row.assignee_id = assignee;
  if (resolution) row.resolution = resolution;
  row.updated_at = now();
  note(state, row, staff.id, resolution || '更新工单状态或指派。', row.updated_at);
  touch(state, conversationFor(state, row.conversation_id));
  remember(state, key, body, row.id);
  return ticketView(db, row, true);
}
function exceptionFor(db: PortfolioState, id: string) {
  const event = db.service.events.find(row => row.event_id === id);
  if (!event) return portfolioError(404, 'EVENT_NOT_FOUND', '异常事件不存在。');
  requireStore(db, event.store_id);
  return event;
}

export function releaseLocalAssignments(state: ServiceState, staffId: number, revokedStores?: number[]) {
  const isRevoked = (storeId: number) => !revokedStores || revokedStores.includes(storeId);
  for (const row of state.conversations) {
    if (row.status === 'HUMAN_ACTIVE' && row.current_agent_id === staffId && isRevoked(row.store_id)) {
      transition(state, row, 'WAITING_USER');
    }
  }
  for (const ticket of state.tickets) {
    if (['PENDING', 'PROCESSING'].includes(ticket.status) && ticket.assignee_id === staffId && isRevoked(ticket.store_id)) {
      ticket.assignee_id = null;
      ticket.revision++;
      ticket.updated_at = now();
      note(state, ticket, staffId, '原处理人已不可用，等待重新指派。', ticket.updated_at);
    }
  }
}
export function pauseLocalReception(state: ServiceState) {
  state.conversations.filter(row => row.status === 'AI_ACTIVE').forEach(row => transition(state, row, 'WAITING_USER'));
}
export function seedServiceTraces(db: PortfolioState) {
  for (const message of db.service.messages) {
    if (!message.seedQuestion || message.trace_id) continue;
    const conversation = conversationFor(db.service, message.conversation_id);
    const sources = knowledgeSources(db.admin, conversation.store_id, message.seedQuestion).slice(0, 2);
    message.citations = sources;
    message.trace_id = addLocalTrace(db.admin, {
      kind: 'question', query: message.seedQuestion, store_id: conversation.store_id, conversation_id: conversation.id,
      outcome: message.content.includes('转人工') && conversation.id !== 103 ? 'HANDOFF' : 'ANSWERED',
      reply: message.content, sources, started_at: message.created_at,
    });
  }
}

function customerRequest(ctx: PortfolioRequest): unknown {
  const { path, method, body, token, db, params } = ctx;
  const state = db.service;
  if (path === '/api/auth/guest-session' && method === 'POST') return guestSession(db, objectBody(body));
  if (path === '/api/customer/chat' && method === 'POST') {
    const thread = guestThread(db, token);
    const row = latestConversation(state, thread.id) || newConversation(db, thread);
    return { thread_id: thread.id, conversation: conversationView(db, row) };
  }
  const match = path.match(/^\/api\/customer\/threads\/(\d+)(?:\/(messages|handoff|end))?$/);
  if (!match) return undefined;
  const thread = guestThread(db, token, Number(match[1]));
  if (method === 'GET' && match[2] === 'messages') return messagesFor(state, params, thread.id);
  if (method === 'POST' && match[2] === 'messages') return sendCustomer(db, thread, objectBody(body));
  const row = latestConversation(state, thread.id);
  if (!row) return portfolioError(404, 'CONVERSATION_NOT_FOUND', '接待记录不存在。');
  if (method === 'GET' && !match[2]) return { thread_id: thread.id, conversation: conversationView(db, row) };
  if (method === 'POST' && (match[2] === 'end' || match[2] === 'handoff')) {
    const values = objectBody(body);
    if (Number(values.conversation_id) !== row.id) return portfolioError(409, 'RECEPTION_CHANGED', '接待状态已变化，请刷新后确认。');
    if (match[2] === 'end' && row.status !== 'CLOSED') {
      checkEpoch(row, values);
      transition(state, row, 'CLOSED', row.current_agent_id);
    } else if (match[2] === 'handoff' && row.status === 'AI_ACTIVE') {
      checkEpoch(row, values);
      transition(state, row, 'WAITING_USER');
    }
    return conversationView(db, row);
  }
  return undefined;
}
function receptionRequest(ctx: PortfolioRequest): unknown {
  const { path, method, body, db, params } = ctx;
  const state = db.service;
  if (path === '/api/agent/heartbeat' && method === 'POST') return { server_time: now() };
  if (path === '/api/agent/presence' && method === 'PUT') {
    const staff = currentStaff(db.admin);
    staff.work_status = choice(objectBody(body).status, ['ONLINE', 'OFFLINE'], '在线状态');
    return { work_status: staff.work_status };
  }
  if (method === 'GET' && (path === '/api/agent/threads' || path === '/api/admin/conversations')) {
    const latest = new Map(state.conversations.map(row => [row.thread_id, row.id]));
    const q = keyword(params);
    const rows = filterByScope(db, params, state.conversations)
      .filter(row => path === '/api/agent/threads' ? latest.get(row.thread_id) === row.id : row.status === 'CLOSED')
      .filter(row => matches(params, 'customer_id', row.user_id) && matches(params, 'status', row.status)
        && includesKeyword(q, row.customer_name, row.latest_message, String(row.id)))
      .sort((a, b) => b.last_message_at.localeCompare(a.last_message_at));
    return paginate(params, rows.map(row => conversationView(db, row)));
  }
  const thread = path.match(/^\/api\/agent\/threads\/(\d+)\/messages$/);
  if (thread && method === 'GET') {
    const row = threadFor(state, Number(thread[1]));
    requireStore(db, row.storeId);
    return messagesFor(state, params, row.id);
  }
  // The admin knowledge request handler owns /usage and its local trace accounting.
  const match = path.match(/^\/api\/(agent|admin)\/conversations\/(\d+)(?:\/(messages|claim|close|reopen|context|after-sale-draft))?$/);
  if (!match) return undefined;
  const row = conversationFor(state, Number(match[2]));
  requireStore(db, row.store_id);
  const action = match[3];
  if (method === 'GET' && !action) return conversationView(db, row);
  if (method === 'GET' && action === 'messages') return messagesFor(state, params, row.thread_id, row.id);
  if (method === 'GET' && action === 'context') return {
    orders: ordersFor(db, row),
    tickets: state.tickets.filter(ticket => ticket.conversation_id === row.id).sort((a, b) => b.id - a.id)
      .map(ticket => ticketView(db, ticket)),
  };
  if (method === 'POST' && action === 'after-sale-draft') return assistDraft(db, row);
  if (method === 'POST' && action === 'messages') return sendAgent(db, row, objectBody(body));
  if (method === 'POST' && ['claim', 'close', 'reopen'].includes(action)) return agentTransition(db, row, action, objectBody(body));
  return undefined;
}
function serviceRecordsRequest(ctx: PortfolioRequest): unknown {
  const { path, method, body, db, params } = ctx;
  const state = db.service;
  if (path === '/api/agent/orders' && method === 'GET') {
    const q = keyword(params);
    const rows = filterByScope(db, params, state.orders)
      .filter(row => matches(params, 'status', row.status) && matches(params, 'shipment_status', row.shipment_status)
        && includesKeyword(q, row.external_order_id, row.product_name, row.receiver, row.tracking_number))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    return paginate(params, rows.map(orderView));
  }
  const order = path.match(/^\/api\/agent\/stores\/(\d+)\/orders\/(\d+)$/);
  if (order && method === 'GET') {
    const storeId = Number(order[1]);
    requireStore(db, storeId);
    const row = state.orders.find(row => row.store_id === storeId && row.id === Number(order[2]));
    if (!row) return portfolioError(404, 'ORDER_NOT_FOUND', '当前店铺没有此订单。');
    return orderView(row);
  }
  if (path === '/api/agent/tickets' && method === 'GET') {
    const q = keyword(params);
    const rows = filterByScope(db, params, state.tickets).filter(row => matches(params, 'status', row.status)
      && includesKeyword(q, row.description, row.number, ticketLabels[row.ticket_type], findStore(db, row.store_id).name))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    return paginate(params, rows.map(row => ticketView(db, row)));
  }
  if (path === '/api/agent/tickets' && method === 'POST') return createTicket(db, objectBody(body));
  const ticket = path.match(/^\/api\/agent\/tickets\/(\d+)$/);
  if (ticket && method === 'GET') return ticketView(db, ticketFor(db, Number(ticket[1])), true);
  if (ticket && method === 'PATCH') return editTicket(db, ticketFor(db, Number(ticket[1])), objectBody(body));
  if (path === '/api/agent/exception-events' && method === 'GET') {
    const q = keyword(params);
    const rows = filterByScope(db, params, state.events).filter(row => matches(params, 'status', row.status)
      && includesKeyword(q, row.event_id, row.summary, ticketLabels[row.exception_type]))
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at));
    return paginate(params, rows.map(row => eventView(db, row)));
  }
  const event = path.match(/^\/api\/agent\/exception-events\/([a-z\d-]+)$/i);
  if (event && method === 'GET') return eventView(db, exceptionFor(db, event[1]));
  if (event && method === 'PATCH') {
    const row = exceptionFor(db, event[1]);
    const status = choice(objectBody(body).status, ['WAITING_COO', 'ACKNOWLEDGED'], '事件状态') as LocalException['status'];
    if (status !== row.status) {
      row.status = status;
      row.acknowledged_at = status === 'ACKNOWLEDGED' ? now() : null;
    }
    return eventView(db, row);
  }
  return undefined;
}

export function serviceRequest(ctx: PortfolioRequest): unknown {
  if (ctx.path.startsWith('/api/customer/') || ctx.path === '/api/auth/guest-session') return customerRequest(ctx);
  if (ctx.token) return undefined;
  return receptionRequest(ctx) ?? serviceRecordsRequest(ctx);
}
