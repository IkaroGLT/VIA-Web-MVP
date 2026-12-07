
/**
 * Controlador da sessão de voz do VIA (VIA-12).
 *
 * Gerencia escuta, processamento genérico, síntese, interrupção e recuperação.
 * Não conhece comandos fixos, React, APIs do navegador ou provedor de IA.
 */

import {
  transitionVoiceState,
  type VoiceEvent,
  type VoiceState,
} from './voiceMachine.ts'

export interface VoiceInput {
  transcript: string
}

export type VoiceRecognitionFailureReason =
  | 'no_speech'
  | 'microphone_denied'
  | 'not_supported'
  | 'recognition_error'

export type VoiceRecognitionResult =
  | { ok: true; input: VoiceInput }
  | { ok: false; reason: VoiceRecognitionFailureReason }

export interface VoiceSpeechResult {
  terminou: boolean
  motivo?: string
}

export interface VoiceTurnResult {
  response: string
  /** Depois de falar a resposta, volta à espera (ex.: "encerrar"). */
  endConversation?: boolean
}

export interface VoiceSessionDependencies {
  /** Reproduz uma frase e resolve quando terminar ou falhar. */
  speak: (text: string, signal: AbortSignal) => Promise<VoiceSpeechResult>

  /** Escuta uma solicitação e devolve sua transcrição. */
  listen: (signal: AbortSignal) => Promise<VoiceRecognitionResult>

  /** Encaminha a linguagem natural para o agente. */
  processRequest: (
    input: VoiceInput,
    signal: AbortSignal,
  ) => Promise<VoiceTurnResult>

  activationPrompt: string

  /** Pergunta feita uma única vez após o primeiro período de silêncio. */
  followUpPrompt?: string

  recognitionFailureMessage?: (
    result: Extract<VoiceRecognitionResult, { ok: false }>,
  ) => string

  cancelListening?: () => void
  cancelSpeech?: () => void

  onStateChange?: (
    state: VoiceState,
    previousState: VoiceState,
    event: VoiceEvent,
  ) => void

  onError?: (error: unknown) => void
}

const DEFAULT_FOLLOW_UP_PROMPT = 'Você ainda precisa de ajuda?'

/** Quantidade máxima de tentativas consecutivas após erro de reconhecimento. */
const MAX_RECOGNITION_ERROR_ATTEMPTS = 2

class VoiceOperationAbortedError extends Error {
  constructor() {
    super('Operação da sessão de voz cancelada.')
    this.name = 'AbortError'
  }
}

/**
 * Aguarda uma operação mesmo que o adaptador não finalize imediatamente
 * após receber o AbortSignal.
 */
function waitForAbort<T>(
  operation: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new VoiceOperationAbortedError())
  }

  return new Promise<T>((resolve, reject) => {
    const cleanup = () => signal.removeEventListener('abort', handleAbort)

    const handleAbort = () => {
      cleanup()
      reject(new VoiceOperationAbortedError())
    }

    signal.addEventListener('abort', handleAbort, { once: true })

    operation.then(
      (value) => {
        cleanup()
        resolve(value)
      },
      (error) => {
        cleanup()
        reject(error)
      },
    )
  })
}

export class VoiceSessionController {
  private state: VoiceState = 'INITIALIZING'
  private activeController: AbortController | null = null
  private readonly dependencies: VoiceSessionDependencies

  constructor(dependencies: VoiceSessionDependencies) {
    this.dependencies = dependencies
  }

  getState(): VoiceState {
    return this.state
  }

  initialize(): boolean {
    return this.transition('INITIALIZATION_SUCCEEDED')
  }

  async activate(): Promise<void> {
    if (this.state !== 'STANDBY' || this.activeController) return

    const controller = new AbortController()
    this.activeController = controller

    if (!this.transition('ACTIVATION_REQUESTED')) {
      this.activeController = null
      return
    }

    try {
      const prompt = await waitForAbort(
        this.dependencies.speak(
          this.dependencies.activationPrompt,
          controller.signal,
        ),
        controller.signal,
      )

      if (!this.isCurrent(controller)) return

      if (!prompt.terminou) {
        throw new Error('Não foi possível confirmar a ativação por voz.')
      }

      if (!this.transition('ACTIVATION_CONFIRMED')) return

      await this.listenLoop(controller)
    } catch (error) {
      this.handleOperationError(error, controller)
    } finally {
      if (
        this.activeController === controller &&
        this.getState() === 'STANDBY'
      ) {
        this.activeController = null
      }
    }
  }

  async resume(): Promise<void> {
    if (this.getState() !== 'INTERRUPTED' || this.activeController) return

    if (!this.transition('RESUME_LISTENING')) return

    const controller = new AbortController()
    this.activeController = controller

    try {
      await this.listenLoop(controller)
    } catch (error) {
      this.handleOperationError(error, controller)
    } finally {
      if (
        this.activeController === controller &&
        this.getState() === 'STANDBY'
      ) {
        this.activeController = null
      }
    }
  }

  interrupt(): boolean {
    if (
      this.getState() === 'CLOSED' ||
      this.getState() === 'STANDBY' ||
      this.getState() === 'INTERRUPTED'
    ) {
      return false
    }

    this.cancelCurrentOperations()
    return this.transition('INTERRUPT')
  }

    /**
   * Encerra a interação atual e devolve o controlador ao estado de espera.
   * Usado quando o usuário desativa o modo de voz.
   */
  stop(): boolean {
    this.cancelCurrentOperations()

    if (this.state === 'CLOSED') {
      return false
    }

    if (this.state === 'STANDBY') {
      return true
    }

    if (this.state === 'INITIALIZING') {
      return this.transition('INITIALIZATION_SUCCEEDED')
    }

    if (this.state === 'RECOVERING') {
      return this.transition('RECOVERY_SUCCEEDED')
    }

    if (this.state === 'INTERRUPTED') {
      return this.transition('RETURN_TO_STANDBY')
    }

    if (!this.transition('INTERRUPT')) {
      return false
    }

    return this.transition('RETURN_TO_STANDBY')
  }

  close(): boolean {
    if (this.getState() === 'CLOSED') return false

    this.cancelCurrentOperations()
    return this.transition('CLOSE_SESSION')
  }

  private async listenLoop(controller: AbortController): Promise<void> {
    let followUpAsked = false
    let recognitionErrorAttempts = 0

    while (
      this.isCurrent(controller) &&
      this.getState() === 'LISTENING'
    ) {
      const result = await waitForAbort(
        this.dependencies.listen(controller.signal),
        controller.signal,
      )

      if (!this.isCurrent(controller)) return

      if (!result.ok && result.reason === 'no_speech') {
        if (followUpAsked) {
          this.transition('SILENCE_TIMEOUT')
          return
        }

        followUpAsked = true

        if (!this.transition('FOLLOW_UP_REQUIRED')) return

        const followUpSpeech = await waitForAbort(
          this.dependencies.speak(
            this.dependencies.followUpPrompt ??
              DEFAULT_FOLLOW_UP_PROMPT,
            controller.signal,
          ),
          controller.signal,
        )

        if (!this.isCurrent(controller)) return

        if (!followUpSpeech.terminou) {
          throw new Error(
            'Não foi possível reproduzir a pergunta de acompanhamento.',
          )
        }

        if (!this.transition('SPEECH_FINISHED')) return

        continue
      }

      if (!this.transition('REQUEST_RECEIVED')) return

      let response: string
      let shouldReturnToStandby = false

      if (result.ok) {
        const transcript = result.input.transcript.trim()

        if (!transcript) {
          throw new Error(
            'O reconhecimento retornou uma transcrição vazia.',
          )
        }

        followUpAsked = false
        recognitionErrorAttempts = 0

        const turn = await waitForAbort(
          this.dependencies.processRequest(
            { transcript },
            controller.signal,
          ),
          controller.signal,
        )

        response = turn.response
        shouldReturnToStandby = turn.endConversation === true
      } else {
        response =
          this.dependencies.recognitionFailureMessage?.(result) ??
          this.defaultRecognitionFailureMessage(result)

        switch (result.reason) {
          case 'microphone_denied':
          case 'not_supported':
            // Não adianta repetir uma operação sem permissão ou suporte.
            shouldReturnToStandby = true
            break

          case 'recognition_error':
            recognitionErrorAttempts += 1

            if (
              recognitionErrorAttempts >=
              MAX_RECOGNITION_ERROR_ATTEMPTS
            ) {
              shouldReturnToStandby = true
            }
            break

          case 'no_speech':
            // O silêncio é tratado antes de REQUEST_RECEIVED.
            break
        }
      }

      if (!this.isCurrent(controller)) return

      if (!response.trim()) {
        throw new Error(
          'O processamento não produziu uma resposta para o usuário.',
        )
      }

      if (!this.transition('RESPONSE_READY')) return

      const speech = await waitForAbort(
        this.dependencies.speak(response, controller.signal),
        controller.signal,
      )

      if (!this.isCurrent(controller)) return

      if (!speech.terminou) {
        throw new Error('A resposta por voz não foi concluída.')
      }

      if (!this.transition('SPEECH_FINISHED')) return

      if (shouldReturnToStandby) {
        this.transition('RETURN_TO_STANDBY')
        return
      }
    }
  }

  private defaultRecognitionFailureMessage(
    result: Extract<VoiceRecognitionResult, { ok: false }>,
  ): string {
    switch (result.reason) {
      case 'microphone_denied':
        return 'Não consegui acessar o microfone. Verifique a permissão do navegador.'

      case 'not_supported':
        return 'O reconhecimento de voz não está disponível neste navegador.'

      case 'recognition_error':
        return 'Ocorreu um problema ao reconhecer sua fala. Pode tentar novamente?'

      case 'no_speech':
        return 'Não ouvi uma solicitação.'
    }
  }

  private handleOperationError(
    error: unknown,
    controller: AbortController,
  ): void {
    if (!this.isCurrent(controller)) return

    this.reportError(error)

    this.transition('FAILURE')
    this.transition('RECOVERY_SUCCEEDED')

    if (this.activeController === controller) {
      this.activeController = null
    }
  }

  private isCurrent(controller: AbortController): boolean {
    return (
      this.activeController === controller &&
      !controller.signal.aborted &&
      this.getState() !== 'CLOSED' &&
      this.getState() !== 'INTERRUPTED'
    )
  }

  private cancelCurrentOperations(): void {
    const controller = this.activeController

    this.activeController = null
    controller?.abort()

    try {
      this.dependencies.cancelListening?.()
    } catch (error) {
      this.reportError(error)
    }

    try {
      this.dependencies.cancelSpeech?.()
    } catch (error) {
      this.reportError(error)
    }
  }

  private reportError(error: unknown): void {
    try {
      this.dependencies.onError?.(error)
    } catch {
      // Um callback externo não deve impedir o cancelamento ou a recuperação.
    }
  }

  private transition(event: VoiceEvent): boolean {
    const result = transitionVoiceState(this.state, event)

    if (!result.accepted) return false

    this.state = result.state

    try {
      this.dependencies.onStateChange?.(
        result.state,
        result.previousState,
        event,
      )
    } catch (error) {
      this.reportError(error)
    }

    return true
  }
}
