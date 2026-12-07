/**
 * Captura de foto sob demanda, sem tela e sem toque (VIA-17 e VIA-18).
 *
 * Abre a câmera traseira só quando o agente pede uma foto, espera a
 * exposição se ajustar, tira a foto, comprime em JPEG dentro do limite
 * do backend e desliga a câmera. Usada quando a câmera da tela
 * (CameraCapture.tsx) está desligada.
 *
 * Os erros carregam uma frase pronta para o usuário: o executor de
 * ferramentas a envia ao agente, que a explica por voz.
 */

import {
  analyzeImageQuality,
  type ImageQualityIssue,
  type ImageQualityReport,
} from './imageQuality.ts'

const MAX_DIMENSION = 1024
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024
/** Tempo para o foco e a exposição automática se ajustarem. */
const WARM_UP_MS = 800
const VIDEO_READY_TIMEOUT_MS = 8_000

export type CaptureFailureReason =
  | 'not_supported'
  | 'permission_denied'
  | 'not_found'
  | 'in_use'
  | 'capture_failed'
  | ImageQualityIssue

export const CAPTURE_FAILURE_MESSAGES: Record<CaptureFailureReason, string> = {
  permission_denied:
    'Não tenho permissão para usar a câmera. Peça ajuda para liberar a câmera nas configurações do navegador.',
  not_supported: 'A câmera não funciona neste navegador.',
  not_found: 'Não encontrei uma câmera neste aparelho.',
  in_use:
    'A câmera está ocupada por outro aplicativo. Feche o outro aplicativo e peça de novo.',
  capture_failed: 'Não consegui tirar a foto. Peça de novo.',
  too_dark:
    'A foto ficou muito escura. Procure um lugar com mais luz e peça de novo.',
  too_bright:
    'A foto ficou clara demais. Afaste o celular da luz forte e peça de novo.',
}

export class CameraCaptureError extends Error {
  readonly reason: CaptureFailureReason

  constructor(reason: CaptureFailureReason) {
    super(CAPTURE_FAILURE_MESSAGES[reason])
    this.name = 'CameraCaptureError'
    this.reason = reason
  }
}

function abortError(): DOMException {
  return new DOMException('Captura cancelada.', 'AbortError')
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw abortError()
}

/** Traduz os erros do getUserMedia para um motivo conhecido. */
export function mapMediaError(error: unknown): CaptureFailureReason {
  const name =
    error instanceof DOMException || error instanceof Error ? error.name : ''

  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'permission_denied'
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'not_found'
    case 'NotReadableError':
    case 'AbortError':
      return 'in_use'
    default:
      return 'capture_failed'
  }
}

/**
 * Espera uma promessa, mas desiste se o pedido for cancelado.
 * Se ela terminar depois do cancelamento, entrega o valor a onLate
 * (usado para desligar uma câmera liberada tarde demais).
 */
function untilAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  onLate?: (value: T) => void,
): Promise<T> {
  if (!signal) return promise

  return new Promise<T>((resolve, reject) => {
    let settled = false

    const onAbort = () => {
      if (settled) return
      settled = true
      reject(abortError())
    }

    if (signal.aborted) {
      onAbort()
    } else {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)

        if (settled) {
          onLate?.(value)
          return
        }

        settled = true
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)

        if (settled) return

        settled = true
        reject(error)
      },
    )
  })
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return untilAborted(
    new Promise((resolve) => setTimeout(resolve, ms)),
    signal,
  )
}

function waitForVideo(
  video: HTMLVideoElement,
  signal?: AbortSignal,
): Promise<void> {
  if (
    video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
    video.videoWidth > 0
  ) {
    return Promise.resolve()
  }

  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      video.removeEventListener('loadeddata', onReady)
      reject(new CameraCaptureError('capture_failed'))
    }, VIDEO_READY_TIMEOUT_MS)

    const onReady = () => {
      clearTimeout(timer)
      resolve()
    }

    video.addEventListener('loadeddata', onReady, { once: true })
  })

  return untilAborted(ready, signal)
}

export type EncodeJpeg = (
  scale: number,
  quality: number,
) => Promise<Blob | null>

const JPEG_QUALITIES = [0.82, 0.7, 0.58, 0.46]
const SCALES = [1, 0.75, 0.5, 0.35]

/**
 * Comprime até caber no limite: primeiro baixa a qualidade JPEG e,
 * se ainda não couber, reduz também as dimensões.
 */
export async function encodeWithinLimit(
  encode: EncodeJpeg,
  maxBytes = MAX_IMAGE_BYTES,
): Promise<Blob | null> {
  for (const scale of SCALES) {
    for (const quality of JPEG_QUALITIES) {
      const blob = await encode(scale, quality)

      if (blob && blob.size > 0 && blob.size <= maxBytes) {
        return blob
      }
    }
  }

  return null
}

function drawScaled(
  source: HTMLCanvasElement,
  scale: number,
): HTMLCanvasElement {
  if (scale === 1) return source

  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.width * scale))
  canvas.height = Math.max(1, Math.round(source.height * scale))
  canvas.getContext('2d')?.drawImage(source, 0, 0, canvas.width, canvas.height)

  return canvas
}

/** Mede o brilho numa versão reduzida da foto, que é suficiente e rápida. */
function measureQuality(source: HTMLCanvasElement): ImageQualityReport {
  const sample = document.createElement('canvas')
  sample.width = 64
  sample.height = 64

  const context = sample.getContext('2d', { willReadFrequently: true })

  if (!context) return { meanLuminance: 128 }

  context.drawImage(source, 0, 0, sample.width, sample.height)

  return analyzeImageQuality(
    context.getImageData(0, 0, sample.width, sample.height).data,
  )
}

function stopStream(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop())
}

/**
 * Liga a câmera traseira, tira uma foto JPEG e desliga a câmera.
 * Lança CameraCaptureError em falhas conhecidas e AbortError se cancelada.
 */
export async function captureStillImage(signal?: AbortSignal): Promise<File> {
  throwIfAborted(signal)

  if (!navigator.mediaDevices?.getUserMedia) {
    throw new CameraCaptureError('not_supported')
  }

  let stream: MediaStream | null = null
  const video = document.createElement('video')

  try {
    try {
      // O pedido de permissão pode ficar aberto: o cancelamento não espera
      // por ele, e uma câmera liberada depois é desligada na hora.
      stream = await untilAborted(
        navigator.mediaDevices.getUserMedia({
          audio: false,
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1920 },
            height: { ideal: 1080 },
          },
        }),
        signal,
        stopStream,
      )
    } catch (error) {
      if (signal?.aborted) throw abortError()
      throw new CameraCaptureError(mapMediaError(error))
    }

    video.muted = true
    video.playsInline = true
    video.srcObject = stream

    await untilAborted(video.play(), signal)
    await waitForVideo(video, signal)
    await delay(WARM_UP_MS, signal)

    const scale = Math.min(
      1,
      MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight),
    )
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))

    const context = canvas.getContext('2d')

    if (!context) {
      throw new CameraCaptureError('capture_failed')
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height)

    // A câmera pode ser desligada assim que a foto está no canvas.
    stopStream(stream)
    stream = null

    const quality = measureQuality(canvas)

    if (quality.issue) {
      throw new CameraCaptureError(quality.issue)
    }

    const blob = await encodeWithinLimit(
      (nextScale, jpegQuality) =>
        new Promise((resolve) =>
          drawScaled(canvas, nextScale).toBlob(
            resolve,
            'image/jpeg',
            jpegQuality,
          ),
        ),
    )

    if (!blob) {
      throw new CameraCaptureError('capture_failed')
    }

    throwIfAborted(signal)

    return new File([blob], 'via-captura.jpg', { type: 'image/jpeg' })
  } catch (error) {
    if (signal?.aborted) throw abortError()
    if (error instanceof CameraCaptureError) throw error

    console.warn('[VIA] Falha na captura automática.', error)
    throw new CameraCaptureError('capture_failed')
  } finally {
    stopStream(stream)
    video.srcObject = null
  }
}
