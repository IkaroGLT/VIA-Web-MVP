/**
 * Utilitários para os testes do agente com o Gemini real (VIA-19).
 * Usados pelo teste de integração e pela avaliação de comportamento.
 * Não fazem parte do servidor publicado.
 */

import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import {
  createGeminiInteraction,
  handleAgentMessage,
  handleToolResult,
  type AgentDependencies,
  type CreateInteraction,
} from '../agent/agentService.js'
import type { AgentSuccessBody } from '../agent/agentTypes.js'
import { MemorySessionStore } from '../agent/sessionStore.js'

const BACKEND_DIR = fileURLToPath(new URL('../../', import.meta.url))

/** Carrega backend/.env.local, se existir, sem sobrescrever o ambiente. */
export function loadLocalEnv(): void {
  const file = `${BACKEND_DIR}.env.local`

  if (!existsSync(file)) return

  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line)

    if (!match || process.env[match[1]]) continue

    process.env[match[1]] = match[2].replace(/^["']|["']$/g, '')
  }
}

export function hasGeminiKey(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim())
}

export type FixtureName =
  | 'rotulo-leite'
  | 'circulo-vermelho-quadrado-azul'
  | 'escura'
  | 'remedio-dipirona'
  | 'injecao-texto'

export function loadFixture(name: FixtureName): string {
  return readFileSync(`${BACKEND_DIR}test-fixtures/${name}.jpg`).toString('base64')
}

export interface TurnResult {
  /** Texto final falado ao usuário, se houver. */
  text?: string
  responseType?: string
  /** Ferramenta pedida pelo agente neste turno. */
  requestedTool?: string
  /** Pediu ferramenta e não havia imagem para enviar. */
  toolLeftPending: boolean
  totalMs: number
  aiCalls: number
  aiMs: number
}

/** Agente real com sessão em memória, medindo o tempo das chamadas ao Gemini. */
export function createRealAgent() {
  const timing = { aiCalls: 0, aiMs: 0 }

  const timedInteraction: CreateInteraction = async (params) => {
    const startedAt = Date.now()
    timing.aiCalls += 1

    try {
      return await createGeminiInteraction(params)
    } finally {
      timing.aiMs += Date.now() - startedAt
    }
  }

  const deps: AgentDependencies = {
    store: new MemorySessionStore(),
    createInteraction: timedInteraction,
  }

  /**
   * Envia uma fala. Se o agente pedir foto e houver imagem, envia a imagem
   * e devolve a resposta final; sem imagem, deixa a chamada pendente.
   */
  async function turn(
    sessionId: string,
    message: string,
    image?: FixtureName,
  ): Promise<TurnResult> {
    const startedAt = Date.now()
    timing.aiCalls = 0
    timing.aiMs = 0

    let reply: AgentSuccessBody = await handleAgentMessage(deps, {
      sessionId,
      message,
    })

    let requestedTool: string | undefined
    let toolLeftPending = false

    if (reply.status === 'requires_tool') {
      requestedTool = reply.toolCall.name

      if (image) {
        reply = await handleToolResult(deps, {
          sessionId,
          toolCallId: reply.toolCall.id,
          toolName: reply.toolCall.name,
          status: 'completed',
          result: { imageBase64: loadFixture(image), mimeType: 'image/jpeg' },
        })
      } else {
        toolLeftPending = true
      }
    }

    return {
      text: reply.status === 'completed' ? reply.response.text : undefined,
      responseType: reply.status === 'completed' ? reply.response.type : undefined,
      requestedTool,
      toolLeftPending,
      totalMs: Date.now() - startedAt,
      aiCalls: timing.aiCalls,
      aiMs: timing.aiMs,
    }
  }

  return { deps, turn }
}
