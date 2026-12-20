import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import type { Connect, Plugin } from 'vite'
import react from '@vitejs/plugin-react'

const proxy = {
  '/api': 'http://127.0.0.1:1234',
  '/sync': { target: 'ws://127.0.0.1:1234', ws: true },
}

// `/` is the static landing page (index.html). Board routes and the sign-in callback load the app (board.html).
const boardRoute = /^\/((r|b)\/[^/.?]+\/?|callback)(\?.*)?$/
const rewriteBoardRoutes: Connect.NextHandleFunction = (request, _response, next) => {
  if (request.url && boardRoute.test(request.url)) request.url = '/board.html'
  next()
}
const boardRoutes: Plugin = {
  name: 'zort-board-routes',
  configureServer: (server) => { server.middlewares.use(rewriteBoardRoutes) },
  configurePreviewServer: (server) => { server.middlewares.use(rewriteBoardRoutes) },
}

export default defineConfig({
  plugins: [react(), boardRoutes],
  // The repo-root .env.local holds VITE_OIDC_ISSUER and VITE_OIDC_CLIENT_ID; the server reads the same file.
  envDir: fileURLToPath(new URL('../..', import.meta.url)),
  css: { postcss: { plugins: [] } },
  build: {
    rolldownOptions: {
      input: {
        index: 'index.html',
        board: 'board.html',
      },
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
