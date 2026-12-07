import {
  AgentApiError,
  endAgentSession,
  sendAgentMessage,
  sendAgentToolResult,
} from './agentClient.ts'

import {
  clearAgentToolExecutions,
  executeAgentTool,
} from './agentToolExecutor.ts'

import type { AgentToolExecutorOptions } from './agentToolExecutor.ts'

import {
  AJUDA_AGENTE,
  CANCELADO,
  DESPEDIDA,
  spokenAgentError,
} from './agentMessages.ts'
import { matchLocalCommand } from './localCommands.ts'

import { conversationSession } from '../voice/conversationSession.ts'

const MAX_TOOL_STEPS = 4

export interface AgentConversationOptions
  extends AgentToolExecutorOptions {
  signal?: AbortSignal
  /** Recebe os erros transformados em fala, para registro na tela. */
  onError?: (error: unknown) => void
}

/** Resultado de um turno: o que falar e se a conversa termina (VIA-18). */
export interface AgentConversationTurn {
  response: string
  /** O usuário pediu para encerrar: volta a esperar a palavra VIA. */
  endConversation?: boolean
  /** A resposta é uma mensagem de erro. */
  failed?: boolean
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Operação cancelada.', 'AbortError')
  }
}

function isAbort(error: unknown, signal?: AbortSignal): boolean {
  return (
    signal?.aborted === true ||
    (error instanceof DOMException && error.name === 'AbortError')
  )
}

function getResponseText(text: string): string {
  const normalized = text.trim()

  return normalized || 'Não consegui formular uma resposta. Pode repetir?'
}

/**
 * Envia uma solicitação ao agente e executa as ferramentas autorizadas
 * até receber uma resposta final.
 */
async function runAgentTurn(
  message: string,
  options: AgentConversationOptions,
): Promise<string> {
  const signal = options.signal
  throwIfAborted(signal)

  const sessionId = conversationSession.getSessionId()

  let result = await sendAgentMessage(
    sessionId,
    message,
    signal,
  )

  for (let step = 0; step <= MAX_TOOL_STEPS; step += 1) {
    throwIfAborted(signal)

    if (result.status === 'completed') {
      return getResponseText(result.response.text)
    }

    if (result.status === 'ended') {
      conversationSession.clearSession()
      clearAgentToolExecutions()

      return 'A conversa foi encerrada. Você pode chamar a VIA novamente.'
    }

    if (step === MAX_TOOL_STEPS) {
      break
    }

    const toolResult = await executeAgentTool(
      sessionId,
      result.toolCall,
      {
        captureImage: options.captureImage,
        confirmCapture: options.confirmCapture,
        announceCapture: options.announceCapture,
      },
      signal,
    )

    throwIfAborted(signal)

    result = await sendAgentToolResult(toolResult, signal)
  }

  return 'Preciso dividir essa solicitação em etapas menores. Pode me dizer novamente o que deseja?'
}

function spokenError(
  error: unknown,
  options: AgentConversationOptions,
): AgentConversationTurn {
  try {
    options.onError?.(error)
  } catch {
    // O registro na tela não pode impedir a resposta falada.
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { response: spokenAgentError('OFFLINE'), failed: true }
  }

  return {
    response: spokenAgentError(
      error instanceof AgentApiError ? error.code : undefined,
    ),
    failed: true,
  }
}

/**
 * Processa uma fala do usuário (VIA-17 e VIA-18).
 *
 * Resolve no próprio aparelho os comandos ajuda, cancelar e encerrar;
 * o resto vai para o agente. Erros viram uma frase falada, para o
 * usuário nunca ficar sem resposta. Só o cancelamento é relançado.
 */
export async function processAgentConversation(
  message: string,
  options: AgentConversationOptions,
): Promise<AgentConversationTurn> {
  const normalizedMessage = message.trim()

  if (!normalizedMessage) {
    return {
      response: 'Não consegui identificar o que você disse. Pode repetir?',
    }
  }

  switch (matchLocalCommand(normalizedMessage)) {
    case 'ajuda':
      return { response: AJUDA_AGENTE }

    case 'cancelar':
      return { response: CANCELADO }

    case 'encerrar': {
      // A próxima conversa já começa com outra sessão; a antiga é
      // encerrada no backend sem fazer o usuário esperar.
      const previousSessionId = conversationSession.hasActiveSession()
        ? conversationSession.getSessionId()
        : null

      conversationSession.clearSession()
      clearAgentToolExecutions()

      if (previousSessionId) {
        void endAgentSession(previousSessionId).catch(() => undefined)
      }

      return { response: DESPEDIDA, endConversation: true }
    }
  }

  try {
    return { response: await runAgentTurn(normalizedMessage, options) }
  } catch (error) {
    if (isAbort(error, options.signal)) throw error

    // Sessão encerrada no backend: começa outra e tenta uma vez.
    if (
      error instanceof AgentApiError &&
      error.code === 'SESSION_NOT_FOUND'
    ) {
      conversationSession.startNewSession()
      clearAgentToolExecutions()

      try {
        return { response: await runAgentTurn(normalizedMessage, options) }
      } catch (retryError) {
        if (isAbort(retryError, options.signal)) throw retryError

        return spokenError(retryError, options)
      }
    }

    return spokenError(error, options)
  }
}


export async function endAgentConversation(
  signal?: AbortSignal,
): Promise<void> {
  if (!conversationSession.hasActiveSession()) {
    return
  }

  const sessionId = conversationSession.getSessionId()

  throwIfAborted(signal)

  const result = await endAgentSession(sessionId, signal)

  if (result.status === 'ended') {
    conversationSession.clearSession()
    clearAgentToolExecutions()
  }
}
