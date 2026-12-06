
import * as ort from 'onnxruntime-web/wasm'

import { HeedInferenceEngine } from '../heed/HeedInferenceEngine.ts'

import type { HeedSnapshot } from '../heed/HeedInferenceEngine.ts'

import type {
  WakeWordDetection,
  WakeWordDetector,
  WakeWordError,
} from '../wakeWordTypes.ts'

const MODEL_PATH = '/models/wake.browser.onnx'
const AUDIO_BUFFER_SIZE = 4096

export interface HeedWakeWordDetectorConfig {
  modelPath?: string
  audioBufferSize?: number
}

interface HeedEngine {
  pushAudio(audio: Float32Array): void
  stop(): Promise<void>
}

export interface HeedWakeWordDetectorDependencies {
  createSession?: (
    modelPath: string,
  ) => Promise<ort.InferenceSession>

  getUserMedia?: (
    constraints: MediaStreamConstraints,
  ) => Promise<MediaStream>

  createAudioContext?: () => AudioContext

  createEngine?: (
    session: ort.InferenceSession,
    sampleRate: number,
    onSnapshot: (snapshot: HeedSnapshot) => void,
    onDetection: () => void,
    onError: (cause: unknown) => void,
  ) => HeedEngine
}

export class HeedWakeWordDetector implements WakeWordDetector {
  private readonly config: Required<HeedWakeWordDetectorConfig>

  private readonly dependencies: Required<HeedWakeWordDetectorDependencies>

  private session: ort.InferenceSession | null = null

  private sessionPromise: Promise<ort.InferenceSession> | null = null

  private engine: HeedEngine | null = null

  private stream: MediaStream | null = null

  private audioContext: AudioContext | null = null

  private source: MediaStreamAudioSourceNode | null = null

  private processor: ScriptProcessorNode | null = null

  private gain: GainNode | null = null

  private listening = false

  private disposed = false

  private starting: Promise<void> | null = null

  private readonly detectionListeners = new Set<
    (detection: WakeWordDetection) => void
  >()

  private readonly errorListeners = new Set<
    (error: WakeWordError) => void
  >()

  constructor(
    config: HeedWakeWordDetectorConfig = {},
    dependencies: HeedWakeWordDetectorDependencies = {},
  ) {
    this.config = {
      modelPath: config.modelPath ?? MODEL_PATH,
      audioBufferSize:
        config.audioBufferSize ?? AUDIO_BUFFER_SIZE,
    }

    this.dependencies = {
      createSession:
        dependencies.createSession ??
        (async (modelPath) => {
          ort.env.wasm.numThreads = 1

          return ort.InferenceSession.create(modelPath, {
            executionProviders: ['wasm'],
            graphOptimizationLevel: 'all',
          })
        }),

      getUserMedia:
        dependencies.getUserMedia ??
        ((constraints) => {
          if (!navigator.mediaDevices?.getUserMedia) {
            throw new DOMException(
              'O navegador não oferece suporte ao acesso ao microfone.',
              'NotSupportedError',
            )
          }

          return navigator.mediaDevices.getUserMedia(constraints)
        }),

      createAudioContext:
        dependencies.createAudioContext ??
        (() => {
          if (typeof AudioContext === 'undefined') {
            throw new DOMException(
              'O navegador não oferece suporte ao processamento de áudio.',
              'NotSupportedError',
            )
          }

          return new AudioContext()
        }),

      createEngine:
        dependencies.createEngine ??
        ((
          session,
          sampleRate,
          onSnapshot,
          onDetection,
          onError,
        ) =>
          new HeedInferenceEngine(
            session,
            sampleRate,
            onSnapshot,
            onDetection,
            onError,
          )),
    }
  }

  async start(): Promise<void> {
    if (this.disposed) {
      throw new Error('O detector HEED já foi encerrado.')
    }

    if (this.listening) {
      return
    }

    if (this.starting) {
      return this.starting
    }

    this.starting = this.startInternal().finally(() => {
      this.starting = null
    })

    return this.starting
  }

  private async startInternal(): Promise<void> {
    try {
      // O modelo é carregado antes de solicitar o microfone.
      const session = await this.getSession()

      if (this.disposed) {
        return
      }

      const stream = await this.dependencies.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        video: false,
      })

      this.stream = stream

      if (this.disposed) {
        await this.cleanupAudio()
        return
      }

      const audioContext =
        this.dependencies.createAudioContext()

      this.audioContext = audioContext

      if (audioContext.state === 'closed') {
        throw new Error(
          'Não foi possível inicializar o contexto de áudio.',
        )
      }

      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      const source =
        audioContext.createMediaStreamSource(stream)

      this.source = source

      const processor =
        audioContext.createScriptProcessor(
          this.config.audioBufferSize,
          1,
          1,
        )

      this.processor = processor

      const gain = audioContext.createGain()

      this.gain = gain

      // Mantém o processamento ativo sem reproduzir o microfone.
      gain.gain.value = 0

      const engine = this.dependencies.createEngine(
        session,
        audioContext.sampleRate,
        () => {
          // Reservado para diagnósticos.
        },
        () => {
          queueMicrotask(() => {
            if (!this.listening || this.disposed) {
              return
            }

            this.emitDetection({
              label: 'VIA',
              detectedAt: Date.now(),
            })
          })
        },
        (cause) => {
          this.emitError(
            this.toWakeWordError(
              cause,
              'processing_failed',
            ),
          )
        },
      )

      this.engine = engine

      processor.onaudioprocess = (
        event: AudioProcessingEvent,
      ) => {
        if (!this.listening || this.disposed) {
          return
        }

        try {
          const input =
            event.inputBuffer.getChannelData(0)

          engine.pushAudio(input)
        } catch (cause) {
          this.emitError(
            this.toWakeWordError(
              cause,
              'processing_failed',
            ),
          )
        }
      }

      source.connect(processor)
      processor.connect(gain)
      gain.connect(audioContext.destination)

      this.listening = true
    } catch (cause) {
      const error = this.toWakeWordError(
        cause,
        'initialization_failed',
      )

      this.emitError(error)

      await this.cleanupAudio()

      throw cause
    }
  }

  private async getSession(): Promise<ort.InferenceSession> {
    if (this.session) {
      return this.session
    }

    if (!this.sessionPromise) {
      this.sessionPromise = this.loadSession().catch(
        (cause) => {
          this.sessionPromise = null
          throw cause
        },
      )
    }

    return this.sessionPromise
  }

  private async loadSession(): Promise<ort.InferenceSession> {
    const session =
      await this.dependencies.createSession(
        this.config.modelPath,
      )

    if (this.disposed) {
      await session.release()

      throw new Error(
        'O detector HEED foi encerrado durante o carregamento do modelo.',
      )
    }

    this.session = session

    return session
  }

  async stop(): Promise<void> {
    // Aguarda uma eventual inicialização antes de liberar o áudio.
    if (this.starting) {
      await this.starting.catch(() => undefined)
    }

    await this.cleanupAudio()
  }

  private async cleanupAudio(): Promise<void> {
    this.listening = false

    const processor = this.processor
    const source = this.source
    const gain = this.gain
    const audioContext = this.audioContext
    const stream = this.stream
    const engine = this.engine

    this.processor = null
    this.source = null
    this.gain = null
    this.audioContext = null
    this.stream = null
    this.engine = null

    if (processor) {
      processor.onaudioprocess = null

      try {
        processor.disconnect()
      } catch {
        // O nó já pode estar desconectado.
      }
    }

    try {
      source?.disconnect()
    } catch {
      // O nó já pode estar desconectado.
    }

    try {
      gain?.disconnect()
    } catch {
      // O nó já pode estar desconectado.
    }

    // Uma falha na engine não deve impedir a liberação do microfone.
    if (engine) {
      try {
        await engine.stop()
      } catch (cause) {
        console.error(
          'HEED V2: falha ao encerrar o mecanismo de inferência.',
          cause,
        )
      }
    }

    stream?.getTracks().forEach((track) => {
      try {
        track.stop()
      } catch {
        // Continua liberando os demais recursos.
      }
    })

    if (audioContext && audioContext.state !== 'closed') {
      await audioContext.close().catch(() => undefined)
    }
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return
    }

    this.disposed = true

    await this.stop()

    const session = this.session

    this.session = null
    this.sessionPromise = null

    if (session) {
      await session.release()
    }

    this.detectionListeners.clear()
    this.errorListeners.clear()
  }

  onDetection(
    listener: (detection: WakeWordDetection) => void,
  ): () => void {
    this.detectionListeners.add(listener)

    return () => {
      this.detectionListeners.delete(listener)
    }
  }

  onError(
    listener: (error: WakeWordError) => void,
  ): () => void {
    this.errorListeners.add(listener)

    return () => {
      this.errorListeners.delete(listener)
    }
  }

  private emitDetection(
    detection: WakeWordDetection,
  ): void {
    for (const listener of this.detectionListeners) {
      try {
        listener(detection)
      } catch (cause) {
        console.error(
          'HEED V2: erro em um listener de detecção.',
          cause,
        )
      }
    }
  }

  private emitError(error: WakeWordError): void {
    for (const listener of this.errorListeners) {
      try {
        listener(error)
      } catch (cause) {
        console.error(
          'HEED V2: erro em um listener de falha.',
          cause,
        )
      }
    }
  }

  private toWakeWordError(
    cause: unknown,
    fallback: WakeWordError['code'],
  ): WakeWordError {
    const message =
      cause instanceof Error
        ? cause.message
        : 'Ocorreu um erro no detector HEED.'

    const errorName =
      typeof DOMException !== 'undefined' &&
      cause instanceof DOMException
        ? cause.name
        : ''

    const normalizedMessage = message.toLowerCase()

    let code: WakeWordError['code'] = fallback

    if (
      errorName === 'NotAllowedError' ||
      errorName === 'PermissionDeniedError' ||
      normalizedMessage.includes('permission denied')
    ) {
      code = 'microphone_denied'
    } else if (
      errorName === 'NotSupportedError' ||
      errorName === 'SecurityError' ||
      normalizedMessage.includes('not supported')
    ) {
      code = 'not_supported'
    }

    return {
      code,
      message,
      cause,
    }
  }
}
