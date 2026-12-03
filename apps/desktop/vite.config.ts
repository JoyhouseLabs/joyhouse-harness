import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
const product = JSON.parse(readFileSync(new URL('../../desktop.product.json', import.meta.url), 'utf8'))

// Harness 的 Strict Cookie 要求外壳与 iframe 同站点，不能混用 localhost。
const host = '127.0.0.1'

// https://vitejs.dev/config/
export default defineConfig(async () => ({
  plugins: [
    react({
      babel: {
        plugins: [['babel-plugin-react-compiler', { target: '19' }]],
      },
    }),
    tailwindcss(),
  ],

  resolve: {
    alias: {
      '@': '/src',
    },
  },

  // Vite options tailored for Tauri development.
  // 1. prevent vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: product.vitePort,
    strictPort: true,
    host,
    hmr: { protocol: 'ws', host, port: product.hmrPort },
    watch: {
      // 3. tell vite to ignore watching `src-tauri`
      ignored: ['**/src-tauri/**'],
    },
  },
}))
