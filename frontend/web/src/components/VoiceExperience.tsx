
import { useEffect, useRef, useState } from 'react'

import {
  endAgentConversation,
  processAgentConversation,
} from '../services/agent/agentConversationService'
import { VoiceSessionController } from '../services/voice/voiceSessionController'
import type { VoiceState } from '../services/voice/voiceMachine'
import { createHeedWakeWordDetector } from '../services/voice/wakeWord/createHeedWakeWordDetector'
import { WakeWordSessionCoordinator } from '../services/voice/wakeWord/WakeWordSessionCoordinator'
import type { WakeWordCoordinatorSnapshot } from '../services/voice/wakeWord/wakeWordTypes'

interface VoiceExperienceProps {
  captureImage?: () => Promise<File>
}

type RecognitionAlternative = { transcript: string }
type RecognitionResult = ArrayLike<RecognitionAlternative>
type RecognitionEvent = { results: ArrayLike<RecognitionResult> }
type RecognitionErrorEvent = { error: string }

interface BrowserSpeechRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: RecognitionEvent) => void) | null
  onerror: ((event: RecognitionErrorEvent) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

type BrowserSpeechRecognitionConstructor = new () => BrowserSpeechRecognition

type SpeechWindow = Window & {
  SpeechRecognition?: BrowserSpeechRecognitionConstructor
  webkitSpeechRecognition?: BrowserSpeechRecognitionConstructor
}

const INITIAL_SNAPSHOT: WakeWordCoordinatorSnapshot = {
  status: 'stopped',
  voiceState: 'INITIALIZING',
}

function listenToSpeech(signal: AbortSignal) {
  return new Promise<
    | { ok: true; input: { transcript: string } }
    | {
        ok: false
        reason:
          | 'no_speech'
          | 'microphone_denied'
          | 'not_supported'
          | 'recognition_error'
      }
  >((resolve) => {
    const speechWindow = window as SpeechWindow
    const Recognition =
      speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition

    if (!Recognition) {
      resolve({ ok: false, reason: 'not_supported' })
      return
    }

    const recognition = new Recognition()
    let settled = false

    const finish = (
      result:
        | { ok: true; input: { transcript: string } }
        | {
            ok: false
            reason:
              | 'no_speech'
              | 'microphone_denied'
              | 'not_supported'
              | 'recognition_error'
          },
    ) => {
      if (settled) return

      settled = true
      signal.removeEventListener('abort', handleAbort)
      resolve(result)
    }

    const handleAbort = () => {
      recognition.abort()
      finish({ ok: false, reason: 'no_speech' })
    }

    recognition.lang = 'pt-BR'
    recognition.continuous = false
    recognition.interimResults = false

    recognition.onresult = (event) => {
      const transcript =
        event.results[0]?.[0]?.transcript?.trim() ?? ''

      finish(
        transcript
          ? { ok: true, input: { transcript } }
          : { ok: false, reason: 'no_speech' },
      )
    }

        recognition.onerror = (event) => {
      console.warn('[VIA][SpeechRecognition] erro:', event.error)

      let reason:
        | 'no_speech'
        | 'microphone_denied'
        | 'not_supported'
        | 'recognition_error'

      if (
        event.error === 'not-allowed' ||
        event.error === 'service-not-allowed' ||
        event.error === 'audio-capture'
      ) {
        reason = 'microphone_denied'
      } else if (
        event.error === 'no-speech' ||
        event.error === 'aborted'
      ) {
        reason = 'no_speech'
      } else {
        reason = 'recognition_error'
      }

      finish({ ok: false, reason })
    }

        recognition.onend = () => {
      console.info(
        '[VIA][SpeechRecognition] reconhecimento encerrado sem resultado.',
      )

      finish({ ok: false, reason: 'no_speech' })
    }

    signal.addEventListener('abort', handleAbort, { once: true })

    if (signal.aborted) {
      handleAbort()
      return
    }

    try {
      recognition.start()
    } catch {
      finish({ ok: false, reason: 'recognition_error' })
    }
  })
}

function speakWithBrowser(text: string, signal: AbortSignal) {
  return new Promise<{ terminou: boolean }>((resolve) => {
    if (!('speechSynthesis' in window)) {
      resolve({ terminou: false })
      return
    }

    let settled = false

    const finish = (terminou: boolean) => {
      if (settled) return

      settled = true
      signal.removeEventListener('abort', cancel)
      resolve({ terminou })
    }

    const cancel = () => {
      window.speechSynthesis.cancel()
      finish(false)
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'pt-BR'
    utterance.onend = () => finish(true)
    utterance.onerror = () => finish(false)

    if (signal.aborted) {
      cancel()
      return
    }

    signal.addEventListener('abort', cancel, { once: true })
    window.speechSynthesis.speak(utterance)
  })
}

function describeVoiceState(
  snapshot: WakeWordCoordinatorSnapshot,
): string {
  if (snapshot.status === 'error') {
    return 'O modo de voz encontrou um erro.'
  }

  if (snapshot.status === 'starting') {
    return 'Preparando o reconhecimento da palavra VIA.'
  }

  if (snapshot.status === 'waiting_for_wake_word') {
    return 'Modo de ativação ativo. Diga VIA.'
  }

  if (snapshot.status === 'activating') {
    return 'Palavra VIA detectada. Ativando assistente.'
  }

  if (snapshot.status === 'disposed') {
    return 'Assistente de voz encerrado.'
  }

  const labels: Record<VoiceState, string> = {
    INITIALIZING: 'Inicializando assistente.',
    STANDBY: 'Assistente em espera.',
    ACTIVATING: 'Ativando assistente.',
    LISTENING: 'Estou ouvindo. Pode falar.',
    PROCESSING: 'Processando sua solicitação.',
    EXECUTING_TOOL: 'Executando ação autorizada.',
    SPEAKING: 'VIA está respondendo.',
    INTERRUPTED: 'Interação interrompida.',
    RECOVERING: 'Recuperando a sessão de voz.',
    CLOSED: 'Sessão encerrada.',
  }

  return labels[snapshot.voiceState]
}

function orbMode(snapshot: WakeWordCoordinatorSnapshot): string {
  if (snapshot.status === 'error') return 'error'
  if (snapshot.status === 'starting') return 'starting'
  if (snapshot.status === 'waiting_for_wake_word') return 'standby'
  if (snapshot.status === 'activating') return 'activating'

  if (snapshot.voiceState === 'LISTENING') return 'listening'

  if (
    snapshot.voiceState === 'PROCESSING' ||
    snapshot.voiceState === 'EXECUTING_TOOL'
  ) {
    return 'processing'
  }

  if (snapshot.voiceState === 'SPEAKING') return 'speaking'
  if (snapshot.voiceState === 'INTERRUPTED') return 'interrupted'

  return 'idle'
}

export default function VoiceExperience({
  captureImage,
}: VoiceExperienceProps) {
  const [snapshot, setSnapshot] = useState(INITIAL_SNAPSHOT)
  const [setupError, setSetupError] = useState('')

  const coordinatorRef = useRef<WakeWordSessionCoordinator | null>(null)
  const captureImageRef = useRef(captureImage)

  useEffect(() => {
    captureImageRef.current = captureImage
  }, [captureImage])

  useEffect(() => {
    let disposed = false

    try {
      const controller = new VoiceSessionController({
        activationPrompt: 'VIA ativada. Estou ouvindo.',
        speak: speakWithBrowser,
        listen: listenToSpeech,

        processRequest: async ({ transcript }, signal) => {
          const response = await processAgentConversation(transcript, {
            signal,
            captureImage: async () => {
              const capture = captureImageRef.current

              if (!capture) {
                throw new Error(
                  'A câmera ainda não está conectada ao agente.',
                )
              }

              return capture()
            },
          })

          return { response }
        },

        recognitionFailureMessage: (result) => {
          if (result.reason === 'microphone_denied') {
            return 'Não consegui acessar o microfone para ouvir sua solicitação.'
          }

          if (result.reason === 'not_supported') {
            return 'O reconhecimento de fala não é compatível com este navegador.'
          }

          return 'Não consegui reconhecer sua fala. Você pode tentar novamente.'
        },

        cancelSpeech: () => window.speechSynthesis?.cancel(),

        onStateChange: (voiceState) => {
          if (!disposed) {
            setSnapshot((current) => ({
              ...current,
              voiceState,
            }))
          }
        },

        onError: (error) => {
          if (!disposed) {
            setSetupError(
              error instanceof Error
                ? error.message
                : 'Ocorreu um erro durante a interação com o agente.',
            )
          }
        },
      })

      const coordinator = new WakeWordSessionCoordinator({
        detector: createHeedWakeWordDetector(),
        controller,
        feedback: {
          playActivation: async () => undefined,
        },
        onChange: (nextSnapshot) => {
          if (!disposed) {
            setSnapshot(nextSnapshot)
          }
        },
      })

      coordinatorRef.current = coordinator

      return () => {
        disposed = true
        coordinatorRef.current = null

        void coordinator.dispose()
        void endAgentConversation().catch(() => undefined)
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Não foi possível preparar o modo de ativação por voz.'

      queueMicrotask(() => {
        if (!disposed) {
          setSetupError(message)
        }
      })
    }
  }, [])

  async function handleStart() {
    const coordinator = coordinatorRef.current

    if (!coordinator) return

    setSetupError('')

    try {
      await coordinator.start()
      setSnapshot(coordinator.getSnapshot())
    } catch (error) {
      setSetupError(
        error instanceof Error
          ? error.message
          : 'Não foi possível iniciar o microfone.',
      )

      setSnapshot(coordinator.getSnapshot())
    }
  }

  async function handleStop() {
    const coordinator = coordinatorRef.current

    if (!coordinator) return

    await coordinator.stop()

    try {
      await endAgentConversation()
    } catch (error) {
      setSetupError(
        error instanceof Error
          ? error.message
          : 'Não foi possível encerrar a conversa com o agente.',
      )
    }

    setSnapshot(coordinator.getSnapshot())
  }

  const active =
    snapshot.status === 'starting' ||
    snapshot.status === 'waiting_for_wake_word' ||
    snapshot.status === 'activating' ||
    snapshot.status === 'conversation'

  const statusText =
    setupError ||
    snapshot.error?.message ||
    describeVoiceState(snapshot)

  return (
    <section
      className="voice-experience"
      aria-labelledby="voice-experience-title"
    >
      <div className="voice-experience__copy">
        <p className="section-kicker">03 / AGENTE DE VOZ</p>

        <h2 id="voice-experience-title">Converse com o VIA.</h2>

        <p>
          Ative o modo de voz e diga “VIA”. O microfone será solicitado
          quando você iniciar esta experiência.
        </p>

        <div className="voice-experience__controls">
          {!active ? (
            <button
              type="button"
              className="action-button"
              onClick={() => void handleStart()}
            >
              Ativar palavra VIA
            </button>
          ) : (
            <button
              type="button"
              className="action-button action-button--secondary"
              onClick={() => void handleStop()}
            >
              Desativar modo de voz
            </button>
          )}
        </div>

        <p
          className="voice-experience__status"
          role="status"
          aria-live="polite"
        >
          {statusText}
        </p>

        {setupError && (
          <p className="voice-experience__hint">
            Verifique as permissões de microfone, o acesso ao dispositivo e
            se a aplicação está em um contexto seguro (HTTPS ou localhost).
          </p>
        )}

        <p className="voice-experience__hint">
          Diga “VIA” para iniciar uma conversa. A câmera será acionada somente
          quando o agente solicitar uma captura.
        </p>
      </div>

      <div
        className={`voice-orb voice-orb--${orbMode(snapshot)}`}
        aria-hidden="true"
      >
        <span className="voice-orb__halo voice-orb__halo--outer" />
        <span className="voice-orb__halo voice-orb__halo--inner" />
        <span className="voice-orb__core">
          <span className="voice-orb__shine" />
        </span>
      </div>
    </section>
  )
}
