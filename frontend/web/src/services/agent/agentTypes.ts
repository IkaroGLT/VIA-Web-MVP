/**
 * Tipos do contrato com o backend do agente
 * (docs/contrato-tecnico-integracao-via.md e backend/src/agent/agentTypes.ts).
 */

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  confirmationRequired: boolean
}

/** Resposta do backend já interpretada pelo cliente. */
export type AgentReply =
  | {
      kind: 'speak'
      type: 'final' | 'clarification'
      text: string
    }
  | {
      kind: 'tool'
      toolCall: AgentToolCall
    }

export type ToolResultPayload =
  | {
      sessionId: string
      toolCallId: string
      toolName: string
      status: 'completed'
      result: {
        imageBase64: string
        mimeType: 'image/jpeg'
      }
    }
  | {
      sessionId: string
      toolCallId: string
      toolName: string
      status: 'failed'
      error: {
        code: string
        message: string
      }
    }

/** Códigos de erro que o frontend sabe transformar em frase falada. */
export type AgentErrorCode =
  | 'OFFLINE'
  | 'NETWORK_ERROR'
  | 'CLIENT_TIMEOUT'
  | 'INVALID_RESPONSE'
  | 'INVALID_REQUEST'
  | 'SESSION_NOT_FOUND'
  | 'INVALID_TOOL_CALL'
  | 'IMAGE_TOO_LARGE'
  | 'INVALID_IMAGE'
  | 'AI_SERVICE_UNAVAILABLE'
  | 'AI_TIMEOUT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR'
  | 'UNKNOWN'

export class AgentClientError extends Error {
  readonly code: AgentErrorCode
  readonly retryable: boolean

  constructor(code: AgentErrorCode, message: string, retryable = false) {
    super(message)
    this.name = 'AgentClientError'
    this.code = code
    this.retryable = retryable
  }
}
