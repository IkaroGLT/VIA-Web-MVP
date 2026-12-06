/**
 * Conversor de frequência de amostragem em fluxo.
 *
 * Utiliza interpolação sinc com janela Hann e corte antialiasing.
 * Mantém o histórico entre chamadas para evitar descontinuidades.
 */
export class StreamingSincResampler {
  private readonly sourceRate: number
  private readonly targetRate: number
  private readonly radius: number
  private readonly cutoff: number
  private readonly step: number

  private buffer: Float32Array
  private nextPosition: number

  constructor(
    sourceRate: number,
    targetRate = 16000,
    radius = 32,
  ) {
    if (
      !Number.isFinite(sourceRate) ||
      !Number.isFinite(targetRate) ||
      sourceRate <= 0 ||
      targetRate <= 0
    ) {
      throw new Error('Frequências de amostragem inválidas.')
    }

    if (!Number.isInteger(radius) || radius < 8) {
      throw new Error('O raio do filtro precisa ser um inteiro >= 8.')
    }

    this.sourceRate = sourceRate
    this.targetRate = targetRate
    this.radius = radius

    this.step = sourceRate / targetRate

    // Frequência de corte em ciclos por amostra de entrada.
    this.cutoff = 0.45 * Math.min(1, targetRate / sourceRate)

    // Padding inicial para permitir a inicialização do filtro.
    this.buffer = new Float32Array(radius)
    this.nextPosition = radius
  }

  reset(): void {
    this.buffer = new Float32Array(this.radius)
    this.nextPosition = this.radius
  }

  private sinc(value: number): number {
    if (Math.abs(value) < 1e-8) {
      return 1
    }

    const angle = Math.PI * value
    return Math.sin(angle) / angle
  }

  private interpolate(position: number): number {
    const center = Math.floor(position)
    let weightedSum = 0
    let weightSum = 0

    for (
      let offset = -this.radius;
      offset <= this.radius;
      offset++
    ) {
      const index = center + offset
      const distance = index - position

      if (Math.abs(distance) > this.radius) {
        continue
      }

      const normalizedDistance = distance / this.radius

      // Janela Hann simétrica.
      const window =
        0.5 *
        (1 + Math.cos(Math.PI * normalizedDistance))

      const weight =
        2 *
        this.cutoff *
        this.sinc(2 * this.cutoff * distance) *
        window

      const sample = this.buffer[index] ?? 0

      weightedSum += sample * weight
      weightSum += weight
    }

    if (Math.abs(weightSum) < 1e-12) {
      return 0
    }

    return weightedSum / weightSum
  }

  process(input: Float32Array): Float32Array {
    if (input.length === 0) {
      return new Float32Array(0)
    }

    const combined = new Float32Array(
      this.buffer.length + input.length,
    )

    combined.set(this.buffer)
    combined.set(input, this.buffer.length)

    this.buffer = combined

    const output: number[] = []

    // Precisamos ter amostras futuras suficientes para o filtro sinc.
    while (
      this.nextPosition + this.radius <
      this.buffer.length
    ) {
      const value = this.interpolate(this.nextPosition)

      output.push(
        Number.isFinite(value) ? value : 0,
      )

      this.nextPosition += this.step
    }

    // Descarta apenas o histórico que não será mais necessário.
    const discard = Math.max(
      0,
      Math.floor(this.nextPosition) - this.radius,
    )

    if (discard > 0) {
      this.buffer = this.buffer.slice(discard)
      this.nextPosition -= discard
    }

    return Float32Array.from(output)
  }

  get inputSampleRate(): number {
    return this.sourceRate
  }

  get outputSampleRate(): number {
    return this.targetRate
  }
}