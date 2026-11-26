import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { createService } from './server.mjs'

const originHeader = base => ({ Origin: base, 'X-FaceAccess-Request': '1' })
const readJson = response => response.json()
const cookieFrom = response => response.headers.get('set-cookie')?.split(';', 1)[0]

async function newService(dataDir) {
  return createService({ root: resolve(import.meta.dirname, 'dist'), dataDir, port: 0 })
}

test('admin setup, protected history, occurrence dedupe, filters, persistence, logout and deletion', async t => {
  const dataDir = await mkdtemp(resolve(tmpdir(), 'faceaccess-admin-'))
  let service = await newService(dataDir)
  t.after(async () => {
    if (service) await service.close().catch(() => {})
    await rm(dataDir, { recursive: true, force: true })
  })
  let base = `http://127.0.0.1:${service.port}`

  let response = await fetch(`${base}/api/auth/status`)
  assert.deepEqual(await readJson(response), { configured: false, authenticated: false, username: null })

  response = await fetch(`${base}/api/admin/events`)
  assert.equal(response.status, 401, 'eventos não ficam disponíveis sem sessão')

  response = await fetch(`${base}/api/auth/setup`, {
    method: 'POST', headers: { ...originHeader(base), 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin.local', password: 'Senha-Longa-de-Teste-24!' }),
  })
  assert.equal(response.status, 201)
  let cookie = cookieFrom(response)
  assert.ok(cookie)
  const storedAdmin = service.database.prepare('SELECT password_hash, password_salt FROM administrators WHERE id = 1').get()
  assert.notEqual(storedAdmin.password_hash, 'Senha-Longa-de-Teste-24!')
  assert.ok(storedAdmin.password_salt)

  response = await fetch(`${base}/api/auth/setup`, {
    method: 'POST', headers: { ...originHeader(base), 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'outra-conta', password: 'Senha-Longa-de-Teste-24!' }),
  })
  assert.equal(response.status, 409, 'não substitui a conta inicial')

  const postEvent = async body => fetch(`${base}/api/events`, {
    method: 'POST', headers: { ...originHeader(base), 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  response = await postEvent({ eventKey: 'presenca-1:recognized:pessoa-1', type: 'recognized', personId: 'pessoa-1', personName: 'Eva Demo' })
  assert.equal(response.status, 201)
  assert.deepEqual(await readJson(response), { recorded: true })
  response = await postEvent({ eventKey: 'presenca-1:recognized:pessoa-1', type: 'recognized', personId: 'pessoa-1', personName: 'Eva Demo' })
  assert.equal(response.status, 200)
  assert.deepEqual(await readJson(response), { recorded: false })

  await new Promise(resolveDelay => setTimeout(resolveDelay, 30))
  response = await postEvent({ eventKey: 'presenca-2:unrecognized', type: 'unrecognized' })
  assert.equal(response.status, 201)
  response = await postEvent({ eventKey: 'presenca-3:no_face', type: 'no_face' })
  assert.equal(response.status, 400, 'ausência de rosto não é evento de tentativa')

  response = await fetch(`${base}/api/admin/events?q=Eva&type=recognized&limit=1`, { headers: { Cookie: cookie } })
  assert.equal(response.status, 200)
  let page = await readJson(response)
  assert.equal(page.total, 1)
  assert.equal(page.rows[0].personName, 'Eva Demo')
  assert.equal(page.rows[0].result, 'success')
  assert.ok(Number.isFinite(Date.parse(page.rows[0].occurredAt)))
  assert.ok(page.rows[0].occurredAt.endsWith('Z'), 'timestamp persistido em UTC')
  const eventTime = Date.parse(page.rows[0].occurredAt)
  response = await fetch(`${base}/api/admin/events?from=${encodeURIComponent(new Date(eventTime - 5).toISOString())}&to=${encodeURIComponent(new Date(eventTime + 5).toISOString())}`, { headers: { Cookie: cookie } })
  assert.equal((await readJson(response)).total, 1, 'filtro por período encontra o evento')
  response = await fetch(`${base}/api/admin/events?limit=1&offset=1`, { headers: { Cookie: cookie } })
  page = await readJson(response)
  assert.equal(page.total, 2)
  assert.equal(page.rows.length, 1, 'paginação não carrega todos os registros em uma página')

  response = await fetch(`${base}/api/admin/events?type=unrecognized`, { headers: { Cookie: cookie } })
  page = await readJson(response)
  assert.equal(page.total, 1)
  assert.equal(page.rows[0].personName, null)
  assert.equal(page.rows[0].result, 'unidentified')

  response = await fetch(`${base}/api/admin/events?from=not-a-date`, { headers: { Cookie: cookie } })
  assert.equal(response.status, 400)

  await service.close()
  service = null
  service = await newService(dataDir)
  base = `http://127.0.0.1:${service.port}`
  response = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { ...originHeader(base), 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin.local', password: 'Senha-Longa-de-Teste-24!' }),
  })
  assert.equal(response.status, 200)
  cookie = cookieFrom(response)
  response = await fetch(`${base}/api/admin/events`, { headers: { Cookie: cookie } })
  page = await readJson(response)
  assert.equal(page.total, 2, 'eventos permanecem no SQLite após reiniciar o servidor')

  response = await fetch(`${base}/api/admin/events`, {
    method: 'DELETE', headers: { ...originHeader(base), Cookie: cookie, 'Content-Type': 'application/json' },
    body: JSON.stringify({ confirm: 'APAGAR HISTÓRICO' }),
  })
  assert.equal(response.status, 200)
  assert.equal((await readJson(response)).deleted, 2)

  response = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { ...originHeader(base), Cookie: cookie } })
  assert.equal(response.status, 200)
  response = await fetch(`${base}/api/admin/events`, { headers: { Cookie: cookie } })
  assert.equal(response.status, 401, 'logout invalida a sessão no servidor')

  response = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { Origin: 'https://example.org', 'X-FaceAccess-Request': '1', 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin.local', password: 'Senha-Longa-de-Teste-24!' }),
  })
  assert.equal(response.status, 403, 'origens externas não podem enviar operações de escrita')
})



