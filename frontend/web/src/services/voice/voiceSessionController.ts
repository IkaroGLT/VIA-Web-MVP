/**
 * Controlador da sessão de voz do VIA (VIA-12).
 *
 * Coordena estados, reconhecimento, processamento e síntese sem depender
 * de React ou diretamente das APIs do navegador. Os serviços concretos são
 * fornecidos por injeção de dependências e devem respeitar o AbortSignal.
 */

import {
  transitionVoiceState,
  type VoiceEvent,
  type VoiceState,
} from './voiceMachine'

export type VoiceCommand = 'descrever' | 'repetir' | 'ajuda' | 'parar'

export type VoiceRecognitionResult =
  | { ok: true; comando: VoiceCommand; ouvido: string }
  | {
      ok: false
      motivo:
        | 'sem_suporte'
        | 'microfone_negado'
        | 'nao_ouvi'
        | 'nao_entendi'
        | 'erro'
      ouvido?: string
    }

export interface VoiceSpeechResult {
  terminou: boolean
  motivo?: string
}

export interface VoiceSessionDependencies {
  /** Reproduz uma frase e resolve quando terminar ou falhar. */
  speak: (text: string, signal: AbortSignal) => Promise<VoiceSpeechResult>
  /** Escuta uma única solicitação e pode ser cancelada pelo AbortSignal. */
  listen: (signal: AbortSignal) => Promise<VoiceRecognitionResult>
  /** Executa um comando e devolve a resposta que deverá ser falada. */
  executeCommand: (command: VoiceCommand, signal: AbortSignal) => Promise<string>
  activationPrompt: string
  /** Converte falhas de reconhecimento em mensagens acessíveis por voz. */
  recognitionFailureMessage: (result: Extract<VoiceRecognitionResult, { ok: false }>) => string
  /** Cancela recursos reais do navegador, se o serviço precisar de cancelamento explícito. */
  cancelListening?: () => void
  cancelSpeech?: () => void
  onStateChange?: (state: VoiceState, previousState: VoiceState, event: VoiceEvent) => void
  onError?: (error: unknown) => void
}

class VoiceOperationAbortedError extends Error {
  constructor() {
    super('Operação da sessão de voz cancelada.')
    this.name = 'AbortError'
  }
}

/** Aguarda também operações cujos adaptadores ainda não tenham concluído o cancelamento. */
function waitForAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new VoiceOperationAbortedError())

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
      (error: unknown) => {
        cleanup()
        reject(error)
      },
    )
  })
}

export class VoiceSessionController {
  private state: VoiceState = 'INITIALIZING'
  private activeController: AbortController | null = null

  constructor(private readonly dependencies: VoiceSessionDependencies) {}

  getState(): VoiceState {
    return this.state
  }

  /** Conclui a preparação lógica e deixa a sessão pronta para ativação. */
  initialize(): boolean {
    return this.transition('INITIALIZATION_SUCCEEDED')
  }

  /**
   * Inicia uma interação manual. A detecção da palavra de ativação pertence
   * à VIA-11 e chamará este mesmo ponto de entrada quando for integrada.
   */
  async activate(): Promise<void> {
    if (this.state !== 'STANDBY' || this.activeController) return

    if (!this.transition('ACTIVATION_REQUESTED')) return

    const controller = new AbortController()
    this.activeController = controller

    try {
      const prompt = await waitForAbort(
        this.dependencies.speak(this.dependencies.activationPrompt, controller.signal),
        controller.signal,
      )
      if (!this.isCurrent(controller)) return
      if (!prompt.terminou) throw new Error('Não foi possível confirmar a ativação por voz.')

      if (!this.transition('ACTIVATION_CONFIRMED')) return
      await this.listenLoop(controller)
    } catch (error) {
      this.handleOperationError(error, controller)
    } finally {
      if (this.activeController === controller && this.state === 'STANDBY') {
        this.activeController = null
      }
    }
  }

  /** Retoma a escuta após uma interrupção explícita. */
  async resume(): Promise<void> {
    if (this.state !== 'INTERRUPTED' || this.activeController) return
    if (!this.transition('RESUME_LISTENING')) return

    const controller = new AbortController()
    this.activeController = controller

    try {
      await this.listenLoop(controller)
    } catch (error) {
      this.handleOperationError(error, controller)
    } finally {
      if (this.activeController === controller && this.state === 'STANDBY') {
        this.activeController = null
      }
    }
  }

  /** Interrompe a operação atual sem encerrar definitivamente a sessão. */
  interrupt(): boolean {
    if (this.state === 'CLOSED' || this.state === 'STANDBY' || this.state === 'INTERRUPTED') {
      return false
    }

    this.cancelCurrentOperations()
    return this.transition('INTERRUPT')
  }

  /** Encerra a sessão e impede que operações antigas alterem seu estado. */
  close(): boolean {
    if (this.state === 'CLOSED') return false

    this.cancelCurrentOperations()
    return this.transition('CLOSE_SESSION')
  }

  private async listenLoop(controller: AbortController): Promise<void> {
    while (this.isCurrent(controller) && this.state === 'LISTENING') {
      const result = await waitForAbort(
        this.dependencies.listen(controller.signal),
        controller.signal,
      )
      if (!this.isCurrent(controller)) return

      if (!result.ok && result.motivo === 'nao_ouvi') {
        this.transition('SILENCE_TIMEOUT')
        return
      }

      if (!this.transition('REQUEST_RECEIVED')) return

      if (result.ok && result.comando === 'parar') {
        this.interrupt()
        return
      }

      const response = result.ok
        ? await waitForAbort(
            this.dependencies.executeCommand(result.comando, controller.signal),
            controller.signal,
          )
        : this.dependencies.recognitionFailureMessage(result)

      if (!this.isCurrent(controller)) return
      if (!response.trim()) throw new Error('O comando não produziu uma resposta para o usuário.')

      if (!this.transition('RESPONSE_READY')) return

      const speech = await waitForAbort(
        this.dependencies.speak(response, controller.signal),
        controller.signal,
      )
      if (!this.isCurrent(controller)) return
      if (!speech.terminou) throw new Error('A resposta por voz não foi concluída.')

      if (!this.transition('SPEECH_FINISHED')) return
    }
  }

  private handleOperationError(error: unknown, controller: AbortController): void {
    if (!this.isCurrent(controller)) return

    try {
      this.dependencies.onError?.(error)
    } catch {
      // Um callback externo não deve impedir a recuperação da sessão.
    }
    this.transition('FAILURE')
    this.transition('RECOVERY_SUCCEEDED')
    if (this.activeController === controller) this.activeController = null
  }

  private isCurrent(controller: AbortController): boolean {
    return this.activeController === controller &&
      !controller.signal.aborted &&
      this.state !== 'CLOSED' &&
      this.state !== 'INTERRUPTED'
  }

  private cancelCurrentOperations(): void {
    this.activeController?.abort()
    this.activeController = null

    try {
      this.dependencies.cancelListening?.()
    } catch (error) {
      this.dependencies.onError?.(error)
    }

    try {
      this.dependencies.cancelSpeech?.()
    } catch (error) {
      this.dependencies.onError?.(error)
    }
  }

  private transition(event: VoiceEvent): boolean {
    const result = transitionVoiceState(this.state, event)
    if (!result.accepted) return false

    this.state = result.state
    this.dependencies.onStateChange?.(result.state, result.previousState, event)
    return true
  }
}
