import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Same AI relay as in production (vercel.json / nginx.conf), for `npm run dev`.
    proxy: {
      '/api/relay/openai': { target: 'https://api.openai.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/relay\/openai/, '') },
      '/api/relay/xai': { target: 'https://api.x.ai', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/relay\/xai/, '') },
      '/api/relay/meta': { target: 'https://api.llama.com', changeOrigin: true, rewrite: (p) => p.replace(/^\/api\/relay\/meta/, '') },
    },
  },
  define: {
    // Changes on every build, so each deployment installs a fresh service worker.
    __BUILD_ID__: JSON.stringify(Date.now().toString(36)),
  },
})
