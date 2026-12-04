import { createApp, defineAsyncComponent, h } from "vue";
import { createPinia } from "pinia";
import { ElConfigProvider } from "element-plus/es/components/config-provider/index.mjs";
import "element-plus/es/components/config-provider/style/css";
import zhCn from "element-plus/es/locale/lang/zh-cn";
import "./style.css";
import "element-plus/es/components/message/style/css";
import { registerElementPlusComponents } from "./elementPlus";

const params = new URLSearchParams(window.location.search);
const Root = params.get('mode') === 'customer' ? defineAsyncComponent(() => import('./views/live/CustomerChat.vue'))
  : import.meta.env.MODE === 'portfolio' ? defineAsyncComponent(() => import('./features/portfolio/PortfolioApp.vue'))
  : params.get('mode') === 'live' ? defineAsyncComponent(() => import('./views/live/LiveApp.vue'))
  : ['workbench', 'app'].includes(params.get('preview') || '')
  ? defineAsyncComponent(() => import('./views/preview/PreviewApp.vue'))
  : defineAsyncComponent(() => import('./App.vue'));
const app = createApp({
  render: () => h(ElConfigProvider, { locale: zhCn }, () => h(Root)),
});

app.use(createPinia());
registerElementPlusComponents(app);
app.mount("#app");
