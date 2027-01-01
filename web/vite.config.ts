import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { pulsePwa } from './pwa-plugin'

// Dev server proxies API/SSE to the Go backend; the Host header is rewritten
// (changeOrigin) to satisfy the backend's host validation.
export default defineConfig({
  plugins: [react(), pulsePwa()],
  server: {
    port: 5175,
    strictPort: true,
    proxy: {
      '^/share/[^/]+/(data|decode)': { target: 'http://127.0.0.1:8000', changeOrigin: true },
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
        ws: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
  },
})
