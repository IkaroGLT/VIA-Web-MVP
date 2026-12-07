/**
 * Verificação técnica simples da foto antes do envio (VIA-17).
 * Só bloqueia o que é claramente inútil: foto quase preta ou estourada.
 * Foto tremida ou fora de foco fica para a IA avaliar, porque um limite
 * fixo de nitidez erraria com frequência entre celulares diferentes.
 */

export const DARK_LUMINANCE = 28
export const BRIGHT_LUMINANCE = 240

export type ImageQualityIssue = 'too_dark' | 'too_bright'

export interface ImageQualityReport {
  meanLuminance: number
  issue?: ImageQualityIssue
}

/** Recebe pixels RGBA (como em ImageData.data) e mede o brilho médio. */
export function analyzeImageQuality(
  rgba: ArrayLike<number>,
): ImageQualityReport {
  const pixelCount = Math.floor(rgba.length / 4)

  if (pixelCount === 0) {
    return { meanLuminance: 0, issue: 'too_dark' }
  }

  let total = 0

  for (let index = 0; index < pixelCount * 4; index += 4) {
    // Luminância perceptual (Rec. 601).
    total +=
      0.299 * rgba[index] +
      0.587 * rgba[index + 1] +
      0.114 * rgba[index + 2]
  }

  const meanLuminance = Math.round(total / pixelCount)

  if (meanLuminance < DARK_LUMINANCE) {
    return { meanLuminance, issue: 'too_dark' }
  }

  if (meanLuminance > BRIGHT_LUMINANCE) {
    return { meanLuminance, issue: 'too_bright' }
  }

  return { meanLuminance }
}
