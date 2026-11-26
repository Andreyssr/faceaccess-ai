export type ImageIndicators = {
  averageLuminance: number
  sharpness: number
  lighting: 'dark' | 'bright' | 'balanced'
  sharpnessState: 'soft' | 'detailed'
  guidance: string
}

export function analyzeFrame(
  imageData: ImageData,
  faceCount: number,
  largestFaceHeightRatio: number,
): ImageIndicators
