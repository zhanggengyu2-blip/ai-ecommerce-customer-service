import type { KnowledgeSource } from '../live/api';
import type { Category, ChunkSettings, KnowledgeDocument, KnowledgeVersion } from '../live/knowledgeTypes';
import {
  addLocalTrace, allowedStoreIds, currentStaff, nextId, paginate, recordBody, requireAdministrator, requireStore,
  textValue, verifyVersion, type AdminState,
} from './admin.ts';
import { portfolioError, type PortfolioRequest } from './transport.ts';

type KnowledgeEntry = Pick<KnowledgeDocument, 'id' | 'scope' | 'store_id' | 'title' | 'category_id' | 'enabled' | 'revision' | 'updated_at'> & {
  versions: ContentVersion[];
};
type ContentVersion = KnowledgeVersion & {
  content: string;
  chunks: NonNullable<KnowledgeVersion['chunks']>;
};
export interface KnowledgeState {
  categories: Omit<Category, 'document_count'>[];
  documents: KnowledgeEntry[];
  nextVersionId: number;
  nextChunkId: number;
}

const defaultSettings: ChunkSettings = { separator: '\n\n', target_chars: 500, overlap_chars: 50 };
const maxTextBytes = 2 * 1024 * 1024;

export function createKnowledgeState(): KnowledgeState {
  const initial: KnowledgeState = {
    categories: [
      { id: 1, name: '商品与使用', description: '商品材质、规格、使用方法与常见问题', revision: 1 },
      { id: 2, name: '物流与签收', description: '发货承诺、运输时效、物流跟进和签收处理', revision: 1 },
      { id: 3, name: '售后与退款', description: '退换货规则、补发流程和退款进度', revision: 1 },
    ],
    documents: [],
    nextVersionId: 1,
    nextChunkId: 1,
  };
  const seedTime = new Date(Date.now() - 14 * 86400000).toISOString();
  const entries: {
    storeId: number | null; category: number; title: string; purpose: string;
    content: string; previous?: string; enabled?: boolean;
  }[] = [
    { storeId: 1, category: 2, title: '淘宝店发货与订单跟进', purpose: '发货时效、延迟发货及预售说明',
      previous: '现货订单付款后 72 小时内出库。遇到库存调拨可由客服查询订单状态。预售商品按订单约定发货日期处理。',
      content: '现货订单通常在付款后 48 小时内出库。预售商品按订单页面约定时间发货。\n\n超过承诺发货时间时，客服应核对订单和仓库出库记录，登记发货延迟并继续跟进。未确认的到货时间不得承诺给客户。' },
    { storeId: null, category: 1, title: '轻行保温杯使用与清洁', purpose: '保温杯材质、漏水及日常清洁',
      content: '轻行保温杯内胆采用 316 不锈钢，杯盖密封圈可单独拆洗。首次使用前用温水与中性洗涤剂清洁，不建议放入洗碗机。\n\n如杯盖漏水，请先确认硅胶密封圈安装方向正确，杯盖拧紧后进行倒置检查。零件缺损可登记商品质量问题。' },
    { storeId: null, category: 3, title: '售后登记与隐私处理', purpose: '人工接待记录、订单核对和异常登记',
      content: '人工接待时先核对关联订单和客户诉求，询问必要的信息并登记处理结果。不要在公开聊天中记录支付凭据、身份证号码或完整手机号。\n\n物流异常、发货延迟和商品质量等问题应联系负责团队，并告知客户预计反馈时间。异常摘要只保留完成业务所需的信息。' },
    { storeId: 1, category: 3, title: '淘宝店退换货服务规则', purpose: '七天无理由退货、换货及退回运费',
      content: '支持七天无理由的商品，可在签收后七天内申请退货。商品和配件需保持完好，优惠券等补贴按平台订单规则核算。\n\n商品有质量问题或发错商品时，可提交照片由客服登记，核实后安排换货或退款。运费责任以平台售后结果为准。' },
    { storeId: 2, category: 2, title: '京东店物流异常跟进', purpose: '物流停滞、签收异议和配送延迟处理',
      content: '物流连续 48 小时无轨迹更新时，先核对承运商和最新节点，再登记物流异常。不得以预计时效替代实际物流状态。\n\n显示已签收但顾客未收到时，请客户先确认收货点，由人工客服联系承运商核验妥投信息。' },
    { storeId: 2, category: 3, title: '京东店退款进度说明', purpose: '退货验收入库、原路退款和退款到账',
      content: '退货商品验收通过后进入退款审核，平台通常原路退回付款账户。请核对订单详情中的审核和退款状态；客服不提前承诺具体到账时间。' },
    { storeId: 3, category: 3, title: '抖音店退货及补发流程', purpose: '商品缺件、赠品漏发、退货及补发',
      content: '反馈配件缺失或赠品漏发时，请客户保留包装并提供开箱照片。核对订单清单后由客服登记并确认补发或退款方案。\n\n衬衫等服装试穿后可在订单页查看退货条件。如商品保持完好、不影响二次销售，请按平台提示寄回商品及配件；是否符合条件以订单售后页面为准。' },
    { storeId: 3, category: 2, title: '直播活动发货说明', purpose: '原活动专属发货规则，活动结束后保持停用',
      content: '直播活动期间商品按页面承诺批次发货。活动结束后按店铺常规规则处理，不使用旧活动的特殊承诺。',
      enabled: false },
    { storeId: null, category: 1, title: '通勤服装尺码与保养', purpose: '开衫落肩版型、通勤裤裤长、风衣清洁',
      content: '软糯罗纹针织开衫采用落肩版型，可对照详情页的胸围和衣长选择。高腰直筒通勤裤 M 码裤长约 98 厘米，建议将常穿的裤子平铺后测量对比。\n\n风衣和针织衫请参照水洗标签保养，深浅色分开清洗。遇到抽丝、变形或配件缺损，可提供照片由客服登记商品问题。' },
  ];
  for (const [index, seed] of entries.entries()) {
    const versions: ContentVersion[] = [];
    if (seed.previous) versions.push(makeVersion(initial, seed.previous, seed.purpose, defaultSettings, 1, null, null, seedTime));
    versions.push(makeVersion(initial, seed.content, seed.purpose, defaultSettings, versions.length + 1, null, null, seedTime));
    initial.documents.push({
      id: index + 1,
      scope: seed.storeId === null ? 'TENANT' : 'STORE',
      store_id: seed.storeId,
      title: seed.title,
      category_id: seed.category,
      enabled: seed.enabled ?? true,
      revision: versions.length,
      updated_at: seedTime,
      versions,
    });
  }
  return initial;
}

function chunkSettings(value: unknown): ChunkSettings {
  const options = recordBody(value);
  const separator = typeof options.separator === 'string' ? options.separator : defaultSettings.separator;
  const target_chars = Number(options.target_chars ?? defaultSettings.target_chars);
  const overlap_chars = Number(options.overlap_chars ?? defaultSettings.overlap_chars);
  if (separator.length > 24 || !Number.isInteger(target_chars) || target_chars < 100 || target_chars > 4000
      || !Number.isInteger(overlap_chars) || overlap_chars < 0 || overlap_chars >= target_chars) {
    portfolioError(422, 'INVALID_CHUNK_SETTINGS', '请输入 100–4000 的分段长度，重叠长度应小于分段长度。');
  }
  return { separator, target_chars, overlap_chars };
}

function splitText(content: string, settings: ChunkSettings): { ordinal: number; content: string }[] {
  const paragraphs = (settings.separator ? content.split(settings.separator) : [content]).map(value => value.trim()).filter(Boolean);
  const result: { ordinal: number; content: string }[] = [];
  for (const paragraph of paragraphs) {
    let offset = 0;
    while (offset < paragraph.length) {
      if (result.length >= 3000) portfolioError(422, 'TOO_MANY_CHUNKS', '分段数量过多，请增大分段长度或缩短正文。');
      const section = paragraph.slice(offset, offset + settings.target_chars).trim();
      if (section) result.push({ ordinal: result.length + 1, content: section });
      if (offset + settings.target_chars >= paragraph.length) break;
      offset += settings.target_chars - settings.overlap_chars;
    }
  }
  return result;
}

function validatedContent(value: unknown): string {
  const content = textValue(value);
  if (!content || new TextEncoder().encode(content).byteLength > maxTextBytes) {
    portfolioError(422, 'INVALID_CONTENT', '请输入正文，大小不能超过 2 MB。');
  }
  return content;
}

function makeVersion(
  state: KnowledgeState, content: string, purpose: string, settings: ChunkSettings,
  version: number, effectiveFrom: string | null, effectiveUntil: string | null,
  now = new Date().toISOString(),
): ContentVersion {
  const parts = splitText(content, settings);
  return {
    id: state.nextVersionId++, version, status: 'PUBLISHED', purpose, effective_from: effectiveFrom,
    effective_until: effectiveUntil, created_at: now, published_at: now, error: null, settings,
    content, chunk_count: parts.length, chunks: parts.map(part => ({ ...part, id: state.nextChunkId++ })),
  };
}

function versionsByRecency(doc: KnowledgeEntry): ContentVersion[] {
  return [...doc.versions].sort((a, b) => b.version - a.version);
}

function activeVersion(doc: KnowledgeEntry, now = Date.now()): ContentVersion | undefined {
  if (!doc.enabled) return undefined;
  const version = versionsByRecency(doc).find(row => !row.effective_from || Date.parse(row.effective_from) <= now);
  return version && (!version.effective_until || Date.parse(version.effective_until) > now) ? version : undefined;
}

function documentView(doc: KnowledgeEntry): KnowledgeDocument {
  const ordered = versionsByRecency(doc);
  const latest = ordered[0] ?? null;
  const active = activeVersion(doc);
  return {
    scope: doc.scope, store_id: doc.store_id, id: doc.id, title: doc.title, category_id: doc.category_id,
    enabled: doc.enabled, revision: doc.revision, updated_at: doc.updated_at, active_version_id: active?.id ?? null,
    state: !doc.enabled ? '已停用' : active ? '已发布' : latest?.effective_from && Date.parse(latest.effective_from) > Date.now() ? '待生效' : '已过期',
    published: latest, candidate: null, operation: null, versions: ordered,
  };
}

function grams(value: string): Set<string> {
  const result = new Set<string>();
  for (const word of value.toLowerCase().match(/[a-z0-9]{2,}|[\p{Script=Han}]+/gu) ?? []) {
    if (/^[a-z0-9]+$/.test(word)) result.add(word);
    else for (let i = 0; i + 1 < word.length; i++) result.add(word.slice(i, i + 2));
  }
  return result;
}

const concepts = [
  ['发货', '出库', '待发', '还没发', '没发', '发出', '发货延迟'],
  ['物流', '配送', '快递', '承运', '轨迹', '运输', '停滞', '运单'],
  ['签收', '收货', '妥投', '没收到', '代收', '驿站'],
  ['退货', '换货', '无理由', '退回', '退换'],
  ['退款', '到账', '退款审核', '原路'],
  ['缺件', '漏发', '缺失', '补发', '赠品', '少发'],
  ['保温杯', '杯盖', '内胆', '密封圈', '洗碗机', '漏水', '滴漏', '清洗', '清洁'],
];

function matchScore(query: string, doc: KnowledgeEntry, version: ContentVersion, content: string): number {
  const keys = grams(query);
  const value = `${doc.title} ${version.purpose} ${content}`.toLowerCase();
  const textGrams = grams(value);
  const hits = [...keys].filter(key => textGrams.has(key)).length;
  const usefulConceptHits = concepts.filter(terms => terms.some(term => query.includes(term)) && terms.some(term => value.includes(term))).length;
  if (!hits && !usefulConceptHits) return 0;
  const coverage = hits / Math.max(keys.size, 1);
  const titleHit = [...grams(doc.title)].some(key => keys.has(key));
  return Math.min(1, Number((coverage * 0.58 + usefulConceptHits * 0.28 + (titleHit ? 0.14 : 0)).toFixed(4)));
}

/** Score uses local term and concept overlap so the result can be explained in an interview. */
export function knowledgeSources(admin: AdminState, storeId: number, query: string, categoryId?: number | null): KnowledgeSource[] {
  const rows = admin.knowledge.documents.filter(doc => (doc.scope === 'TENANT' || doc.store_id === storeId)
    && (!categoryId || categoryId === doc.category_id));
  const matched: KnowledgeSource[] = [];
  for (const doc of rows) {
    const active = activeVersion(doc);
    if (!active) continue;
    for (const chunk of active.chunks) {
      const score = matchScore(query, doc, active, chunk.content);
      if (!score || score < admin.retrieval.min_score) continue;
      matched.push({ id: chunk.id, document_id: doc.id, document_title: doc.title, version_id: active.id,
        version: active.version, score, content: chunk.content });
    }
  }
  return matched.sort((a, b) => b.score - a.score || a.id - b.id).slice(0, admin.retrieval.final_top_k);
}

function requireCategory(state: KnowledgeState, id: number) {
  const row = state.categories.find(category => category.id === id);
  if (!row) portfolioError(404, 'CATEGORY_NOT_FOUND', '该知识库不存在。');
  return row;
}

function requireDocument(admin: AdminState, id: number, editable = false) {
  const doc = admin.knowledge.documents.find(row => row.id === id);
  if (!doc) portfolioError(404, 'DOCUMENT_NOT_FOUND', '该知识不存在。');
  if (doc.store_id !== null) requireStore(admin, doc.store_id);
  else if (editable) requireAdministrator(admin);
  return doc;
}

function validDate(value: unknown): string | null {
  if (value === null || value === '' || value === undefined) return null;
  const timestamp = Date.parse(textValue(value));
  if (!Number.isFinite(timestamp)) portfolioError(422, 'INVALID_DATE', '请选择有效的生效或失效时间。');
  return new Date(timestamp).toISOString();
}

export async function knowledgeRequest({ path, method, params, body, db }: PortfolioRequest): Promise<unknown | undefined> {
  const admin = db.admin;
  const state = admin.knowledge;
  const input = recordBody(body);
  const storeQuery = Number(params.get('store_id'));
  const categoryPath = path.match(/^\/api\/admin\/knowledge-categories(?:\/(\d+))?$/);
  const documentPath = path.match(/^\/api\/admin\/documents\/(\d+)(\/restore-previous)?$/);
  if (categoryPath) {
    const grants = allowedStoreIds(admin);
    if (method === 'GET' && !categoryPath[1]) {
      const items = state.categories.map(row => ({
        ...row,
        document_count: state.documents.filter(doc => doc.category_id === row.id && (doc.store_id === null || grants.includes(doc.store_id))).length,
      }));
      return { items };
    }
    requireAdministrator(admin);
    if (method === 'DELETE' && categoryPath[1]) {
      const row = requireCategory(state, Number(categoryPath[1]));
      verifyVersion(row.revision, params.get('expected_revision'), '知识库');
      if (state.documents.some(doc => doc.category_id === row.id)) {
        portfolioError(409, 'CATEGORY_NOT_EMPTY', '该知识库仍包含知识，无法删除。');
      }
      state.categories = state.categories.filter(category => category.id !== row.id);
      return { ok: true };
    }
    if (method === 'POST' || method === 'PATCH') {
      const name = textValue(input.name);
      const description = textValue(input.description);
      if (!name || name.length > 100 || description.length > 2000) portfolioError(422, 'INVALID_CATEGORY', '请填写有效的名称和说明。');
      const id = Number(categoryPath[1]);
      if (state.categories.some(row => row.name === name && row.id !== id)) {
        portfolioError(409, 'DUPLICATE_CATEGORY', '已存在同名知识库。');
      }
      if (method === 'PATCH') {
        const row = requireCategory(state, id);
        verifyVersion(row.revision, input.expected_revision, '知识库');
        Object.assign(row, { name, description, revision: row.revision + 1 });
        return row;
      }
      const row = { id: nextId(state.categories), name, description, revision: 1 };
      state.categories.push(row);
      return { ...row, document_count: 0 };
    }
  }
  if (path === '/api/admin/documents' && method === 'GET') {
    const authorized = storeQuery ? [requireStore(admin, storeQuery).id] : allowedStoreIds(admin);
    const search = (params.get('keyword') ?? '').trim().toLowerCase();
    const categoryId = Number(params.get('category_id'));
    const rows = state.documents.filter(doc => (doc.store_id === null || authorized.includes(doc.store_id))
      && (!categoryId || categoryId === doc.category_id)
      && (!search || doc.title.toLowerCase().includes(search)));
    rows.sort((a, b) => b.updated_at.localeCompare(a.updated_at) || b.id - a.id);
    return paginate(params, rows.map(documentView));
  }
  if (documentPath && ['GET', 'PATCH', 'POST'].includes(method)) {
    const doc = requireDocument(admin, Number(documentPath[1]), method !== 'GET');
    if (method === 'GET' && !documentPath[2]) return documentView(doc);
    if (method === 'PATCH' && !documentPath[2]) {
      verifyVersion(doc.revision, input.expected_revision, '客服知识');
      if (typeof input.enabled !== 'boolean') portfolioError(422, 'INVALID_DOCUMENT_STATE', '请选择知识启用状态。');
      doc.enabled = input.enabled;
    } else if (method === 'POST' && documentPath[2]) {
      verifyVersion(doc.revision, input.expected_revision, '客服知识');
      const [latest, previous] = versionsByRecency(doc);
      if (!previous) portfolioError(409, 'NO_PREVIOUS_VERSION', '这篇知识还没有可恢复的上一版。');
      const restored = makeVersion(state, previous.content, previous.purpose, previous.settings, latest.version + 1,
        previous.effective_from, previous.effective_until);
      doc.versions.push(restored);
      addLocalTrace(admin, { kind: 'ingestion', query: `恢复知识：${doc.title}`, store_id: doc.store_id, outcome: 'RESTORED',
        output: { version_id: restored.id, version: restored.version, source_version: previous.version } });
    } else return undefined;
    doc.revision += 1;
    doc.updated_at = new Date().toISOString();
    return documentView(doc);
  }
  if (path === '/api/admin/documents/publish' && method === 'POST') {
    const title = textValue(input.title);
    if (!title || title.length > 255) portfolioError(422, 'INVALID_DOCUMENT_TITLE', '请填写 255 字以内的知识标题。');
    const category = requireCategory(state, Number(input.category_id));
    const content = validatedContent(input.content);
    const settings = chunkSettings(input.settings);
    const effectiveFrom = validDate(input.effective_from);
    const effectiveUntil = validDate(input.effective_until);
    if (effectiveFrom && effectiveUntil && effectiveUntil <= effectiveFrom) {
      portfolioError(422, 'INVALID_DATE_RANGE', '失效时间必须晚于生效时间。');
    }
    const existing = Number(input.document_id) || 0;
    const scope = input.scope === 'TENANT' ? 'TENANT' : 'STORE';
    const storeId = scope === 'STORE' ? requireStore(admin, Number(input.store_id)).id : null;
    if (scope === 'TENANT') requireAdministrator(admin);
    if (state.documents.some(doc => doc.id !== existing && doc.store_id === storeId && doc.title === title)) {
      portfolioError(409, 'DUPLICATE_DOCUMENT', '同一范围中已存在同名知识。');
    }
    const doc: KnowledgeEntry = existing ? requireDocument(admin, existing, true) : {
      id: nextId(state.documents), scope, store_id: storeId, title, category_id: category.id,
      enabled: true, revision: 0, updated_at: '', versions: [],
    };
    verifyVersion(doc.revision, input.expected_revision, '客服知识');
    if (doc.scope !== scope || doc.store_id !== storeId) portfolioError(422, 'INVALID_DOCUMENT_SCOPE', '已发布知识的归属范围不可修改。');
    const latest = versionsByRecency(doc)[0];
    const purpose = textValue(input.purpose) || latest?.purpose || title;
    if (purpose.length > 1000) portfolioError(422, 'INVALID_PURPOSE', '用途说明不得超过 1000 字。');
    const version = makeVersion(state, content, purpose, settings, (latest?.version ?? 0) + 1, effectiveFrom, effectiveUntil);
    doc.versions.push(version);
    Object.assign(doc, { title, category_id: category.id, revision: doc.revision + 1, updated_at: version.published_at });
    if (!existing) state.documents.push(doc);
    addLocalTrace(admin, { kind:'ingestion', store_id: storeId, query: `发布知识：${title}`, outcome:'PUBLISHED',
      output:{ version:version.version, chunk_count:version.chunk_count, category:category.name } });
    return documentView(doc);
  }
  if (path === '/api/admin/knowledge/previews' && method === 'POST') {
    return { chunks: splitText(validatedContent(input.content), chunkSettings(input.settings)) };
  }
  if (path === '/api/admin/knowledge/upload-text' && method === 'POST') {
    const file = body instanceof FormData ? body.get('file') : null;
    if (!(file instanceof Blob) || !('name' in file) || typeof file.name !== 'string') {
      portfolioError(422, 'FILE_REQUIRED', '请选择要导入的纯文本文件。');
    }
    if (file.size > maxTextBytes || !/\.(?:md|markdown|txt|csv|tsv|json|ya?ml|xml|log)$/i.test(file.name)) {
      portfolioError(422, 'INVALID_FILE', '请使用 2 MB 以内的 UTF-8 纯文本文件。');
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } catch {
      portfolioError(422, 'INVALID_ENCODING', '无法读取文件，请保存为 UTF-8 编码。');
    }
    return { title: file.name.replace(/\.[^.]+$/, '').slice(0, 255), content: validatedContent(content) };
  }
  if (path === '/api/admin/recall-tests' && method === 'POST') {
    const store = requireStore(admin, Number(input.store_id));
    const query = textValue(input.query);
    if (!query || query.length > 2000) portfolioError(422, 'INVALID_QUERY', '请填写 2000 字以内的测试问题。');
    const categoryId = Number(input.category_id);
    if (categoryId) requireCategory(state, categoryId);
    const items = knowledgeSources(admin, store.id, query, categoryId);
    const traceId = addLocalTrace(admin, {
      kind: 'recall_test', store_id: store.id, query, outcome: items.length ? 'MATCHED' : 'NO_MATCH', sources: items,
      input: { store_name: store.name, staff_name: currentStaff(admin).display_name, min_score: admin.retrieval.min_score },
    });
    return { items, trace_id: traceId, settings: admin.retrieval };
  }
  return undefined;
}
