
import type {
  WakeWordDetection,
  WakeWordDetector,
  WakeWordError,
} from '../wakeWordTypes.ts'

/**
 * Fronteira mínima do SDK oficial.
 *
 * A composição concreta de PorcupineWorker e WebVoiceProcessor é injetada
 * pela aplicação. Isso mantém o núcleo testável e evita acoplar o controlador
 * da VIA ao SDK ou ao ciclo de vida do navegador.
 */
export interface PorcupineHandle {
  release(): Promise<void> | void
  terminate(): Promise<void> | void
}

export interface PorcupineKeywordConfig {
  publicPath: string
  label: string
  sensitivity?: number
}

export interface PorcupineModelConfig {
  publicPath: string
}

export interface PorcupineRuntime {
  create(
    config: {
      accessKey: string
      keyword: PorcupineKeywordConfig
      model: PorcupineModelConfig
    },
    onDetection: (label: string) => void,
    onError: (error: unknown) => void,
  ): Promise<PorcupineHandle>

  subscribe(handle: PorcupineHandle): Promise<void>

  unsubscribe(handle: PorcupineHandle): Promise<void>
}

export interface PorcupineWakeWordDetectorConfig {
  accessKey: string
  keyword: PorcupineKeywordConfig
  model: PorcupineModelConfig
}

export class PorcupineWakeWordDetector implements WakeWordDetector {
  private handle: PorcupineHandle | null = null
  private listening = false
  private disposed = false
  private initializing: Promise<void> | null = null

  private readonly runtime: PorcupineRuntime
  private readonly config: PorcupineWakeWordDetectorConfig

  private readonly detectionListeners = new Set<
    (detection: WakeWordDetection) => void
  >()

  private readonly errorListeners = new Set<
    (error: WakeWordError) => void
  >()

  constructor(
    runtime: PorcupineRuntime,
    config: PorcupineWakeWordDetectorConfig,
  ) {
    this.runtime = runtime
    this.config = config
  }

  async start(): Promise<void> {
    if (this.disposed) {
      throw new Error('O detector Porcupine já foi encerrado.')
    }

    if (this.listening) return

    if (!this.handle) {
      if (!this.initializing) {
        this.initializing = this.initialize()
      }

      try {
        await this.initializing
      } finally {
        this.initializing = null
      }
    }

    if (this.disposed || !this.handle || this.listening) return

    try {
      await this.runtime.subscribe(this.handle)

      if (this.disposed) {
        await this.runtime.unsubscribe(this.handle)
        return
      }

      this.listening = true
    } catch (cause) {
      const error = this.toWakeWordError(cause, 'microphone_denied')

      this.emitError(error)

      throw cause
    }
  }

  async stop(): Promise<void> {
    if (!this.handle || !this.listening) return

    // Bloqueia callbacks atrasados antes de liberar o fluxo de áudio.
    this.listening = false

    try {
      await this.runtime.unsubscribe(this.handle)
    } catch (cause) {
      const error = this.toWakeWordError(cause, 'processing_failed')

      this.emitError(error)

      throw cause
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) return

    this.disposed = true

    const handle = this.handle

    this.handle = null
    this.listening = false

    if (!handle) {
      // Aguarda uma eventual inicialização em andamento.
      await this.initializing?.catch(() => undefined)

      const initializedHandle = this.handle
      this.handle = null

      if (initializedHandle) {
        await this.releaseHandle(initializedHandle)
      }

      return
    }

    await this.releaseHandle(handle)
  }

  onDetection(
    listener: (detection: WakeWordDetection) => void,
  ): () => void {
    this.detectionListeners.add(listener)

    return () => {
      this.detectionListeners.delete(listener)
    }
  }

  onError(listener: (error: WakeWordError) => void): () => void {
    this.errorListeners.add(listener)

    return () => {
      this.errorListeners.delete(listener)
    }
  }

  private async initialize(): Promise<void> {
    try {
      const handle = await this.runtime.create(
        this.config,
        (label) => {
          if (!this.listening || this.disposed) return

          const detection: WakeWordDetection = {
            label,
            detectedAt: Date.now(),
          }

          for (const listener of this.detectionListeners) {
            listener(detection)
          }
        },
        (cause) => {
          this.emitError(
            this.toWakeWordError(cause, 'processing_failed'),
          )
        },
      )

      if (this.disposed) {
        await this.releaseHandle(handle)
        return
      }

      this.handle = handle
    } catch (cause) {
      const error = this.toWakeWordError(
        cause,
        'initialization_failed',
      )

      this.emitError(error)

      throw cause
    }
  }

  private async releaseHandle(handle: PorcupineHandle): Promise<void> {
    try {
      await this.runtime.unsubscribe(handle).catch(() => undefined)
      await handle.release()
    } finally {
      await handle.terminate()
    }
  }

  private toWakeWordError(
    cause: unknown,
    fallback: WakeWordError['code'],
  ): WakeWordError {
    const message =
      cause instanceof Error
        ? cause.message
        : 'Ocorreu um erro no detector de palavra de ativação.'

    const normalizedMessage = message.toLowerCase()

    const code: WakeWordError['code'] =
      normalizedMessage.includes('permission') ||
      normalizedMessage.includes('denied')
        ? 'microphone_denied'
        : normalizedMessage.includes('not supported')
          ? 'not_supported'
          : fallback

    return {
      code,
      message,
      cause,
    }
  }

  private emitError(error: WakeWordError): void {
    for (const listener of this.errorListeners) {
      listener(error)
    }
  }
}
