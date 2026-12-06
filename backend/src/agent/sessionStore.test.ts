
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  CLAIM_TTL_SECONDS,
  MAX_COMPLETED_IDS,
  MAX_CONTEXT_TURNS,
  SESSION_TTL_SECONDS,
  MemorySessionStore,
  createEmptySession,
  markToolCallCompleted,
} from './sessionStore.js'

describe('sessionStore', () => {
  let store: MemorySessionStore

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'))
    store = new MemorySessionStore()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  describe('createEmptySession', () => {
    it('cria uma sessão ativa com estado inicial correto', () => {
      const session = createEmptySession('session-1')

      expect(session).toEqual({
        sessionId: 'session-1',
        status: 'active',
        completedToolCallIds: [],
        turnCount: 0,
        updatedAt: Date.now(),
      })
    })

    it('define o limite de contexto esperado pela VIA-15', () => {
      expect(MAX_CONTEXT_TURNS).toBe(20)
    })
  })

  describe('save e get', () => {
    it('salva e recupera uma sessão', async () => {
      const session = createEmptySession('session-1')
      session.lastInteractionId = 'interaction-1'
      session.turnCount = 3

      const saved = await store.save(session)
      const recovered = await store.get('session-1')

      expect(saved).toBe(true)
      expect(recovered).toMatchObject({
        sessionId: 'session-1',
        status: 'active',
        lastInteractionId: 'interaction-1',
        turnCount: 3,
      })
    })

    it('retorna null para uma sessão inexistente', async () => {
      await expect(store.get('inexistente')).resolves.toBeNull()
    })

    it('mantém sessões diferentes isoladas', async () => {
      const sessionA = createEmptySession('session-A')
      const sessionB = createEmptySession('session-B')

      sessionA.lastInteractionId = 'interaction-A'
      sessionB.lastInteractionId = 'interaction-B'

      await store.save(sessionA)
      await store.save(sessionB)

      const recoveredA = await store.get('session-A')
      const recoveredB = await store.get('session-B')

      expect(recoveredA?.lastInteractionId).toBe('interaction-A')
      expect(recoveredB?.lastInteractionId).toBe('interaction-B')
    })

    it('não permite alterar o estado interno modificando o objeto recuperado', async () => {
      const session = createEmptySession('session-1')

      session.pendingToolCall = {
        id: 'tool-1',
        name: 'describe_image',
        arguments: {
          image: {
            description: 'original',
          },
        },
        interactionId: 'interaction-1',
        extraCallIds: [],
      }

      await store.save(session)

      const recovered = await store.get('session-1')

      if (!recovered?.pendingToolCall) {
        throw new Error('Chamada pendente não encontrada.')
      }

      recovered.pendingToolCall.arguments.image = {
        description: 'alterado',
      }

      recovered.pendingToolCall.extraCallIds.push({
        id: 'tool-2',
        name: 'outra_ferramenta',
      })

      const recoveredAgain = await store.get('session-1')

      expect(
        recoveredAgain?.pendingToolCall?.arguments.image,
      ).toEqual({
        description: 'original',
      })

      expect(
        recoveredAgain?.pendingToolCall?.extraCallIds,
      ).toEqual([])
    })

    it('renova o prazo de expiração ao salvar novamente', async () => {
      const session = createEmptySession('session-1')

      await store.save(session)

      vi.advanceTimersByTime(SESSION_TTL_SECONDS * 500)

      session.turnCount = 1
      await store.save(session)

      vi.advanceTimersByTime(SESSION_TTL_SECONDS * 500)

      await expect(store.get('session-1')).resolves.not.toBeNull()

      vi.advanceTimersByTime(SESSION_TTL_SECONDS * 500)

      await expect(store.get('session-1')).resolves.toBeNull()
    })
  })

  describe('expiração', () => {
    it('expira uma sessão após 15 minutos', async () => {
      const session = createEmptySession('session-1')

      await store.save(session)

      vi.advanceTimersByTime(SESSION_TTL_SECONDS * 1000 - 1)

      await expect(store.get('session-1')).resolves.not.toBeNull()

      vi.advanceTimersByTime(1)

      await expect(store.get('session-1')).resolves.toBeNull()
    })

    it('não recupera uma sessão depois de expirada', async () => {
      await store.save(createEmptySession('session-1'))

      vi.advanceTimersByTime(SESSION_TTL_SECONDS * 1000 + 1)

      await expect(store.get('session-1')).resolves.toBeNull()
    })
  })

  describe('encerramento', () => {
    it('não permite reativar uma sessão encerrada', async () => {
      const session = createEmptySession('session-1')

      await store.save(session)

      const endedSession = await store.get('session-1')

      if (!endedSession) {
        throw new Error('Sessão não encontrada.')
      }

      endedSession.status = 'ended'
      endedSession.turnCount = 0
      endedSession.lastInteractionId = undefined

      expect(await store.save(endedSession)).toBe(true)

      const staleSession = createEmptySession('session-1')
      staleSession.lastInteractionId = 'interaction-antiga'

      expect(await store.save(staleSession)).toBe(false)

      const recovered = await store.get('session-1')

      expect(recovered?.status).toBe('ended')
      expect(recovered?.lastInteractionId).toBeUndefined()
    })

    it('permite salvar uma sessão encerrada quando ela ainda não existe', async () => {
      const session = createEmptySession('session-1')
      session.status = 'ended'

      await expect(store.save(session)).resolves.toBe(true)

      const recovered = await store.get('session-1')

      expect(recovered?.status).toBe('ended')
    })
  })

  describe('controle de chamadas de ferramentas', () => {
    it('permite reservar uma chamada de ferramenta', async () => {
      const result = await store.claimToolCall('session-1', 'tool-1')

      expect(result).toBe(true)
    })

    it('impede reservar duas vezes a mesma chamada', async () => {
      const first = await store.claimToolCall('session-1', 'tool-1')
      const second = await store.claimToolCall('session-1', 'tool-1')

      expect(first).toBe(true)
      expect(second).toBe(false)
    })

    it('permite chamadas iguais em sessões diferentes', async () => {
      const first = await store.claimToolCall('session-A', 'tool-1')
      const second = await store.claimToolCall('session-B', 'tool-1')

      expect(first).toBe(true)
      expect(second).toBe(true)
    })

    it('libera uma chamada reservada', async () => {
      await store.claimToolCall('session-1', 'tool-1')

      await store.releaseToolCall('session-1', 'tool-1')

      await expect(
        store.claimToolCall('session-1', 'tool-1'),
      ).resolves.toBe(true)
    })

    it('expira uma reserva após 60 segundos', async () => {
      await store.claimToolCall('session-1', 'tool-1')

      vi.advanceTimersByTime(CLAIM_TTL_SECONDS * 1000 - 1)

      await expect(
        store.claimToolCall('session-1', 'tool-1'),
      ).resolves.toBe(false)

      vi.advanceTimersByTime(1)

      await expect(
        store.claimToolCall('session-1', 'tool-1'),
      ).resolves.toBe(true)
    })
  })

  describe('chamadas concluídas', () => {
    it('registra uma chamada concluída', () => {
      const session = createEmptySession('session-1')

      markToolCallCompleted(session, 'tool-1')

      expect(session.completedToolCallIds).toEqual(['tool-1'])
    })

    it('não duplica identificadores concluídos', () => {
      const session = createEmptySession('session-1')

      markToolCallCompleted(session, 'tool-1')
      markToolCallCompleted(session, 'tool-2')
      markToolCallCompleted(session, 'tool-1')

      expect(session.completedToolCallIds).toEqual([
        'tool-2',
        'tool-1',
      ])
    })

    it('mantém somente os últimos 50 identificadores', () => {
      const session = createEmptySession('session-1')

      for (let i = 1; i <= MAX_COMPLETED_IDS + 10; i += 1) {
        markToolCallCompleted(session, `tool-${i}`)
      }

      expect(session.completedToolCallIds).toHaveLength(
        MAX_COMPLETED_IDS,
      )

      expect(session.completedToolCallIds[0]).toBe('tool-11')
      expect(session.completedToolCallIds.at(-1)).toBe('tool-60')
    })
  })
})
