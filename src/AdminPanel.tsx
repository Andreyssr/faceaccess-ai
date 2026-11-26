import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, LogOut, RefreshCw, Search, ShieldCheck, Trash2 } from 'lucide-react'
import { createAdmin, deleteAllEvents, getAdminStatus, getEvents, loginAdmin, logoutAdmin, type EventFilters, type RecognitionEvent } from './adminApi'

type Mode = 'loading' | 'setup' | 'login' | 'history'
type AppliedFilters = Pick<EventFilters, 'q' | 'type' | 'from' | 'to'>
const PAGE_SIZE = 20

function localBoundary(date: string, end: boolean) {
  if (!date) return undefined
  const value = new Date(`${date}T${end ? '23:59:59.999' : '00:00:00'}`)
  return Number.isNaN(value.valueOf()) ? undefined : value.toISOString()
}

function formatDate(iso: string) {
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(new Date(iso))
}

function eventTitle(event: RecognitionEvent) {
  return event.type === 'recognized' ? 'Reconhecimento' : 'Rosto não identificado'
}

export default function AdminPanel({ onBack }: { onBack: () => void }) {
  const [mode, setMode] = useState<Mode>('loading')
  const [username, setUsername] = useState('')
  const [adminName, setAdminName] = useState('')
  const [password, setPassword] = useState('')
  const [authError, setAuthError] = useState('')
  const [authBusy, setAuthBusy] = useState(false)
  const [rows, setRows] = useState<RecognitionEvent[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [search, setSearch] = useState('')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [type, setType] = useState<'' | 'recognized' | 'unrecognized'>('')
  const [filters, setFilters] = useState<AppliedFilters>({})

  useEffect(() => {
    let active = true
    getAdminStatus().then(status => {
      if (!active) return
      if (status.authenticated && status.username) {
        setAdminName(status.username)
        setMode('history')
      } else setMode(status.configured ? 'login' : 'setup')
    }).catch(error => {
      if (active) { setAuthError(error instanceof Error ? error.message : 'Servidor local indisponível.'); setMode('login') }
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (mode !== 'history') return
    let active = true
    const refresh = async () => {
      setLoading(true)
      try {
        const result = await getEvents({ ...filters, limit: PAGE_SIZE, offset: page * PAGE_SIZE })
        if (active) { setRows(result.rows); setTotal(result.total); setHistoryError('') }
      } catch (error) {
        if (active) setHistoryError(error instanceof Error ? error.message : 'Não foi possível carregar o histórico.')
      } finally { if (active) setLoading(false) }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 5000)
    return () => { active = false; window.clearInterval(timer) }
  }, [mode, filters, page])

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const rangeText = useMemo(() => total === 0 ? '0 registros' : `${page * PAGE_SIZE + 1}–${Math.min((page + 1) * PAGE_SIZE, total)} de ${total}`, [page, total])

  async function handleAuth(event: FormEvent) {
    event.preventDefault()
    setAuthBusy(true)
    setAuthError('')
    try {
      const user = mode === 'setup' ? await createAdmin(username, password) : await loginAdmin(username, password)
      setAdminName(user.username)
      setPassword('')
      setMode('history')
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : 'Não foi possível autenticar.')
    } finally { setAuthBusy(false) }
  }

  function applyFilters(event: FormEvent) {
    event.preventDefault()
    setPage(0)
    setFilters({ q: search.trim() || undefined, type: type || undefined, from: localBoundary(dateFrom, false), to: localBoundary(dateTo, true) })
  }

  function clearFilters() {
    setSearch(''); setDateFrom(''); setDateTo(''); setType(''); setFilters({}); setPage(0)
  }

  async function handleLogout() {
    try {
      await logoutAdmin()
      setRows([]); setAdminName(''); setPassword(''); setMode('login')
    } catch (error) { setHistoryError(error instanceof Error ? error.message : 'Não foi possível encerrar a sessão.') }
  }

  async function handleDelete() {
    const phrase = window.prompt('Para apagar todo o histórico de eventos, digite APAGAR HISTÓRICO:')
    if (phrase !== 'APAGAR HISTÓRICO') return
    try {
      await deleteAllEvents()
      setRows([]); setTotal(0); setPage(0); setHistoryError('')
    } catch (error) { setHistoryError(error instanceof Error ? error.message : 'A exclusão não foi concluída.') }
  }

  return <main className="shell admin-shell">
    <header className="topbar admin-topbar">
      <button type="button" className="brand brand-button" onClick={onBack} aria-label="Voltar para a câmera"><span className="brand-icon"><ShieldCheck size={23}/></span><span>FACEACCESS<span className="brand-ai">.AI</span><small>PAINEL ADMINISTRATIVO</small></span></button>
      <button type="button" className="secondary-btn admin-back" onClick={onBack}><ArrowLeft size={16}/> Voltar à câmera</button>
    </header>

    {mode === 'loading' ? <section className="admin-card admin-loading">Conectando ao serviço local…</section> : mode !== 'history' ? <section className="admin-card auth-card">
      <span className="panel-index">ÁREA RESTRITA</span>
      <h1>{mode === 'setup' ? 'Configurar administrador' : 'Acesso administrativo'}</h1>
      <p>{mode === 'setup' ? 'Crie a conta inicial. A senha será protegida por hash e não será salva no navegador.' : 'Entre com a conta administrativa configurada neste computador.'}</p>
      <form className="admin-auth-form" onSubmit={handleAuth}>
        <label className="field-label" htmlFor="admin-username">Usuário</label>
        <input id="admin-username" className="text-input" autoComplete="username" required minLength={3} maxLength={64} value={username} onChange={event => setUsername(event.target.value)} placeholder="Ex.: admin.local"/>
        <label className="field-label" htmlFor="admin-password">Senha</label>
        <input id="admin-password" className="text-input" type="password" autoComplete={mode === 'setup' ? 'new-password' : 'current-password'} required minLength={mode === 'setup' ? 12 : 1} maxLength={128} value={password} onChange={event => setPassword(event.target.value)} placeholder={mode === 'setup' ? 'Mínimo de 12 caracteres' : 'Sua senha'}/>
        {authError && <div className="error-box admin-error">{authError}</div>}
        <button type="submit" className="primary-btn admin-submit" disabled={authBusy}>{authBusy ? 'Aguarde…' : mode === 'setup' ? 'Criar conta e entrar' : 'Entrar'}</button>
      </form>
      <small>A autenticação é validada pelo servidor local. Os dados biométricos cadastrados continuam no armazenamento local do navegador.</small>
    </section> : <>
      <section className="admin-heading">
        <div><span className="panel-index">CONSULTA LOCAL · ATUALIZA A CADA 5 S</span><h1>Histórico de reconhecimentos</h1><p>Eventos com rosto detectado. Nenhuma imagem capturada é guardada no histórico.</p></div>
        <div className="admin-account"><span>Conectado como <strong>{adminName}</strong></span><button className="secondary-btn" type="button" onClick={handleLogout}><LogOut size={15}/> Sair</button></div>
      </section>

      <section className="admin-card history-card">
        <form className="history-filters" onSubmit={applyFilters}>
          <label className="history-search"><span>Pesquisar pessoa</span><div className="search-control"><Search size={16}/><input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Nome cadastrado" maxLength={120}/></div></label>
          <label><span>De</span><input type="date" value={dateFrom} onChange={event => setDateFrom(event.target.value)}/></label>
          <label><span>Até</span><input type="date" value={dateTo} onChange={event => setDateTo(event.target.value)}/></label>
          <label><span>Resultado</span><select value={type} onChange={event => setType(event.target.value as typeof type)}><option value="">Todos</option><option value="recognized">Reconhecida</option><option value="unrecognized">Não identificada</option></select></label>
          <div className="filter-actions"><button className="primary-btn" type="submit">Filtrar</button><button className="secondary-btn" type="button" onClick={clearFilters}>Limpar</button></div>
        </form>
        {historyError && <div className="error-box admin-error">{historyError}</div>}
        <div className="history-toolbar"><span>{rangeText}{loading ? ' · atualizando…' : ''}</span><button className="text-action" type="button" onClick={() => setFilters(current => ({ ...current }))}><RefreshCw size={14}/> Atualizar</button></div>
        <div className="history-table-wrap"><table className="history-table"><thead><tr><th>Data e horário</th><th>Pessoa</th><th>Evento</th><th>Resultado</th></tr></thead><tbody>
          {rows.map(event => <tr key={event.id}><td>{formatDate(event.occurredAt)}</td><td>{event.personName || 'Não identificada'}</td><td>{eventTitle(event)}</td><td><span className={`event-result ${event.type}`}>{event.type === 'recognized' ? 'Reconhecida' : 'Não identificada'}</span></td></tr>)}
          {!rows.length && <tr><td colSpan={4} className="empty-history">{loading ? 'Carregando eventos…' : filters.q || filters.type || filters.from || filters.to ? 'Nenhum evento corresponde aos filtros.' : 'Ainda não há eventos de reconhecimento registrados.'}</td></tr>}
        </tbody></table></div>
        <div className="history-footer"><span>{rangeText} · mais recentes primeiro</span><div className="pager"><button className="secondary-btn" type="button" disabled={page === 0} onClick={() => setPage(value => Math.max(0, value - 1))}><ChevronLeft size={16}/> Anterior</button><span>Página {page + 1} de {pageCount}</span><button className="secondary-btn" type="button" disabled={(page + 1) * PAGE_SIZE >= total} onClick={() => setPage(value => value + 1)}>Próxima <ChevronRight size={16}/></button></div></div>
        <div className="history-retention"><span>Este computador mantém apenas metadados do evento. Fotos de tentativas não são armazenadas.</span><button type="button" className="delete-history" onClick={handleDelete} disabled={total === 0}><Trash2 size={14}/> Apagar histórico</button></div>
      </section>
    </>}
    <footer><span>FACEACCESS AI <span className="footer-dot">●</span> PROTÓTIPO</span><span>ADMINISTRAÇÃO LOCAL · SESSÃO ENCERRÁVEL</span></footer>
  </main>
}

