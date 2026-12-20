import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

const apiTarget = new URL(process.env['V2_DEV_API_URL'] ?? 'http://127.0.0.1:4300');
if (apiTarget.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(apiTarget.hostname) || apiTarget.username || apiTarget.password || apiTarget.pathname !== '/' || apiTarget.search || apiTarget.hash) {
  throw new Error('V2_DEV_API_URL 必须是本机 HTTP API 地址');
}
export default defineConfig({
  plugins: [vue()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': { target: apiTarget.origin } } },
  build: { sourcemap: false },
});
