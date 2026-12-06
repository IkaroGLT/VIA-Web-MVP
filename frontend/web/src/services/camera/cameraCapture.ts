/**
 * Captura de foto sem tela e sem toque (VIA-17).
 *
 * Abre a câmera traseira, espera a exposição se ajustar, tira uma foto,
 * comprime em JPEG dentro do limite do backend e desliga a câmera.
 * A câmera fica ligada só durante a captura.
 */

import {
  analyzeImageQuality,
  type ImageQualityReport,
} from './imageQuality.ts'

const MAX_DIMENSION = 1024
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
/** Tempo para o foco e a exposição automática se ajustarem. */
const WARM_UP_MS = 800
const VIDEO_READY_TIMEOUT_MS = 8_000

export type CaptureFailureReason =
  | 'not_supported'
  | 'permission_denied'
  | 'not_found'
  | 'in_use'
  | 'capture_failed'

export type CaptureResult =
  | {
      ok: true
      imageBase64: string
      mimeType: 'image/jpeg'
      quality: ImageQualityReport
    }
  | {
      ok: false
      reason: CaptureFailureReason
    }

export type CaptureImage = (signal: AbortSignal) => Promise<CaptureResult>

function abortError(): DOMException {
  return new DOMException('Captura cancelada.', 'AbortError')
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError()
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)

    const onAbort = () => {
      clearTimeout(timer)
      reject(abortError())
    }

    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function mapMediaError(error: unknown): CaptureFailureReason {
  const name = error instanceof DOMException || error instanceof Error ? error.name : ''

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

function waitForVideo(video: HTMLVideoElement, signal: AbortSignal): Promise<void> {
  if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0) {
    return Promise.resolve()
  }

  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      video.removeEventListener('loadeddata', onReady)
      signal.removeEventListener('abort', onAbort)
    }

    const onReady = () => {
      cleanup()
      resolve()
    }

    const onAbort = () => {
      cleanup()
      reject(abortError())
    }

    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('A câmera não enviou imagem a tempo.'))
    }, VIDEO_READY_TIMEOUT_MS)

    video.addEventListener('loadeddata', onReady)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function canvasToJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality))
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  const chunk = 0x8000

  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk))
  }

  return btoa(binary)
}

/** Mede o brilho numa versão reduzida da foto, que é suficiente e rápida. */
function measureQuality(source: HTMLCanvasElement): ImageQualityReport {
  const sample = document.createElement('canvas')
  sample.width = 64
  sample.height = 64

  const context = sample.getContext('2d', { willReadFrequently: true })

  if (!context) return { meanLuminance: 128 }

  context.drawImage(source, 0, 0, sample.width, sample.height)
  return analyzeImageQuality(context.getImageData(0, 0, sample.width, sample.height).data)
}

export const captureStillImage: CaptureImage = async (signal) => {
  throwIfAborted(signal)

  if (!navigator.mediaDevices?.getUserMedia) {
    return { ok: false, reason: 'not_supported' }
  }

  let stream: MediaStream | null = null
  const video = document.createElement('video')

  try {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      })
    } catch (error) {
      return { ok: false, reason: mapMediaError(error) }
    }

    throwIfAborted(signal)

    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    await video.play()
    await waitForVideo(video, signal)
    await delay(WARM_UP_MS, signal)

    const scale = Math.min(1, MAX_DIMENSION / Math.max(video.videoWidth, video.videoHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))

    const context = canvas.getContext('2d')

    if (!context) {
      return { ok: false, reason: 'capture_failed' }
    }

    context.drawImage(video, 0, 0, canvas.width, canvas.height)

    // A câmera pode ser desligada assim que a foto está no canvas.
    stream.getTracks().forEach((track) => track.stop())

    const quality = measureQuality(canvas)

    let jpegQuality = 0.82
    let blob = await canvasToJpeg(canvas, jpegQuality)

    while (blob && blob.size > MAX_IMAGE_BYTES && jpegQuality > 0.4) {
      jpegQuality -= 0.12
      blob = await canvasToJpeg(canvas, jpegQuality)
    }

    if (!blob || blob.size > MAX_IMAGE_BYTES) {
      return { ok: false, reason: 'capture_failed' }
    }

    throwIfAborted(signal)

    return {
      ok: true,
      imageBase64: await blobToBase64(blob),
      mimeType: 'image/jpeg',
      quality,
    }
  } catch (error) {
    if (signal.aborted) throw abortError()
    console.warn('[VIA] Falha na captura automática.', error)
    return { ok: false, reason: 'capture_failed' }
  } finally {
    stream?.getTracks().forEach((track) => track.stop())
    video.srcObject = null
  }
}
