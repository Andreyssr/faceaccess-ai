import { useEffect, useRef, useState, type ChangeEvent } from 'react'
import AdminPanel from './AdminPanel'
import { recordRecognition } from './adminApi'
import { analyzeFrame, type ImageIndicators } from './imageAnalysis.mjs'

const PRESENCE_EXIT_GRACE_MS = 5000
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  CircleHelp,
  LockKeyhole,
  Power,
  ScanFace,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserRoundPlus,
} from 'lucide-react'
import {
  describeFace,
  eraseReferences,
  FACE_DETECTOR_INPUT_SIZE,
  FACE_DETECTOR_SCORE_THRESHOLD,
  findMatch,
  loadModels,
  MATCH_THRESHOLD,
  readReferences,
  writeReferences,
  type FaceReference,
} from './faceRecognition'

type Status = 'idle' | 'starting' | 'detecting' | 'detected' | 'authorized' | 'unknown' | 'error'
const MAX_SAMPLES = 12

export default function App() {
  const video = useRef<HTMLVideoElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const stream = useRef<MediaStream | null>(null)
  const raf = useRef(0)
  const busy = useRef(false)
  const last = useRef(0)
  const lastQualityAnalysis = useRef(0)
  const presence = useRef({ presenceId: '', missingSince: null as number | null, candidateKey: '', stableCount: 0, recordedKeys: [] as string[] })
  const [adminOpen, setAdminOpen] = useState(false)
  const [historyWarning, setHistoryWarning] = useState('')

  const [status, setStatus] = useState<Status>('idle')
  const [message, setMessage] = useState('Câmera desligada')
  const [cameraOn, setCameraOn] = useState(false)
  const [modelsReady, setModelsReady] = useState(false)
  const [error, setError] = useState('')
  const [refs, setRefs] = useState<FaceReference[]>(() => readReferences())
  const [enrolling, setEnrolling] = useState(false)
  const [personName, setPersonName] = useState('')
  const [pendingSamples, setPendingSamples] = useState<Array<{ descriptor: number[]; photo: string }>>([])
  const [enrollBusy, setEnrollBusy] = useState(false)
  const [identity, setIdentity] = useState('Não verificada')
  const [detail, setDetail] = useState('Inicie a câmera para comparar com as pessoas cadastradas.')
  const [distance, setDistance] = useState<number | null>(null)
  const [matchedPhoto, setMatchedPhoto] = useState<string | null>(null)
  const [faceCount, setFaceCount] = useState(0)
  const [imageIndicators, setImageIndicators] = useState<ImageIndicators | null>(null)

  useEffect(() => () => {
    cancelAnimationFrame(raf.current)
    stream.current?.getTracks().forEach(track => track.stop())
  }, [])

  function resetPresence() {
    presence.current = { presenceId: '', missingSince: null, candidateKey: '', stableCount: 0, recordedKeys: [] as string[] }
  }

  function observeNoFace() {
    const state = presence.current
    if (state.missingSince === null) state.missingSince = performance.now()
    if (performance.now() - state.missingSince >= PRESENCE_EXIT_GRACE_MS) resetPresence()
  }

  function observeAmbiguousFaces() {
    const state = presence.current
    state.missingSince = null
    state.candidateKey = ''
    state.stableCount = 0
  }

  function observeFace(type: 'recognized' | 'unrecognized', reference?: FaceReference) {
    const now = performance.now()
    const state = presence.current
    if (state.missingSince !== null && now - state.missingSince >= PRESENCE_EXIT_GRACE_MS) resetPresence()
    state.missingSince = null
    if (!state.presenceId) state.presenceId = crypto.randomUUID()
    const key = type === 'recognized' && reference ? `recognized:${reference.id}` : 'unrecognized'
    if (state.candidateKey !== key) { state.candidateKey = key; state.stableCount = 0 }
    state.stableCount += 1
    if (state.recordedKeys.includes(key) || state.stableCount < 3) return
    state.recordedKeys.push(key)
    void recordRecognition({
      eventKey: `${state.presenceId}:${key}`,
      type,
      ...(type === 'recognized' && reference ? { personId: reference.id, personName: reference.label } : {}),
    }).then(() => setHistoryWarning('')).catch(() => {
      setHistoryWarning('O reconhecimento aconteceu, mas não foi possível salvar o evento no histórico local.')
    })
  }

  async function ensureModels() {
    setMessage('Carregando modelos faciais…')
    await loadModels()
    setModelsReady(true)
  }

  async function startCamera() {
    setError('')
    setFaceCount(0)
    setImageIndicators(null)
    lastQualityAnalysis.current = 0
    setStatus('starting')
    setMessage('Solicitando acesso à câmera…')
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('A câmera exige HTTPS ou localhost.')
      const media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      })
      stream.current = media
      if (!video.current) throw new Error('Vídeo indisponível.')
      video.current.srcObject = media
      await video.current.play()
      setCameraOn(true)
      await ensureModels()
      setStatus('detecting')

      const loop = async (now: number) => {
        if (!stream.current) return
        raf.current = requestAnimationFrame(loop)
        if (busy.current || now - last.current < 350) return
        const currentVideo = video.current
        const currentCanvas = canvas.current
        if (!currentVideo || !currentCanvas || currentVideo.readyState < 2) return

        busy.current = true
        last.current = now
        try {
          const faceapi = await import('@vladmandic/face-api')
          const faces = await faceapi.detectAllFaces(
            currentVideo,
            new faceapi.TinyFaceDetectorOptions({ inputSize: FACE_DETECTOR_INPUT_SIZE, scoreThreshold: FACE_DETECTOR_SCORE_THRESHOLD }),
          ).withFaceLandmarks(true).withFaceDescriptors()
          setFaceCount(faces.length)
          if (now - lastQualityAnalysis.current >= 1000) {
            lastQualityAnalysis.current = now
            try {
              const sampleCanvas = document.createElement('canvas')
              sampleCanvas.width = 80
              sampleCanvas.height = 60
              const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true })
              if (!sampleContext) throw new Error('Canvas indisponível')
              sampleContext.drawImage(currentVideo, 0, 0, sampleCanvas.width, sampleCanvas.height)
              const largestFaceHeightRatio = faces.reduce((largest, face) => Math.max(largest, face.detection.box.height / currentVideo.videoHeight), 0)
              setImageIndicators(analyzeFrame(sampleContext.getImageData(0, 0, sampleCanvas.width, sampleCanvas.height), faces.length, largestFaceHeightRatio))
            } catch {
              setImageIndicators(null)
            }
          }
          const context = currentCanvas.getContext('2d')
          if (context) {
            currentCanvas.width = currentVideo.videoWidth
            currentCanvas.height = currentVideo.videoHeight
            context.clearRect(0, 0, currentCanvas.width, currentCanvas.height)
            faces.forEach(face => {
              context.strokeStyle = '#6dffad'
              context.lineWidth = Math.max(2, currentCanvas.width / 360)
              context.strokeRect(face.detection.box.x, face.detection.box.y, face.detection.box.width, face.detection.box.height)
            })
          }

          const savedRefs = readReferences()
          if (!faces.length) {
            observeNoFace()
            setStatus('detecting')
            setMessage('Nenhum rosto detectado')
            setIdentity('Não verificada')
            setDetail(savedRefs.length ? 'Posicione um rosto diante da câmera.' : 'Cadastre uma pessoa para habilitar a comparação.')
            setDistance(null)
            setMatchedPhoto(null)
          } else if (faces.length > 1) {
            observeAmbiguousFaces()
            setStatus('unknown')
            setMessage(`${faces.length} rostos detectados`)
            setIdentity('Múltiplos rostos')
            setDetail('Mantenha apenas uma pessoa visível neste protótipo.')
            setDistance(null)
    setMatchedPhoto(null)
          } else if (!savedRefs.length) {
            observeFace('unrecognized')
            setStatus('detected')
            setMessage('Rosto detectado — sem cadastro')
            setIdentity('Sem cadastro')
            setDetail('Abra “Cadastrar pessoa” para adicionar referências.')
            setDistance(null)
    setMatchedPhoto(null)
          } else {
            const match = findMatch(faces[0].descriptor, savedRefs)
            setDistance(match.distance)
            if (match.matched && match.reference) {
              observeFace('recognized', match.reference)
              setStatus('authorized')
              setMessage(`${match.reference.label} — Acesso autorizado`)
              setIdentity(match.reference.label)
              setMatchedPhoto(match.reference.photo ?? null)
              setDetail('Correspondência encontrada pelo limiar experimental deste protótipo.')
            } else {
              observeFace('unrecognized')
              setStatus('unknown')
              setMessage('Pessoa não reconhecida — Acesso negado')
              setIdentity('Pessoa não reconhecida')
              setMatchedPhoto(null)
              setDetail(`Melhor distância: ${match.distance?.toFixed(3) ?? 'indisponível'} (limiar ${MATCH_THRESHOLD.toFixed(2)}). Para melhorar, cadastre 3–5 amostras do mesmo rosto com pequenas variações de ângulo e iluminação.`)
            }
          }
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
          setStatus('error')
          setMessage('Erro durante a análise facial')
        } finally {
          busy.current = false
        }
      }
      raf.current = requestAnimationFrame(loop)
    } catch (cause) {
      stream.current?.getTracks().forEach(track => track.stop())
      stream.current = null
      setCameraOn(false)
      setStatus('error')
      setError(cause instanceof Error ? cause.message : String(cause))
      setMessage('Não foi possível iniciar')
    }
  }

  function stopCamera() {
    resetPresence()
    cancelAnimationFrame(raf.current)
    stream.current?.getTracks().forEach(track => track.stop())
    stream.current = null
    if (video.current) video.current.srcObject = null
    const context = canvas.current?.getContext('2d')
    if (context && canvas.current) context.clearRect(0, 0, canvas.current.width, canvas.current.height)
    setCameraOn(false)
    setStatus('idle')
    setMessage('Câmera desligada')
    setIdentity('Não verificada')
    setDetail('Câmera desligada.')
    setDistance(null)
    setMatchedPhoto(null)
    setFaceCount(0)
    setImageIndicators(null)
  }

  async function captureSample() {
    const captureVideo = video.current
    if (!captureVideo || !cameraOn) {
      setError('Ligue a câmera antes de capturar uma amostra.')
      return
    }
    if (pendingSamples.length >= MAX_SAMPLES) {
      setError(`O cadastro aceita no máximo ${MAX_SAMPLES} amostras por vez.`)
      return
    }
    setError('')
    setEnrollBusy(true)
    try {
      const sample = await describeFace(captureVideo)
      setPendingSamples(current => [...current, { descriptor: Array.from(sample.descriptor), photo: sample.photo }])
      setMessage('Amostra capturada. Mude um pouco o ângulo ou a iluminação e capture outra.')
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEnrollBusy(false)
    }
  }

  async function addPhotoSamples(event: ChangeEvent<HTMLInputElement>) {
    const input = event.currentTarget
    const remaining = MAX_SAMPLES - pendingSamples.length
    const files = Array.from(input.files ?? []).filter(file => file.type.startsWith('image/')).slice(0, remaining)
    input.value = ''
    if (!files.length) return
    setError('')
    setEnrollBusy(true)
    try {
      await ensureModels()
      const added: Array<{ descriptor: number[]; photo: string }> = []
      for (const file of files) {
        const image = new Image()
        const url = URL.createObjectURL(file)
        try {
          await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve()
            image.onerror = () => reject(new Error(`Não foi possível abrir ${file.name}.`))
            image.src = url
          })
          const sample = await describeFace(image)
          added.push({ descriptor: Array.from(sample.descriptor), photo: sample.photo })
        } finally {
          URL.revokeObjectURL(url)
        }
      }
      setPendingSamples(current => [...current, ...added].slice(0, MAX_SAMPLES))
      setMessage(`${added.length} amostra(s) preparada(s) para cadastro`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setEnrollBusy(false)
    }
  }

  function savePerson() {
    const label = personName.trim()
    if (!label) {
      setError('Digite o nome da pessoa antes de salvar.')
      return
    }
    if (!pendingSamples.length) {
      setError('Capture ou selecione ao menos uma foto antes de salvar.')
      return
    }
    const additions: FaceReference[] = pendingSamples.map(sample => ({
      id: crypto.randomUUID(),
      label,
      descriptor: sample.descriptor,
      photo: sample.photo,
      createdAt: new Date().toISOString(),
    }))
    const previous = readReferences().map(reference => reference.label === label && !reference.photo ? { ...reference, photo: additions[0].photo } : reference)
    const updated = [...previous, ...additions]
    try {
      writeReferences(updated)
    } catch {
      setError('Não foi possível salvar: o armazenamento local deste navegador está cheio.')
      return
    }
    setRefs(updated)
    setPendingSamples([])
    setPersonName('')
    setEnrolling(false)
    setError('')
    setMessage(`${label} cadastrado com ${additions.length} amostra(s)`)
    setIdentity(label)
    setDetail('Cadastro salvo neste navegador. O reconhecimento ainda é experimental.')
  }

  function cancelEnrollment() {
    setPendingSamples([])
    setPersonName('')
    setError('')
    setEnrolling(false)
  }

  function deleteReferences() {
    eraseReferences()
    setRefs([])
    setError('')
    setIdentity('Não verificada')
    setDetail('Referências apagadas deste navegador.')
    setDistance(null)
    setMatchedPhoto(null)
    setMessage(cameraOn ? 'Procurando rosto — sem cadastro' : 'Câmera desligada')
  }

  const statusClass = status === 'error' ? 'danger' : status === 'authorized' ? 'found' : status === 'unknown' ? 'unknown' : status === 'starting' ? 'loading' : status === 'detected' ? 'found' : 'neutral'

  const people = refs.reduce<FaceReference[]>((result, reference) => {
    const index = result.findIndex(person => person.label === reference.label)
    if (index < 0) result.push(reference)
    else if (!result[index].photo && reference.photo) result[index] = reference
    return result
  }, [])
  if (adminOpen) return <AdminPanel onBack={() => setAdminOpen(false)}/>

  return <main className="shell">
    <header className="topbar">
      <a className="brand" href="#"><span className="brand-icon"><ScanFace size={24}/></span><span>FACEACCESS<span className="brand-ai">.AI</span><small>IDENTITY INTERFACE / PROTOTYPE</small></span></a>
      <div className="top-actions"><button type="button" className="admin-open-btn" onClick={() => { if (cameraOn) stopCamera(); setAdminOpen(true) }}><LockKeyhole size={15}/> Administração</button><div className="privacy-pill"><span className="pulse"/> PROCESSAMENTO NO NAVEGADOR</div></div>
    </header>

    <section className="hero">
      <div className="eyebrow"><span/> SISTEMA DE IDENTIFICAÇÃO FACIAL</div>
      <h1>Seu rosto é a<br/><span>sua credencial.</span></h1>
      <p className="hero-copy">Protótipo de reconhecimento facial no navegador. As fotos são processadas localmente; a confiabilidade precisa ser validada antes de qualquer uso real.</p>
    </section>

    <section className="workspace">
      <div className="camera-panel">
        <div className="panel-head"><div><span className="panel-index">01 / CAPTURA</span><h2>Scanner facial</h2></div><span className={`status-tag ${statusClass}`}><i/>{status === 'error' ? 'ERRO' : status === 'authorized' ? 'ACESSO AUTORIZADO' : status === 'unknown' ? 'NÃO RECONHECIDO' : status === 'starting' ? 'INICIANDO' : status === 'detected' ? 'ROSTO DETECTADO' : cameraOn ? 'ESCANEANDO' : 'EM ESPERA'}</span></div>
        <div className="camera-stage">
          <video ref={video} className="camera-video" muted playsInline/>
          <canvas ref={canvas} className="overlay"/>
          {!cameraOn && <div className="camera-placeholder"><div className="face-outline"><ScanFace size={72} strokeWidth={1}/></div><span className="placeholder-title">AGUARDANDO CÂMERA</span><span className="placeholder-sub">Inicie a câmera para começar a análise</span></div>}
          {cameraOn && <div className="corner-label top-left">CAM_01 · LIVE</div>}
          <div className="corner corner-a"/><div className="corner corner-b"/><div className="corner corner-c"/><div className="corner corner-d"/>
        </div>
        <div className="scan-status"><span className={`status-light ${statusClass}`}/><span>{message}</span><span className="scan-status-right">{modelsReady ? 'MODELOS CARREGADOS' : 'AGUARDANDO MODELOS'}</span></div>
        <section className="image-diagnostics" aria-live="polite" aria-label="Diagnóstico local da imagem">
          <div className="diagnostics-heading"><strong>Diagnóstico local</strong><span>{cameraOn ? 'CÂMERA CONECTADA' : 'AGUARDANDO CÂMERA'}</span></div>
          <p>{!cameraOn ? 'Inicie a câmera para avaliar a imagem.' : imageIndicators?.guidance ?? 'Não foi possível avaliar a qualidade da imagem.'}</p>
          <small>{cameraOn ? `${faceCount} ${faceCount === 1 ? 'rosto detectado' : 'rostos detectados'} · ` : ''}Indicadores de luminância e bordas são heurísticos e não representam confiança de reconhecimento.</small>
          {cameraOn && imageIndicators && <small className="diagnostics-values">Luminância média: {imageIndicators.averageLuminance.toFixed(0)}/255 · Variação de bordas: {imageIndicators.sharpness.toFixed(1)}</small>}
        </section>
        {error && <div className="error-box"><AlertTriangle size={17}/><span>{error}</span></div>}
        {historyWarning && <div className="error-box history-warning"><AlertTriangle size={17}/><span>{historyWarning}</span></div>}
        <div className="camera-actions">
          {!cameraOn ? <button className="primary-btn" onClick={startCamera}><Camera size={18}/> Iniciar reconhecimento</button> : <button className="secondary-btn" onClick={stopCamera}><Power size={17}/> Desligar câmera</button>}
          <button className="secondary-btn" onClick={() => { setEnrolling(value => !value); setError('') }}><UserRoundPlus size={17}/> Cadastrar pessoa</button>
        </div>
        {enrolling && <div className="enroll-form">
          <strong>Cadastrar pessoa</strong>
          <p>Digite o nome, capture várias amostras pela câmera ou selecione fotos. Recomendamos 3 a 5 imagens com pequenas mudanças de ângulo e iluminação.</p>
          <label className="field-label" htmlFor="person-name">Nome da pessoa</label>
          <input id="person-name" className="text-input" type="text" maxLength={80} autoComplete="off" placeholder="Ex.: Andrey Rodrigues" value={personName} onChange={event => setPersonName(event.target.value)}/>
          {!cameraOn && <button className="secondary-btn activate-camera" onClick={startCamera}><Camera size={16}/> Ligar câmera para capturar</button>}
          <div className="capture-actions">
            <button className="secondary-btn" onClick={captureSample} disabled={!cameraOn || enrollBusy || pendingSamples.length >= MAX_SAMPLES}><Camera size={16}/>{enrollBusy ? ' Processando…' : ` Capturar amostra (${pendingSamples.length}/${MAX_SAMPLES})`}</button>
            <label className="file-label"><input type="file" accept="image/*" multiple disabled={enrollBusy || pendingSamples.length >= MAX_SAMPLES} onChange={addPhotoSamples}/><UserRoundPlus size={16}/> Adicionar fotos</label>
          </div>
          <div className="sample-list">Amostras preparadas: <strong>{pendingSamples.length}</strong>{pendingSamples.length > 0 && <button type="button" className="clear-samples" onClick={() => setPendingSamples([])}>Limpar</button>}</div>
          <button className="primary-btn save-person" onClick={savePerson} disabled={!personName.trim() || !pendingSamples.length || enrollBusy}><ShieldCheck size={16}/> Salvar cadastro</button>
          <button className="delete-btn cancel-enrollment" onClick={cancelEnrollment}>Cancelar cadastro</button>
          <small>As fotos são analisadas no navegador; ficam salvos o nome, os descritores e miniaturas 3×4 locais. Use apenas fotos de pessoas que autorizaram o cadastro.</small>
        </div>}
      </div>

      <aside className="side-column">
        <div className="identity-panel">
          <div className="panel-head compact"><div><span className="panel-index">02 / IDENTIDADE</span><h2>Resultado</h2></div><LockKeyhole size={20} className="muted-icon"/></div>
          <div className="identity-result">
            <div className="identity-person">
              {status === 'authorized' && matchedPhoto ? <img className="matched-photo" src={matchedPhoto} alt={`Foto cadastrada de ${identity}`}/> : <div className="identity-avatar"><ScanFace size={42} strokeWidth={1.2}/></div>}
              <div className="identity-person-info"><span className="result-kicker">STATUS DE IDENTIDADE</span><h3>{identity}</h3></div>
            </div>
            <p>{detail}</p>
            <div className={`access-badge ${status === 'authorized' ? 'approved' : 'pending'}`}>{status === 'authorized' ? <ShieldCheck size={16}/> : <ShieldAlert size={16}/>} {status === 'authorized' ? 'ACESSO AUTORIZADO' : 'ACESSO NÃO VALIDADO'}</div>
            {distance !== null && <div className="distance">DISTÂNCIA DO DESCRITOR: {distance.toFixed(3)}</div>}
          </div>
          <div className="identity-foot"><span>AMOSTRAS CADASTRADAS</span><strong>{String(refs.length).padStart(2, '0')}</strong></div>
        </div>
        <div className="enroll-panel">
          <div className="panel-head compact"><div><span className="panel-index">03 / REFERÊNCIA</span><h2>Pessoas cadastradas</h2></div><LockKeyhole size={18} className="muted-icon"/></div>
          <p className="enroll-copy">Nomes, descritores e miniaturas 3×4 ficam neste navegador. As fotos originais não são guardadas.</p>
          <div className="reference-stats"><div><span>AMOSTRAS</span><strong>{String(refs.length).padStart(2, '0')}</strong></div><div><span>PESSOAS</span><strong>{String(new Set(refs.map(reference => reference.label)).size).padStart(2, '0')}</strong></div></div>
          {people.length > 0 && <ul className="people-list">{people.map(person => <li key={person.label}>{person.photo ? <img className="people-thumb" src={person.photo} alt=""/> : <span className="people-thumb-placeholder"><ScanFace size={15}/></span>}<span>{person.label}</span></li>)}</ul>}
          <button className="delete-btn" onClick={deleteReferences}><Trash2 size={16}/> Apagar referências locais</button>
        </div>
        <div className="notice"><CircleHelp size={17}/><p><strong>Importante</strong><br/>Este é um protótipo. O limiar ainda não foi validado e fotos ou vídeos podem enganar o sistema. Não use para segurança real.</p></div>
      </aside>
    </section>

    <section className="bottom-grid">
      <div className="info-card"><span className="info-icon green"><ShieldCheck size={20}/></span><div><h3>Privacidade local</h3><p>O app não envia fotos a um backend. Miniaturas 3×4 e descritores ficam neste navegador, sem criptografia.</p></div><CheckCircle2 className="check" size={18}/></div>
      <div className="info-card"><span className="info-icon blue"><ScanFace size={20}/></span><div><h3>Protótipo, não fechadura</h3><p>É preciso validar falsos positivos e negativos. Não há prova de vivacidade.</p></div><CheckCircle2 className="check" size={18}/></div>
    </section>
    <footer><span>FACEACCESS AI <span className="footer-dot">●</span> PROTÓTIPO 0.5.0</span><span>EXECUÇÃO LOCAL · CÂMERA NO NAVEGADOR</span></footer>
  </main>
}



















