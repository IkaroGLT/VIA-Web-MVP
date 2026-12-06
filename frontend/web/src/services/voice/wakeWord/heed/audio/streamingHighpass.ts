export interface SosFilterStage {
  sos: number[][]
  zi_unit: number[][]
}

/**
 * Cascata de filtros SOS com estado persistente.
 *
 * Reproduz o algoritmo scipy.signal.sosfilt usado pelo Heed V2.
 * Cada estágio recebe a saída do estágio anterior.
 */
export class StreamingHighpass {
  private readonly stages: SosFilterStage[]
  private readonly states: Float64Array[][]
  private initialized: boolean[]

  constructor(stages: SosFilterStage[]) {
    if (stages.length === 0) {
      throw new Error('A cascata precisa ter pelo menos um estágio.')
    }

    this.stages = stages.map((stage, index) => {
      if (stage.sos.length === 0) {
        throw new Error(`Estágio ${index + 1} sem seções SOS.`)
      }

      if (stage.sos.some((section) => section.length !== 6)) {
        throw new Error(`Estágio ${index + 1} contém seção SOS inválida.`)
      }

      if (stage.zi_unit.length !== stage.sos.length) {
        throw new Error(`Estados iniciais inválidos no estágio ${index + 1}.`)
      }

      return stage
    })

    this.states = stages.map((stage) =>
      stage.sos.map(() => new Float64Array(2)),
    )

    this.initialized = stages.map(() => false)
  }

  reset(): void {
    for (const stage of this.states) {
      for (const section of stage) {
        section.fill(0)
      }
    }

    this.initialized.fill(false)
  }

  process(chunk: Float32Array): Float32Array {
    if (chunk.length === 0) {
      return new Float32Array(0)
    }

    const current = Float64Array.from(chunk)

    for (let stageIndex = 0; stageIndex < this.stages.length; stageIndex++) {
      const stage = this.stages[stageIndex]
      const stageStates = this.states[stageIndex]

      if (!stage || !stageStates) {
        throw new Error(`Estágio ${stageIndex + 1} indisponível.`)
      }

      // Inicialização equivalente a scipy.sosfilt_zi(sos) * x[0].
      if (!this.initialized[stageIndex]) {
        const firstInput = current[0] ?? 0

        for (let sectionIndex = 0; sectionIndex < stage.sos.length; sectionIndex++) {
          const zi = stage.zi_unit[sectionIndex]
          const state = stageStates[sectionIndex]

          if (!zi || !state) {
            throw new Error('Estado inicial de filtro inválido.')
          }

          state[0] = zi[0] * firstInput
          state[1] = zi[1] * firstInput
        }

        this.initialized[stageIndex] = true
      }

      // Cada seção SOS usa Direct Form II Transposed.
      for (let sectionIndex = 0; sectionIndex < stage.sos.length; sectionIndex++) {
        const coefficients = stage.sos[sectionIndex]
        const state = stageStates[sectionIndex]

        if (!coefficients || !state) {
          throw new Error('Seção SOS indisponível.')
        }

        const [b0, b1, b2, a0, a1, a2] = coefficients

        if (
          b0 === undefined ||
          b1 === undefined ||
          b2 === undefined ||
          a0 === undefined ||
          a1 === undefined ||
          a2 === undefined ||
          a0 === 0
        ) {
          throw new Error('Coeficientes SOS inválidos.')
        }

        for (let i = 0; i < current.length; i++) {
          const x = current[i] ?? 0
          const y = (b0 / a0) * x + state[0]

          state[0] = (b1 / a0) * x - (a1 / a0) * y + state[1]
          state[1] = (b2 / a0) * x - (a2 / a0) * y

          current[i] = y
        }
      }
    }

    // O Python converte o resultado de cada chunk para float32.
    return Float32Array.from(current)
  }
}
