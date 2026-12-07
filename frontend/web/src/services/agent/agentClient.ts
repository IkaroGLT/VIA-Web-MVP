
/**
 * Cliente HTTP do agente conversacional VIA.
 *
 * Centraliza a comunicação com:
 * POST /api/agent
 * POST /api/agent/tool-result
 * POST /api/agent/end
 */

const API_BASE_URL = (
  // "?." permite importar este módulo nos testes do Node, fora do Vite.
  import.meta.env?.VITE_API_BASE_URL ?? ''
).replace(/\/+$/, '')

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

export class AgentApiError extends Error {
  public readonly code: string
  public readonly retryable: boolean
  public readonly statusCode: number

  constructor(
    code: string,
    message: string,
    retryable: boolean,
    statusCode: number,
  ) {
    super(message)

    this.name = 'AgentApiError'
    this.code = code
    this.retryable = retryable
    this.statusCode = statusCode
  }
}

export type AgentToolResult =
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

async function postAgentRequest(
  endpoint: string,
  body: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<AgentSuccessBody> {
  let response: Response

  try {
    response = await fetch(`${API_BASE_URL}${endpoint}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error
    }

    throw new AgentApiError(
      'NETWORK_ERROR',
      'Não foi possível conectar ao agente VIA.',
      true,
      0,
    )
  }

  const payload = await response
    .json()
    .catch(() => null) as AgentSuccessBody | AgentErrorBody | null

  if (!response.ok) {
    const error = payload && 'error' in payload
      ? payload.error
      : undefined

    throw new AgentApiError(
      error?.code ?? 'INTERNAL_ERROR',
      error?.message ?? 'Não foi possível processar sua solicitação.',
      error?.retryable ?? response.status >= 500,
      response.status,
    )
  }

  if (!payload || !('success' in payload) || payload.success !== true) {
    throw new AgentApiError(
      'INVALID_RESPONSE',
      'O agente retornou uma resposta inválida.',
      false,
      response.status,
    )
  }

  return payload
}

/**
 * Envia uma mensagem ao agente.
 */
export function sendAgentMessage(
  sessionId: string,
  message: string,
  signal?: AbortSignal,
): Promise<AgentSuccessBody> {
  return postAgentRequest(
    '/api/agent',
    { sessionId, message },
    signal,
  )
}

/**
 * Devolve o resultado de uma ferramenta executada pelo frontend.
 */
export function sendAgentToolResult(
  result: AgentToolResult,
  signal?: AbortSignal,
): Promise<AgentSuccessBody> {
  return postAgentRequest(
    '/api/agent/tool-result',
    result,
    signal,
  )
}

/**
 * Solicita o encerramento da sessão no backend.
 */
export function endAgentSession(
  sessionId: string,
  signal?: AbortSignal,
): Promise<AgentSuccessBody> {
  return postAgentRequest(
    '/api/agent/end',
    { sessionId },
    signal,
  )
}
