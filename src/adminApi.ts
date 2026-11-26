export type RecognitionEventType = 'recognized' | 'unrecognized'
export type RecognitionEvent = {
  id: string
  occurredAt: string
  type: RecognitionEventType
  personId: string | null
  personName: string | null
  result: 'success' | 'unidentified'
}
export type EventPage = { rows: RecognitionEvent[]; total: number; limit: number; offset: number }
export type EventFilters = { q?: string; type?: '' | RecognitionEventType; from?: string; to?: string; limit?: number; offset?: number }

type ResponseError = { error?: string }

async function request<T>(url: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...init,
    headers: {
      'X-FaceAccess-Request': '1',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  })
  const payload = await response.json().catch(() => ({})) as T & ResponseError
  if (!response.ok) throw new Error(payload.error || 'A solicitação não pôde ser concluída.')
  return payload
}

export async function getAdminStatus() {
  return request<{ configured: boolean; authenticated: boolean; username: string | null }>('/api/auth/status')
}
export async function getAdminSession() {
  return request<{ username: string }>('/api/auth/session')
}
export async function createAdmin(username: string, password: string) {
  return request<{ username: string }>('/api/auth/setup', { method: 'POST', body: JSON.stringify({ username, password }) })
}
export async function loginAdmin(username: string, password: string) {
  return request<{ username: string }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) })
}
export async function logoutAdmin() {
  return request<{ ok: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' })
}
export async function recordRecognition(event: { eventKey: string; type: RecognitionEventType; personId?: string; personName?: string }) {
  return request<{ recorded: boolean }>('/api/events', { method: 'POST', body: JSON.stringify(event) })
}
export async function getEvents(filters: EventFilters) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== '') params.set(key, String(value))
  return request<EventPage>(`/api/admin/events?${params.toString()}`)
}
export async function deleteAllEvents() {
  return request<{ deleted: number }>('/api/admin/events', { method: 'DELETE', body: JSON.stringify({ confirm: 'APAGAR HISTÓRICO' }) })
}
