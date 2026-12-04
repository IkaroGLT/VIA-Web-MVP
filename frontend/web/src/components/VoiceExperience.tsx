
import { useEffect, useRef, useState } from 'react'

import { VoiceSessionController } from '../services/voice/voiceSessionController'
import type { VoiceState } from '../services/voice/voiceMachine'
import { createPorcupineWakeWordDetector } from '../services/voice/wakeWord/createPorcupineWakeWordDetector'
import { WakeWordSessionCoordinator } from '../services/voice/wakeWord/WakeWordSessionCoordinator'
import type { WakeWordCoordinatorSnapshot } from '../services/voice/wakeWord/wakeWordTypes'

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
    | { ok: false; reason: 'no_speech' | 'microphone_denied' | 'not_supported' | 'recognition_error' }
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
        | { ok: false; reason: 'no_speech' | 'microphone_denied' | 'not_supported' | 'recognition_error' },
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
      const transcript = event.results[0]?.[0]?.transcript?.trim() ?? ''
      finish(
        transcript
          ? { ok: true, input: { transcript } }
          : { ok: false, reason: 'no_speech' },
      )
    }
    recognition.onerror = (event) => {
      finish({
        ok: false,
        reason:
          event.error === 'not-allowed' || event.error === 'service-not-allowed'
            ? 'microphone_denied'
            : event.error === 'no-speech'
              ? 'no_speech'
              : 'recognition_error',
      })
    }
    recognition.onend = () => finish({ ok: false, reason: 'no_speech' })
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

    const cancel = () => {
      window.speechSynthesis.cancel()
      resolve({ terminou: false })
    }

    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = 'pt-BR'
    utterance.onend = () => {
      signal.removeEventListener('abort', cancel)
      resolve({ terminou: true })
    }
    utterance.onerror = () => {
      signal.removeEventListener('abort', cancel)
      resolve({ terminou: false })
    }

    if (signal.aborted) {
      cancel()
      return
    }

    signal.addEventListener('abort', cancel, { once: true })
    window.speechSynthesis.speak(utterance)
  })
}

function describeVoiceState(snapshot: WakeWordCoordinatorSnapshot): string {
  if (snapshot.status === 'error') return 'O modo de voz encontrou um erro.'
  if (snapshot.status === 'starting') return 'Preparando o reconhecimento da palavra VIA.'
  if (snapshot.status === 'waiting_for_wake_word') return 'Modo de ativação ativo. Diga VIA.'
  if (snapshot.status === 'activating') return 'Palavra VIA detectada. Ativando assistente.'
  if (snapshot.status === 'disposed') return 'Assistente de voz encerrado.'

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
  if (snapshot.voiceState === 'PROCESSING' || snapshot.voiceState === 'EXECUTING_TOOL') return 'processing'
  if (snapshot.voiceState === 'SPEAKING') return 'speaking'
  if (snapshot.voiceState === 'INTERRUPTED') return 'interrupted'
  return 'idle'
}

export default function VoiceExperience() {
  const [snapshot, setSnapshot] = useState(INITIAL_SNAPSHOT)
  const [setupError, setSetupError] = useState('')
  const coordinatorRef = useRef<WakeWordSessionCoordinator | null>(null)

  useEffect(() => {
    let disposed = false

    try {
      const controller = new VoiceSessionController({
        activationPrompt: 'VIA ativada. Estou ouvindo.',
        speak: speakWithBrowser,
        listen: listenToSpeech,
        processRequest: async ({ transcript }) => ({
          response: `Recebi sua solicitação: ${transcript}. O agente conversacional generativo ainda será integrado na próxima etapa.`,
        }),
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
            setSnapshot((current) => ({ ...current, voiceState }))
          }
        },
      })

      const coordinator = new WakeWordSessionCoordinator({
        detector: createPorcupineWakeWordDetector(),
        controller,
        feedback: { playActivation: async () => undefined },
        onChange: (nextSnapshot) => {
          if (!disposed) setSnapshot(nextSnapshot)
        },
      })

      coordinatorRef.current = coordinator

      return () => {
        disposed = true
        coordinatorRef.current = null
        void coordinator.dispose()
      }
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : 'Não foi possível preparar o modo de ativação por voz.'

      queueMicrotask(() => {
        if (!disposed) setSetupError(message)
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
    setSnapshot(coordinator.getSnapshot())
  }

  const active =
    snapshot.status === 'starting' ||
    snapshot.status === 'waiting_for_wake_word' ||
    snapshot.status === 'activating' ||
    snapshot.status === 'conversation'

  const statusText = setupError || snapshot.error?.message || describeVoiceState(snapshot)

  return (
    <section className="voice-experience" aria-labelledby="voice-experience-title">
      <div className="voice-experience__copy">
        <p className="section-kicker">03 / AGENTE DE VOZ</p>
        <h2 id="voice-experience-title">Converse com o VIA.</h2>
        <p>
          Ative o modo de voz e diga “VIA”. O microfone só será solicitado
          quando você iniciar esta experiência.
        </p>
        <div className="voice-experience__controls">
          {!active ? (
            <button type="button" className="action-button" onClick={() => void handleStart()}>
              Ativar palavra VIA
            </button>
          ) : (
            <button type="button" className="action-button action-button--secondary" onClick={() => void handleStop()}>
              Desativar modo de voz
            </button>
          )}
        </div>
        <p className="voice-experience__status" role="status" aria-live="polite">
          {statusText}
        </p>
        {setupError && (
          <p className="voice-experience__hint">
            Verifique a chave Picovoice e os modelos .ppn/.pv descritos em docs/porcupine-setup.md.
          </p>
        )}
        <p className="voice-experience__hint">
          Nesta etapa, a ativação e os estados de voz estão conectados. As respostas generativas e as ferramentas serão integradas nas próximas etapas.
        </p>
      </div>

      <div className={`voice-orb voice-orb--${orbMode(snapshot)}`} aria-hidden="true">
        <span className="voice-orb__halo voice-orb__halo--outer" />
        <span className="voice-orb__halo voice-orb__halo--inner" />
        <span className="voice-orb__core">
          <span className="voice-orb__shine" />
        </span>
      </div>
    </section>
  )
}
