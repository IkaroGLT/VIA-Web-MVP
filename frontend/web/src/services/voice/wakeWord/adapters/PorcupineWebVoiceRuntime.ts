import {
  PorcupineWorker,
} from '@picovoice/porcupine-web'
import {
  WebVoiceProcessor,
} from '@picovoice/web-voice-processor'
import type {
  PorcupineHandle,
  PorcupineRuntime,
} from './PorcupineWakeWordDetector.ts'

type PorcupineWorkerHandle = Awaited<
  ReturnType<typeof PorcupineWorker.create>
>

/**
 * Implementação concreta da fronteira do SDK Picovoice.
 * Mantém Porcupine e o processador de microfone fora do controlador VIA-12.
 */
export class PorcupineWebVoiceRuntime implements PorcupineRuntime {
  async create(
    config: Parameters<PorcupineRuntime['create']>[0],
    onDetection: (label: string) => void,
    onError: (error: unknown) => void,
  ): Promise<PorcupineHandle> {
    const keyword = {
      publicPath: config.keyword.publicPath,
      label: config.keyword.label,
      ...(config.keyword.sensitivity === undefined
        ? {}
        : { sensitivity: config.keyword.sensitivity }),
    }

    const model = {
      publicPath: config.model.publicPath,
    }

    const worker = await PorcupineWorker.create(
      config.accessKey,
      [keyword],
      (detection) => onDetection(detection.label),
      model,
      {
        processErrorCallback: onError,
      },
    )

    return worker as PorcupineWorkerHandle
  }

  async subscribe(handle: PorcupineHandle): Promise<void> {
    await WebVoiceProcessor.subscribe(
      handle as PorcupineWorkerHandle,
    )
  }

  async unsubscribe(handle: PorcupineHandle): Promise<void> {
    await WebVoiceProcessor.unsubscribe(
      handle as PorcupineWorkerHandle,
    )
  }
}
