import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.resolve(__dirname, '../../dist')
const MOUNT_PREFIX = '/pcbviz/'
const HOST = process.env.SMOKE_HOST || '127.0.0.1'
const PORT = Number(process.env.SMOKE_PORT || 4173)

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.wgsl': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.gz': 'application/gzip',
}

function contentTypeFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  return MIME_TYPES[ext] || 'application/octet-stream'
}

export function createSmokeServer(distDir = DIST_DIR) {
  const resolvedRoot = path.resolve(distDir)

  return http.createServer(async (req, res) => {
    try {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Method Not Allowed')
        return
      }

      let pathname
      try {
        const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`)
        pathname = decodeURIComponent(url.pathname)
      } catch {
        res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Bad Request')
        return
      }

      if (pathname === '/pcbviz') {
        res.writeHead(301, { Location: MOUNT_PREFIX })
        res.end()
        return
      }

      if (!pathname.startsWith(MOUNT_PREFIX)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      let relPath = pathname.slice(MOUNT_PREFIX.length)
      if (relPath === '' || relPath.endsWith('/')) {
        relPath += 'index.html'
      }

      const absPath = path.resolve(resolvedRoot, relPath)
      if (absPath !== resolvedRoot && !absPath.startsWith(resolvedRoot + path.sep)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Forbidden')
        return
      }

      const stat = await fs.stat(absPath).catch(() => null)
      if (!stat || !stat.isFile()) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
        res.end('Not Found')
        return
      }

      // Intentionally omit Content-Encoding for .kicad_pcb.gz so raw gzip bytes are
      // delivered to fetch() / DecompressionStream, matching GitHub Pages behavior.
      const headers = {
        'Content-Type': contentTypeFor(absPath),
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
      }
      res.writeHead(200, headers)
      if (req.method === 'HEAD') {
        res.end()
        return
      }

      const body = await fs.readFile(absPath)
      res.end(body)
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(`Internal Server Error: ${err?.message ?? err}`)
    }
  })
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  const indexStat = await fs.stat(path.join(DIST_DIR, 'index.html')).catch(() => null)
  if (!indexStat || !indexStat.isFile()) {
    console.error(`error: ${path.join(DIST_DIR, 'index.html')} not found; run ./web/build.sh first`)
    process.exit(1)
  }

  const server = createSmokeServer(DIST_DIR)
  server.listen(PORT, HOST, () => {
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : PORT
    console.log(`pcbviz smoke server listening at http://${HOST}:${port}${MOUNT_PREFIX}`)
  })

  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => {
      server.close(() => process.exit(0))
    })
  }
}
