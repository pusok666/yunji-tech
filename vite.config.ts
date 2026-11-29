import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { parseProxy } from './scripts/parse-proxy.mjs';
export default defineConfig({ plugins: [react(), parseProxy()], server: { port: 5173, strictPort: true, watch: { ignored: ['**/*.tmpdir/**', '**/*.tmp'] } }, build: { rollupOptions: { output: { manualChunks: { charts: ['echarts'], ui: ['antd', '@ant-design/icons'] } } } } });
