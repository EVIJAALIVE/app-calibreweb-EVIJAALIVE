// Thin Dopame backend: start the bundled CPython/Calibre-Web and proxy the window to it.
import { spawn } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, copyFileSync, chmodSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { createServer as createNetServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))

function findRoot() {
  const candidates = [path.resolve(here, '..'), path.resolve(here, '../..')]
  for (const candidate of candidates) {
    const python = path.join(candidate, 'runtime/python/bin/python3')
    const entry = path.join(candidate, 'build/calibre-web/cps.py')
    if (existsSync(python) && existsSync(entry)) return candidate
  }
  return path.resolve(here, '..')
}

const root = findRoot()
const python = path.join(root, 'runtime/python/bin/python3')
const appDir = path.join(root, 'build/calibre-web')
const dataDir = process.env.ACDE_APP_DATA || path.join(root, '.data')
const libraryDir = path.join(dataDir, 'library')
const actionsPath = path.join(here, 'dopame-actions.js')

function log(message) {
  process.stdout.write(`[calibre-web] ${message}\n`)
}

function fail(message) {
  process.stderr.write(`[calibre-web] ${message}\n`)
  process.exit(1)
}

if (!existsSync(python)) {
  fail(`bundled Python is missing at ${python}. Run bun install (scripts/prepare.mjs) before acdev build.`)
}
if (!existsSync(path.join(appDir, 'cps.py'))) {
  fail(`bundled Calibre-Web is missing at ${appDir}. Run bun install (scripts/prepare.mjs) before acdev build.`)
}

mkdirSync(libraryDir, { recursive: true })
mkdirSync(path.join(dataDir, 'cache'), { recursive: true })
mkdirSync(path.join(dataDir, 'tmp'), { recursive: true })

const metadataPath = path.join(libraryDir, 'metadata.db')
if (!existsSync(metadataPath)) {
  const sample = path.join(appDir, 'library/metadata.db')
  if (!existsSync(sample)) fail(`empty metadata.db sample is missing at ${sample}`)
  copyFileSync(sample, metadataPath)
  chmodSync(metadataPath, 0o644)
  log(`created empty library at ${metadataPath}`)
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => resolve(port))
    })
  })
}

async function upstreamTarget() {
  const socketDir = process.env.ACDE_APP_SOCKETS
  if (socketDir) {
    mkdirSync(socketDir, { recursive: true })
    const socketPath = path.join(socketDir, 'cw.sock')
    if (Buffer.byteLength(socketPath) <= 100) {
      if (existsSync(socketPath)) {
        try {
          const { unlinkSync } = await import('node:fs')
          unlinkSync(socketPath)
        } catch {
          // tornado replaces a stale socket
        }
      }
      return { socketPath }
    }
    log(`socket path is ${Buffer.byteLength(socketPath)} bytes; using 127.0.0.1 instead`)
  }
  return { port: await freePort() }
}

const children = []

function spawnCalibre(target) {
  const env = {
    ...process.env,
    CALIBRE_DBPATH: dataDir,
    CALIBRE_LIBRARY_DIR: libraryDir,
    CALIBRE_DISABLE_UPDATER: '1',
    CACHE_DIRECTORY: path.join(dataDir, 'cache'),
    TMPDIR: path.join(dataDir, 'tmp'),
    TEMP: path.join(dataDir, 'tmp'),
    TMP: path.join(dataDir, 'tmp'),
    PYTHONUNBUFFERED: '1',
    PYTHONDONTWRITEBYTECODE: '1',
    PYTHONNOUSERSITE: '1',
    PATH: `${path.dirname(python)}${path.delimiter}${process.env.PATH || ''}`,
  }
  if (target.socketPath) env.CALIBRE_UNIX_SOCKET = target.socketPath
  else env.CALIBRE_LISTEN_PORT = String(target.port)

  const child = spawn(
    python,
    [path.join(appDir, 'cps.py'), '-p', path.join(dataDir, 'app.db'), '-i', '127.0.0.1', '-o', path.join(dataDir, 'calibre-web.log')],
    { cwd: appDir, env, stdio: ['ignore', 'pipe', 'pipe'] },
  )
  child.stdout.on('data', (chunk) => process.stdout.write(chunk))
  child.stderr.on('data', (chunk) => process.stderr.write(chunk))
  child.on('exit', (code, signal) => {
    log(`calibre-web exited code=${code} signal=${signal || ''}`)
  })
  children.push(child)
  return child
}

function proxy(req, res, target) {
  const headers = { ...req.headers, host: req.headers.host || 'acde.local' }
  delete headers.connection
  const options = target.socketPath
    ? { socketPath: target.socketPath, path: req.url, method: req.method, headers }
    : { hostname: '127.0.0.1', port: target.port, path: req.url, method: req.method, headers }
  const upstream = httpRequest(options, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers)
    upstreamRes.pipe(res)
  })
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.end()
      return
    }
    res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
    res.end(`Calibre-Web is not reachable: ${error.message}`)
  })
  req.pipe(upstream)
}

let ready = false
let target = null

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://localhost')
  if (url.pathname === '/dopame/ready') {
    res.writeHead(ready ? 200 : 503, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: ready }))
    return
  }
  if (url.pathname === '/dopame/actions.js') {
    if (!existsSync(actionsPath)) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('actions script missing')
      return
    }
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache' })
    createReadStream(actionsPath).pipe(res)
    return
  }
  if (!ready || !target) {
    res.writeHead(503, { 'content-type': 'text/html; charset=utf-8' })
    res.end('<!doctype html><title>Calibre-Web</title><p role="status">Calibre-Web is starting.</p>')
    return
  }
  proxy(req, res, target)
})

function shutdown() {
  for (const child of children) {
    try {
      child.kill('SIGTERM')
    } catch {
      // already gone
    }
  }
  server.close()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)

const listenPort = Number(process.env.PORT || process.env.ACDE_PORT || 3000)
server.listen(listenPort, '127.0.0.1', () => {
  log(`proxy listening on ${listenPort}`)
})

async function waitForCalibre(nextTarget) {
  const started = Date.now()
  while (Date.now() - started < 90000) {
    const ok = await new Promise((resolve) => {
      const options = nextTarget.socketPath
        ? { socketPath: nextTarget.socketPath, path: '/login', method: 'GET', timeout: 1500 }
        : { hostname: '127.0.0.1', port: nextTarget.port, path: '/login', method: 'GET', timeout: 1500 }
      const req = httpRequest(options, (res) => {
        res.resume()
        resolve(Boolean(res.statusCode && res.statusCode < 500))
      })
      req.on('error', () => resolve(false))
      req.on('timeout', () => {
        req.destroy()
        resolve(false)
      })
      req.end()
    })
    if (ok) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('Calibre-Web did not become ready')
}

try {
  target = await upstreamTarget()
  const where = target.socketPath ? target.socketPath : `127.0.0.1:${target.port}`
  log(`starting Calibre-Web on ${where}`)
  spawnCalibre(target)
  await waitForCalibre(target)
  ready = true
  log(`ready (data ${dataDir})`)
} catch (error) {
  fail(error instanceof Error ? error.stack || error.message : String(error))
}
