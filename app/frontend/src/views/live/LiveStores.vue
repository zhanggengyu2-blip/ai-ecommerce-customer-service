<script setup lang="ts">
import { isPortfolio } from '../../features/portfolio/mode';
import {onMounted, ref, watch} from 'vue';
import {staffApi as api, allPages, type Staff} from '../../features/live/api';
import {platformLabels, type Store} from '../../features/live/multichannel';
const emit=defineEmits<{updated:[]}>();
const props=defineProps<{staffListVersion?:number}>();
const stores=ref<Store[]>([]),users=ref<Staff[]>([]),error=ref(''),busy=ref(false),editing=ref<number|null>(null);
const name=ref(''),platform=ref('TAOBAO'),entry=ref(''),external=ref('');
const demoResult=ref('');
async function initializeDemo(){busy.value=true;error.value='';try{const r=await api<{note:string}>('/api/admin/demo/multichannel',{});demoResult.value=r.note;await load();emit('updated');}catch(e){error.value=(e as Error).message;}finally{busy.value=false;}}
const selectedUser=ref(0),grants=ref<number[]>([]),grantResult=ref(''),loadedUser=ref(0);
let grantRequest = 0;
async function load(){try{stores.value=(await api<{items:Store[]}>('/api/admin/stores?management=true')).items;users.value=await allPages(api,'/api/admin/users/page');}catch(e){error.value=(e as Error).message;}}
watch(() => props.staffListVersion, async () => {
  try { users.value = await allPages(api, '/api/admin/users/page'); }
  catch (e) { error.value = (e as Error).message; }
});
async function save(){if(busy.value)return;busy.value=true;error.value='';try{
 await api(editing.value?`/api/admin/stores/${editing.value}`:'/api/admin/stores',editing.value?{name:name.value,external_account_id:external.value||null}:{name:name.value,platform_code:platform.value,entry_code:entry.value,external_account_id:external.value||null},editing.value?'PATCH':'POST');
 editing.value=null;name.value='';entry.value='';external.value='';await load();emit('updated');
}catch(e){error.value=(e as Error).message;}finally{busy.value=false;}}
function edit(s:Store){editing.value=s.id;name.value=s.name;platform.value=s.platform_code;entry.value=s.entry_code;external.value=s.external_account_id||'';}
async function toggle(s:Store){busy.value=true;error.value='';try{await api(`/api/admin/stores/${s.id}`,{active:!s.active},'PATCH');await load();emit('updated');}catch(e){error.value=(e as Error).message;}finally{busy.value=false;}}
async function selectUser() {
  const id = selectedUser.value;
  const request = ++grantRequest;
  grantResult.value = '';
  error.value = '';
  grants.value = [];
  loadedUser.value = 0;
  if (!id) return;
  try {
    const response = await api<{store_ids: number[]}>(`/api/admin/users/${id}/stores`);
    if (request !== grantRequest) return;
    grants.value = response.store_ids;
    loadedUser.value = id;
  } catch (e) { if (request === grantRequest) error.value = (e as Error).message; }
}
async function saveGrants() {
  const id = selectedUser.value;
  if (busy.value || !id || loadedUser.value !== id) return;
  busy.value = true;
  error.value = '';
  grantResult.value = '';
  try {
    await api(`/api/admin/users/${id}/stores`, {store_ids: grants.value}, 'PUT');
    grantResult.value = '访问范围已保存';
    emit('updated');
  } catch (e) { error.value = (e as Error).message; }
  finally { busy.value = false; }
}
onMounted(load);
</script>
<template><div class="pv-page live-page"><div class="live-page-heading"><div><h1>多平台店铺管理</h1><p>{{ isPortfolio ? '管理各平台店铺及客服的店铺访问范围。' : '本地模拟渠道配置。真实平台消息 API 尚未接入。' }}</p></div></div><section v-if="!isPortfolio" class="pv-card v2-card"><h3>面试演示场景</h3><p>初始化淘宝与京东店铺、四类模拟订单及客户咨询。可重复执行。</p><button class="wb-btn primary" :disabled="busy" @click="initializeDemo">初始化多平台演示</button><p v-if="demoResult" role="status">{{demoResult}}</p></section><p v-if="error" class="live-error" role="alert">{{error}}</p><section class="pv-card"><table class="pv-table"><thead><tr><th>店铺</th><th>平台</th><th>状态</th><th>客户入口</th><th>操作</th></tr></thead><tbody><tr v-for="s in stores" :key="s.id"><td>{{s.name}}</td><td>{{platformLabels[s.platform_code]}}{{ isPortfolio ? '' : ' · 模拟渠道' }}</td><td>{{s.active?'已启用':'已停用'}}</td><td><a :href="`?mode=customer&store=${s.entry_code}`" target="_blank" rel="noopener">{{s.entry_code}} ↗</a></td><td><button class="wb-text-button" :disabled="busy" @click="edit(s)">编辑</button><button class="wb-text-button" :disabled="busy" @click="toggle(s)">{{s.active?'停用':'启用'}}</button></td></tr></tbody></table></section><div class="v2-settings-grid"><section class="pv-card v2-card"><h3>{{ editing ? '编辑店铺' : isPortfolio ? '新增店铺' : '新增模拟店铺' }}</h3><form class="pv-form" @submit.prevent="save"><label>店铺名称<input v-model="name" aria-label="店铺名称" required maxlength="128"/></label><label>平台<select v-model="platform" aria-label="店铺平台" :disabled="!!editing"><option v-for="(label,key) in platformLabels" :key="key" :value="key">{{label}}</option></select></label><label>客户入口码<input v-model="entry" aria-label="客户入口码" :disabled="!!editing" required pattern="[a-z0-9_\-]{3,32}" placeholder="如 taobao-a"/></label><label>外部店铺编号（可选）<input v-model="external" maxlength="128"/></label><div><button class="wb-btn primary" :disabled="busy">保存店铺</button><button v-if="editing" type="button" class="wb-btn" @click="editing=null;name='';entry='';external=''">取消编辑</button></div></form></section><section class="pv-card v2-card"><h3>员工店铺授权</h3><p class="live-muted">按店铺授予员工访问权限。撤销授权后，正在接待的会话将回到等待队列。</p><form class="pv-form" @submit.prevent="saveGrants"><label>选择客服<select v-model.number="selectedUser" aria-label="授权客服" :disabled="busy" @change="selectUser"><option :value="0" disabled>请选择客服</option><option v-for="u in users" :key="u.id" :value="u.id">{{u.display_name}}（{{u.username}}）</option></select></label><label v-for="s in stores" :key="s.id" class="v2-check"><input v-model="grants" type="checkbox" :value="s.id" :disabled="!loadedUser || busy"/>{{platformLabels[s.platform_code]}} · {{s.name}}{{s.active?'':'（已停用）'}}</label><button class="wb-btn primary" :disabled="!loadedUser || busy">保存访问范围</button><p v-if="grantResult" class="pv-positive" role="status">{{ grantResult }}</p></form></section></div></div></template>
