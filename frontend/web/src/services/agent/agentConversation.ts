/**
 * Liga o controlador de voz (VIA-12) ao agente do backend.
 *
 * Fornece o processRequest do VoiceSessionController: recebe a fala,
 * resolve comandos locais, conversa com o agente, executa a captura
 * quando pedida (VIA-17) e sempre devolve uma frase para falar,
 * inclusive em caso de erro (VIA-18).
 */

import type { AgentClient } from './agentClient.ts'
import {
  AJUDA_AGENTE,
  CANCELADO,
  DESPEDIDA,
  ERROS_AGENTE,
} from './agentMessages.ts'
import {
  executeToolCall,
  type ToolHandlerDependencies,
} from './agentToolHandler.ts'
import { AgentClientError, type AgentReply } from './agentTypes.ts'
import { matchLocalCommand } from './localCommands.ts'

/** Evita laços se o agente pedir fotos seguidas sem responder. */
const MAX_TOOL_ROUNDS = 2

export interface AgentTurnResult {
  response: string
  /** Pede ao controlador que volte à espera depois de falar. */
  endConversation?: boolean
}

export interface AgentConversationDependencies extends ToolHandlerDependencies {
  client: AgentClient
  createSessionId?: () => string
  onError?: (error: unknown) => void
}

export interface AgentConversation {
  processRequest(
    input: { transcript: string },
    signal: AbortSignal,
  ): Promise<AgentTurnResult>
  /** Encerra a sessão no backend e começa outra na próxima fala. */
  reset(): void
  getSessionId(): string
}

function isAbort(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

export function createAgentConversation(
  deps: AgentConversationDependencies,
): AgentConversation {
  const createSessionId =
    deps.createSessionId ?? (() => crypto.randomUUID())

  let sessionId = createSessionId()
  let hasBackendSession = false

  function reset(): void {
    if (hasBackendSession) {
      void deps.client.endSession(sessionId)
    }

    sessionId = createSessionId()
    hasBackendSession = false
  }

  async function runAgentTurn(
    transcript: string,
    signal: AbortSignal,
  ): Promise<string> {
    hasBackendSession = true
    let reply: AgentReply = await deps.client.sendMessage(
      sessionId,
      transcript,
      signal,
    )

    for (let round = 0; reply.kind === 'tool'; round += 1) {
      if (round >= MAX_TOOL_ROUNDS) {
        return ERROS_AGENTE.UNKNOWN
      }

      const outcome = await executeToolCall(
        reply.toolCall,
        sessionId,
        deps,
        signal,
      )

      if (outcome.kind === 'speak') {
        // A chamada fica pendente no backend e é fechada na próxima fala.
        return outcome.text
      }

      if (signal.aborted) throw new DOMException('Cancelado.', 'AbortError')

      reply = await deps.client.sendToolResult(outcome.payload, signal)
    }

    return reply.text
  }

  async function processRequest(
    input: { transcript: string },
    signal: AbortSignal,
  ): Promise<AgentTurnResult> {
    const transcript = input.transcript.trim()

    switch (matchLocalCommand(transcript)) {
      case 'ajuda':
        return { response: AJUDA_AGENTE }
      case 'cancelar':
        return { response: CANCELADO }
      case 'encerrar':
        reset()
        return { response: DESPEDIDA, endConversation: true }
    }

    try {
      return { response: await runAgentTurn(transcript, signal) }
    } catch (error) {
      if (isAbort(error, signal)) throw error

      // Sessão expirada ou encerrada: começa outra e tenta uma vez.
      if (
        error instanceof AgentClientError &&
        error.code === 'SESSION_NOT_FOUND'
      ) {
        sessionId = createSessionId()
        hasBackendSession = false

        try {
          return { response: await runAgentTurn(transcript, signal) }
        } catch (retryError) {
          if (isAbort(retryError, signal)) throw retryError
          return { response: spokenError(retryError) }
        }
      }

      return { response: spokenError(error) }
    }
  }

  function spokenError(error: unknown): string {
    deps.onError?.(error)

    if (error instanceof AgentClientError) {
      return ERROS_AGENTE[error.code] ?? ERROS_AGENTE.UNKNOWN
    }

    return ERROS_AGENTE.UNKNOWN
  }

  return {
    processRequest,
    reset,
    getSessionId: () => sessionId,
  }
}
