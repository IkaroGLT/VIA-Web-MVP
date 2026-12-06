
import {
  GeminiServiceError,
  getGeminiClient,
  getGeminiModel,
  toGeminiServiceError,
} from '../gemini.js'

import { validateImagePayload } from '../image-validation.js'

import { LISTENING_PROMPT, VIA_AGENT_INSTRUCTIONS } from './agentPrompt.js'

import {
  AgentError,
  type AgentMessageInput,
  type AgentSuccessBody,
  type ToolResultInput,
} from './agentTypes.js'

import {
  createEmptySession,
  markToolCallCompleted,
  MAX_CONTEXT_TURNS,
  type AgentSession,
  type SessionStore,
} from './sessionStore.js'

import {
  getGeminiToolDeclarations,
  getTool,
} from './toolRegistry.js'

import { stripWakePhrase } from './wakePhrase.js'

/* ------------------------------------------------------------------ */
/* Integração com o Gemini                                             */
/* ------------------------------------------------------------------ */

export interface InteractionStep {
  type: string
  [key: string]: unknown
}

/** Parte da resposta do Gemini que o agente utiliza. */
export interface InteractionLike {
  id: string
  status?: string
  output_text?: string
  steps?: InteractionStep[]
}

export type CreateInteraction = (params: {
  previousInteractionId?: string
  input: string | InteractionStep[]
}) => Promise<InteractionLike>

const MAX_RESPONSE_CHARS = 1000

/** Implementação real, usando a API interactions do SDK. */
export const createGeminiInteraction: CreateInteraction = async ({
  previousInteractionId,
  input,
}) => {
  const client = getGeminiClient()

  try {
    const interaction = await client.interactions.create({
      model: getGeminiModel(),
      system_instruction: VIA_AGENT_INSTRUCTIONS,
      tools: getGeminiToolDeclarations(),
      store: true,
      previous_interaction_id: previousInteractionId,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      input: input as any,
      generation_config: {
        max_output_tokens: 300,
        temperature: 0.3,
      },
    })

    return interaction as unknown as InteractionLike
  } catch (error) {
    throw toGeminiServiceError(error)
  }
}

export interface AgentDependencies {
  store: SessionStore
  createInteraction: CreateInteraction
}

/* ------------------------------------------------------------------ */
/* Validação das entradas                                              */
/* ------------------------------------------------------------------ */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const MAX_MESSAGE_CHARS = 1000

function invalid(message: string): AgentError {
  return new AgentError(400, 'INVALID_REQUEST', message)
}

function asObject(body: unknown): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw invalid('A requisição enviada é inválida.')
  }

  return body as Record<string, unknown>
}

function readSessionId(payload: Record<string, unknown>): string {
  const { sessionId } = payload

  if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) {
    throw invalid('O identificador da sessão é inválido.')
  }

  return sessionId.toLowerCase()
}

export function parseAgentMessage(body: unknown): AgentMessageInput {
  const payload = asObject(body)
  const sessionId = readSessionId(payload)
  const { message, locale } = payload

  if (typeof message !== 'string' || !message.trim()) {
    throw invalid('A mensagem não foi informada.')
  }

  if (message.length > MAX_MESSAGE_CHARS) {
    throw invalid('A mensagem ultrapassa o tamanho permitido.')
  }

  if (locale !== undefined && locale !== 'pt-BR') {
    throw invalid('Somente o idioma pt-BR é suportado.')
  }

  return { sessionId, message: message.trim() }
}

export function parseToolResult(body: unknown): ToolResultInput {
  const payload = asObject(body)
  const sessionId = readSessionId(payload)
  const { toolCallId, toolName, status } = payload

  if (
    typeof toolCallId !== 'string' ||
    !toolCallId ||
    toolCallId.length > 200
  ) {
    throw invalid('O identificador da chamada é inválido.')
  }

  if (typeof toolName !== 'string' || !toolName) {
    throw invalid('O nome da ferramenta não foi informado.')
  }

  if (status === 'completed') {
    return {
      sessionId,
      toolCallId,
      toolName,
      status,
      result: payload.result,
    }
  }

  if (status === 'failed') {
    const error =
      typeof payload.error === 'object' && payload.error !== null
        ? (payload.error as Record<string, unknown>)
        : {}

    return {
      sessionId,
      toolCallId,
      toolName,
      status,
      error: {
        code:
          typeof error.code === 'string'
            ? error.code.slice(0, 64)
            : 'TOOL_EXECUTION_FAILED',
        message:
          typeof error.message === 'string'
            ? error.message.slice(0, 200)
            : 'A ferramenta não pôde ser executada.',
      },
    }
  }

  throw invalid('O status da ferramenta deve ser completed ou failed.')
}

/* ------------------------------------------------------------------ */
/* Ciclo do agente                                                     */
/* ------------------------------------------------------------------ */

const sessionNotFound = () =>
  new AgentError(
    404,
    'SESSION_NOT_FOUND',
    'A sessão não existe mais ou foi encerrada.',
  )

function errorResult(callId: string, name: string, message: string) {
  return {
    type: 'function_result',
    call_id: callId,
    name,
    is_error: true,
    result: message,
  }
}

/**
 * Persiste uma sessão ativa.
 *
 * O retorno false significa que o armazenamento recusou a gravação,
 * normalmente porque outra operação já encerrou a sessão.
 */
async function saveActiveSession(
  deps: AgentDependencies,
  session: AgentSession,
): Promise<void> {
  const saved = await deps.store.save(session)

  if (!saved) {
    throw sessionNotFound()
  }
}

/** Garante que a sessão não foi encerrada enquanto o Gemini respondia. */
async function ensureStillActive(
  deps: AgentDependencies,
  sessionId: string,
): Promise<void> {
  const latest = await deps.store.get(sessionId)

  if (!latest || latest.status !== 'active') {
    throw sessionNotFound()
  }
}

function extractText(interaction: InteractionLike): string {
  const direct = interaction.output_text?.trim()

  if (direct) {
    return direct
  }

  const parts: string[] = []

  for (const step of interaction.steps ?? []) {
    if (step.type !== 'model_output' || !Array.isArray(step.content)) {
      continue
    }

    for (const content of step.content as Array<Record<string, unknown>>) {
      if (content.type === 'text' && typeof content.text === 'string') {
        parts.push(content.text)
      }
    }
  }

  return parts.join(' ').trim()
}

function extractFunctionCalls(interaction: InteractionLike) {
  return (interaction.steps ?? [])
    .filter((step) => step.type === 'function_call')
    .map((step) => ({
      id: String(step.id ?? ''),
      name: String(step.name ?? ''),
      arguments: step.arguments,
    }))
    .filter((call) => call.id && call.name)
}

/**
 * Transforma a resposta do Gemini em resposta do contrato.
 * Ferramentas fora do registro nunca chegam ao frontend.
 */
async function resolveInteraction(
  deps: AgentDependencies,
  session: AgentSession,
  interaction: InteractionLike,
  allowFollowUp = true,
): Promise<AgentSuccessBody> {
  session.lastInteractionId = interaction.id

  const calls = extractFunctionCalls(interaction)
  const allowedIndex = calls.findIndex((call) => getTool(call.name))

  if (allowedIndex >= 0) {
    const call = calls[allowedIndex]
    const tool = getTool(call.name)!
    const args = tool.sanitizeArguments(call.arguments)

    session.pendingToolCall = {
      id: call.id,
      name: call.name,
      arguments: args,
      interactionId: interaction.id,
      extraCallIds: calls
        .filter((_, index) => index !== allowedIndex)
        .map(({ id, name }) => ({ id, name })),
    }

    return {
      success: true,
      sessionId: session.sessionId,
      status: 'requires_tool',
      toolCall: {
        id: call.id,
        name: call.name,
        arguments: args,
        confirmationRequired: tool.confirmationRequired,
      },
    }
  }

  if (calls.length > 0) {
    console.warn('[VIA] Ferramenta não autorizada solicitada pelo modelo.', {
      names: calls.map((call) => call.name.slice(0, 64)),
    })

    if (!allowFollowUp) {
      throw new GeminiServiceError('unavailable')
    }

    const followUp = await deps.createInteraction({
      previousInteractionId: interaction.id,
      input: calls.map((call) =>
        errorResult(call.id, call.name, 'Ferramenta não disponível no VIA.'),
      ),
    })

    return resolveInteraction(deps, session, followUp, false)
  }

  const text = extractText(interaction).slice(0, MAX_RESPONSE_CHARS)

  if (!text) {
    throw new GeminiServiceError('unavailable')
  }

  return {
    success: true,
    sessionId: session.sessionId,
    status: 'completed',
    response: {
      type: text.endsWith('?') ? 'clarification' : 'final',
      text,
    },
  }
}

/** POST /api/agent */
export async function handleAgentMessage(
  deps: AgentDependencies,
  input: AgentMessageInput,
): Promise<AgentSuccessBody> {
  const stored = await deps.store.get(input.sessionId)

  if (stored?.status === 'ended') {
    throw sessionNotFound()
  }

  const session = stored ?? createEmptySession(input.sessionId)

  // Compatibilidade com sessões criadas antes da inclusão do contador.
  session.turnCount ??= 0
  session.completedToolCallIds ??= []

  const { request } = stripWakePhrase(input.message)

  // Só o chamado, sem pedido: responde sem gastar cota da IA.
  if (!request) {
    await saveActiveSession(deps, session)

    return {
      success: true,
      sessionId: session.sessionId,
      status: 'completed',
      response: { type: 'final', text: LISTENING_PROMPT },
    }
  }

  const userInput = {
    type: 'user_input',
    content: [{ type: 'text', text: request }],
  }

  let input_: string | InteractionStep[] = request
  let previousInteractionId = session.lastInteractionId

  const pending = session.pendingToolCall

  if (pending) {
    // A chamada pendente precisa ser fechada antes de continuar.
    // Não reiniciamos o contexto enquanto houver uma chamada aberta.
    input_ = [
      errorResult(
        pending.id,
        pending.name,
        'O usuário fez um novo pedido antes da execução. A ação foi cancelada.',
      ),
      ...pending.extraCallIds.map(({ id, name }) =>
        errorResult(id, name, 'Ação cancelada.'),
      ),
      userInput,
    ]

    previousInteractionId = pending.interactionId

    markToolCallCompleted(session, pending.id)
    session.pendingToolCall = undefined
  } else if (session.turnCount >= MAX_CONTEXT_TURNS) {
    // Atingiu o limite: começa uma nova cadeia de contexto no Gemini.
    session.lastInteractionId = undefined
    previousInteractionId = undefined
    session.turnCount = 0
  }

    // Conta uma mensagem do usuário, independentemente de haver ferramentas.
  // Chamadas internas de function_result não incrementam este contador.
  session.turnCount += 1

  // Persiste a sessão antes da chamada externa.
  // Isso permite verificar corretamente se ela foi encerrada
  // enquanto o Gemini estava processando a solicitação.
  await saveActiveSession(deps, session)

  const interaction = await deps.createInteraction({
    previousInteractionId,
    input: input_,
  })

  const result = await resolveInteraction(deps, session, interaction)

  await ensureStillActive(deps, session.sessionId)
  await saveActiveSession(deps, session)

  return result
}

/** POST /api/agent/tool-result */
export async function handleToolResult(
  deps: AgentDependencies,
  input: ToolResultInput,
): Promise<AgentSuccessBody> {
  const session = await deps.store.get(input.sessionId)

  if (!session || session.status !== 'active') {
    throw sessionNotFound()
  }

  session.turnCount ??= 0
  session.completedToolCallIds ??= []

  if (session.completedToolCallIds.includes(input.toolCallId)) {
    throw new AgentError(
      409,
      'INVALID_TOOL_CALL',
      'Esta chamada de ferramenta já foi processada.',
    )
  }

  const pending = session.pendingToolCall

  if (
    !pending ||
    pending.id !== input.toolCallId ||
    pending.name !== input.toolName
  ) {
    throw new AgentError(
      404,
      'INVALID_TOOL_CALL',
      'Não há chamada de ferramenta pendente com este identificador.',
    )
  }

  const claimed = await deps.store.claimToolCall(
    session.sessionId,
    pending.id,
  )

  if (!claimed) {
    throw new AgentError(
      409,
      'INVALID_TOOL_CALL',
      'Esta chamada de ferramenta já está em processamento.',
    )
  }

  try {
    let mainResult: Record<string, unknown>

    if (input.status === 'completed') {
      // Mesmas regras de imagem do /api/describe.
      const image = validateImagePayload(input.result)

      mainResult = {
        type: 'function_result',
        call_id: pending.id,
        name: pending.name,
        result: [
          {
            type: 'text',
            text: 'Foto capturada agora pela câmera do usuário.',
          },
          {
            type: 'image',
            data: image.toString('base64'),
            mime_type: 'image/jpeg',
          },
        ],
      }
    } else {
      mainResult = errorResult(
        pending.id,
        pending.name,
        `A captura falhou (${input.error.code}): ${input.error.message}`,
      )
    }

    const interaction = await deps.createInteraction({
      previousInteractionId: pending.interactionId,
      input: [
        mainResult as InteractionStep,
        ...pending.extraCallIds.map(({ id, name }) =>
          errorResult(id, name, 'Ação não executada.'),
        ),
      ],
    })

    session.pendingToolCall = undefined
    markToolCallCompleted(session, pending.id)

    const result = await resolveInteraction(deps, session, interaction)

    await ensureStillActive(deps, session.sessionId)
    await saveActiveSession(deps, session)

    return result
  } catch (error) {
    // Permite nova tentativa da mesma chamada após falha recuperável.
    await deps.store.releaseToolCall(session.sessionId, pending.id)
    throw error
  }
}

/** POST /api/agent/end — encerra a sessão e invalida operações pendentes. */
export async function handleEndSession(
  deps: AgentDependencies,
  sessionId: string,
): Promise<AgentSuccessBody> {
  const session =
    (await deps.store.get(sessionId)) ?? createEmptySession(sessionId)

  session.status = 'ended'
  session.pendingToolCall = undefined
  session.lastInteractionId = undefined
  session.turnCount = 0

  const saved = await deps.store.save(session)

  if (!saved) {
    throw sessionNotFound()
  }

  return { success: true, sessionId, status: 'ended' }
}

export function parseEndSession(body: unknown): string {
  return readSessionId(asObject(body))
}
