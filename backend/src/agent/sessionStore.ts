import { Redis } from '@upstash/redis'

/**
 * Estado temporário da sessão do agente (VIA-15 mínimo necessário para 13/14).
 * Não guarda imagens, áudio nem o texto da conversa: o histórico fica na
 * interação do Gemini, referenciada por lastInteractionId.
 */

export const SESSION_TTL_SECONDS = 15 * 60
const CLAIM_TTL_SECONDS = 60
const MAX_COMPLETED_IDS = 50

export interface PendingToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
  /** Interação do Gemini que fez a chamada; a resposta continua a partir dela. */
  interactionId: string
  /** Chamadas extras do mesmo turno, respondidas com erro para não ficarem abertas. */
  extraCallIds: { id: string; name: string }[]
}

export interface AgentSession {
  sessionId: string
  status: 'active' | 'ended'
  lastInteractionId?: string
  pendingToolCall?: PendingToolCall
  completedToolCallIds: string[]
  updatedAt: number
}

export interface SessionStore {
  get(sessionId: string): Promise<AgentSession | null>
  save(session: AgentSession): Promise<void>
  /** Reserva uma chamada de ferramenta; false se já estiver em processamento. */
  claimToolCall(sessionId: string, toolCallId: string): Promise<boolean>
  releaseToolCall(sessionId: string, toolCallId: string): Promise<void>
}

export class SessionStoreUnavailableError extends Error {
  constructor() {
    super('Armazenamento de sessão indisponível.')
    this.name = 'SessionStoreUnavailableError'
  }
}

export function createEmptySession(sessionId: string): AgentSession {
  return {
    sessionId,
    status: 'active',
    completedToolCallIds: [],
    updatedAt: Date.now(),
  }
}

export function markToolCallCompleted(
  session: AgentSession,
  toolCallId: string,
): void {
  session.completedToolCallIds = [
    ...session.completedToolCallIds.filter((id) => id !== toolCallId),
    toolCallId,
  ].slice(-MAX_COMPLETED_IDS)
}

const sessionKey = (id: string) => `via:agent:session:${id}`
const claimKey = (sessionId: string, toolCallId: string) =>
  `via:agent:claim:${sessionId}:${toolCallId}`

class RedisSessionStore implements SessionStore {
  constructor(private readonly redis: Redis) {}

  async get(sessionId: string) {
    return (await this.redis.get<AgentSession>(sessionKey(sessionId))) ?? null
  }

  async save(session: AgentSession) {
    session.updatedAt = Date.now()
    await this.redis.set(sessionKey(session.sessionId), session, {
      ex: SESSION_TTL_SECONDS,
    })
  }

  async claimToolCall(sessionId: string, toolCallId: string) {
    const result = await this.redis.set(
      claimKey(sessionId, toolCallId),
      '1',
      { nx: true, ex: CLAIM_TTL_SECONDS },
    )

    return result === 'OK'
  }

  async releaseToolCall(sessionId: string, toolCallId: string) {
    await this.redis.del(claimKey(sessionId, toolCallId))
  }
}

/** Usado apenas em desenvolvimento local, sem Redis configurado. */
export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<
    string,
    { session: AgentSession; expiresAt: number }
  >()
  private readonly claims = new Map<string, number>()

  async get(sessionId: string) {
    const entry = this.sessions.get(sessionId)

    if (!entry || entry.expiresAt <= Date.now()) {
      this.sessions.delete(sessionId)
      return null
    }

    return structuredClone(entry.session)
  }

  async save(session: AgentSession) {
    session.updatedAt = Date.now()
    this.sessions.set(session.sessionId, {
      session: structuredClone(session),
      expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
    })
  }

  async claimToolCall(sessionId: string, toolCallId: string) {
    const key = claimKey(sessionId, toolCallId)
    const expiresAt = this.claims.get(key)

    if (expiresAt && expiresAt > Date.now()) {
      return false
    }

    this.claims.set(key, Date.now() + CLAIM_TTL_SECONDS * 1000)
    return true
  }

  async releaseToolCall(sessionId: string, toolCallId: string) {
    this.claims.delete(claimKey(sessionId, toolCallId))
  }
}

/** Envolve o store para converter falhas de rede em SessionStoreUnavailableError. */
function guarded(store: SessionStore): SessionStore {
  const wrap =
    <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      try {
        return await fn(...args)
      } catch (error) {
        console.error('[VIA] Falha no armazenamento de sessão:', {
          name: error instanceof Error ? error.name : 'UnknownError',
        })
        throw new SessionStoreUnavailableError()
      }
    }

  return {
    get: wrap(store.get.bind(store)),
    save: wrap(store.save.bind(store)),
    claimToolCall: wrap(store.claimToolCall.bind(store)),
    releaseToolCall: wrap(store.releaseToolCall.bind(store)),
  }
}

let cachedStore: SessionStore | null = null

export function getSessionStore(): SessionStore {
  if (cachedStore) {
    return cachedStore
  }

  const url = process.env.UPSTASH_REDIS_REST_URL?.trim()
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim()

  const isDeployed =
    process.env.VERCEL_ENV === 'production' ||
    process.env.VERCEL_ENV === 'preview'

  if (url && token) {
    cachedStore = guarded(new RedisSessionStore(new Redis({ url, token })))
    return cachedStore
  }

  if (url || token || isDeployed) {
    // Em produção, memória local perderia sessões entre instâncias.
    throw new SessionStoreUnavailableError()
  }

  cachedStore = new MemorySessionStore()
  return cachedStore
}
