import { afterEach, describe, expect, it, vi } from 'vitest'

import { consumeRateLimit } from './rate-limit.js'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('Limite de requisições (memória local)', () => {
  it('libera de novo depois de um minuto', async () => {
    vi.useFakeTimers()
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')

    const ip = '172.16.0.1'

    for (let index = 0; index < 10; index += 1) {
      expect((await consumeRateLimit(ip, 'describe')).allowed).toBe(true)
    }

    const blocked = await consumeRateLimit(ip, 'describe')
    expect(blocked.allowed).toBe(false)
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1)

    vi.advanceTimersByTime(60_001)

    expect((await consumeRateLimit(ip, 'describe')).allowed).toBe(true)
  })

  it('exige Upstash quando publicado', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')

    await expect(consumeRateLimit('172.16.0.2', 'agent')).rejects.toThrow()
  })
})
