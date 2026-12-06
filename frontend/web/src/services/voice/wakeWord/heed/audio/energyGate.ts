export interface EnergyGateDiagnostics {
  rms: number
  rms_dbfs: number
  band_frac: number
  rumble_frac: number
  hiss_frac: number
  reason: 'too short' | 'below energy' | 'out of voice band' | 'pass'
}

export interface EnergyGateResult {
  passed: boolean
  diagnostics: EnergyGateDiagnostics
}

function fftRadix2(
  real: Float64Array,
  imag: Float64Array,
  inverse = false,
): void {
  const n = real.length

  if (n !== imag.length || (n & (n - 1)) !== 0) {
    throw new Error('FFT radix-2 exige arrays de mesmo tamanho, potência de 2.')
  }

  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1

    for (; j & bit; bit >>= 1) {
      j ^= bit
    }

    j ^= bit

    if (i < j) {
      ;[real[i], real[j]] = [real[j]!, real[i]!]
      ;[imag[i], imag[j]] = [imag[j]!, imag[i]!]
    }
  }

  for (let size = 2; size <= n; size *= 2) {
    const angle = (inverse ? 2 : -2) * Math.PI / size
    const stepReal = Math.cos(angle)
    const stepImag = Math.sin(angle)
    const half = size >> 1

    for (let start = 0; start < n; start += size) {
      let wr = 1
      let wi = 0

      for (let j = 0; j < half; j++) {
        const even = start + j
        const odd = even + half

        const oddReal = real[odd]! * wr - imag[odd]! * wi
        const oddImag = real[odd]! * wi + imag[odd]! * wr

        const evenReal = real[even]!
        const evenImag = imag[even]!

        real[even] = evenReal + oddReal
        imag[even] = evenImag + oddImag
        real[odd] = evenReal - oddReal
        imag[odd] = evenImag - oddImag

        const nextWr = wr * stepReal - wi * stepImag
        wi = wr * stepImag + wi * stepReal
        wr = nextWr
      }
    }
  }

  if (inverse) {
    for (let i = 0; i < n; i++) {
      real[i] = real[i]! / n
      imag[i] = imag[i]! / n
    }
  }
}

/**
 * FFT de tamanho arbitrário usando Bluestein.
 * Retorna somente os bins não negativos da transformada real.
 */
function realFftPower(audio: Float32Array): Float64Array {
  const n = audio.length
  const outputSize = Math.floor(n / 2) + 1

  let convolutionSize = 1
  while (convolutionSize < 2 * n - 1) {
    convolutionSize *= 2
  }

  const ar = new Float64Array(convolutionSize)
  const ai = new Float64Array(convolutionSize)
  const br = new Float64Array(convolutionSize)
  const bi = new Float64Array(convolutionSize)

  for (let i = 0; i < n; i++) {
    const angle = Math.PI * ((i * i) % (2 * n)) / n
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)

    ar[i] = audio[i]! * cosine
    ai[i] = -audio[i]! * sine

    br[i] = cosine
    bi[i] = sine

    if (i > 0) {
      br[convolutionSize - i] = cosine
      bi[convolutionSize - i] = sine
    }
  }

  fftRadix2(ar, ai)
  fftRadix2(br, bi)

  for (let i = 0; i < convolutionSize; i++) {
    const real = ar[i]! * br[i]! - ai[i]! * bi[i]!
    const imag = ar[i]! * bi[i]! + ai[i]! * br[i]!

    ar[i] = real
    ai[i] = imag
  }

  fftRadix2(ar, ai, true)

  const power = new Float64Array(outputSize)

  for (let k = 0; k < outputSize; k++) {
    const angle = Math.PI * ((k * k) % (2 * n)) / n
    const cosine = Math.cos(angle)
    const sine = Math.sin(angle)

    const real = ar[k]! * cosine - ai[k]! * sine
    const imag = ar[k]! * sine + ai[k]! * cosine

    power[k] = real * real + imag * imag
  }

  return power
}

export class EnergyGate {
  private readonly energyThreshold: number
  private readonly voiceBandMin: number
  private readonly sampleRate: number
  private readonly bandLoHz: number
  private readonly bandHiHz: number

  constructor(options: {
    energyDbfs?: number
    voiceBandMin?: number
    sampleRate?: number
    bandLoHz?: number
    bandHiHz?: number
  } = {}) {
    const {
      energyDbfs = -55,
      voiceBandMin = 0.15,
      sampleRate = 16000,
      bandLoHz = 100,
      bandHiHz = 7000,
    } = options

    this.energyThreshold = 10 ** (energyDbfs / 20)
    this.voiceBandMin = voiceBandMin
    this.sampleRate = sampleRate
    this.bandLoHz = bandLoHz
    this.bandHiHz = bandHiHz
  }

  process(audio: Float32Array): EnergyGateResult {
    const n = audio.length

    if (n < 64) {
      return {
        passed: false,
        diagnostics: {
          rms: 0,
          rms_dbfs: -120,
          band_frac: 0,
          rumble_frac: 0,
          hiss_frac: 0,
          reason: 'too short',
        },
      }
    }

    let squareSum = 0

    for (let i = 0; i < n; i++) {
      const sample = audio[i]!
      squareSum += sample * sample
    }

    const rms = Math.sqrt(squareSum / n)
    const rmsDbfs = 20 * Math.log10(Math.max(rms, 1e-9))

    // Hann periódica: equivalente a torch.hann_window(n).
    const windowed = new Float32Array(n)

    for (let i = 0; i < n; i++) {
      const window = Math.fround(
        0.5 * (1 - Math.cos((2 * Math.PI * i) / n)),
      )
      windowed[i] = Math.fround(audio[i]! * window)
    }

    // O espectro é calculado mesmo quando o RMS está abaixo do limite.
    const power = realFftPower(windowed)

    let total = 0
    let rumble = 0
    let voice = 0
    let hiss = 0

    for (let k = 0; k < power.length; k++) {
      const frequency = (k * this.sampleRate) / n
      const value = power[k]!

      total += value

      if (frequency < this.bandLoHz) {
        rumble += value
      } else if (frequency <= this.bandHiHz) {
        voice += value
      } else {
        hiss += value
      }
    }

    total = Math.max(total, 1e-12)

    const rumbleFrac = rumble / total
    const bandFrac = voice / total
    const hissFrac = hiss / total

    const diagnostics: EnergyGateDiagnostics = {
      rms,
      rms_dbfs: rmsDbfs,
      band_frac: bandFrac,
      rumble_frac: rumbleFrac,
      hiss_frac: hissFrac,
      reason: 'pass',
    }

    if (rms < this.energyThreshold) {
      diagnostics.reason = 'below energy'
      return { passed: false, diagnostics }
    }

    if (bandFrac < this.voiceBandMin) {
      diagnostics.reason = 'out of voice band'
      return { passed: false, diagnostics }
    }

    return { passed: true, diagnostics }
  }
}
