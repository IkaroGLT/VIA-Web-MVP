/**
 * Máquina de estados da sessão de voz do VIA (VIA-12).
 *
 * Este módulo é intencionalmente independente de React e das APIs do navegador.
 * Ele apenas valida transições; efeitos como microfone, síntese de voz e câmera
 * continuam sendo responsabilidade dos serviços que serão conectados depois.
 */

export const VOICE_STATES = [
  'INITIALIZING',
  'STANDBY',
  'ACTIVATING',
  'LISTENING',
  'PROCESSING',
  'EXECUTING_TOOL',
  'SPEAKING',
  'INTERRUPTED',
  'RECOVERING',
  'CLOSED',
] as const

export type VoiceState = (typeof VOICE_STATES)[number]

export const VOICE_EVENTS = [
  'INITIALIZATION_SUCCEEDED',
  'ACTIVATION_REQUESTED',
  'ACTIVATION_CONFIRMED',
  'REQUEST_RECEIVED',
  'TOOL_REQUIRED',
  'TOOL_COMPLETED',
  'RESPONSE_READY',
  'SPEECH_FINISHED',
  'SILENCE_TIMEOUT',
  'INTERRUPT',
  'RESUME_LISTENING',
  'RETURN_TO_STANDBY',
  'FAILURE',
  'RECOVERY_SUCCEEDED',
  'RETRY',
  'CLOSE_SESSION',
] as const

export type VoiceEvent = (typeof VOICE_EVENTS)[number]

export interface VoiceTransition {
  state: VoiceState
  accepted: boolean
  previousState: VoiceState
  event: VoiceEvent
}

type TransitionTable = Record<VoiceState, Partial<Record<VoiceEvent, VoiceState>>>

const TRANSITIONS: TransitionTable = {
  INITIALIZING: {
    INITIALIZATION_SUCCEEDED: 'STANDBY',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  STANDBY: {
    ACTIVATION_REQUESTED: 'ACTIVATING',
    CLOSE_SESSION: 'CLOSED',
  },
  ACTIVATING: {
    ACTIVATION_CONFIRMED: 'LISTENING',
    INTERRUPT: 'INTERRUPTED',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  LISTENING: {
    REQUEST_RECEIVED: 'PROCESSING',
    SILENCE_TIMEOUT: 'STANDBY',
    INTERRUPT: 'INTERRUPTED',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  PROCESSING: {
    TOOL_REQUIRED: 'EXECUTING_TOOL',
    RESPONSE_READY: 'SPEAKING',
    INTERRUPT: 'INTERRUPTED',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  EXECUTING_TOOL: {
    TOOL_COMPLETED: 'PROCESSING',
    RESPONSE_READY: 'SPEAKING',
    INTERRUPT: 'INTERRUPTED',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  SPEAKING: {
    SPEECH_FINISHED: 'LISTENING',
    INTERRUPT: 'INTERRUPTED',
    FAILURE: 'RECOVERING',
    CLOSE_SESSION: 'CLOSED',
  },
  INTERRUPTED: {
    RESUME_LISTENING: 'LISTENING',
    RETURN_TO_STANDBY: 'STANDBY',
    CLOSE_SESSION: 'CLOSED',
  },
  RECOVERING: {
    RECOVERY_SUCCEEDED: 'STANDBY',
    RETRY: 'INITIALIZING',
    CLOSE_SESSION: 'CLOSED',
  },
  CLOSED: {},
}

/**
 * Tenta aplicar um evento à sessão.
 * Eventos não permitidos são rejeitados sem alterar o estado atual.
 */
export function transitionVoiceState(
  currentState: VoiceState,
  event: VoiceEvent,
): VoiceTransition {
  const nextState = TRANSITIONS[currentState][event]

  if (!nextState) {
    return {
      state: currentState,
      accepted: false,
      previousState: currentState,
      event,
    }
  }

  return {
    state: nextState,
    accepted: true,
    previousState: currentState,
    event,
  }
}

/** Lista os eventos que podem ser aplicados ao estado atual. */
export function getAllowedVoiceEvents(currentState: VoiceState): VoiceEvent[] {
  return Object.keys(TRANSITIONS[currentState]) as VoiceEvent[]
}

/** Estado terminal: depois de CLOSED, nenhum evento pode reabrir a sessão. */
export function isVoiceSessionClosed(state: VoiceState): boolean {
  return state === 'CLOSED'
}
