import test from 'node:test'
import assert from 'node:assert/strict'
import { analyzeFrame } from './src/imageAnalysis.mjs'

function frame(width, height, pixelAt) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    const value = pixelAt(x, y)
    data[i] = data[i + 1] = data[i + 2] = value
    data[i + 3] = 255
  }
  return { data, width, height }
}

test('indica iluminação insuficiente usando luminância média', () => {
  const result = analyzeFrame(frame(16, 16, () => 20), 1, 0.4)
  assert.equal(result.lighting, 'dark')
  assert.match(result.guidance, /escura/)
})

test('distingue ausência e múltiplos rostos sem afirmar identidade', () => {
  const image = frame(16, 16, (x, y) => (x + y) % 2 ? 40 : 220)
  assert.equal(analyzeFrame(image, 0, 0).guidance, 'Nenhum rosto detectado.')
  assert.match(analyzeFrame(image, 2, 0.4).guidance, /Mais de um rosto/)
})

test('sinaliza rosto pequeno e imagem com poucos detalhes', () => {
  const uniform = frame(16, 16, () => 128)
  assert.match(analyzeFrame(uniform, 1, 0.1).guidance, /distante/)
  assert.equal(analyzeFrame(uniform, 1, 0.4).sharpnessState, 'soft')
})
