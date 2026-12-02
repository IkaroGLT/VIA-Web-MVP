import type { VoiceState } from '../voiceMachine.ts'

export type WakeWordDetectorStatus =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'stopping'
  | 'error'
  | 'disposed'

export type WakeWordCoordinatorStatus =
  | 'stopped'
  | 'starting'
  | 'waiting_for_wake_word'
  | 'activating'
  | 'conversation'
  | 'recovering'
  | 'error'
  | 'disposed'

export type WakeWordErrorCode =
  | 'microphone_denied'
  | 'not_supported'
  | 'initialization_failed'
  | 'processing_failed'
  | 'unknown'

export interface WakeWordError {
  code: WakeWordErrorCode
  message: string
  cause?: unknown
}

export interface WakeWordDetection {
  label: string
  detectedAt: number
}

export interface WakeWordDetector {
  start(): Promise<void>
  stop(): Promise<void>
  dispose(): Promise<void>
  onDetection(listener: (detection: WakeWordDetection) => void): () => void
  onError(listener: (error: WakeWordError) => void): () => void
}

export interface WakeWordCoordinatorSnapshot {
  status: WakeWordCoordinatorStatus
  voiceState: VoiceState
  error?: WakeWordError
}
