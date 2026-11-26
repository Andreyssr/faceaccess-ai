import * as faceapi from '@vladmandic/face-api'
export type FaceReference = {
  id: string
  label: string
  descriptor: number[]
  createdAt: string
  photo?: string
}
type FaceBox = { x: number; y: number; width: number; height: number }
const KEY = 'faceaccess.references.v1'
const MODEL_PATH = '/models'
// FaceMatcher's commonly used default is 0.6. Keep this explicitly experimental:
// a looser threshold can increase false accepts and must not be used for access control.
export const MATCH_THRESHOLD = 0.60
export const FACE_DETECTOR_INPUT_SIZE = 416
export const FACE_DETECTOR_SCORE_THRESHOLD = 0.5
let loading: Promise<void> | null = null

export function loadModels(): Promise<void> {
  if (!loading) loading = Promise.all([
    faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_PATH),
    faceapi.nets.faceLandmark68TinyNet.loadFromUri(MODEL_PATH),
    faceapi.nets.faceRecognitionNet.loadFromUri(MODEL_PATH),
  ]).then(() => undefined).catch(error => {
    loading = null
    throw new Error('Modelos faciais ausentes ou inválidos em public/models. ' + (error instanceof Error ? error.message : String(error)))
  })
  return loading
}

export async function describeFace(input: HTMLImageElement | HTMLVideoElement) {
  await loadModels()
  const result = await faceapi.detectSingleFace(input, new faceapi.TinyFaceDetectorOptions({ inputSize: FACE_DETECTOR_INPUT_SIZE, scoreThreshold: FACE_DETECTOR_SCORE_THRESHOLD })).withFaceLandmarks(true).withFaceDescriptor()
  if (!result) throw new Error('Nenhum rosto nítido encontrado. Tente uma foto de frente e com boa iluminação.')
  return {
    descriptor: result.descriptor,
    photo: createPortraitThumbnail(input, result.detection.box),
  }
}

export function createPortraitThumbnail(input: HTMLImageElement | HTMLVideoElement, face?: FaceBox): string {
  const sourceWidth = input instanceof HTMLVideoElement ? input.videoWidth : input.naturalWidth
  const sourceHeight = input instanceof HTMLVideoElement ? input.videoHeight : input.naturalHeight
  if (!sourceWidth || !sourceHeight) throw new Error('A imagem ainda não está pronta para criar a miniatura.')

  const targetRatio = 3 / 4
  let cropWidth = sourceWidth
  let cropHeight = sourceHeight
  let sourceX: number
  let sourceY: number
  if (face) {
    cropHeight = Math.min(sourceHeight, Math.max(face.height * 1.65, (face.width / targetRatio) * 1.15))
    cropWidth = cropHeight * targetRatio
    if (cropWidth > sourceWidth) {
      cropWidth = sourceWidth
      cropHeight = cropWidth / targetRatio
    }
    sourceX = Math.max(0, Math.min(sourceWidth - cropWidth, face.x + face.width / 2 - cropWidth / 2))
    sourceY = Math.max(0, Math.min(sourceHeight - cropHeight, face.y + face.height / 2 - cropHeight * 0.42))
  } else {
    if (sourceWidth / sourceHeight > targetRatio) cropWidth = sourceHeight * targetRatio
    else cropHeight = sourceWidth / targetRatio
    sourceX = (sourceWidth - cropWidth) / 2
    sourceY = (sourceHeight - cropHeight) / 2
  }

  const canvas = document.createElement('canvas')
  canvas.width = 180
  canvas.height = 240
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Não foi possível preparar a foto do cadastro.')
  context.drawImage(input, sourceX, sourceY, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.72)
}

export function readReferences(): FaceReference[] {
  try {
    const data = JSON.parse(localStorage.getItem(KEY) || '[]')
    return Array.isArray(data) ? data.filter((x: any) =>
      typeof x?.id === 'string' && typeof x?.label === 'string' && Array.isArray(x?.descriptor) &&
      x.descriptor.length > 0 && x.descriptor.every((n: unknown) => typeof n === 'number'),
    ).map((x: any) => ({
      id: x.id,
      label: x.label,
      descriptor: x.descriptor,
      createdAt: typeof x.createdAt === 'string' ? x.createdAt : '',
      ...(typeof x.photo === 'string' && x.photo.startsWith('data:image/') ? { photo: x.photo } : {}),
    })) : []
  } catch { return [] }
}

export function writeReferences(refs: FaceReference[]) { localStorage.setItem(KEY, JSON.stringify(refs)) }
export function eraseReferences() { localStorage.removeItem(KEY) }

export function findMatch(descriptor: Float32Array, refs = readReferences()) {
  let best: FaceReference | null = null, distance = Infinity
  for (const ref of refs) {
    if (ref.descriptor.length !== descriptor.length) continue
    let sum = 0
    for (let i = 0; i < descriptor.length; i++) {
      const d = descriptor[i] - ref.descriptor[i]
      sum += d * d
    }
    const score = Math.sqrt(sum)
    if (score < distance) { distance = score; best = ref }
  }
  return { matched: Boolean(best && distance <= MATCH_THRESHOLD), reference: best, distance: Number.isFinite(distance) ? distance : null }
}
