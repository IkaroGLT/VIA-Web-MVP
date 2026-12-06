
import type { VoiceSessionController } from '../voiceSessionController.ts'
import type {
  WakeWordCoordinatorSnapshot,
  WakeWordDetector,
  WakeWordError,
} from './wakeWordTypes.ts'
import type { WakeWordFeedback } from './WakeWordFeedback.ts'

export interface WakeWordSessionCoordinatorOptions {
  detector: WakeWordDetector
  controller: VoiceSessionController
  feedback: WakeWordFeedback
  onChange?: (snapshot: WakeWordCoordinatorSnapshot) => void
}

export class WakeWordSessionCoordinator {
  private active = false
  private handlingDetection = false
  private disposed = false
  private status: WakeWordCoordinatorSnapshot['status'] = 'stopped'
  private error: WakeWordError | undefined

  private readonly options: WakeWordSessionCoordinatorOptions
  private readonly unsubscribeDetection: () => void
  private readonly unsubscribeError: () => void

  constructor(options: WakeWordSessionCoordinatorOptions) {
    this.options = options

    this.unsubscribeDetection = options.detector.onDetection(() => {
      void this.handleDetection()
    })

    this.unsubscribeError = options.detector.onError((error) => {
      this.handleDetectorError(error)
    })
  }

  getSnapshot(): WakeWordCoordinatorSnapshot {
    return {
      status: this.status,
      voiceState: this.options.controller.getState(),
      ...(this.error ? { error: this.error } : {}),
    }
  }

  async start(): Promise<void> {
    if (this.disposed) {
      throw new Error('O coordenador de voz já foi encerrado.')
    }

    if (this.active) return

    if (this.handlingDetection) {
      throw new Error(
        'A interação anterior ainda está sendo encerrada. Aguarde um instante e tente novamente.',
      )
    }

    const voiceState = this.options.controller.getState()

    if (voiceState === 'INITIALIZING') {
      this.options.controller.initialize()
    } else if (voiceState !== 'STANDBY') {
      throw new Error(
        `Não foi possível ativar a palavra-chave. Estado atual da sessão: ${voiceState}.`,
      )
    }

    this.active = true
    this.error = undefined
    this.setStatus('starting')

    try {
      await this.options.detector.start()

      if (this.active && !this.disposed) {
        this.setStatus('waiting_for_wake_word')
      }
    } catch (cause) {
      this.active = false
      this.setStatus('error', this.normalizeError(cause))
      throw cause
    }
  }

  async stop(): Promise<void> {
    if (this.disposed || (!this.active && this.status === 'stopped')) {
      return
    }

    this.active = false

    // Cancela a interação e garante o retorno do controlador ao STANDBY.
    this.options.controller.stop()

    this.setStatus('stopped')

    await this.options.detector.stop()
  }

  async dispose(): Promise<void> {
    if (this.disposed) return

    await this.stop()

    this.disposed = true
    this.unsubscribeDetection()
    this.unsubscribeError()

    await this.options.detector.dispose()

    this.setStatus('disposed')
  }

  private async handleDetection(): Promise<void> {
    if (
      !this.active ||
      this.disposed ||
      this.handlingDetection ||
      this.options.controller.getState() !== 'STANDBY'
    ) {
      return
    }

    this.handlingDetection = true
    this.setStatus('activating')

    try {
      // Libera o microfone do HEED antes de iniciar a conversa.
      await this.options.detector.stop()

      if (!this.active || this.disposed) return

      await this.options.feedback.playActivation()

      if (!this.active || this.disposed) return

      this.setStatus('conversation')

      await this.options.controller.activate()

      if (!this.active || this.disposed) return

      if (this.options.controller.getState() === 'STANDBY') {
        this.setStatus('starting')

        await this.options.detector.start()

        if (this.active && !this.disposed) {
          this.setStatus('waiting_for_wake_word')
        }
      } else {
        this.options.controller.stop()
        this.setStatus('stopped')
        this.active = false
      }
    } catch (cause) {
      if (!this.disposed && this.active) {
        this.active = false
        this.setStatus('error', this.normalizeError(cause))
      }
    } finally {
      this.handlingDetection = false
    }
  }

  private handleDetectorError(error: WakeWordError): void {
    if (this.disposed) return

    this.active = false
    this.error = error
    this.setStatus('error', error)
  }

  private normalizeError(cause: unknown): WakeWordError {
    return {
      code: 'unknown',
      message:
        cause instanceof Error
          ? cause.message
          : 'Não foi possível iniciar o modo de ativação por voz.',
      cause,
    }
  }

  private setStatus(
    status: WakeWordCoordinatorSnapshot['status'],
    error?: WakeWordError,
  ): void {
    this.status = status

    if (error) {
      this.error = error
    }

    try {
      this.options.onChange?.(this.getSnapshot())
    } catch {
      // A interface não deve interromper o ciclo de vida do áudio.
    }
  }
}
