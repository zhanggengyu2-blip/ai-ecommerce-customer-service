import type { KnowledgeSource, Staff } from '../live/api';
import { platformLabels, type Store } from '../live/multichannel.ts';
import { createKnowledgeState, knowledgeRequest, type KnowledgeState } from './adminKnowledge.ts';
import { pauseLocalReception, releaseLocalAssignments } from './service.ts';
import { portfolioError, type PortfolioRequest } from './transport.ts';

export { knowledgeSources } from './adminKnowledge.ts';

export interface PortfolioStaff extends Staff {
  store_ids: number[];
}
export type PortfolioStore = Store;
type RoleName = 'dialogue' | 'embedding' | 'rerank';
type ModelSelection = { provider: string; model_id: string; dimension: number | null };
type TraceKind = 'question' | 'recall_test' | 'config_check' | 'ingestion' | 'summary' | 'assist' | 'comfort';
interface TraceInput {
  kind: TraceKind;
  query: string;
  store_id?: number | null;
  conversation_id?: number | null;
  reply?: string;
  outcome: string;
  sources?: KnowledgeSource[];
  input?: Record<string, unknown>;
  output?: Record<string, unknown>;
  started_at?: string;
}
interface TraceNode {
  id: number;
  name: string;
  type: string;
  location: 'local';
  status: 'SUCCESS';
  model: '';
  latency_ms: null;
  attempt: number;
  usage: Record<string, never>;
  payloads: { input: Record<string, unknown>; output: Record<string, unknown> };
  error: null;
}
interface PortfolioTrace {
  trace_id: string;
  kind: TraceKind;
  store_id: number | null;
  conversation_id: number | null;
  query: string;
  route: 'LOCAL';
  status: 'SUCCESS';
  outcome: string;
  model: '';
  handoff: boolean;
  capture_complete: true;
  final_reply: string;
  error: null;
  started_at: string;
  latency_ms: null;
  nodes: TraceNode[];
  context_sources: KnowledgeSource[];
  capture_errors: string[];
}
export interface AdminState {
  actor_id: number;
  stores: PortfolioStore[];
  staff: PortfolioStaff[];
  reception: { enabled: boolean; version: number };
  models: { version: number; selections: Record<RoleName, ModelSelection> };
  retrieval: { version: number; final_top_k: number; min_score: number };
  knowledge: KnowledgeState;
  traces: PortfolioTrace[];
  nextTraceId: number;
}

const modelCatalog: Record<RoleName, Record<string, string[]>> = {
  dialogue: { deepseek: ['deepseek-flash', 'deepseek-v4-pro'], dashscope: ['qwen-plus', 'qwen-max', 'qwen-turbo'] },
  embedding: { dashscope: ['text-embedding-v4', 'text-embedding-v3'] },
  rerank: { dashscope: ['qwen3.7-text-rerank', 'qwen3-rerank'] },
};
const roleNames: RoleName[] = ['dialogue', 'embedding', 'rerank'];
const roleLabels: Record<RoleName, string> = { dialogue: '对话推理', embedding: '向量化', rerank: '重排序' };

export function createAdminState(): AdminState {
  return {
    actor_id: 1,
    stores: [
      { id: 1, name: '云屿生活旗舰店', platform_code: 'TAOBAO', entry_code: 'yunyu-taobao', active: true, external_account_id: 'TB-YY0128', data_source: 'LOCAL' },
      { id: 2, name: '云屿生活京东店', platform_code: 'JD', entry_code: 'yunyu-jd', active: true, external_account_id: 'JD-YY0206', data_source: 'LOCAL' },
      { id: 3, name: '云屿生活抖音店', platform_code: 'DOUYIN', entry_code: 'yunyu-douyin', active: true, external_account_id: 'DY-YY0315', data_source: 'LOCAL' },
    ],
    staff: [
      { id: 1, display_name: '林晓', username: 'lin.xiao', active: true, is_admin: true, work_status: 'ONLINE', store_ids: [1, 2, 3] },
      { id: 2, display_name: '陈佳', username: 'chen.jia', active: true, is_admin: false, work_status: 'ONLINE', store_ids: [1, 2] },
      { id: 3, display_name: '周宁', username: 'zhou.ning', active: true, is_admin: false, work_status: 'OFFLINE', store_ids: [2, 3] },
    ],
    reception: { enabled: true, version: 1 },
    models: { version: 1, selections: {
      dialogue: { provider: 'deepseek', model_id: 'deepseek-flash', dimension: null },
      embedding: { provider: 'dashscope', model_id: 'text-embedding-v4', dimension: 1024 },
      rerank: { provider: 'dashscope', model_id: 'qwen3.7-text-rerank', dimension: null },
    } },
    retrieval: { version: 1, final_top_k: 5, min_score: 0.30 },
    knowledge: createKnowledgeState(),
    traces: [],
    nextTraceId: 1,
  };
}

export function currentStaff(admin: AdminState): PortfolioStaff {
  return admin.staff.find(row => row.id === admin.actor_id && row.active)
    ?? admin.staff.find(row => row.is_admin && row.active)
    ?? portfolioError(409, 'NO_ACTIVE_STAFF', '工作台没有可用的员工，请恢复初始数据。');
}

export function allowedStoreIds(admin: AdminState): number[] {
  const grants = currentStaff(admin).store_ids;
  return admin.stores.filter(store => store.active && grants.includes(store.id)).map(store => store.id);
}

export function requireAdministrator(admin: AdminState): PortfolioStaff {
  const staff = currentStaff(admin);
  if (!staff.is_admin) portfolioError(403, 'ADMIN_REQUIRED', '此操作需要管理权限。');
  return staff;
}

export function requireStore(admin: AdminState, id: number): PortfolioStore {
  const store = admin.stores.find(row => row.id === id && row.active);
  if (!store || !currentStaff(admin).store_ids.includes(id)) {
    portfolioError(404, 'STORE_NOT_FOUND', '店铺不存在、已停用或未获授权。');
  }
  return store;
}

export function recordBody(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function textValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function nextId(items: readonly { id: number }[]): number {
  return Math.max(0, ...items.map(row => row.id)) + 1;
}

export function paginate<T>(params: URLSearchParams, rows: T[]) {
  const positive = (value: string | null, fallback: number) => {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : fallback;
  };
  const page = positive(params.get('page'), 1);
  const pageSize = Math.min(100, positive(params.get('page_size'), 25));
  return { items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, page_size: pageSize };
}

export function verifyVersion(actual: number, expected: unknown, label: string) {
  if (expected === null || expected === undefined || Number(expected) !== actual) {
    portfolioError(409, 'VERSION_CONFLICT', `${label}已更新，请刷新后重试。`);
  }
}

export function addLocalTrace(admin: AdminState, data: TraceInput): string {
  const id = admin.nextTraceId++;
  const label: Record<TraceKind, string> = {
    question: '接待规则匹配', recall_test: '关键词与业务词匹配', config_check: '配置项检查',
    ingestion: '文本切片与版本发布', summary: '接待记录整理', assist: '售后规则核对', comfort: '等待状态提示',
  };
  const sources = data.sources ?? [];
  const trace: PortfolioTrace = {
    trace_id: `local-${id}`,
    kind: data.kind,
    store_id: data.store_id ?? null,
    conversation_id: data.conversation_id ?? null,
    query: data.query,
    route: 'LOCAL',
    status: 'SUCCESS',
    outcome: data.outcome,
    model: '',
    handoff: data.outcome === 'HANDOFF',
    capture_complete: true,
    final_reply: data.reply ?? '',
    error: null,
    started_at: data.started_at ?? new Date().toISOString(),
    latency_ms: null,
    context_sources: sources,
    capture_errors: [],
    nodes: [{
      id, name: label[data.kind], type: data.kind, location: 'local', status: 'SUCCESS', model: '',
      latency_ms: null, attempt: 0, usage: {}, error: null,
      payloads: {
        input: { question: data.query, store_id: data.store_id ?? null, ...data.input },
        output: { result: data.outcome, ...data.output, matched_chunks: sources.map(source => ({
          id: source.id, document_title: source.document_title, version: source.version, score: source.score,
        })) },
      },
    }],
  };
  admin.traces.push(trace);
  // Keep enough local history for the workbench without growing storage indefinitely.
  if (admin.traces.length > 500) admin.traces.splice(0, admin.traces.length - 500);
  return trace.trace_id;
}

function settingsView(admin: AdminState) {
  const models = Object.fromEntries(roleNames.map(role => [role, {
    ...admin.models.selections[role], has_key: false, key_hint: '', verified: false, verified_at: null,
  }]));
  return { version: admin.models.version, models, catalog: modelCatalog, preparing: false, operation: null };
}

function checkModel(role: RoleName, config: unknown): ModelSelection {
  const row = recordBody(config);
  const provider = textValue(row.provider);
  const model_id = textValue(row.model_id);
  if (!Object.hasOwn(modelCatalog[role], provider) || !modelCatalog[role][provider].includes(model_id)) {
    portfolioError(422, 'INVALID_MODEL', `请选择有效的${roleLabels[role]}服务商与模型。`);
  }
  const dimension = role === 'embedding' ? Number(row.dimension) : null;
  const dimensions = [64, 128, 256, 512, 768, 1024, ...(model_id === 'text-embedding-v4' ? [1536, 2048] : [])];
  if (dimension !== null && !dimensions.includes(dimension)) {
    portfolioError(422, 'INVALID_DIMENSION', '请选择该模型支持的向量维度。');
  }
  return { provider, model_id, dimension };
}

function settingsRequest(ctx: PortfolioRequest): unknown | undefined {
  const { path, method, body, db } = ctx;
  const admin = db.admin;
  const input = recordBody(body);
  if (path === '/api/admin/settings/models') {
    if (method === 'GET') return settingsView(admin);
    if (method === 'PUT') {
      requireAdministrator(admin);
      verifyVersion(admin.models.version, input.expected_version, '模型配置');
      const selections = {
        dialogue: checkModel('dialogue', input.dialogue),
        embedding: checkModel('embedding', input.embedding),
        rerank: checkModel('rerank', input.rerank),
      };
      admin.models = { version: admin.models.version + 1, selections };
      addLocalTrace(admin, { kind: 'config_check', query: '保存模型配置', outcome: 'CONFIG_SAVED',
        output: { version: admin.models.version, roles: roleNames } });
      return settingsView(admin);
    }
  }
  if (path === '/api/admin/settings/models/check' && method === 'POST') {
    requireAdministrator(admin);
    const role = input.role as RoleName;
    if (!roleNames.includes(role)) portfolioError(422, 'INVALID_MODEL_ROLE', '请选择有效的模型用途。');
    const selection = checkModel(role, input.config);
    const trace_id = addLocalTrace(admin, { kind: 'config_check', query: `检查${roleLabels[role]}配置`,
      outcome: 'VALIDATION_PASSED', input: { ...selection }, output: { local_validation: true } });
    return { valid: true, verified: false, trace_id };
  }
  if (path === '/api/admin/settings/retrieval') {
    if (method === 'GET') return admin.retrieval;
    if (method === 'PUT') {
      requireAdministrator(admin);
      verifyVersion(admin.retrieval.version, input.expected_version, '检索设置');
      const topK = input.final_top_k;
      const score = input.min_score;
      if (typeof topK !== 'number' || !Number.isInteger(topK) || topK < 1 || topK > 10
          || typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 1) {
        portfolioError(422, 'INVALID_RETRIEVAL', '请输入 1–10 的 Top K 整数和 0–1 的相关度分数。');
      }
      admin.retrieval = { final_top_k: topK, min_score: score, version: admin.retrieval.version + 1 };
      return admin.retrieval;
    }
  }
  if (path === '/api/admin/settings/reception') {
    if (method === 'GET') return admin.reception;
    if (method === 'PUT') {
      requireAdministrator(admin);
      verifyVersion(admin.reception.version, input.expected_version, '接待设置');
      if (typeof input.enabled !== 'boolean') portfolioError(422, 'INVALID_RECEPTION', '请选择接待状态。');
      if (!input.enabled) pauseLocalReception(db.service);
      admin.reception = { enabled: input.enabled, version: admin.reception.version + 1 };
      return admin.reception;
    }
  }
  return undefined;
}

function traceRequest(ctx: PortfolioRequest): unknown | undefined {
  if (ctx.method !== 'GET') return undefined;
  const { db: { admin }, path, params } = ctx;
  const detail = path.match(/^\/api\/admin\/traces\/([^/]+)$/);
  if (path !== '/api/admin/traces' && !detail) return undefined;
  const actor = currentStaff(admin);
  const storeIds = allowedStoreIds(admin);
  const allowed = (trace: PortfolioTrace) => trace.store_id === null ? actor.is_admin : storeIds.includes(trace.store_id);
  if (detail) {
    return admin.traces.find(row => row.trace_id === detail[1] && allowed(row))
      ?? portfolioError(404, 'TRACE_NOT_FOUND', '该处理记录不存在或未获授权。');
  }
  const kind = params.get('kind');
  const store = Number(params.get('store_id'));
  const conversation = Number(params.get('conversation_id'));
  const rows = admin.traces.filter(row => allowed(row) && (!kind || row.kind === kind)
    && (!store || row.store_id === store) && (!conversation || row.conversation_id === conversation));
  rows.sort((a, b) => b.started_at.localeCompare(a.started_at) || b.nodes[0].id - a.nodes[0].id);
  return paginate(params, rows.map(({ nodes: _nodes, context_sources: _sources, capture_errors: _errors, ...row }) => row));
}

function readStaff(admin: AdminState, id: number): PortfolioStaff {
  return admin.staff.find(row => row.id === id) ?? portfolioError(404, 'STAFF_NOT_FOUND', '该员工不存在。');
}

function writeStaffIdentity(admin: AdminState, input: Record<string, unknown>, existing?: PortfolioStaff) {
  const username = input.username === undefined ? existing?.username ?? '' : textValue(input.username);
  const display_name = input.display_name === undefined ? existing?.display_name ?? '' : textValue(input.display_name);
  if (username.length < 3 || username.length > 100 || !display_name || display_name.length > 80) {
    portfolioError(422, 'INVALID_STAFF', '请填写员工姓名和至少 3 字的账号。');
  }
  if (admin.staff.some(row => row.id !== existing?.id && row.username.toLowerCase() === username.toLowerCase())) {
    portfolioError(409, 'DUPLICATE_STAFF', '员工账号已存在。');
  }
  return { username, display_name };
}

function accountsRequest(ctx: PortfolioRequest): unknown | undefined {
  const { db, path, method, params, body } = ctx;
  const admin = db.admin;
  const input = recordBody(body);
  if (path === '/api/auth/me' && method === 'GET') return currentStaff(admin);
  if (path === '/api/portfolio/actor') {
    if (method === 'GET') return { current_id: currentStaff(admin).id, items: admin.staff.filter(row => row.active) };
    if (method === 'PUT') {
      const actor = readStaff(admin, Number(input.id));
      if (!actor.active) portfolioError(409, 'STAFF_DISABLED', '该员工已停用。');
      admin.actor_id = actor.id;
      return { current_id: actor.id };
    }
  }
  const storeStaff = path.match(/^\/api\/agent\/stores\/(\d+)\/staff$/);
  if (storeStaff && method === 'GET') {
    const store = requireStore(admin, Number(storeStaff[1]));
    return { items: admin.staff.filter(row => row.active && row.store_ids.includes(store.id))
      .map(({ id, display_name }) => ({ id, display_name })) };
  }
  const staffPath = path.match(/^\/api\/admin\/users\/(\d+)(\/stores)?$/);
  if (!staffPath && path !== '/api/admin/users/page' && path !== '/api/admin/users') return undefined;
  requireAdministrator(admin);
  if (path === '/api/admin/users/page' && method === 'GET') {
    const keyword = textValue(params.get('keyword')).toLowerCase();
    return paginate(params, admin.staff.filter(row => `${row.username} ${row.display_name}`.toLowerCase().includes(keyword)));
  }
  if (path === '/api/admin/users' && method === 'POST') {
    const identity = writeStaffIdentity(admin, input);
    const activeStores = allowedStoreIds(admin);
    const row: PortfolioStaff = {
      id: nextId(admin.staff), ...identity, is_admin: false, active: true, work_status: 'OFFLINE',
      store_ids: activeStores.length === 1 ? [...activeStores] : [],
    };
    admin.staff.push(row);
    return row;
  }
  if (!staffPath) return undefined;
  const row = readStaff(admin, Number(staffPath[1]));
  if (staffPath[2]) {
    if (method === 'GET') return { store_ids: row.store_ids };
    if (method === 'PUT') {
      if (!Array.isArray(input.store_ids)) portfolioError(422, 'INVALID_GRANTS', '请选择有效的店铺授权。');
      const selected = [...new Set(input.store_ids.map(Number))].sort((a, b) => a - b);
      if (selected.some(id => !admin.stores.some(store => store.id === id))) {
        portfolioError(422, 'INVALID_GRANTS', '请选择有效的店铺授权。');
      }
      const revoked = row.store_ids.filter(id => !selected.includes(id));
      row.store_ids = selected;
      if (revoked.length) releaseLocalAssignments(db.service, row.id, revoked);
      return { store_ids: row.store_ids };
    }
  }
  if (method === 'PATCH' && !staffPath[2]) {
    const identity = writeStaffIdentity(admin, input, row);
    if (input.active !== undefined && typeof input.active !== 'boolean') {
      portfolioError(422, 'INVALID_STAFF_STATE', '请选择员工启用状态。');
    }
    if (row.is_admin && input.active === false) portfolioError(409, 'ADMIN_REQUIRED', '管理账号不能停用。');
    Object.assign(row, identity);
    if (typeof input.active === 'boolean') {
      row.active = input.active;
      if (!row.active) {
        row.work_status = 'OFFLINE';
        releaseLocalAssignments(db.service, row.id);
      }
    }
    return row;
  }
  return undefined;
}

function storesRequest(ctx: PortfolioRequest): unknown | undefined {
  const { db, path, method, params, body } = ctx;
  const admin = db.admin;
  const input = recordBody(body);
  if (path === '/api/admin/store' && method === 'GET') {
    const id = Number(params.get('store_id'));
    const first = id ? requireStore(admin, id) : admin.stores.find(row => allowedStoreIds(admin).includes(row.id));
    return { ...(first ?? { id: null, name: '统一客服中心', entry_code: '' }),
      capabilities: { reception_enabled: admin.reception.enabled, knowledge: true, tickets: true } };
  }
  if (path === '/api/admin/stores' && method === 'GET') {
    if (params.get('management') === 'true') {
      requireAdministrator(admin);
      return { items: admin.stores };
    }
    const visible = allowedStoreIds(admin);
    return { items: admin.stores.filter(row => visible.includes(row.id)) };
  }
  const edit = path.match(/^\/api\/admin\/stores\/(\d+)$/);
  const creating = path === '/api/admin/stores' && method === 'POST';
  if ((!edit || method !== 'PATCH') && !creating) return undefined;
  const actor = requireAdministrator(admin);
  const existing = edit ? admin.stores.find(row => row.id === Number(edit[1])) : undefined;
  if (edit && !existing) portfolioError(404, 'STORE_NOT_FOUND', '该店铺不存在。');
  const name = input.name === undefined ? existing?.name ?? '' : textValue(input.name);
  const platform_code = existing?.platform_code ?? textValue(input.platform_code);
  const entry_code = existing?.entry_code ?? textValue(input.entry_code);
  const external_account_id = input.external_account_id === undefined ? existing?.external_account_id ?? null
    : textValue(input.external_account_id) || null;
  if (!name || name.length > 128 || !Object.hasOwn(platformLabels, platform_code)
      || !/^[a-z0-9_-]{3,32}$/.test(entry_code) || (external_account_id?.length ?? 0) > 128) {
    portfolioError(422, 'INVALID_STORE', '请填写有效的店铺名、平台和客户入口码。');
  }
  if (admin.stores.some(row => row.id !== existing?.id && (row.entry_code === entry_code
      || external_account_id && row.platform_code === platform_code && row.external_account_id === external_account_id))) {
    portfolioError(409, 'DUPLICATE_STORE', '客户入口码或当前平台的外部店铺编号已存在。');
  }
  if (input.active !== undefined && typeof input.active !== 'boolean') portfolioError(422, 'INVALID_STORE_STATE', '请选择店铺启用状态。');
  const row: PortfolioStore = {
    id: existing?.id ?? nextId(admin.stores), name, platform_code, entry_code, external_account_id,
    active: typeof input.active === 'boolean' ? input.active : existing?.active ?? true, data_source: 'LOCAL',
  };
  if (existing) Object.assign(existing, row);
  else {
    admin.stores.push(row);
    actor.store_ids.push(row.id);
  }
  return row;
}

export async function adminRequest(ctx: PortfolioRequest): Promise<unknown | undefined> {
  return accountsRequest(ctx) ?? storesRequest(ctx) ?? settingsRequest(ctx) ?? traceRequest(ctx) ?? await knowledgeRequest(ctx);
}
