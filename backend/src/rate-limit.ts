
import { createHash } from 'node:crypto'

import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

const WINDOW_MS = 60_000

/**
 * Cada escopo tem seu próprio limite por minuto e por IP.
 * O agente recebe mais margem porque uma conversa com foto usa duas chamadas.
 */
const SCOPE_LIMITS = {
  describe: 10,
  agent: 30,
} as const

export type RateLimitScope = keyof typeof SCOPE_LIMITS

const memoryStore = new Map<
  string,
  {
    count: number
    resetAt: number
  }
>()

const distributedLimiters = new Map<RateLimitScope, Ratelimit>()

export class RateLimitUnavailableError extends Error {
  constructor() {
    super('Rate limit indisponível.')
    this.name = 'RateLimitUnavailableError'
  }
}

function getDistributedLimiter(
  scope: RateLimitScope,
): Ratelimit | null {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim()
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()

  const isDeployed =
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'

  if (url && token) {
    let limiter = distributedLimiters.get(scope)

    if (!limiter) {
      limiter = new Ratelimit({
        redis: new Redis({
          url,
          token,
        }),
        limiter: Ratelimit.slidingWindow(
          SCOPE_LIMITS[scope],
          '1 m',
        ),
        prefix: `via:${scope}`,
        analytics: false,
      })

      distributedLimiters.set(scope, limiter)
    }

    return limiter
  }

  if (url || token || isDeployed) {
  console.error('[VIA] Configuração do rate limit:', {
    hasUrl: Boolean(url),
    hasToken: Boolean(token),
    vercelEnv: process.env.VERCEL_ENV ?? 'undefined',
  })

  throw new RateLimitUnavailableError()
  }

  return null
}

export async function consumeRateLimit(
  clientIp: string,
  scope: RateLimitScope = 'describe',
) {
  const requestLimit = SCOPE_LIMITS[scope]

  const hashedIp = createHash('sha256')
    .update(clientIp)
    .digest('hex')

  const identifier = `${scope}:${hashedIp}`

  const limiter = getDistributedLimiter(scope)

  if (limiter) {
    try {
      const result = await limiter.limit(hashedIp)

      return {
        allowed: result.success,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((result.reset - Date.now()) / 1000),
        ),
      }
    }catch (error) {
        console.error('[VIA] Falha original no Upstash:', {
          name: error instanceof Error ? error.name : 'UnknownError',
          message: error instanceof Error ? error.message : 'Erro desconhecido',
        })

        throw new RateLimitUnavailableError()
      }
    }


  const now = Date.now()

  if (memoryStore.size > 5000) {
    for (const [key, entry] of memoryStore.entries()) {
      if (entry.resetAt <= now) {
        memoryStore.delete(key)
      }
    }
  }

  const current = memoryStore.get(identifier)

  if (!current || current.resetAt <= now) {
    memoryStore.set(identifier, {
      count: 1,
      resetAt: now + WINDOW_MS,
    })

    return {
      allowed: true,
      retryAfterSeconds: 0,
    }
  }

  if (current.count >= requestLimit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(
        1,
        Math.ceil((current.resetAt - now) / 1000),
      ),
    }
  }

  current.count += 1

  return {
    allowed: true,
    retryAfterSeconds: 0,
  }
}
