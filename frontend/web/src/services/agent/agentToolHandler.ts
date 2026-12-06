/**
 * Executa as ferramentas pedidas pelo agente (VIA-17).
 *
 * O frontend só executa ferramentas da lista abaixo, com os argumentos
 * esperados. Quando algo impede a execução, devolve uma frase para falar
 * no próprio celular, sem nova chamada ao backend.
 */

import type { CaptureImage } from '../camera/cameraCapture.ts'
import {
  CAPTURA,
  FALHA_CAMERA,
  FERRAMENTA_NAO_PERMITIDA,
  QUALIDADE,
} from './agentMessages.ts'
import type { AgentToolCall, ToolResultPayload } from './agentTypes.ts'

export const ALLOWED_TOOLS = ['capture_image'] as const

const CAPTURE_PURPOSES = new Set([
  'describe_surroundings',
  'read_text',
  'identify_object',
  'answer_question',
])

export interface ToolHandlerDependencies {
  capture: CaptureImage
  /** Fala uma frase e espera terminar. */
  announce: (text: string, signal: AbortSignal) => Promise<void>
  /** Fala uma frase sem esperar (ex.: "Analisando" enquanto a foto sobe). */
  announceInBackground?: (text: string) => void
  /** Pergunta sim ou não por voz. Sem esta função, a ação é recusada. */
  confirm?: (question: string, signal: AbortSignal) => Promise<boolean>
}

export type ToolOutcome =
  | { kind: 'send'; payload: ToolResultPayload }
  | { kind: 'speak'; text: string }

export function isAllowedToolCall(toolCall: AgentToolCall): boolean {
  if (!(ALLOWED_TOOLS as readonly string[]).includes(toolCall.name)) {
    return false
  }

  const purpose = toolCall.arguments.purpose

  return purpose === undefined || CAPTURE_PURPOSES.has(String(purpose))
}

export async function executeToolCall(
  toolCall: AgentToolCall,
  sessionId: string,
  deps: ToolHandlerDependencies,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  if (!isAllowedToolCall(toolCall)) {
    console.warn('[VIA] Ferramenta recusada pelo frontend.', toolCall.name)
    return { kind: 'speak', text: FERRAMENTA_NAO_PERMITIDA }
  }

  // Ação que o usuário não pediu explicitamente: confirma antes (contrato, 6.1).
  if (toolCall.confirmationRequired) {
    const accepted = deps.confirm
      ? await deps.confirm(CAPTURA.confirmar, signal)
      : false

    if (!accepted) {
      return { kind: 'speak', text: CAPTURA.recusada }
    }
  }

  await deps.announce(CAPTURA.inicio, signal)

  const capture = await deps.capture(signal)

  if (!capture.ok) {
    return { kind: 'speak', text: FALHA_CAMERA[capture.reason] }
  }

  if (capture.quality.issue) {
    return { kind: 'speak', text: QUALIDADE[capture.quality.issue] }
  }

  deps.announceInBackground?.(CAPTURA.concluida)

  return {
    kind: 'send',
    payload: {
      sessionId,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      status: 'completed',
      result: {
        imageBase64: capture.imageBase64,
        mimeType: capture.mimeType,
      },
    },
  }
}
