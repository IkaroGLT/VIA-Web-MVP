import {
  PorcupineWakeWordDetector,
} from './adapters/PorcupineWakeWordDetector.ts'
import {
  PorcupineWebVoiceRuntime,
} from './adapters/PorcupineWebVoiceRuntime.ts'

/**
 * Monta o detector real sem iniciar o microfone.
 * A captura só começa quando o coordenador chamar start().
 */
export function createPorcupineWakeWordDetector(): PorcupineWakeWordDetector {
  const accessKey = import.meta.env.VITE_PICOVOICE_ACCESS_KEY?.trim()
  const keywordPath =
    import.meta.env.VITE_PORCUPINE_KEYWORD_PATH?.trim() ||
    '/models/via.ppn'
  const modelPath =
    import.meta.env.VITE_PORCUPINE_MODEL_PATH?.trim() ||
    '/models/porcupine_params_pt.pv'

  if (!accessKey) {
    throw new Error(
      'Configure VITE_PICOVOICE_ACCESS_KEY antes de iniciar a ativação por voz.',
    )
  }

  return new PorcupineWakeWordDetector(
    new PorcupineWebVoiceRuntime(),
    {
      accessKey,
      keyword: {
        publicPath: keywordPath,
        label: 'VIA',
      },
      model: {
        publicPath: modelPath,
      },
    },
  )
}
