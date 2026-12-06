
const SAMPLE_RATE = 16000
const N_FFT = 512
const WIN_SAMPLES = 400
const HOP_SAMPLES = 160
const N_MELS = 40
const WINDOW_SAMPLES = 16000
const EXPECTED_FRAMES = 101

function hzToMel(hz: number): number {
  return 2595 * Math.log10(1 + hz / 700)
}

function melToHz(mel: number): number {
  return 700 * (10 ** (mel / 2595) - 1)
}

function buildMelFilterbank(): Float32Array[] {
  const melMin = hzToMel(0)
  const melMax = hzToMel(SAMPLE_RATE / 2)

  const melPoints = Array.from(
    { length: N_MELS + 2 },
    (_, i) => Math.fround(
      melMin + (melMax - melMin) * i / (N_MELS + 1),
    ),
  )

  const hzPoints = melPoints.map((mel) =>
    Math.fround(melToHz(mel)),
  )

  const frequencies = Array.from(
    { length: N_FFT / 2 + 1 },
    (_, i) => Math.fround(
      (SAMPLE_RATE / 2) * i / (N_FFT / 2),
    ),
  )

  return Array.from({ length: N_MELS }, (_, m) => {
    const left = hzPoints[m]!
    const center = hzPoints[m + 1]!
    const right = hzPoints[m + 2]!

    return Float32Array.from(frequencies, (frequency) => {
      const rising = (frequency - left) / (center - left + 1e-9)
      const falling = (right - frequency) / (right - center + 1e-9)

      return Math.fround(Math.max(0, Math.min(rising, falling)))
    })
  })
}

function buildHannWindow(): Float32Array {
  return Float32Array.from(
    { length: WIN_SAMPLES },
    (_, i) => Math.fround(
      0.5 * (1 - Math.cos(2 * Math.PI * i / WIN_SAMPLES)),
    ),
  )
}

function reflectIndex(index: number, length: number): number {
  let reflected = index

  while (reflected < 0 || reflected >= length) {
    if (reflected < 0) {
      reflected = -reflected
    } else {
      reflected = 2 * length - 2 - reflected
    }
  }

  return reflected
}

export function fftRadix2(
  real: Float64Array,
  imag: Float64Array,
): void {
  const n = real.length

  if (n !== imag.length || (n & (n - 1)) !== 0) {
    throw new Error('FFT exige arrays de mesmo tamanho e potência de 2.')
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
    const angle = -2 * Math.PI / size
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
}

const MEL_FILTERBANK = buildMelFilterbank()
const HANN_WINDOW = buildHannWindow()

/**
 * Extrai log-Mel com CMN.
 *
 * Entrada: 16.000 amostras mono em 16 kHz.
 * Saída: 40 bandas x 101 frames.
 */
export function logMel(audio: Float32Array): Float32Array {
  if (audio.length !== WINDOW_SAMPLES) {
    throw new Error(
      `Áudio precisa ter ${WINDOW_SAMPLES} amostras; recebido: ${audio.length}.`,
    )
  }

  const output = new Float32Array(N_MELS * EXPECTED_FRAMES)

  for (let frame = 0; frame < EXPECTED_FRAMES; frame++) {
    const real = new Float64Array(N_FFT)
    const imag = new Float64Array(N_FFT)

    for (let j = 0; j < WIN_SAMPLES; j++) {
      const sourceIndex = frame * HOP_SAMPLES + j - WIN_SAMPLES / 2
      const reflectedIndex = reflectIndex(sourceIndex, audio.length)

      const sample = audio[reflectedIndex]!
      const windowed = Math.fround(sample * HANN_WINDOW[j]!)

      // A janela de 400 amostras fica centralizada na FFT de 512.
      real[j + (N_FFT - WIN_SAMPLES) / 2] = windowed
    }

    fftRadix2(real, imag)

    const power = new Float32Array(N_FFT / 2 + 1)

    for (let k = 0; k < power.length; k++) {
      power[k] = Math.fround(
        real[k]! * real[k]! + imag[k]! * imag[k]!,
      )
    }

    for (let mel = 0; mel < N_MELS; mel++) {
      const filter = MEL_FILTERBANK[mel]!
      let energy = 0

      for (let k = 0; k < power.length; k++) {
        energy += filter[k]! * power[k]!
      }

      const logEnergy = Math.log(Math.max(energy, 1e-9))
      output[mel * EXPECTED_FRAMES + frame] = Math.fround(logEnergy)
    }
  }

  // CMN: subtrai a média temporal de cada banda Mel.
  for (let mel = 0; mel < N_MELS; mel++) {
    const offset = mel * EXPECTED_FRAMES
    let mean = 0

    for (let frame = 0; frame < EXPECTED_FRAMES; frame++) {
      mean += output[offset + frame]!
    }

    mean /= EXPECTED_FRAMES

    for (let frame = 0; frame < EXPECTED_FRAMES; frame++) {
      const index = offset + frame
      output[index] = Math.fround(output[index]! - mean)
    }
  }

  return output
}
