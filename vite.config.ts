import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    // Changes on every build, so each deployment installs a fresh service worker.
    __BUILD_ID__: JSON.stringify(Date.now().toString(36)),
  },
})
