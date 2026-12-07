import type {
  VercelRequest,
  VercelResponse,
} from '@vercel/node'

import { GeminiServiceError } from '../gemini.js'
import { getClientIp, guardJsonPost, readJsonBody } from '../http.js'
import { ApiInputError } from '../image-validation.js'
import {
  consumeRateLimit,
  RateLimitUnavailableError,
} from '../rate-limit.js'

import {
  createGeminiInteraction,
  type AgentDependencies,
} from './agentService.js'

import {
  AgentError,
  type AgentErrorBody,
  type AgentSuccessBody,
} from './agentTypes.js'

import {
  getSessionStore,
  SessionStoreUnavailableError,
} from './sessionStore.js'

function sendAgentError(
  res: VercelResponse,
  status: number,
  code: string,
  message: string,
  retryable = false,
) {
  const body: AgentErrorBody = {
    success: false,
    error: { code, message, retryable },
  }

  return res.status(status).json(body)
}

/**
 * Registra uma linha por requisição para medir latência (VIA-19).
 * Nunca registra texto, imagem, sessionId ou IP.
 */
function logRequestMetrics(
  req: VercelRequest,
  res: VercelResponse,
  totalMs: number,
  timing: { aiMs: number; aiCalls: number },
) {
  console.info('[VIA] métrica', {
    endpoint: (req.url ?? '').split('?')[0],
    status: res.statusCode,
    totalMs,
    aiMs: timing.aiMs,
    aiCalls: timing.aiCalls,
  })
}

/**
 * Executa um endpoint do agente com as verificações comuns
 * e converte qualquer falha no formato de erro do contrato.
 */
export async function runAgentEndpoint(
  req: VercelRequest,
  res: VercelResponse,
  maxRequestBytes: number,
  handle: (
    body: unknown,
    deps: AgentDependencies,
  ) => Promise<AgentSuccessBody>,
) {
  const proceed = guardJsonPost(
    req,
    res,
    maxRequestBytes,
    (status, code, message) => sendAgentError(res, status, code, message),
  )

  if (!proceed) {
    return
  }

  // VIA-19: métricas de tempo, sem nenhum conteúdo do usuário.
  const startedAt = Date.now()
  const timing = { aiMs: 0, aiCalls: 0 }

  try {
    const rateLimit = await consumeRateLimit(getClientIp(req), 'agent')

    if (!rateLimit.allowed) {
      res.setHeader('Retry-After', String(rateLimit.retryAfterSeconds))

      return sendAgentError(
        res,
        429,
        'RATE_LIMITED',
        'Muitas solicitações foram realizadas. Aguarde antes de tentar novamente.',
        true,
      )
    }

    const body = readJsonBody(req, maxRequestBytes)

    const deps: AgentDependencies = {
      store: getSessionStore(),
      createInteraction: async (params) => {
        const aiStartedAt = Date.now()
        timing.aiCalls += 1

        try {
          return await createGeminiInteraction(params)
        } finally {
          timing.aiMs += Date.now() - aiStartedAt
        }
      },
    }

    const result = await handle(body, deps)

    return res.status(200).json(result)
  } catch (error) {
    if (error instanceof AgentError) {
      return sendAgentError(
        res,
        error.statusCode,
        error.code,
        error.message,
        error.retryable,
      )
    }

    if (error instanceof ApiInputError) {
      const status = error.statusCode === 415 ? 422 : error.statusCode

      return sendAgentError(res, status, error.code, error.message)
    }

    if (
      error instanceof RateLimitUnavailableError ||
      error instanceof SessionStoreUnavailableError
    ) {
      console.error('[VIA] Infraestrutura do agente indisponível.')

      return sendAgentError(
        res,
        503,
        'SERVICE_UNAVAILABLE',
        'O serviço está temporariamente indisponível. Tente novamente.',
        true,
      )
    }

    if (error instanceof GeminiServiceError) {
      if (error.kind === 'timeout') {
        return sendAgentError(
          res,
          504,
          'AI_TIMEOUT',
          'A resposta demorou mais que o esperado. Tente novamente.',
          true,
        )
      }

      return sendAgentError(
        res,
        503,
        'AI_SERVICE_UNAVAILABLE',
        'O serviço de inteligência artificial está temporariamente indisponível.',
        true,
      )
    }

    console.error('[VIA] Erro interno não tratado no agente', {
      name: error instanceof Error ? error.name : 'UnknownError',
    })

    return sendAgentError(
      res,
      500,
      'INTERNAL_ERROR',
      'Ocorreu um erro interno. Tente novamente mais tarde.',
      true,
    )
  } finally {
    logRequestMetrics(req, res, Date.now() - startedAt, timing)
  }
}
