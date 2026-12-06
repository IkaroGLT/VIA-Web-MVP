import { beforeEach, describe, expect, it, vi } from 'vitest'

import {
  handleAgentMessage,
  handleEndSession,
  handleToolResult,
  parseAgentMessage,
  parseToolResult,
  type AgentDependencies,
  type CreateInteraction,
  type InteractionLike,
} from './agentService.js'

import { AgentError } from './agentTypes.js'
import {
  MAX_CONTEXT_TURNS,
  MemorySessionStore,
} from './sessionStore.js'
import { ApiInputError } from '../image-validation.js'

const SESSION = '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b'
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')

const textReply = (id: string, text: string): InteractionLike => ({
  id,
  status: 'completed',
  output_text: text,
})

const captureCall = (
  id: string,
  callId = 'call-1',
  name = 'capture_image',
): InteractionLike => ({
  id,
  status: 'requires_action',
  steps: [
    {
      type: 'function_call',
      id: callId,
      name,
      arguments: { purpose: 'describe_surroundings' },
    },
  ],
})

let store: MemorySessionStore
let gemini: ReturnType<typeof vi.fn<CreateInteraction>>
let deps: AgentDependencies

beforeEach(() => {
  store = new MemorySessionStore()
  gemini = vi.fn<CreateInteraction>()
  deps = { store, createInteraction: gemini }
})

async function askForPhoto() {
  gemini.mockResolvedValueOnce(captureCall('int-1'))

  return handleAgentMessage(deps, {
    sessionId: SESSION,
    message: 'o que tem na minha frente?',
  })
}

describe('POST /api/agent', () => {
  it('responde texto direto e guarda a interação', async () => {
    gemini.mockResolvedValueOnce(textReply('int-1', 'São três horas.'))

    const result = await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'me ajuda VIA, que horas são?',
    })

    expect(result).toEqual({
      success: true,
      sessionId: SESSION,
      status: 'completed',
      response: { type: 'final', text: 'São três horas.' },
    })
    expect(gemini).toHaveBeenCalledWith({
      previousInteractionId: undefined,
      input: 'que horas são?',
    })
    expect((await store.get(SESSION))?.lastInteractionId).toBe('int-1')
  })

  it('responde ao chamado vazio sem chamar a IA', async () => {
    const result = await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'Me ajuda, VIA!',
    })

    expect(gemini).not.toHaveBeenCalled()
    expect(result).toMatchObject({
      status: 'completed',
      response: { type: 'final' },
    })
  })

  it('marca perguntas como esclarecimento', async () => {
    gemini.mockResolvedValueOnce(
      textReply('int-1', 'Você quer que eu descreva o ambiente?'),
    )

    const result = await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'olha isso',
    })

    expect(result).toMatchObject({ response: { type: 'clarification' } })
  })

  it('continua a conversa a partir da interação anterior', async () => {
    gemini
      .mockResolvedValueOnce(textReply('int-1', 'Olá.'))
      .mockResolvedValueOnce(textReply('int-2', 'Claro.'))

    await handleAgentMessage(deps, { sessionId: SESSION, message: 'oi tudo bem' })
    await handleAgentMessage(deps, { sessionId: SESSION, message: 'e agora' })

    expect(gemini.mock.calls[1][0].previousInteractionId).toBe('int-1')
  })

  it('solicita a captura de imagem ao frontend', async () => {
    const result = await askForPhoto()

    expect(result).toEqual({
      success: true,
      sessionId: SESSION,
      status: 'requires_tool',
      toolCall: {
        id: 'call-1',
        name: 'capture_image',
        arguments: { purpose: 'describe_surroundings' },
        confirmationRequired: false,
      },
    })
    expect((await store.get(SESSION))?.pendingToolCall?.id).toBe('call-1')
  })

  it('nunca repassa ferramentas fora do registro', async () => {
    gemini
      .mockResolvedValueOnce(captureCall('int-1', 'call-x', 'delete_files'))
      .mockResolvedValueOnce(textReply('int-2', 'Não consigo fazer isso.'))

    const result = await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'apague tudo',
    })

    expect(result).toMatchObject({
      status: 'completed',
      response: { text: 'Não consigo fazer isso.' },
    })
    expect(gemini.mock.calls[1][0]).toMatchObject({
      previousInteractionId: 'int-1',
      input: [{ type: 'function_result', call_id: 'call-x', is_error: true }],
    })
  })

  it('fecha a chamada pendente quando o usuário faz outro pedido', async () => {
    await askForPhoto()
    gemini.mockResolvedValueOnce(textReply('int-2', 'Tudo bem.'))

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'deixa pra lá',
    })

    const call = gemini.mock.calls[1][0]
    expect(call.previousInteractionId).toBe('int-1')
    expect(call.input).toMatchObject([
      { type: 'function_result', call_id: 'call-1', is_error: true },
      { type: 'user_input' },
    ])
    expect((await store.get(SESSION))?.pendingToolCall).toBeUndefined()
  })

  it('recusa mensagens para sessão encerrada', async () => {
    await handleEndSession(deps, SESSION)

    await expect(
      handleAgentMessage(deps, { sessionId: SESSION, message: 'oi' }),
    ).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', statusCode: 404 })
  })
})


describe('Contexto e memória da conversa (VIA-15)', () => {
  it('não incrementa o contador em um chamado vazio', async () => {
    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'Me ajuda, VIA!',
    })

    const session = await store.get(SESSION)

    expect(session?.turnCount).toBe(0)
    expect(gemini).not.toHaveBeenCalled()
  })

  it('incrementa uma vez por mensagem do usuário', async () => {
    gemini
      .mockResolvedValueOnce(textReply('int-1', 'Olá.'))
      .mockResolvedValueOnce(textReply('int-2', 'Tudo bem.'))
      .mockResolvedValueOnce(textReply('int-3', 'Claro.'))

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'oi',
    })

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'tudo bem?',
    })

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'obrigado',
    })

    const session = await store.get(SESSION)

    expect(session?.turnCount).toBe(3)
  })

  it('reinicia a cadeia de contexto depois de 20 turnos', async () => {
    for (let turn = 1; turn <= MAX_CONTEXT_TURNS + 1; turn += 1) {
      gemini.mockResolvedValueOnce(
        textReply(`int-${turn}`, `Resposta ${turn}.`),
      )

      await handleAgentMessage(deps, {
        sessionId: SESSION,
        message: `mensagem ${turn}`,
      })
    }

    // A vigésima mensagem ainda utiliza a cadeia anterior.
    expect(gemini.mock.calls[MAX_CONTEXT_TURNS - 1][0])
      .toMatchObject({
        previousInteractionId: `int-${MAX_CONTEXT_TURNS - 1}`,
      })

    // A vigésima primeira inicia uma nova cadeia.
    expect(gemini.mock.calls[MAX_CONTEXT_TURNS][0])
      .toMatchObject({
        previousInteractionId: undefined,
        input: `mensagem ${MAX_CONTEXT_TURNS + 1}`,
      })

    const session = await store.get(SESSION)

    expect(session?.turnCount).toBe(1)
    expect(session?.lastInteractionId).toBe(
      `int-${MAX_CONTEXT_TURNS + 1}`,
    )
  })

  it('não incrementa o contador ao processar resultado de ferramenta', async () => {
    await askForPhoto()

    const before = await store.get(SESSION)

    expect(before?.turnCount).toBe(1)

    gemini.mockResolvedValueOnce(
      textReply('int-2', 'Há uma mesa à sua frente.'),
    )

    await handleToolResult(deps, {
      sessionId: SESSION,
      toolCallId: 'call-1',
      toolName: 'capture_image',
      status: 'completed',
      result: {
        imageBase64: JPEG,
        mimeType: 'image/jpeg',
      },
    })

    const after = await store.get(SESSION)

    expect(after?.turnCount).toBe(1)
  })

  it('preserva o contexto quando existe uma ferramenta pendente no limite', async () => {
    // Constrói os primeiros 19 turnos.
    for (let turn = 1; turn < MAX_CONTEXT_TURNS; turn += 1) {
      gemini.mockResolvedValueOnce(
        textReply(`int-${turn}`, `Resposta ${turn}.`),
      )

      await handleAgentMessage(deps, {
        sessionId: SESSION,
        message: `mensagem ${turn}`,
      })
    }

    // O vigésimo turno solicita uma ferramenta.
    gemini.mockResolvedValueOnce(captureCall('int-20'))

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'descreva o que está à minha frente',
    })

    const pendingSession = await store.get(SESSION)

    expect(pendingSession?.turnCount).toBe(MAX_CONTEXT_TURNS)
    expect(pendingSession?.pendingToolCall?.interactionId).toBe('int-20')

    // Uma nova mensagem cancela a chamada pendente,
    // mas continua a partir da interação que a solicitou.
    gemini.mockResolvedValueOnce(textReply('int-21', 'Tudo bem.'))

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'deixa para lá',
    })

    expect(gemini.mock.calls[MAX_CONTEXT_TURNS][0])
      .toMatchObject({
        previousInteractionId: 'int-20',
      })

    const afterPending = await store.get(SESSION)

    expect(afterPending?.pendingToolCall).toBeUndefined()
    expect(afterPending?.turnCount).toBe(MAX_CONTEXT_TURNS + 1)

    // Sem ferramenta pendente, a próxima mensagem reinicia a cadeia.
    gemini.mockResolvedValueOnce(textReply('int-22', 'Pode deixar.'))

    await handleAgentMessage(deps, {
      sessionId: SESSION,
      message: 'obrigado',
    })

    expect(gemini.mock.calls[MAX_CONTEXT_TURNS + 1][0])
      .toMatchObject({
        previousInteractionId: undefined,
        input: 'obrigado',
      })

    const finalSession = await store.get(SESSION)

    expect(finalSession?.turnCount).toBe(1)
    expect(finalSession?.lastInteractionId).toBe('int-22')
  })
})


describe('POST /api/agent/tool-result', () => {
  const completed = {
    sessionId: SESSION,
    toolCallId: 'call-1',
    toolName: 'capture_image',
    status: 'completed' as const,
    result: { imageBase64: JPEG, mimeType: 'image/jpeg' },
  }

  it('envia a foto ao Gemini e devolve a descrição', async () => {
    await askForPhoto()
    gemini.mockResolvedValueOnce(
      textReply('int-2', 'À sua frente há uma mesa com um copo.'),
    )

    const result = await handleToolResult(deps, completed)

    expect(result).toMatchObject({
      status: 'completed',
      response: { text: 'À sua frente há uma mesa com um copo.' },
    })
    expect(gemini.mock.calls[1][0]).toMatchObject({
      previousInteractionId: 'int-1',
      input: [
        {
          type: 'function_result',
          call_id: 'call-1',
          result: [
            { type: 'text' },
            { type: 'image', data: JPEG, mime_type: 'image/jpeg' },
          ],
        },
      ],
    })

    const session = await store.get(SESSION)
    expect(session?.pendingToolCall).toBeUndefined()
    expect(session?.lastInteractionId).toBe('int-2')
  })

  it('não processa a mesma chamada duas vezes', async () => {
    await askForPhoto()
    gemini.mockResolvedValueOnce(textReply('int-2', 'Uma mesa.'))

    await handleToolResult(deps, completed)

    await expect(handleToolResult(deps, completed)).rejects.toMatchObject({
      code: 'INVALID_TOOL_CALL',
      statusCode: 409,
    })
    expect(gemini).toHaveBeenCalledTimes(2)
  })

  it('bloqueia resultados simultâneos da mesma chamada', async () => {
    await askForPhoto()
    await store.claimToolCall(SESSION, 'call-1')

    await expect(handleToolResult(deps, completed)).rejects.toMatchObject({
      statusCode: 409,
    })
  })

  it('rejeita chamada desconhecida', async () => {
    await askForPhoto()

    await expect(
      handleToolResult(deps, { ...completed, toolCallId: 'outra' }),
    ).rejects.toMatchObject({ code: 'INVALID_TOOL_CALL', statusCode: 404 })
  })

  it('avisa o Gemini quando a captura falha, sem enviar imagem', async () => {
    await askForPhoto()
    gemini.mockResolvedValueOnce(
      textReply('int-2', 'Não consegui usar a câmera.'),
    )

    await handleToolResult(deps, {
      sessionId: SESSION,
      toolCallId: 'call-1',
      toolName: 'capture_image',
      status: 'failed',
      error: { code: 'CAMERA_CAPTURE_FAILED', message: 'Câmera ocupada.' },
    })

    expect(gemini.mock.calls[1][0].input).toMatchObject([
      { type: 'function_result', call_id: 'call-1', is_error: true },
    ])
  })

  it('valida a imagem e permite nova tentativa', async () => {
    await askForPhoto()

    await expect(
      handleToolResult(deps, {
        ...completed,
        result: { imageBase64: 'aGVsbG8=', mimeType: 'image/jpeg' },
      }),
    ).rejects.toBeInstanceOf(ApiInputError)

    gemini.mockResolvedValueOnce(textReply('int-2', 'Uma mesa.'))
    await expect(handleToolResult(deps, completed)).resolves.toMatchObject({
      status: 'completed',
    })
  })

  it('descarta o resultado se a sessão foi encerrada durante a análise', async () => {
    await askForPhoto()
    gemini.mockImplementationOnce(async () => {
      await handleEndSession(deps, SESSION)
      return textReply('int-2', 'Uma mesa.')
    })

    await expect(handleToolResult(deps, completed)).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND',
    })
  })

  it('recusa resultado após encerramento', async () => {
    await askForPhoto()
    await handleEndSession(deps, SESSION)

    await expect(handleToolResult(deps, completed)).rejects.toMatchObject({
      code: 'SESSION_NOT_FOUND',
    })
  })
})

describe('Validação das entradas', () => {
  it('exige sessionId UUID e mensagem', () => {
    expect(() =>
      parseAgentMessage({ sessionId: 'abc', message: 'oi' }),
    ).toThrow(AgentError)
    expect(() =>
      parseAgentMessage({ sessionId: SESSION, message: '   ' }),
    ).toThrow(AgentError)
    expect(() =>
      parseAgentMessage({ sessionId: SESSION, message: 'x'.repeat(1001) }),
    ).toThrow(AgentError)
    expect(
      parseAgentMessage({ sessionId: SESSION, message: ' oi ', locale: 'pt-BR' }),
    ).toEqual({ sessionId: SESSION, message: 'oi' })
  })

  it('exige status válido no resultado da ferramenta', () => {
    expect(() =>
      parseToolResult({
        sessionId: SESSION,
        toolCallId: 'call-1',
        toolName: 'capture_image',
        status: 'done',
      }),
    ).toThrow(AgentError)

    expect(
      parseToolResult({
        sessionId: SESSION,
        toolCallId: 'call-1',
        toolName: 'capture_image',
        status: 'failed',
      }),
    ).toMatchObject({ error: { code: 'TOOL_EXECUTION_FAILED' } })
  })
})
