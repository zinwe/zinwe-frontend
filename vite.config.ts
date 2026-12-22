import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv, type UserConfig } from 'vite'
import { applyAppVersion } from './build/appVersion.ts'
import { seoPages } from './build/seoPages.ts'

// The Django backend runs on 127.0.0.1:8000 during development. Requests to
// /api/* are proxied there, so the browser only ever talks to the Vite origin
// (no CORS needed locally). In production set VITE_API_BASE_URL instead.
// ZINWE_API_PROXY points the dev / preview proxy at another local backend (e.g. a worktree's on :8010).
const backend = { target: process.env.ZINWE_API_PROXY ?? 'http://127.0.0.1:8000', changeOrigin: true }
// CHAT-02: the live channel (socket /live/ws, long-poll /live/poll) is its own process (ZINWE_LIVE_PORT, 8200 locally).
const live = { target: process.env.ZINWE_LIVE_PROXY ?? 'http://127.0.0.1:8200', changeOrigin: true, ws: true }

// /robots.txt and the sitemaps also come from Django (zinwe-backend z_main/seo.py), as nginx does on the servers.
const apiProxy = {
  '/api': backend,
  '/live': live,
  '/robots.txt': backend,
  '/sitemap.xml': backend,
  '/sitemap-pages.xml': backend,
}

const config: UserConfig = {
  // seoPages: a static, search-ready HTML file per public page + sitemap.xml (build/seoPages.ts).
  plugins: [react(), seoPages()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    port: 4173,
    strictPort: true,
    proxy: apiProxy,
  },
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  // L77: VITE_APP_VERSION = package.json's version (src/lib/appVersion.ts), unless the shell / CI or a .env* file for
  // this mode sets one (loadEnv reads those files first). Vite reads VITE_* from process.env after this runs, so the
  // value reaches import.meta.env in dev, preview and build.
  const root = fileURLToPath(new URL('.', import.meta.url))
  applyAppVersion(process.env, new URL('./package.json', import.meta.url), loadEnv(mode, root, 'VITE_APP_VERSION'))
  return config
})
