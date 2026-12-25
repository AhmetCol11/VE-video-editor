import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// Derlenmiş uygulamada dışarıdan kod veya bağlantı yüklenemesin
const csp = {
  name: 'csp',
  apply: 'build' as const,
  transformIndexHtml: () => [{
    tag: 'meta',
    injectTo: 'head-prepend' as const,
    attrs: {
      'http-equiv': 'Content-Security-Policy',
      content: "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: media:; media-src media:; font-src 'self' data:"
    }
  }]
}

export default defineConfig({
  main: { build: { rollupOptions: { input: resolve('electron/index.ts') } } },
  preload: {
    build: {
      rollupOptions: {
        input: resolve('electron/preload.ts'),
        // sandbox açıkken preload CommonJS olmak zorunda
        output: { format: 'cjs', entryFileNames: 'preload.cjs' }
      }
    }
  },
  renderer: {
    root: 'src',
    build: { rollupOptions: { input: resolve('src/index.html') } },
    plugins: [react(), tailwindcss(), csp]
  }
})
