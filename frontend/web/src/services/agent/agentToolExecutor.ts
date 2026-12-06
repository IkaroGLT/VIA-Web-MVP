
import type {
  AgentToolCall,
  AgentToolResult,
} from './agentClient'

const ALLOWED_TOOL_NAME = 'capture_image'
const MAX_IMAGE_BYTES = 2 * 1024 * 1024

const ALLOWED_PURPOSES = [
  'describe_surroundings',
  'read_text',
  'identify_object',
  'answer_question',
] as const

type CapturePurpose = (typeof ALLOWED_PURPOSES)[number]

export interface AgentToolExecutorOptions {
  captureImage: () => Promise<File>
}

const executions = new Map<string, Promise<AgentToolResult>>()

function getExecutionKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}:${toolCallId}`
}

function isCapturePurpose(value: unknown): value is CapturePurpose {
  return (
    typeof value === 'string' &&
    ALLOWED_PURPOSES.includes(value as CapturePurpose)
  )
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Operação cancelada.', 'AbortError')
  }
}

async function fileToBase64(
  file: File,
  signal?: AbortSignal,
): Promise<string> {
  throwIfAborted(signal)

  if (file.type !== 'image/jpeg') {
    throw new Error('A câmera não retornou uma imagem JPEG válida.')
  }

  if (file.size <= 0 || file.size > MAX_IMAGE_BYTES) {
    throw new Error('A imagem ultrapassa o tamanho permitido.')
  }

  const buffer = await file.arrayBuffer()
  throwIfAborted(signal)

  const bytes = new Uint8Array(buffer)
  let binary = ''
  const chunkSize = 0x8000

  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    throwIfAborted(signal)

    const chunk = bytes.subarray(offset, offset + chunkSize)
    binary += String.fromCharCode(...chunk)
  }

  return btoa(binary)
}

function createFailure(
  sessionId: string,
  toolCall: AgentToolCall,
  code: string,
  message: string,
): AgentToolResult {
  return {
    sessionId,
    toolCallId: toolCall.id,
    toolName: toolCall.name,
    status: 'failed',
    error: { code, message },
  }
}

async function executeCapture(
  sessionId: string,
  toolCall: AgentToolCall,
  options: AgentToolExecutorOptions,
  signal?: AbortSignal,
): Promise<AgentToolResult> {
  throwIfAborted(signal)

  if (toolCall.name !== ALLOWED_TOOL_NAME) {
    return createFailure(
      sessionId,
      toolCall,
      'TOOL_NOT_ALLOWED',
      'A ferramenta solicitada não está disponível.',
    )
  }

  if (toolCall.confirmationRequired) {
    return createFailure(
      sessionId,
      toolCall,
      'CONFIRMATION_REQUIRED',
      'Esta ação exige confirmação do usuário.',
    )
  }

  if (!isCapturePurpose(toolCall.arguments?.purpose)) {
    return createFailure(
      sessionId,
      toolCall,
      'INVALID_TOOL_ARGUMENTS',
      'O motivo da captura não foi reconhecido.',
    )
  }

  try {
    const file = await options.captureImage()
    throwIfAborted(signal)

    const imageBase64 = await fileToBase64(file, signal)
    throwIfAborted(signal)

    return {
      sessionId,
      toolCallId: toolCall.id,
      toolName: toolCall.name,
      status: 'completed',
      result: {
        imageBase64,
        mimeType: 'image/jpeg',
      },
    }
  } catch (error) {
    if (signal?.aborted) {
      throw new DOMException('Operação cancelada.', 'AbortError')
    }

    return createFailure(
      sessionId,
      toolCall,
      'CAPTURE_FAILED',
      error instanceof Error
        ? error.message
        : 'Não foi possível capturar a imagem.',
    )
  }
}

export function executeAgentTool(
  sessionId: string,
  toolCall: AgentToolCall,
  options: AgentToolExecutorOptions,
  signal?: AbortSignal,
): Promise<AgentToolResult> {
  throwIfAborted(signal)

  const key = getExecutionKey(sessionId, toolCall.id)
  const existing = executions.get(key)

  if (existing) {
    return existing
  }

  const execution = executeCapture(
    sessionId,
    toolCall,
    options,
    signal,
  )

  executions.set(key, execution)

  void execution.then(
    () => {
      if (executions.get(key) === execution) {
        executions.delete(key)
      }
    },
    () => {
      if (executions.get(key) === execution) {
        executions.delete(key)
      }
    },
  )

  return execution
}

export function clearAgentToolExecutions(): void {
  executions.clear()
}
