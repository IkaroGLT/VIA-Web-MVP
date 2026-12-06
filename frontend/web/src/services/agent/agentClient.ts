/**
 * Cliente HTTP do agente do VIA (VIA-17).
 * Converte as respostas do backend em AgentReply e valida o formato recebido.
 */

import {
  AgentClientError,
  type AgentErrorCode,
  type AgentReply,
  type ToolResultPayload,
} from './agentTypes.ts'

/** O backend pode levar até duas chamadas ao Gemini por pedido. */
const MESSAGE_TIMEOUT_MS = 45_000
const TOOL_RESULT_TIMEOUT_MS = 65_000
const END_TIMEOUT_MS = 8_000

export interface AgentClient {
  sendMessage(
    sessionId: string,
    message: string,
    signal: AbortSignal,
  ): Promise<AgentReply>
  sendToolResult(
    payload: ToolResultPayload,
    signal: AbortSignal,
  ): Promise<AgentReply>
  endSession(sessionId: string): Promise<void>
}

export interface AgentClientOptions {
  baseUrl: string
  fetchImpl?: typeof fetch
  isOnline?: () => boolean
}

const KNOWN_CODES = new Set<AgentErrorCode>([
  'INVALID_REQUEST',
  'SESSION_NOT_FOUND',
  'INVALID_TOOL_CALL',
  'IMAGE_TOO_LARGE',
  'INVALID_IMAGE',
  'AI_SERVICE_UNAVAILABLE',
  'AI_TIMEOUT',
  'RATE_LIMITED',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_ERROR',
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Une o sinal da sessão com um tempo limite próprio. */
function withTimeout(signal: AbortSignal, ms: number) {
  const controller = new AbortController()
  let timedOut = false

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, ms)

  const forward = () => controller.abort()

  if (signal.aborted) {
    controller.abort()
  } else {
    signal.addEventListener('abort', forward, { once: true })
  }

  return {
    signal: controller.signal,
    didTimeOut: () => timedOut,
    dispose: () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', forward)
    },
  }
}

export function parseAgentReply(body: unknown): AgentReply {
  if (!isRecord(body) || body.success !== true) {
    throw new AgentClientError('INVALID_RESPONSE', 'Resposta inesperada do agente.')
  }

  if (body.status === 'completed' && isRecord(body.response)) {
    const { type, text } = body.response

    if (
      (type === 'final' || type === 'clarification') &&
      typeof text === 'string' &&
      text.trim()
    ) {
      return { kind: 'speak', type, text: text.trim() }
    }
  }

  if (body.status === 'requires_tool' && isRecord(body.toolCall)) {
    const { id, name, arguments: args, confirmationRequired } = body.toolCall

    if (typeof id === 'string' && id && typeof name === 'string' && name) {
      return {
        kind: 'tool',
        toolCall: {
          id,
          name,
          arguments: isRecord(args) ? args : {},
          // Na dúvida, pede confirmação.
          confirmationRequired: confirmationRequired !== false,
        },
      }
    }
  }

  throw new AgentClientError('INVALID_RESPONSE', 'Resposta inesperada do agente.')
}

function parseErrorBody(body: unknown, httpStatus: number): AgentClientError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : {}
  const rawCode = typeof error.code === 'string' ? error.code : ''

  // O /api/describe antigo usa nomes diferentes; aceita os dois.
  const aliases: Record<string, AgentErrorCode> = {
    AI_UNAVAILABLE: 'AI_SERVICE_UNAVAILABLE',
    RATE_LIMIT_EXCEEDED: 'RATE_LIMITED',
  }

  const code: AgentErrorCode =
    aliases[rawCode] ??
    (KNOWN_CODES.has(rawCode as AgentErrorCode)
      ? (rawCode as AgentErrorCode)
      : 'UNKNOWN')

  const retryable =
    typeof error.retryable === 'boolean'
      ? error.retryable
      : httpStatus >= 500 || httpStatus === 429

  return new AgentClientError(
    code,
    typeof error.message === 'string' ? error.message : `HTTP ${httpStatus}`,
    retryable,
  )
}

export function createAgentClient(options: AgentClientOptions): AgentClient {
  const baseUrl = options.baseUrl.replace(/\/+$/, '')
  const fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args))
  const isOnline =
    options.isOnline ??
    (() => typeof navigator === 'undefined' || navigator.onLine !== false)

  async function post(
    path: string,
    body: unknown,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!isOnline()) {
      throw new AgentClientError('OFFLINE', 'Sem conexão com a internet.', true)
    }

    const timeout = withTimeout(signal, timeoutMs)

    let response: Response

    try {
      response = await fetchImpl(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: timeout.signal,
      })
    } catch (cause) {
      if (signal.aborted) throw cause

      if (timeout.didTimeOut()) {
        throw new AgentClientError(
          'CLIENT_TIMEOUT',
          'O agente demorou demais para responder.',
          true,
        )
      }

      throw new AgentClientError(
        isOnline() ? 'NETWORK_ERROR' : 'OFFLINE',
        'Falha de conexão com o agente.',
        true,
      )
    } finally {
      timeout.dispose()
    }

    const parsed: unknown = await response.json().catch(() => null)

    if (!response.ok) {
      throw parseErrorBody(parsed, response.status)
    }

    return parsed
  }

  return {
    async sendMessage(sessionId, message, signal) {
      const body = await post(
        '/api/agent',
        { sessionId, message, locale: 'pt-BR' },
        signal,
        MESSAGE_TIMEOUT_MS,
      )

      return parseAgentReply(body)
    },

    async sendToolResult(payload, signal) {
      const body = await post(
        '/api/agent/tool-result',
        payload,
        signal,
        TOOL_RESULT_TIMEOUT_MS,
      )

      return parseAgentReply(body)
    },

    async endSession(sessionId) {
      try {
        await post(
          '/api/agent/end',
          { sessionId },
          new AbortController().signal,
          END_TIMEOUT_MS,
        )
      } catch {
        // Encerrar é melhor esforço: a sessão expira sozinha no backend.
      }
    },
  }
}
