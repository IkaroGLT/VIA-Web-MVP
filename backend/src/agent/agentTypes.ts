/**
 * Formatos do contrato técnico de integração (docs/contrato-tecnico-integracao-via.md).
 * O frontend deve espelhar estes tipos.
 */

export type AgentResponseType = 'final' | 'clarification'

export interface AgentToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  confirmationRequired: boolean
}

export type AgentSuccessBody =
  | {
      success: true
      sessionId: string
      status: 'completed'
      response: {
        type: AgentResponseType
        text: string
      }
    }
  | {
      success: true
      sessionId: string
      status: 'requires_tool'
      toolCall: AgentToolCall
    }
  | {
      success: true
      sessionId: string
      status: 'ended'
    }

export interface AgentErrorBody {
  success: false
  error: {
    code: string
    message: string
    retryable: boolean
  }
}

/** Erro com status HTTP e código do contrato. */
export class AgentError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryable = false,
  ) {
    super(message)
    this.name = 'AgentError'
  }
}

/** Entrada de POST /api/agent. */
export interface AgentMessageInput {
  sessionId: string
  message: string
}

/** Entrada de POST /api/agent/tool-result. */
export type ToolResultInput =
  | {
      sessionId: string
      toolCallId: string
      toolName: string
      status: 'completed'
      result: unknown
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
