
import { useEffect, useRef, useState } from 'react'

import { createAgentClient } from '../services/agent/agentClient'
import { createAgentConversation } from '../services/agent/agentConversation'
import { ORIENTACAO_INICIAL } from '../services/agent/agentMessages'
import { parseYesNo } from '../services/agent/localCommands'
import { captureStillImage } from '../services/camera/cameraCapture'
import { playEarcon, unlockEarcons } from '../services/voice/earcons'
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

/** Falado quando a sessão falha e volta à espera (VIA-18). Não cita "VIA" para não reativar a palavra-chave. */
const FALHA_SESSAO = 'Tive um problema e parei de ouvir. Pode me chamar de novo.'
const FALHA_ATIVACAO =
  'Não consegui ligar a escuta da palavra de ativação. Peça ajuda para verificar a permissão do microfone.'

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? ''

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
      // VIA-17: agente + captura automática pela câmera traseira.
      const conversation = createAgentConversation({
        client: createAgentClient({ baseUrl: API_BASE_URL }),
        capture: captureStillImage,
        announce: async (text, signal) => {
          await speakWithBrowser(text, signal)
        },
        announceInBackground: (text) => {
          void speakWithBrowser(text, new AbortController().signal)
        },
        confirm: async (question, signal) => {
          const asked = await speakWithBrowser(question, signal)
          if (!asked.terminou) return false

          const answer = await listenToSpeech(signal)
          return answer.ok && parseYesNo(answer.input.transcript) === 'sim'
        },
        onError: (error) => console.warn('[VIA] Falha no agente.', error),
      })

      const controller = new VoiceSessionController({
        activationPrompt: 'VIA ativada. Estou ouvindo.',
        speak: speakWithBrowser,
        listen: listenToSpeech,
        processRequest: (input, signal) =>
          conversation.processRequest(input, signal),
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
        onStateChange: (voiceState, previousState) => {
          // VIA-18: sons curtos para estados importantes.
          if (voiceState === 'LISTENING') void playEarcon('ouvindo')
          if (voiceState === 'PROCESSING' && previousState === 'LISTENING') {
            void playEarcon('processando')
          }

          // Conversa terminou: a próxima ativação começa um contexto novo.
          if (voiceState === 'STANDBY' && previousState !== 'INITIALIZING') {
            conversation.reset()
          }

          if (!disposed) {
            setSnapshot((current) => ({ ...current, voiceState }))
          }
        },
        onError: (error) => {
          console.warn('[VIA] Falha na sessão de voz.', error)
          // Todo erro precisa ser falado (VIA-18).
          void playEarcon('erro').then(() =>
            speakWithBrowser(FALHA_SESSAO, new AbortController().signal),
          )
        },
      })

      const coordinator = new WakeWordSessionCoordinator({
        detector: createPorcupineWakeWordDetector(),
        controller,
        feedback: { playActivation: () => playEarcon('ativacao') },
        onChange: (nextSnapshot) => {
          if (!disposed) setSnapshot(nextSnapshot)
        },
      })

      coordinatorRef.current = coordinator

      return () => {
        disposed = true
        coordinatorRef.current = null
        conversation.reset()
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
    // Precisa acontecer dentro do toque para o navegador liberar o áudio.
    unlockEarcons()

    try {
      // VIA-18: orientação inicial antes de começar a ouvir a palavra VIA.
      await speakWithBrowser(ORIENTACAO_INICIAL, new AbortController().signal)
      await coordinator.start()
      setSnapshot(coordinator.getSnapshot())
    } catch (error) {
      void speakWithBrowser(FALHA_ATIVACAO, new AbortController().signal)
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
          Depois de chamar, peça por exemplo “o que tem na minha frente?”: o VIA tira a foto sozinho. Diga “ajuda” para ouvir as opções e “encerrar” para terminar.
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
