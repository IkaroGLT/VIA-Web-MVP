/**
 * Reproduz a normalização de pico do Heed V2.
 * Mantém as operações e a saída em float32.
 */
export function peakNormalize(
  audio: Float32Array,
  targetDbfs = -3.0,
): Float32Array {
  let peak = 0

  for (let i = 0; i < audio.length; i++) {
    peak = Math.max(peak, Math.abs(audio[i] ?? 0))
  }

  peak = Math.max(peak, 1e-9)

  const target = 10 ** (targetDbfs / 20.0)

  if (peak < 1e-6) {
    return audio
  }

  const scale = Math.fround(target / peak)
  const output = new Float32Array(audio.length)

  for (let i = 0; i < audio.length; i++) {
    output[i] = Math.fround((audio[i] ?? 0) * scale)
  }

  return output
}
