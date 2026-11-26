import { createServer } from 'node:http'
import { createReadStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { spawn } from 'node:child_process'

const scrypt = promisify(scryptCallback)
const projectRoot = fileURLToPath(new URL('.', import.meta.url))
const mimeTypes = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.bin': 'application/octet-stream', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon',
}
const MAX_BODY = 16 * 1024
const SESSION_MS = 8 * 60 * 60 * 1000
const MAX_LOGIN_FAILURES = 5
const LOGIN_WINDOW_MS = 15 * 60 * 1000

function json(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  })
  response.end(JSON.stringify(body))
}

function readBody(request) {
  return new Promise((resolveBody, reject) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => {
      body += chunk
      if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
        reject(Object.assign(new Error('Corpo da requisição muito grande.'), { status: 413 }))
        request.destroy()
      }
    })
    request.on('end', () => {
      try { resolveBody(JSON.parse(body || '{}')) }
      catch { reject(Object.assign(new Error('JSON inválido.'), { status: 400 })) }
    })
    request.on('error', reject)
  })
}

function validUsername(username) {
  return typeof username === 'string' && /^[\p{L}\p{N}_.@-]{3,64}$/u.test(username.trim())
}

function validLocalOrigin(request, activePort) {
  const origin = request.headers.origin
  if (typeof origin !== 'string') return false
  try {
    const parsed = new URL(origin)
    const isLoopback = parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname)
    const allowedPort = parsed.port === String(activePort) || parsed.port === '5173' || parsed.port === '5174'
    return isLoopback && allowedPort
  } catch { return false }
}

function isTrustedWrite(request, activePort) {
  return validLocalOrigin(request, activePort) && request.headers['x-faceaccess-request'] === '1'
}

function getCookie(request, name) {
  const cookie = request.headers.cookie || ''
  for (const part of cookie.split(';')) {
    const [key, ...value] = part.trim().split('=')
    if (key === name) return value.join('=')
  }
  return null
}

export async function hashPassword(password, salt = randomBytes(16)) {
  const hash = await scrypt(password, salt, 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 })
  return { salt: salt.toString('hex'), hash: Buffer.from(hash).toString('hex') }
}

export async function verifyPassword(password, saltHex, hashHex) {
  const expected = Buffer.from(hashHex, 'hex')
  const actual = Buffer.from(await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }))
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

function validDateParameter(value) {
  return value === null || (typeof value === 'string' && value.length <= 40 && !Number.isNaN(Date.parse(value)))
}

export async function createService({
  root = resolve(projectRoot, 'dist'),
  dataDir = resolve(projectRoot, 'data'),
  host = '127.0.0.1',
  port = 4174,
  portEnd = 4190,
} = {}) {
  await mkdir(dataDir, { recursive: true })
  const database = new DatabaseSync(resolve(dataDir, 'faceaccess.sqlite'))
  database.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS administrators (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL UNIQUE,
      password_salt TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS recognition_events (
      id TEXT PRIMARY KEY,
      event_key TEXT NOT NULL UNIQUE,
      occurred_at TEXT NOT NULL,
      event_type TEXT NOT NULL CHECK (event_type IN ('recognized', 'unrecognized')),
      person_id TEXT,
      person_name TEXT,
      result TEXT NOT NULL CHECK (result IN ('success', 'unidentified'))
    );
    CREATE INDEX IF NOT EXISTS recognition_events_time_idx ON recognition_events(occurred_at DESC);
    CREATE INDEX IF NOT EXISTS recognition_events_name_idx ON recognition_events(person_name COLLATE NOCASE);
  `)

  const sessions = new Map()
  const loginFailures = new Map()
  let activePort = Number(port)
  const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || `${host}:${activePort}`}`)
    const sendError = (status, message) => json(response, status, { error: message })
    const administrator = () => {
      const token = getCookie(request, 'faceaccess_session')
      const session = token ? sessions.get(token) : null
      if (!session || session.expiresAt <= Date.now()) {
        if (token) sessions.delete(token)
        return null
      }
      return session
    }
    const requireAdmin = () => {
      const session = administrator()
      if (!session) { sendError(401, 'Autenticação administrativa necessária.'); return null }
      return session
    }
    const requireTrustedWrite = () => {
      if (!isTrustedWrite(request, activePort)) { sendError(403, 'Origem da requisição não autorizada.'); return false }
      return true
    }

    try {
      if (url.pathname.startsWith('/api/')) {
        if (request.method === 'GET' && url.pathname === '/api/auth/status') {
          const configured = Boolean(database.prepare('SELECT 1 FROM administrators WHERE id = 1').get())
          const session = administrator()
          return json(response, 200, { configured, authenticated: Boolean(session), username: session?.username || null })
        }

        if (request.method === 'GET' && url.pathname === '/api/auth/session') {
          const session = requireAdmin()
          return session && json(response, 200, { username: session.username })
        }

        if (request.method === 'POST' && url.pathname === '/api/auth/setup') {
          if (!requireTrustedWrite()) return
          const body = await readBody(request)
          const username = typeof body.username === 'string' ? body.username.trim() : ''
          if (!validUsername(username)) return sendError(400, 'Use um nome de administrador com 3 a 64 letras, números ou . _ @ -.')
          if (typeof body.password !== 'string' || body.password.length < 12 || body.password.length > 128) return sendError(400, 'A senha precisa ter entre 12 e 128 caracteres.')
          const existing = database.prepare('SELECT 1 FROM administrators WHERE id = 1').get()
          if (existing) return sendError(409, 'A conta administrativa já foi configurada.')
          const { salt, hash } = await hashPassword(body.password)
          database.prepare('INSERT INTO administrators(id, username, password_salt, password_hash, created_at) VALUES (1, ?, ?, ?, ?)')
            .run(username, salt, hash, new Date().toISOString())
          const token = randomBytes(32).toString('base64url')
          sessions.set(token, { username, expiresAt: Date.now() + SESSION_MS })
          const secure = request.socket.encrypted ? '; Secure' : ''
          return json(response, 201, { username }, { 'Set-Cookie': `faceaccess_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}` })
        }

        if (request.method === 'POST' && url.pathname === '/api/auth/login') {
          if (!requireTrustedWrite()) return
          const remote = request.socket.remoteAddress || 'local'
          const now = Date.now()
          const failures = loginFailures.get(remote)
          if (failures && failures.blockedUntil > now) return sendError(429, 'Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.')
          const body = await readBody(request)
          const admin = database.prepare('SELECT username, password_salt, password_hash FROM administrators WHERE id = 1').get()
          const password = typeof body.password === 'string' ? body.password : ''
          const username = typeof body.username === 'string' ? body.username.trim() : ''
          const valid = admin && username.toLocaleLowerCase() === admin.username.toLocaleLowerCase() && await verifyPassword(password, admin.password_salt, admin.password_hash)
          if (!valid) {
            const current = failures && now - failures.startedAt < LOGIN_WINDOW_MS ? failures : { count: 0, startedAt: now, blockedUntil: 0 }
            current.count += 1
            if (current.count >= MAX_LOGIN_FAILURES) current.blockedUntil = now + LOGIN_WINDOW_MS
            loginFailures.set(remote, current)
            return sendError(current.blockedUntil > now ? 429 : 401, current.blockedUntil > now ? 'Muitas tentativas. Aguarde 15 minutos antes de tentar novamente.' : 'Usuário ou senha incorretos.')
          }
          loginFailures.delete(remote)
          const token = randomBytes(32).toString('base64url')
          sessions.set(token, { username: admin.username, expiresAt: now + SESSION_MS })
          const secure = request.socket.encrypted ? '; Secure' : ''
          return json(response, 200, { username: admin.username }, { 'Set-Cookie': `faceaccess_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MS / 1000}${secure}` })
        }

        if (request.method === 'POST' && url.pathname === '/api/auth/logout') {
          if (!requireTrustedWrite()) return
          const session = requireAdmin()
          if (!session) return
          const token = getCookie(request, 'faceaccess_session')
          if (token) sessions.delete(token)
          return json(response, 200, { ok: true }, { 'Set-Cookie': 'faceaccess_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0' })
        }

        if (request.method === 'POST' && url.pathname === '/api/events') {
          if (!requireTrustedWrite()) return
          const body = await readBody(request)
          const eventType = body.type
          if (!['recognized', 'unrecognized'].includes(eventType)) return sendError(400, 'Tipo de evento inválido.')
          if (typeof body.eventKey !== 'string' || body.eventKey.length < 8 || body.eventKey.length > 200) return sendError(400, 'Chave de ocorrência inválida.')
          let personId = null
          let personName = null
          let result = 'unidentified'
          if (eventType === 'recognized') {
            if (typeof body.personId !== 'string' || body.personId.length > 100 || typeof body.personName !== 'string' || !body.personName.trim() || body.personName.length > 120) return sendError(400, 'Pessoa reconhecida inválida.')
            personId = body.personId
            personName = body.personName.trim()
            result = 'success'
          }
          const inserted = database.prepare(`INSERT OR IGNORE INTO recognition_events
            (id, event_key, occurred_at, event_type, person_id, person_name, result) VALUES (?, ?, ?, ?, ?, ?, ?)`)
            .run(randomUUID(), body.eventKey, new Date().toISOString(), eventType, personId, personName, result)
          return json(response, inserted.changes ? 201 : 200, { recorded: Boolean(inserted.changes) })
        }

        if (request.method === 'GET' && url.pathname === '/api/admin/events') {
          if (!requireAdmin()) return
          const search = (url.searchParams.get('q') || '').trim().slice(0, 120)
          const type = url.searchParams.get('type') || ''
          const from = url.searchParams.get('from')
          const to = url.searchParams.get('to')
          if (type && !['recognized', 'unrecognized'].includes(type)) return sendError(400, 'Filtro de resultado inválido.')
          if (!validDateParameter(from) || !validDateParameter(to)) return sendError(400, 'Data de filtro inválida.')
          const limit = Math.min(100, Math.max(1, Number.parseInt(url.searchParams.get('limit') || '20', 10) || 20))
          const offset = Math.max(0, Number.parseInt(url.searchParams.get('offset') || '0', 10) || 0)
          const clauses = []
          const values = []
          if (search) { clauses.push('person_name LIKE ? COLLATE NOCASE'); values.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`) }
          if (type) { clauses.push('event_type = ?'); values.push(type) }
          if (from) { clauses.push('occurred_at >= ?'); values.push(new Date(from).toISOString()) }
          if (to) { clauses.push('occurred_at <= ?'); values.push(new Date(to).toISOString()) }
          const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
          const total = database.prepare(`SELECT COUNT(*) AS count FROM recognition_events ${where}`).get(...values).count
          const rows = database.prepare(`SELECT id, occurred_at AS occurredAt, event_type AS type, person_id AS personId,
            person_name AS personName, result FROM recognition_events ${where} ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`)
            .all(...values, limit, offset)
          return json(response, 200, { rows, total, limit, offset })
        }

        if (request.method === 'DELETE' && url.pathname === '/api/admin/events') {
          if (!requireTrustedWrite()) return
          if (!requireAdmin()) return
          const body = await readBody(request)
          if (body.confirm !== 'APAGAR HISTÓRICO') return sendError(400, 'Confirmação de exclusão inválida.')
          const result = database.prepare('DELETE FROM recognition_events').run()
          return json(response, 200, { deleted: result.changes })
        }

        return sendError(404, 'Rota não encontrada.')
      }

      if (request.method !== 'GET' && request.method !== 'HEAD') return sendError(405, 'Método não permitido.')
      let pathname
      try { pathname = decodeURIComponent(url.pathname) } catch { return sendError(400, 'Caminho inválido.') }
      const relative = pathname.replace(/^\/+/, '') || 'index.html'
      const rootPath = resolve(root)
      const filePath = resolve(rootPath, relative)
      if (filePath !== rootPath && !filePath.startsWith(rootPath + sep)) return sendError(403, 'Caminho não autorizado.')
      let target = filePath
      try {
        const info = await stat(target)
        if (info.isDirectory()) target = resolve(target, 'index.html')
      } catch {
        if (extname(relative)) return sendError(404, 'Arquivo não encontrado.')
        target = resolve(rootPath, 'index.html')
      }
      try { await stat(target) } catch { return sendError(404, 'Arquivo não encontrado.') }
      response.writeHead(200, {
        'Content-Type': mimeTypes[extname(target).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': extname(target) === '.html' ? 'no-store' : 'public, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      })
      if (request.method === 'HEAD') return response.end()
      createReadStream(target).pipe(response)
    } catch (error) {
      if (!response.headersSent) json(response, Number(error?.status) || 503, { error: error?.status ? error.message : 'Não foi possível concluir a operação local.' })
      else response.destroy()
    }
  })

  const listenAt = async candidate => new Promise((resolveListen, rejectListen) => {
    const onError = error => { server.off('listening', onListening); rejectListen(error) }
    const onListening = () => { server.off('error', onError); resolveListen(server.address().port) }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(candidate, host)
  })

  if (Number(port) === 0) activePort = await listenAt(0)
  else {
    let started = false
    for (let candidate = Number(port); candidate <= Number(portEnd); candidate++) {
      try { activePort = await listenAt(candidate); started = true; break }
      catch (error) { if (!['EADDRINUSE', 'EACCES'].includes(error?.code)) throw error }
    }
    if (!started) { database.close(); throw new Error('Não foi possível encontrar uma porta local livre.') }
  }

  return {
    server,
    database,
    port: activePort,
    close: () => new Promise((resolveClose, rejectClose) => server.close(error => {
      database.close()
      error ? rejectClose(error) : resolveClose()
    })),
  }
}

async function runDevelopment() {
  const service = await createService({ root: resolve(projectRoot, 'dist'), port: 4174, portEnd: 4174 })
  console.log(`API FaceAccess em http://127.0.0.1:${service.port}/api`)
  const vitePath = resolve(projectRoot, 'node_modules/vite/bin/vite.js')
  const vite = spawn(process.execPath, [vitePath, '--host', '127.0.0.1', '--port', '5174'], { stdio: 'inherit' })
  const shutdown = async () => { vite.kill(); await service.close(); process.exit(0) }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)
  vite.once('exit', async code => { await service.close(); process.exit(code ?? 0) })
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--dev')) runDevelopment().catch(error => { console.error(error.message); process.exitCode = 1 })
  else createService().then(service => console.log(`FaceAccess AI pronto em http://127.0.0.1:${service.port}/`))
    .catch(error => { console.error(error.message); process.exitCode = 1 })
}


