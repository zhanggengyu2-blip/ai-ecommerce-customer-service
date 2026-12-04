<script setup lang="ts">
import { ref } from 'vue';
import { staffApi as api, allPages } from '../../features/live/api';
import type { Store } from '../../features/live/multichannel';
import { orderStatuses, orderView, type ServiceOrder } from '../../features/live/service';
import type { WorkbenchOrder } from '../../features/workbench/types';
import OrderDetailDialog from '../../features/workbench/components/OrderDetailDialog.vue';

const visible = ref(false), orders = ref<ServiceOrder[]>([]), stores = ref<Store[]>([]);
const detail = ref<WorkbenchOrder | null>(null), detailOpen = ref(false), loadingOrder = ref(0);
const keyword = ref(''), storeId = ref(''), loading = ref(false), error = ref('');
let requestVersion = 0;

async function search() {
  loading.value = true;
  error.value = '';
  const request = ++requestVersion;
  try {
    const filters = new URLSearchParams();
    if (keyword.value.trim()) filters.set('keyword', keyword.value.trim());
    if (storeId.value) filters.set('store_id', storeId.value);
    const response = await allPages<ServiceOrder>(api, `/api/agent/orders?${filters}`);
    if (request === requestVersion) orders.value = response;
  } catch (e) {
    if (request === requestVersion) error.value = (e as Error).message;
  } finally { if (request === requestVersion) loading.value = false; }
}
async function showSearch() {
  visible.value = true;
  void search();
  try { stores.value = (await api<{items: Store[]}>('/api/admin/stores')).items; }
  catch (e) { error.value = (e as Error).message; }
}
async function openOrder(order: ServiceOrder) {
  if (loadingOrder.value) return;
  loadingOrder.value = order.id;
  error.value = '';
  try {
    const item = await api<ServiceOrder>(`/api/agent/stores/${order.store_id}/orders/${order.id}`);
    if (!visible.value) return;
    detail.value = orderView(item);
    detailOpen.value = true;
  } catch (e) { error.value = (e as Error).message; }
  finally { loadingOrder.value = 0; }
}
function close() {
  requestVersion++;
  visible.value = false;
  loading.value = false;
}
function statusOf(order: ServiceOrder) {
  return order.delayed ? '超时未发货' : orderStatuses[order.status] || order.status;
}
</script>

<template>
  <button type="button" class="wb-text-button" @click="showSearch">查订单</button>
  <el-dialog v-model="visible" title="订单查询" width="min(720px, 94vw)" class="wb-dialog" append-to-body @close="close">
    <p v-if="error" class="live-error" role="alert">{{ error }}</p>
    <form class="pv-filters portfolio-order-filters" @submit.prevent="search">
      <input v-model="keyword" aria-label="订单号或物流单号" placeholder="订单号、物流单号或商品" />
      <select v-model="storeId" aria-label="订单店铺筛选" @change="search">
        <option value="">全部已授权店铺</option><option v-for="store in stores" :key="store.id" :value="String(store.id)">{{ store.name }}</option>
      </select>
      <button class="wb-btn primary" :disabled="loading">查询</button>
    </form>
    <div class="pv-table-scroll portfolio-order-table">
      <table class="pv-table"><thead><tr><th>订单号</th><th>商品</th><th>状态</th><th>操作</th></tr></thead>
        <tbody><tr v-for="order in orders" :key="order.id"><td>{{ order.external_order_id }}</td><td>{{ order.product_name }}</td><td>{{ statusOf(order) }}</td><td><button class="wb-text-button" :disabled="!!loadingOrder" @click="openOrder(order)">{{ loadingOrder === order.id ? '正在打开…' : '查看详情' }}</button></td></tr></tbody>
      </table>
    </div>
    <p v-if="loading || !orders.length" class="live-muted" role="status">{{ loading ? '正在查询订单…' : '未找到符合条件的订单。' }}</p>
    <template #footer><button class="wb-btn" @click="close">关闭</button></template>
  </el-dialog>
  <OrderDetailDialog v-model="detailOpen" :order="detail" />
</template>
