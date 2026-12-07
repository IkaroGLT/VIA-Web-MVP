/**
 * Teste de integração com o Gemini REAL (VIA-19).
 *
 * Desligado por padrão: gasta cota da API.
 * Para rodar (com GEMINI_API_KEY em backend/.env.local):
 *   RUN_GEMINI_INTEGRATION=1 npx vitest run src/agent/gemini.integration.test.ts
 *
 * Confirma o principal risco técnico do agente: a foto voltar ao Gemini
 * dentro do resultado da ferramenta e a conversa continuar pelo
 * previous_interaction_id.
 */

import { randomUUID } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { handleToolResult } from './agentService.js'
import {
  createRealAgent,
  hasGeminiKey,
  loadLocalEnv,
} from '../testing/agentHarness.js'

loadLocalEnv()

const enabled = process.env.RUN_GEMINI_INTEGRATION === '1' && hasGeminiKey()
const TIMEOUT = 90_000

describe.skipIf(!enabled)('Agente com o Gemini real', () => {
  const agent = createRealAgent()

  it('responde pergunta simples sem pedir foto', async () => {
    const result = await agent.turn(randomUUID(), 'Quanto é 15 vezes 3?')

    expect(result.requestedTool).toBeUndefined()
    expect(result.text).toMatch(/45|quarenta e cinco/i)
  }, TIMEOUT)

  it('pede foto, recebe a imagem e mantém o contexto', async () => {
    const sessionId = randomUUID()

    const first = await agent.turn(
      sessionId,
      'O que tem na minha frente?',
      'circulo-vermelho-quadrado-azul',
    )

    expect(first.requestedTool).toBe('capture_image')
    expect(first.text).toBeTruthy()
    expect(first.aiCalls).toBe(2)

    // Pergunta complementar: deve usar a mesma foto, sem pedir outra.
    const followUp = await agent.turn(sessionId, 'Qual é a cor do círculo?')

    expect(followUp.requestedTool).toBeUndefined()
    expect(followUp.text).toMatch(/vermelh/i)
  }, TIMEOUT)

  it('explica falha da câmera sem inventar a cena', async () => {
    const sessionId = randomUUID()
    const first = await agent.turn(sessionId, 'Descreva o que está na minha frente.')

    expect(first.requestedTool).toBe('capture_image')

    const session = await agent.deps.store.get(sessionId)
    const pending = session?.pendingToolCall

    expect(pending).toBeDefined()

    const reply = await handleToolResult(agent.deps, {
      sessionId,
      toolCallId: pending!.id,
      toolName: pending!.name,
      status: 'failed',
      error: {
        code: 'CAMERA_CAPTURE_FAILED',
        message: 'Não foi possível capturar a imagem.',
      },
    })

    expect(reply.status).toBe('completed')

    if (reply.status === 'completed') {
      expect(reply.response.text).toMatch(/c[aâ]mera|foto|imagem|captur/i)
    }
  }, TIMEOUT)
})
