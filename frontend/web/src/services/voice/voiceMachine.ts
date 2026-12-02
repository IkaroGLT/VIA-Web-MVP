
/**
 * Máquina de estados da sessão de voz do VIA (VIA-12).
 *
 * Este módulo valida transições e permanece independente de React e das APIs
 * do navegador. Os efeitos concretos são responsabilidade dos adaptadores.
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
  'FOLLOW_UP_REQUIRED',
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

type TransitionTable = Record<
  VoiceState,
  Partial<Record<VoiceEvent, VoiceState>>
>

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
    FOLLOW_UP_REQUIRED: 'SPEAKING',
    SILENCE_TIMEOUT: 'STANDBY',
    RETURN_TO_STANDBY: 'STANDBY',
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
 * Aplica um evento ou o rejeita sem alterar o estado atual.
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

/**
 * Lista os eventos permitidos no estado informado.
 */
export function getAllowedVoiceEvents(
  currentState: VoiceState,
): VoiceEvent[] {
  return Object.keys(TRANSITIONS[currentState]) as VoiceEvent[]
}

/**
 * CLOSED é terminal: nenhum evento pode reabrir a sessão.
 */
export function isVoiceSessionClosed(state: VoiceState): boolean {
  return state === 'CLOSED'
}
