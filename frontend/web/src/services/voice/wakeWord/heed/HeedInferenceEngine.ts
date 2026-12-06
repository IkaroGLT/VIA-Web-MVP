
import * as ort from 'onnxruntime-web/wasm'

import { EnergyGate } from './audio/energyGate.ts'
import { HEED_FILTER_STAGES } from './audio/heedFilters.ts'
import { logMel } from './audio/logMel.ts'
import { peakNormalize } from './audio/peakNormalize.ts'
import { StreamingSincResampler } from './audio/streamingResampler.ts'
import { StreamingHighpass } from './audio/streamingHighpass.ts'

const SAMPLE_RATE = 16000
const WINDOW_SAMPLES = 16000
const HOP_SAMPLES = 1600

const DEFAULT_THRESHOLD = 0.737
const EMA_ALPHA = 0.5
const CONSECUTIVE_FRAMES = 2
const REFRACTORY_SECONDS = 0.7

export interface HeedSnapshot {
  probability: number | null
  ema: number
  threshold: number
  gatePassed: boolean | null
  gateReason: string
  rmsDbfs: number | null
  bandFraction: number | null
  latencyMs: number | null
  detections: number
  samplesReady: number
  message: string
}

type SnapshotCallback = (snapshot: HeedSnapshot) => void
type DetectionCallback = () => void
type ErrorCallback = (error: unknown) => void

export class HeedInferenceEngine {
  private readonly session: ort.InferenceSession
  private readonly inputName: string
  private readonly outputName: string
  private readonly resampler: StreamingSincResampler
  private readonly highpass: StreamingHighpass
  private readonly gate: EnergyGate

  private readonly onSnapshot: SnapshotCallback
  private readonly onDetection: DetectionCallback
  private readonly onError: ErrorCallback

  private readonly window = new Float32Array(WINDOW_SAMPLES)

  private pending = new Float32Array(0)
  private filledSamples = 0

  private ema = 0
  private aboveThreshold = 0
  private lastTrigger = Number.NEGATIVE_INFINITY
  private detections = 0

  private active = true
  private processing: Promise<void> | null = null

  private snapshot: HeedSnapshot = {
    probability: null,
    ema: 0,
    threshold: DEFAULT_THRESHOLD,
    gatePassed: null,
    gateReason: 'Aguardando áudio',
    rmsDbfs: null,
    bandFraction: null,
    latencyMs: null,
    detections: 0,
    samplesReady: 0,
    message: 'Aguardando áudio do microfone.',
  }

  constructor(
    session: ort.InferenceSession,
    sourceSampleRate: number,
    onSnapshot: SnapshotCallback,
    onDetection: DetectionCallback,
    onError: ErrorCallback,
  ) {
    this.session = session
    this.onSnapshot = onSnapshot
    this.onDetection = onDetection
    this.onError = onError

    const inputName = session.inputNames[0]
    const outputName = session.outputNames[0]

    if (!inputName || !outputName) {
      throw new Error(
        'O modelo ONNX não possui entrada ou saída válida.',
      )
    }

    this.inputName = inputName
    this.outputName = outputName

    this.resampler = new StreamingSincResampler(
      sourceSampleRate,
      SAMPLE_RATE,
    )

    this.highpass = new StreamingHighpass(
      HEED_FILTER_STAGES,
    )

    this.gate = new EnergyGate()

    this.publish()
  }

  pushAudio(input: Float32Array): void {
    if (!this.active || input.length === 0) {
      return
    }

    const resampled = this.resampler.process(input)

    if (resampled.length === 0) {
      return
    }

    const filtered = this.highpass.process(resampled)

    if (filtered.length === 0) {
      return
    }

    const combined = new Float32Array(
      this.pending.length + filtered.length,
    )

    combined.set(this.pending)
    combined.set(filtered, this.pending.length)

    this.pending = combined

    this.scheduleProcessing()
  }

  private scheduleProcessing(): void {
    if (!this.active || this.processing) {
      return
    }

    this.processing = this.pump()
      .catch((error: unknown) => {
        this.active = false

        try {
          this.onError(error)
        } catch (callbackError) {
          console.error(
            'HEED V2: falha ao comunicar erro de processamento.',
            callbackError,
          )
        }
      })
      .finally(() => {
        this.processing = null

        if (this.active && this.pending.length >= HOP_SAMPLES) {
          this.scheduleProcessing()
        }
      })
  }

  private async pump(): Promise<void> {
    while (this.active && this.pending.length >= HOP_SAMPLES) {
      const hop = this.pending.slice(0, HOP_SAMPLES)

      this.pending = this.pending.slice(HOP_SAMPLES)

      this.window.copyWithin(0, HOP_SAMPLES)

      this.window.set(
        hop,
        WINDOW_SAMPLES - HOP_SAMPLES,
      )

      this.filledSamples = Math.min(
        WINDOW_SAMPLES,
        this.filledSamples + HOP_SAMPLES,
      )

      if (this.filledSamples < WINDOW_SAMPLES) {
        this.snapshot = {
          ...this.snapshot,
          samplesReady: this.filledSamples,
          message: 'Preparando janela de áudio...',
        }

        this.publish()
        continue
      }

      await this.inferWindow()
    }
  }

  private async inferWindow(): Promise<void> {
    if (!this.active) {
      return
    }

    const gateResult = this.gate.process(this.window)
    const diagnostics = gateResult.diagnostics

    if (!gateResult.passed) {
      this.ema *= 1 - EMA_ALPHA
      this.aboveThreshold = 0

      this.snapshot = {
        ...this.snapshot,
        probability: 0,
        ema: this.ema,
        gatePassed: false,
        gateReason: diagnostics.reason,
        rmsDbfs: diagnostics.rms_dbfs,
        bandFraction: diagnostics.band_frac,
        latencyMs: 0,
        detections: this.detections,
        samplesReady: WINDOW_SAMPLES,
        message: 'Áudio rejeitado pelo Energy Gate.',
      }

      this.publish()
      return
    }

    const normalized = peakNormalize(this.window)
    const features = logMel(normalized)

    const tensor = new ort.Tensor(
      'float32',
      features,
      [1, 40, 101],
    )

    const startedAt = performance.now()

    const results = await this.session.run({
      [this.inputName]: tensor,
    })

    const latencyMs = performance.now() - startedAt

    if (!this.active) {
      return
    }

    const output = results[this.outputName]

    if (!output || output.data.length === 0) {
      throw new Error(
        'O modelo ONNX não retornou uma saída válida.',
      )
    }

    const logit = Number(output.data[0])

    if (!Number.isFinite(logit)) {
      throw new Error('O modelo retornou um logit inválido.')
    }

    const probability =
      logit >= 0
        ? 1 / (1 + Math.exp(-logit))
        : Math.exp(logit) / (1 + Math.exp(logit))

    if (!Number.isFinite(probability)) {
      throw new Error(
        'A probabilidade calculada é inválida.',
      )
    }

    this.ema =
      EMA_ALPHA * probability +
      (1 - EMA_ALPHA) * this.ema

    if (probability > DEFAULT_THRESHOLD) {
      this.aboveThreshold++
    } else {
      this.aboveThreshold = 0
    }

    const now = performance.now() / 1000

    if (
      this.aboveThreshold >= CONSECUTIVE_FRAMES &&
      now - this.lastTrigger >= REFRACTORY_SECONDS
    ) {
      this.detections++
      this.lastTrigger = now
      this.aboveThreshold = 0

      console.info('HEED V2: palavra VIA detectada.')

      this.onDetection()
    }

    this.snapshot = {
      probability,
      ema: this.ema,
      threshold: DEFAULT_THRESHOLD,
      gatePassed: true,
      gateReason: diagnostics.reason,
      rmsDbfs: diagnostics.rms_dbfs,
      bandFraction: diagnostics.band_frac,
      latencyMs,
      detections: this.detections,
      samplesReady: WINDOW_SAMPLES,
      message:
        this.detections > 0
          ? 'Monitorando áudio. Detecção registrada.'
          : 'Monitorando áudio do microfone.',
    }

    this.publish()
  }

  private publish(): void {
    this.onSnapshot({ ...this.snapshot })
  }

  async stop(): Promise<void> {
    this.active = false

    if (this.processing) {
      await this.processing
    }

    this.pending = new Float32Array(0)
  }
}
