/**
 * Lightweight, local image indicators. All cutoffs are provisional heuristics,
 * not calibrated measures of recognition accuracy or model confidence.
 */
export function analyzeFrame(imageData, faceCount, largestFaceHeightRatio) {
  const { data, width, height } = imageData
  if (!data || width < 3 || height < 3 || data.length < width * height * 4) {
    throw new Error('Dados de imagem insuficientes para análise.')
  }

  const luminance = new Float32Array(width * height)
  let luminanceSum = 0
  for (let i = 0, pixel = 0; i < data.length; i += 4, pixel++) {
    const value = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
    luminance[pixel] = value
    luminanceSum += value
  }

  const laplacians = []
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const p = y * width + x
      laplacians.push(luminance[p - width] + luminance[p + width] + luminance[p - 1] + luminance[p + 1] - 4 * luminance[p])
    }
  }
  const mean = laplacians.reduce((sum, value) => sum + value, 0) / laplacians.length
  const sharpness = laplacians.reduce((sum, value) => sum + (value - mean) ** 2, 0) / laplacians.length
  const averageLuminance = luminanceSum / luminance.length
  const lighting = averageLuminance < 65 ? 'dark' : averageLuminance > 220 ? 'bright' : 'balanced'
  const sharpnessState = sharpness < 18 ? 'soft' : 'detailed'

  let guidance = 'Indicadores sem alerta; tente o reconhecimento. Avaliação heurística, não calibrada.'
  if (faceCount === 0) guidance = 'Nenhum rosto detectado.'
  else if (faceCount > 1) guidance = 'Mais de um rosto detectado. Este protótipo analisa uma pessoa por vez.'
  else if (lighting === 'dark') guidance = 'Imagem muito escura. Melhore a iluminação.'
  else if (lighting === 'bright') guidance = 'Imagem muito clara. Evite luz direta na câmera.'
  else if (largestFaceHeightRatio < 0.15) guidance = 'Rosto muito distante. Aproxime-se da câmera.'
  else if (sharpnessState === 'soft') guidance = 'Poucos detalhes de borda; verifique foco e movimento. Indicador heurístico.'

  return { averageLuminance, sharpness, lighting, sharpnessState, guidance }
}
