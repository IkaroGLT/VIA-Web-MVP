
import { randomUUID } from 'node:crypto'

import { Redis } from '@upstash/redis'
import { describe, expect, it } from 'vitest'

import {
  CLAIM_TTL_SECONDS,
  createEmptySession,
  createRedisSessionStore,
  SESSION_TTL_SECONDS,
} from './sessionStore.js'

const url = process.env.UPSTASH_REDIS_REST_URL?.trim()
const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()

const enabled =
  process.env.RUN_REDIS_INTEGRATION === '1' &&
  Boolean(url) &&
  Boolean(token)

const redis =
  enabled && url && token
    ? new Redis({ url, token })
    : null

const store = redis ? createRedisSessionStore(redis) : null

const sessionIdA = `integration-${randomUUID()}`
const sessionIdB = `integration-${randomUUID()}`
const toolCallId = `tool-${randomUUID()}`

const sessionKeyA = `via:agent:session:${sessionIdA}`
const sessionKeyB = `via:agent:session:${sessionIdB}`
const claimKey = `via:agent:claim:${sessionIdA}:${toolCallId}`

describe.skipIf(!enabled)('RedisSessionStore — integração real', () => {
  it('valida persistência, isolamento, TTL, encerramento e claims', async () => {
    if (!redis || !store) {
      throw new Error('Redis de integração não foi inicializado.')
    }

    try {
      // 1. Conectividade
      expect(await redis.ping()).toBe('PONG')

      // 2. Persistência da primeira sessão
      const sessionA = createEmptySession(sessionIdA)
      sessionA.lastInteractionId = 'interaction-a'

      expect(await store.save(sessionA)).toBe(true)

      const savedA = await store.get(sessionIdA)

      expect(savedA).not.toBeNull()
      expect(savedA?.sessionId).toBe(sessionIdA)
      expect(savedA?.lastInteractionId).toBe('interaction-a')
      expect(savedA?.status).toBe('active')

      // 3. Isolamento entre sessões
      const sessionB = createEmptySession(sessionIdB)
      sessionB.lastInteractionId = 'interaction-b'

      expect(await store.save(sessionB)).toBe(true)

      const savedB = await store.get(sessionIdB)

      expect(savedB?.lastInteractionId).toBe('interaction-b')
      expect((await store.get(sessionIdA))?.lastInteractionId)
        .toBe('interaction-a')

      // 4. TTL inicial e renovação
      await new Promise((resolve) => setTimeout(resolve, 2100))

      const ttlBeforeRenewal = await redis.ttl(sessionKeyA)

      expect(ttlBeforeRenewal).toBeGreaterThan(0)
      expect(ttlBeforeRenewal).toBeLessThanOrEqual(SESSION_TTL_SECONDS)

      expect(await store.save(sessionA)).toBe(true)

      const ttlAfterRenewal = await redis.ttl(sessionKeyA)

      expect(ttlAfterRenewal).toBeGreaterThan(ttlBeforeRenewal)
      expect(ttlAfterRenewal).toBeLessThanOrEqual(SESSION_TTL_SECONDS)

      // 5. Sessão encerrada não pode ser reativada
      const endedSession = {
        ...sessionA,
        status: 'ended' as const,
      }

      expect(await store.save(endedSession)).toBe(true)

      const attemptedReactivation = {
        ...endedSession,
        status: 'active' as const,
      }

      expect(await store.save(attemptedReactivation)).toBe(false)
      expect((await store.get(sessionIdA))?.status).toBe('ended')

      // 6. Claim impede processamento duplicado
      expect(await store.claimToolCall(sessionIdA, toolCallId)).toBe(true)
      expect(await store.claimToolCall(sessionIdA, toolCallId)).toBe(false)

      const claimTtl = await redis.ttl(claimKey)

      expect(claimTtl).toBeGreaterThan(0)
      expect(claimTtl).toBeLessThanOrEqual(CLAIM_TTL_SECONDS)

      // 7. Release permite uma nova reserva
      await store.releaseToolCall(sessionIdA, toolCallId)

      expect(await redis.ttl(claimKey)).toBe(-2)
      expect(await store.claimToolCall(sessionIdA, toolCallId)).toBe(true)

      await store.releaseToolCall(sessionIdA, toolCallId)
    } finally {
      // Limpa somente as chaves exclusivas desta execução.
      await Promise.all([
        redis.del(sessionKeyA),
        redis.del(sessionKeyB),
        redis.del(claimKey),
      ])
    }
  })
})
