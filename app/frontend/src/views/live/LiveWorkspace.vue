<script setup lang="ts">
import { computed, onMounted, onUnmounted, provide, ref } from 'vue';
import { ElMessage } from 'element-plus/es/components/message/index.mjs';
import WorkbenchPage from '../support/WorkbenchPage.vue';
import LiveModels from './LiveModels.vue';
import LiveStores from './LiveStores.vue';
import LiveTickets from './LiveTickets.vue';
import LiveEvents from './LiveEvents.vue';
import {platformLabels,type Store} from '../../features/live/multichannel';
import LiveKnowledge from './LiveKnowledge.vue';
import LiveRecall from './LiveRecall.vue';
import LiveTraces from './LiveTraces.vue';
import '../../features/preview/preview.css';
import MessageTimeline from '../../features/workbench/components/MessageTimeline.vue';
import { useWorkbench, WorkbenchKey } from '../../features/workbench/useWorkbench';
import { createLiveRepository, messageView } from '../../features/live/repository';
import { allPages, readMessages, staffApi as api, type Reception, type Staff } from '../../features/live/api';
import { dateOf, type WorkbenchMessage } from '../../features/workbench/types';
import { isPortfolio } from '../../features/portfolio/mode';
import { resetPortfolioData } from '../../features/portfolio/transport';
const emit = defineEmits<{logout: []}>();
const wb = useWorkbench({ repository: createLiveRepository(), live: true, pollMs: 3000 }); provide(WorkbenchKey, wb);
const store = ref<{name: string; entry_code: string; capabilities?:{reception_enabled:boolean}} | null>(null), error = ref('');
const accessibleStores=ref<Store[]>([]),scopeStore=ref(''),isAdmin=ref(false);
const experienceOpen = ref(false), resetOpen = ref(false), resetting = ref(false), resetError = ref('');
const actorId = ref(0), actors = ref<Staff[]>([]), switchingActor = ref(false);
const employeeEdit = ref<number | null>(null), employeeName = ref(''), employeeUsername = ref('');
const customerEntry = computed(() => store.value?.entry_code || accessibleStores.value[0]?.entry_code || '');

const staffListVersion = ref(0);
async function loadActors() {
  if (!isPortfolio) return;
  const result = await api<{current_id: number; items: Staff[]}>('/api/portfolio/actor');
  actorId.value = result.current_id;
  actors.value = result.items.filter(user => user.active);
  staffListVersion.value++;
}
function reloadWorkbench() {
  const url = new URL(window.location.href);
  url.hash = '';
  window.history.replaceState(window.history.state, '', url);
  window.location.reload();
}
async function switchActor(event: Event) {
  const select = event.target as HTMLSelectElement;
  const id = Number(select.value);
  if (switchingActor.value || !id || id === actorId.value) return;
  switchingActor.value = true;
  try {
    await api('/api/portfolio/actor', {id}, 'PUT');
    reloadWorkbench();
  } catch (e) {
    select.value = String(actorId.value);
    ElMessage.warning((e as Error).message);
  } finally { switchingActor.value = false; }
}
function requestReset() {
  resetError.value = '';
  resetOpen.value = true;
}
async function restoreInitialData() {
  if (resetting.value) return;
  resetting.value = true;
  resetError.value = '';
  try {
    await resetPortfolioData();
    reloadWorkbench();
  } catch (e) {
    resetError.value = (e as Error).message;
  } finally { resetting.value = false; }
}
const allNavigation=[{id:'stores',title:'店铺管理'},{id:'workbench',title:'会话工作台'},{id:'tickets',title:'售后工单'},{id:'events',title:'异常事件'},{id:'models',title:'模型配置'},{id:'knowledge',title:'知识管理'},{id:'recall',title:'召回测试'},{id:'traces',title:'调用记录'}];
const navigation=computed(()=>allNavigation.filter(n=>isAdmin.value||!['stores','models'].includes(n.id)));
const hash=ref(window.location.hash);
function hashChanged(){hash.value=window.location.hash;}
window.addEventListener('hashchange',hashChanged);
const page=computed(()=>{const key=hash.value.replace(/^#\/?/,'').split('/')[0];return navigation.value.some(n=>n.id===key)?key:'workbench';});
const ticketId=computed(()=>page.value==='tickets'?hash.value.replace(/^#\/?/,'').split('/')[1]||'':'');
const traceId=computed(()=>page.value==='traces'?hash.value.replace(/^#\/?/,'').split('/')[1]||'':'');
function navigate(id:string){window.location.hash=id;}
async function refreshStore(){try{accessibleStores.value=(await api<{items:Store[]}>('/api/admin/stores')).items;isAdmin.value=(await api<Staff>('/api/auth/me')).is_admin;if(!accessibleStores.value.some(s=>s.id===Number(scopeStore.value)))scopeStore.value=String(accessibleStores.value[0]?.id||'');store.value=await api('/api/admin/store');}catch(e){error.value=(e as Error).message;}}
const settingsOpen = ref(false), users = ref<Staff[]>([]), settingsBusy = ref(false);
const username = ref(''), displayName = ref(''), password = ref('');
const historyOpen = ref(false), history = ref<Reception[]>([]), record = ref<Reception|null>(null), recordMessages = ref<WorkbenchMessage[]>([]);
let heartbeat: ReturnType<typeof setInterval> | undefined, disposed = false;
let historyVersion = 0;
async function beat() { try { await api('/api/agent/heartbeat', {}); if (!disposed) error.value = ''; } catch(e) { if (!disposed) error.value = (e as Error).message; } }
onMounted(async () => {
  try { await refreshStore(); await loadActors(); } catch(e) { error.value = (e as Error).message; }
  if (disposed || isPortfolio) return;
  await beat(); if (!disposed) heartbeat = setInterval(beat, 10000);
});
onUnmounted(() => { disposed = true; clearInterval(heartbeat); window.removeEventListener('hashchange',hashChanged); });
async function logout() { try { await api('/api/auth/logout', {}); emit('logout'); } catch(e) { error.value = (e as Error).message; } }
async function openSettings() { if (!settingsOpen.value) employeeEdit.value = null; settingsOpen.value = true; try { users.value = await allPages(api, '/api/admin/users/page'); } catch(e) { ElMessage.warning((e as Error).message); } }
async function createStaff() {
  if (settingsBusy.value) return; settingsBusy.value = true;
  try { await api('/api/admin/users', {username: username.value, display_name: displayName.value, ...(isPortfolio ? {} : {password: password.value})}); username.value = ''; displayName.value = ''; password.value = ''; await openSettings(); await loadActors(); ElMessage.success('客服账号已创建'); }
  catch(e) { ElMessage.warning((e as Error).message); } finally { settingsBusy.value = false; }
}
async function toggle(user: Staff) {
  if(settingsBusy.value) return; settingsBusy.value = true;
  try { await api(`/api/admin/users/${user.id}`, {active: !user.active}, 'PATCH'); await openSettings(); await loadActors(); }
  catch(e) { ElMessage.warning((e as Error).message); } finally { settingsBusy.value = false; }
}
function editEmployee(user: Staff) {
  employeeEdit.value = user.id;
  employeeName.value = user.display_name;
  employeeUsername.value = user.username;
}
async function saveEmployee() {
  if (settingsBusy.value || employeeEdit.value === null) return;
  settingsBusy.value = true;
  try {
    await api(`/api/admin/users/${employeeEdit.value}`, {display_name: employeeName.value, username: employeeUsername.value}, 'PATCH');
    employeeEdit.value = null;
    await openSettings();
    await loadActors();
    void wb.refresh();
    ElMessage.success('客服信息已更新');
  } catch (e) { ElMessage.warning((e as Error).message); }
  finally { settingsBusy.value = false; }
}
async function openHistory() {
  historyOpen.value = true; record.value = null; recordMessages.value = []; historyVersion++;
  try { history.value = await allPages(api, '/api/admin/conversations'); } catch(e) { ElMessage.warning((e as Error).message); }
}
async function viewRecord(c: Reception) {
  record.value = c; recordMessages.value = []; const version = ++historyVersion;
  try { const messages = await readMessages(api, `/api/admin/conversations/${c.id}/messages`); if(version === historyVersion) recordMessages.value = messages.map(messageView); }
  catch(e) { ElMessage.warning((e as Error).message); }
}
</script>
<template>
  <div class="live-workspace" :class="{'portfolio-workspace': isPortfolio}">
    <header class="live-header">
      <a class="live-logo" href="?mode=live"><span class="live-symbol">禾</span><strong>统一客服与售后中心</strong><small>{{ navigation.find(n => n.id === page)?.title }}</small></a>
      <div class="live-header-actions">
        <a v-if="customerEntry" class="wb-text-button" :href="`?mode=customer&store=${encodeURIComponent(customerEntry)}`" target="_blank" rel="noopener">客户聊天入口 ↗</a>
        <button class="wb-text-button" @click="openHistory">历史会话</button>
        <button v-if="isAdmin" class="wb-text-button" @click="openSettings">客服账号</button>
        <select v-if="isPortfolio && actors.length" :value="actorId" class="live-actor-select" aria-label="体验身份" :disabled="switchingActor" @change="switchActor">
          <option v-for="user in actors" :key="user.id" :value="user.id">{{ user.display_name }}{{ user.is_admin ? '（管理员）' : '' }}</option>
        </select>
        <button class="wb-btn" :disabled="wb.presenceBusy.value" @click="wb.setOnline(!wb.staff.online)"><i class="wb-dot" :class="{offline: !wb.staff.online}"></i>{{ isPortfolio ? (wb.staff.online ? '在线接待' : '离线') : `${wb.staff.name} · ${wb.staff.online ? '在线' : '离线'}` }}</button>
        <button v-if="isPortfolio" class="wb-text-button" @click="experienceOpen = true">体验说明</button>
        <button v-else class="wb-text-button" @click="logout">退出</button>
      </div>
    </header>
    <div v-if="error" class="live-error" role="alert">{{ error }}</div>
    <nav class="live-navigation" aria-label="客服与知识导航">
      <button v-for="item in navigation" :key="item.id" :class="{active: page === item.id}" :aria-current="page === item.id ? 'page' : undefined" @click="navigate(item.id)">{{ item.title }}</button>
      <button v-if="isAdmin || !isPortfolio" class="live-ai-status" @click="navigate('models')"><i class="wb-dot" :class="{offline: !store?.capabilities?.reception_enabled}"></i>AI 接待{{ store?.capabilities?.reception_enabled ? '已开启' : '已关闭' }}</button>
    </nav>
    <div v-if="['knowledge','recall'].includes(page)" class="v2-knowledge-scope">
      <label>当前店铺 <select v-model="scopeStore" aria-label="知识店铺选择"><option v-for="s in accessibleStores" :key="s.id" :value="String(s.id)">{{ platformLabels[s.platform_code] }} · {{ s.name }}</option></select></label>
      <span>检索包含当前店铺专属知识与企业共享知识</span>
    </div>
    <main class="live-content">
      <LiveEvents v-if="page === 'events'" :is-admin="isAdmin" />
      <LiveTickets v-if="page === 'tickets'" :initial-id="ticketId" />
      <LiveStores v-if="page === 'stores'" :staff-list-version="staffListVersion" @updated="refreshStore" />
      <WorkbenchPage v-show="page === 'workbench'" :accessible-stores="isPortfolio ? accessibleStores : undefined" embedded />
      <LiveModels v-if="page === 'models'" @updated="refreshStore" />
      <LiveKnowledge v-if="page === 'knowledge' && scopeStore" :key="scopeStore" :store-id="Number(scopeStore)" :is-admin="isAdmin" @updated="refreshStore" />
      <LiveRecall v-if="page === 'recall' && scopeStore" :key="scopeStore" :store-id="Number(scopeStore)" />
      <LiveTraces v-if="page === 'traces'" :initial-id="traceId" />
    </main>
  </div>

  <el-drawer v-model="settingsOpen" title="客服账号" size="min(560px, 100vw)" class="wb-history-drawer">
    <p class="live-muted">{{ isPortfolio ? '员工可以访问获得授权的店铺。在「店铺管理」设置访问范围。' : '员工仅能访问明确授权的店铺；可在店铺管理中设置访问范围。单店时新账号默认授权当前店铺，多店时需手动授权。' }}</p>
    <div v-for="user in users" :key="user.id" class="live-user-row">
      <div><strong>{{ user.display_name }}</strong><small>{{ user.username }} · {{ user.active ? '使用中' : '已停用' }}</small></div>
      <div class="live-user-actions">
        <button v-if="isPortfolio" class="wb-text-button" :disabled="settingsBusy" @click="editEmployee(user)">编辑</button>
        <button class="wb-btn" :disabled="user.id === wb.staff.id || settingsBusy" @click="toggle(user)">{{ user.active ? '停用' : '启用' }}</button>
      </div>
    </div>
    <form v-if="isPortfolio && employeeEdit !== null" class="live-account-form" @submit.prevent="saveEmployee">
      <h3>编辑客服信息</h3>
      <label>客服名称<input v-model="employeeName" required maxlength="80" /></label>
      <label>员工账号<input v-model="employeeUsername" required minlength="3" maxlength="100" autocomplete="off" /></label>
      <div class="live-user-actions"><button class="wb-btn primary" :disabled="settingsBusy">保存信息</button><button type="button" class="wb-btn" @click="employeeEdit = null">取消</button></div>
    </form>
    <form v-else class="live-account-form" @submit.prevent="createStaff">
      <h3>新增客服</h3>
      <label>客服名称<input v-model="displayName" required maxlength="80" /></label>
      <label>{{ isPortfolio ? '员工账号' : '登录账号' }}<input v-model="username" required minlength="3" maxlength="100" autocomplete="off" /></label>
      <label v-if="!isPortfolio">初始密码<input v-model="password" type="password" required minlength="12" maxlength="128" autocomplete="new-password" placeholder="至少 12 位" /></label>
      <button class="wb-btn primary" :disabled="settingsBusy">{{ settingsBusy ? '正在保存…' : '创建账号' }}</button>
    </form>
  </el-drawer>
  <el-drawer v-model="historyOpen" title="历史会话记录" size="min(900px, 100vw)" class="wb-history-drawer">
    <div class="live-history">
      <div><p v-if="!history.length" class="live-muted">还没有已完结的会话。</p><button v-for="c in history" :key="c.id" class="live-history-row" :class="{selected: record?.id === c.id}" @click="viewRecord(c)"><strong>{{ c.customer_name }} · #{{ c.id }}</strong><small>{{ dateOf(c.closed_at || c.last_message_at) }} · {{ c.agent_name || '尚未接入人工' }}</small><span>{{ c.consultation_summary || '尚未生成摘要' }}</span></button></div>
      <div v-if="record" class="live-record"><h3>会话 #{{ record.id }}</h3><MessageTimeline :key="record.id" :messages="recordMessages" :orders="[]" :customer="record.customer_name" tone="blue" history /></div>
    </div>
  </el-drawer>
  <el-dialog v-if="isPortfolio" v-model="experienceOpen" title="体验说明" width="min(520px, 94vw)" class="wb-dialog" append-to-body>
    <div class="portfolio-experience-copy">
      <p>这是电商客服作品集。打开客户聊天入口发送一条消息，再回到工作台接管会话、核对订单并创建售后工单。</p>
      <p>平台、客户和订单使用预置数据。聊天自动回复由浏览器中的规则和已发布知识生成，调用记录展示实际执行的本地步骤。模型配置仅保存选项，网站不调用模型、平台或物流服务。</p>
      <p>切换客服视角可检查员工的店铺访问范围。修改保存在当前浏览器，可随时恢复初始数据。</p>
    </div>
    <template #footer><button type="button" class="wb-btn" @click="requestReset">恢复初始数据</button><button type="button" class="wb-btn primary" @click="experienceOpen = false">继续体验</button></template>
  </el-dialog>
  <el-dialog v-if="isPortfolio" v-model="resetOpen" title="恢复初始数据？" width="min(440px, 94vw)" class="wb-dialog" append-to-body :close-on-click-modal="!resetting" :show-close="!resetting">
    <p class="portfolio-experience-copy">当前浏览器中新增的聊天、工单、配置和授权变更将被清除，工作台将重新载入预置数据。</p>
    <p v-if="resetError" class="live-error" role="alert">{{ resetError }}</p>
    <template #footer><button type="button" class="wb-btn" :disabled="resetting" @click="resetOpen = false">取消</button><button type="button" class="wb-btn primary" :disabled="resetting" @click="restoreInitialData">{{ resetting ? '正在恢复…' : '确认恢复' }}</button></template>
  </el-dialog>
</template>
