import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
import { localApiTarget, localSessionPlugin } from './localSessionPlugin.ts'

export default defineConfig(({ command, mode }) => {
  const portfolio = mode === 'portfolio';
  const configuredTarget = loadEnv(mode, '.', 'VITE_').VITE_API_TARGET;
  const target = configuredTarget || 'http://127.0.0.1:8001';
  const directEntry = !portfolio && command === 'serve' && !!configuredTarget && !!localApiTarget(configuredTarget);
  const accessFile = fileURLToPath(new URL('../var/foundation/local-access.json', import.meta.url));
  return {
    plugins: [vue(), directEntry && localSessionPlugin({ target, accessFile })],
    base: portfolio ? './' : '/',
    define: { __PORTFOLIO__: JSON.stringify(portfolio), __LOCAL_WORKSPACE_ENTRY__: JSON.stringify(directEntry) },
    server: {
      port: 6173,
      strictPort: true,
      proxy: portfolio ? undefined : { '/api': target, '/health': target, '/ws': { target: target.replace(/^http/, 'ws'), ws: true } },
    },
  };
});
