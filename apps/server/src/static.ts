// Production only: serve the built web app (apps/web/dist) from the sync server (hosted pilot D2),
// with the security headers from D7.
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync, createReadStream } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json',
}

// Board routes load board.html; `/` loads the landing page.
const boardRoute = /^\/((r|b)\/[^/]+\/?|callback\/?)$/

export const securityHeaders = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
}

function inlineScriptHashes(html: string) {
  const hashes: string[] = []
  for (const [, attributes, body] of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    if (/\ssrc=/.test(attributes ?? '') || !body.trim()) continue
    hashes.push(`'sha256-${createHash('sha256').update(body).digest('base64')}'`)
  }
  return hashes
}

export function createStaticHandler({ root, connectSources }: { root: string; connectSources: string[] }) {
  const base = resolve(root)
  const hashes = ['index.html', 'board.html']
    .map((file) => join(base, file))
    .filter((file) => existsSync(file))
    .flatMap((file) => inlineScriptHashes(readFileSync(file, 'utf8')))
  const csp = [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`.trim(),
    `connect-src 'self' ${connectSources.join(' ')}`.trim(),
    "style-src 'self' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data:",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "object-src 'none'",
  ].join('; ')

  // Returns true when it answered the request.
  return function serveStatic(request: IncomingMessage, response: ServerResponse, pathname: string) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      return false
    }
    const file = decoded === '/' ? join(base, 'index.html')
      : boardRoute.test(decoded) ? join(base, 'board.html')
        : resolve(base, `.${decoded}`)
    if (file !== base && !file.startsWith(base + sep)) return false
    let size: number
    try {
      const stat = statSync(file)
      if (!stat.isFile()) return false
      size = stat.size
    } catch {
      return false
    }
    const type = types[extname(file)] ?? 'application/octet-stream'
    const html = type.startsWith('text/html')
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': type,
      'Content-Length': size,
      'Cache-Control': html ? 'no-cache' : decoded.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      ...(html ? { 'Content-Security-Policy': csp } : {}),
    })
    if (request.method === 'HEAD') response.end()
    else createReadStream(file).pipe(response)
    return true
  }
}
