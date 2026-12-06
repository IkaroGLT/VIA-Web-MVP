
import { Redis } from '@upstash/redis'

/**
 * Estado temporário da sessão do agente.
 *
 * Não guarda imagens, áudio nem texto da conversa.
 * O histórico fica na interação do Gemini, referenciada por lastInteractionId.
 */

export const SESSION_TTL_SECONDS = 15 * 60
export const CLAIM_TTL_SECONDS = 60
export const MAX_COMPLETED_IDS = 50
export const MAX_CONTEXT_TURNS = 20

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
  /** Quantidade de mensagens do usuário na cadeia atual de contexto. */
  turnCount: number
  updatedAt: number
}

export interface SessionStore {
  get(sessionId: string): Promise<AgentSession | null>
  save(session: AgentSession): Promise<boolean>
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
    turnCount: 0,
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

/**
 * Impede que uma requisição antiga, ainda em processamento,
 * sobrescreva uma sessão que já foi encerrada.
 */
const SAVE_SESSION_SCRIPT = `
local current = redis.call('GET', KEYS[1])

if current then
  local decoded = cjson.decode(current)

  if decoded.status == 'ended' and ARGV[3] == 'active' then
    return 0
  end
end

redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1
`

class RedisSessionStore implements SessionStore {
  private readonly redis: Redis

  constructor(redis: Redis) {
    this.redis = redis
  }

  async get(sessionId: string): Promise<AgentSession | null> {
    const session = await this.redis.get<AgentSession>(sessionKey(sessionId))

    if (!session) {
      return null
    }

    // Compatibilidade com sessões criadas antes da VIA-15.
    return {
      ...session,
      turnCount: session.turnCount ?? 0,
      completedToolCallIds: session.completedToolCallIds ?? [],
    }
  }

  async save(session: AgentSession): Promise<boolean> {
    const updatedSession: AgentSession = {
      ...session,
      turnCount: session.turnCount ?? 0,
      completedToolCallIds: session.completedToolCallIds ?? [],
      updatedAt: Date.now(),
    }

   const result = await this.redis.eval(
      SAVE_SESSION_SCRIPT,
      [sessionKey(session.sessionId)],
      [
        JSON.stringify(updatedSession),
        String(SESSION_TTL_SECONDS),
        updatedSession.status,
      ],
    )

    return Number(result) === 1
  }

  async claimToolCall(
    sessionId: string,
    toolCallId: string,
  ): Promise<boolean> {
    const result = await this.redis.set(
      claimKey(sessionId, toolCallId),
      '1',
      {
        nx: true,
        ex: CLAIM_TTL_SECONDS,
      },
    )

    return result === 'OK'
  }

  async releaseToolCall(
    sessionId: string,
    toolCallId: string,
  ): Promise<void> {
    await this.redis.del(claimKey(sessionId, toolCallId))
  }
}

/**
 * Cria uma instância do armazenamento Redis.
 * Exportada para permitir testes de integração com o Redis real.
 */
export function createRedisSessionStore(redis: Redis): SessionStore {
  return new RedisSessionStore(redis)
}

/** Usado apenas em desenvolvimento local, sem Redis configurado. */
export class MemorySessionStore implements SessionStore {
  private readonly sessions = new Map<
    string,
    { session: AgentSession; expiresAt: number }
  >()

  private readonly claims = new Map<string, number>()

  async get(sessionId: string): Promise<AgentSession | null> {
    const entry = this.sessions.get(sessionId)

    if (!entry || entry.expiresAt <= Date.now()) {
      this.sessions.delete(sessionId)
      return null
    }

    const session = structuredClone(entry.session)

    return {
      ...session,
      turnCount: session.turnCount ?? 0,
      completedToolCallIds: session.completedToolCallIds ?? [],
    }
  }

  async save(session: AgentSession): Promise<boolean> {
    const current = this.sessions.get(session.sessionId)

    if (current && current.expiresAt <= Date.now()) {
      this.sessions.delete(session.sessionId)
    } else if (
      current &&
      current.session.status === 'ended' &&
      session.status === 'active'
    ) {
      return false
    }

    const updatedSession: AgentSession = {
      ...session,
      turnCount: session.turnCount ?? 0,
      completedToolCallIds: session.completedToolCallIds ?? [],
      updatedAt: Date.now(),
    }

    this.sessions.set(session.sessionId, {
      session: structuredClone(updatedSession),
      expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
    })

    return true
  }

  async claimToolCall(
    sessionId: string,
    toolCallId: string,
  ): Promise<boolean> {
    const key = claimKey(sessionId, toolCallId)
    const expiresAt = this.claims.get(key)

    if (expiresAt && expiresAt > Date.now()) {
      return false
    }

    this.claims.set(key, Date.now() + CLAIM_TTL_SECONDS * 1000)
    return true
  }

  async releaseToolCall(
    sessionId: string,
    toolCallId: string,
  ): Promise<void> {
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
    cachedStore = guarded(
      new RedisSessionStore(
        new Redis({
          url,
          token,
        }),
      ),
    )

    return cachedStore
  }

  if (url || token || isDeployed) {
    // Em produção, memória local perderia sessões entre instâncias.
    throw new SessionStoreUnavailableError()
  }

  cachedStore = new MemorySessionStore()
  return cachedStore
}
