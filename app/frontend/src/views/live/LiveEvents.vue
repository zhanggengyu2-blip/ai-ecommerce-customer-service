<script setup lang="ts">
import { onMounted, ref } from 'vue';
import { staffApi as api, allPages } from '../../features/live/api';
import { platformLabels, type Store } from '../../features/live/multichannel';
import { ticketLabels } from '../../features/live/service';
import { isPortfolio } from '../../features/portfolio/mode';
import { dateOf } from '../../features/workbench/types';

const props = defineProps<{isAdmin: boolean}>();
type EventStatus = 'WAITING_COO' | 'ACKNOWLEDGED';
interface ExceptionEvent {event_id: string; platform_code: string; store_id: number; ticket_id: number; exception_type: string; summary: string; status: EventStatus; occurred_at: string}
interface Credential {id: number; name: string; store_ids: number[]; can_ack: boolean; active: boolean}
const rows = ref<ExceptionEvent[]>([]), stores = ref<Store[]>([]), status = ref(''), store = ref(''), error = ref(''), busy = ref(false);
const credentials = ref<Credential[]>([]), name = ref('Coo 演示对接'), grantStores = ref<number[]>([]), canAck = ref(false), raw = ref('');
const updating = ref('');
const statusLabels: Record<EventStatus, string> = isPortfolio
  ? {WAITING_COO: '待跟进', ACKNOWLEDGED: '已确认'}
  : {WAITING_COO: '等待 Coo 接收', ACKNOWLEDGED: '外部系统已确认接收'};
let requestVersion = 0;

async function load() {
  const request = ++requestVersion;
  error.value = '';
  try {
    const filters = new URLSearchParams();
    if (status.value) filters.set('status', status.value);
    if (store.value) filters.set('store_id', store.value);
    const events = await allPages<ExceptionEvent>(api, `/api/agent/exception-events?${filters}`);
    if (request !== requestVersion) return;
    rows.value = events;
    if (!isPortfolio && props.isAdmin) credentials.value = (await api<{items: Credential[]}>('/api/admin/integration-credentials')).items;
  } catch (e) { if (request === requestVersion) error.value = (e as Error).message; }
}
async function updateStatus(row: ExceptionEvent) {
  if (updating.value) return;
  updating.value = row.event_id;
  error.value = '';
  try {
    const next: EventStatus = row.status === 'WAITING_COO' ? 'ACKNOWLEDGED' : 'WAITING_COO';
    await api(`/api/agent/exception-events/${encodeURIComponent(row.event_id)}`, {status: next}, 'PATCH');
    await load();
  } catch (e) { error.value = (e as Error).message; }
  finally { updating.value = ''; }
}
async function create() {
  busy.value = true; error.value = ''; raw.value = '';
  try {
    raw.value = (await api<{access_token: string}>('/api/admin/integration-credentials', {name: name.value, store_ids: grantStores.value, can_ack: canAck.value})).access_token;
    await load();
  } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
async function revoke(c: Credential) {
  busy.value = true; error.value = '';
  try { await api(`/api/admin/integration-credentials/${c.id}`, undefined, 'DELETE'); raw.value = ''; await load(); }
  catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
onMounted(async () => {
  try { stores.value = (await api<{items: Store[]}>('/api/admin/stores')).items; await load(); }
  catch (e) { error.value = (e as Error).message; }
});
</script>

<template>
  <div class="pv-page live-page">
    <div class="live-page-heading">
      <div><h1>售后异常事件</h1><p>{{ isPortfolio ? '汇总需要跟进的订单与售后异常。确认事件后可继续查看关联工单。' : '事件已记录，等待外部系统读取。Coo 实际联动及 Webhook 主动通知尚未接入。' }}</p></div>
      <button class="wb-btn" @click="load">刷新事件</button>
    </div>
    <p v-if="error" class="live-error" role="alert">{{ error }}</p>
    <section class="pv-card">
      <div class="pv-filters">
        <select v-model="store" aria-label="异常店铺筛选" @change="load"><option value="">全部已授权店铺</option><option v-for="s in stores" :key="s.id" :value="String(s.id)">{{ s.name }}</option></select>
        <select v-model="status" aria-label="异常事件状态筛选" @change="load"><option value="">全部状态</option><option v-for="(label, value) in statusLabels" :key="value" :value="value">{{ label }}</option></select>
        <span v-if="!isPortfolio" class="live-muted">当前为模拟业务异常 · 主动通知未配置</span>
      </div>
      <div class="pv-table-scroll">
        <table class="pv-table">
          <thead><tr><th>异常 / 平台</th><th>脱敏摘要</th><th>{{ isPortfolio ? '跟进状态' : '接收状态' }}</th><th>发生时间</th><th>关联工单</th><th v-if="isPortfolio">操作</th></tr></thead>
          <tbody><tr v-for="e in rows" :key="e.event_id">
            <td>{{ ticketLabels[e.exception_type] }}<small>{{ platformLabels[e.platform_code] }} · {{ stores.find(s => s.id === e.store_id)?.name || `店铺 #${e.store_id}` }}</small></td>
            <td>{{ e.summary }}<small>{{ e.event_id }}</small></td>
            <td>{{ statusLabels[e.status] || e.status }}</td><td>{{ dateOf(e.occurred_at) }}</td>
            <td><a class="wb-text-button" :href="`#tickets/${e.ticket_id}`">工单 #{{ e.ticket_id }} →</a></td>
            <td v-if="isPortfolio"><button class="wb-text-button" :disabled="!!updating" @click="updateStatus(e)">{{ e.status === 'WAITING_COO' ? '确认事件' : '恢复待跟进' }}</button></td>
          </tr></tbody>
        </table>
      </div>
      <p v-if="!rows.length" class="pv-empty">暂无符合条件的异常事件。客服确认创建售后工单后自动记录。</p>
    </section>
    <section v-if="isAdmin && !isPortfolio" class="pv-card v2-card" style="margin-top:20px">
      <h3>Coo 对接凭证</h3><p class="live-muted">凭证仅能读取明确授权店铺的脱敏事件。新建凭证只显示一次，请妥善保存。</p>
      <form class="pv-form" @submit.prevent="create">
        <label>用途名称<input v-model="name" required maxlength="100" aria-label="对接凭证名称" /></label>
        <label v-for="s in stores" :key="s.id" class="v2-check"><input v-model="grantStores" type="checkbox" :value="s.id" />{{ s.name }}</label>
        <label class="v2-check"><input v-model="canAck" type="checkbox" />允许确认接收事件</label>
        <button class="wb-btn primary" :disabled="busy || !grantStores.length">生成对接凭证</button>
      </form>
      <div v-if="raw" class="v2-suggestion"><strong>仅显示本次 · 请复制保存</strong><p style="word-break:break-all;user-select:all">{{ raw }}</p><button class="wb-btn" @click="raw = ''">隐藏凭证</button></div>
      <div v-for="c in credentials" :key="c.id" class="live-user-row"><div><strong>{{ c.name }}</strong><small>店铺 {{ c.store_ids.join('、') }} · {{ c.can_ack ? '可确认接收' : '只读' }} · {{ c.active ? '有效' : '已撤销' }}</small></div><button class="wb-btn" :disabled="busy || !c.active" @click="revoke(c)">撤销</button></div>
    </section>
  </div>
</template>
