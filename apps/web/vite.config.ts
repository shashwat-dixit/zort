import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const proxy = {
  '/api': 'http://127.0.0.1:1234',
  '/sync': { target: 'ws://127.0.0.1:1234', ws: true },
}

export default defineConfig({
  plugins: [react()],
  css: { postcss: { plugins: [] } },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [{ name: 'diagram', test: /node_modules.*@xyflow/ }],
        },
      },
    },
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
})
