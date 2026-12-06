
import {
  endAgentSession,
  sendAgentMessage,
  sendAgentToolResult,
} from './agentClient'

import {
  clearAgentToolExecutions,
  executeAgentTool,
} from './agentToolExecutor'

import type { AgentToolExecutorOptions } from './agentToolExecutor'

import { conversationSession } from '../voice/conversationSession'

const MAX_TOOL_STEPS = 4

export interface AgentConversationOptions
  extends AgentToolExecutorOptions {
  signal?: AbortSignal
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Operação cancelada.', 'AbortError')
  }
}

function getResponseText(text: string): string {
  const normalized = text.trim()

  return normalized || 'Não consegui formular uma resposta. Pode repetir?'
}

/**
 * Envia uma solicitação ao agente e executa as ferramentas autorizadas
 * até receber uma resposta final.
 */

export async function processAgentConversation(
  message: string,
  options: AgentConversationOptions,
): Promise<string> {
  const normalizedMessage = message.trim()

  if (!normalizedMessage) {
    return 'Não consegui identificar o que você disse. Pode repetir?'
  }

  const signal = options.signal
  throwIfAborted(signal)

  const sessionId = conversationSession.getSessionId()

  let result = await sendAgentMessage(
    sessionId,
    normalizedMessage,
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
      { captureImage: options.captureImage },
      signal,
    )

    throwIfAborted(signal)

    result = await sendAgentToolResult(toolResult, signal)
  }

  return 'Preciso dividir essa solicitação em etapas menores. Pode me dizer novamente o que deseja?'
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
