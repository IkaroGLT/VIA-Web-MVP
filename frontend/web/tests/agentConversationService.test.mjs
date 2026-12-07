import assert from 'node:assert/strict'
import test from 'node:test'

import {
  processAgentConversation,
} from '../src/services/agent/agentConversationService.ts'
import { executeAgentTool } from '../src/services/agent/agentToolExecutor.ts'
import {
  CameraCaptureError,
  encodeWithinLimit,
  mapMediaError,
} from '../src/services/camera/cameraCapture.ts'
import { conversationSession } from '../src/services/voice/conversationSession.ts'

/** Substitui o fetch por respostas prontas, na ordem das chamadas. */
function mockFetch(responses) {
  const calls = []
  const queue = [...responses]

  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) })
    const next = queue.shift()

    if (!next) throw new Error(`Chamada inesperada: ${url}`)

    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  return calls
}

function completed(text, sessionId = 's') {
  return {
    body: {
      success: true,
      sessionId,
      status: 'completed',
      response: { type: 'final', text },
    },
  }
}

function requiresTool(overrides = {}) {
  return {
    body: {
      success: true,
      sessionId: 's',
      status: 'requires_tool',
      toolCall: {
        id: 'call-1',
        name: 'capture_image',
        arguments: { purpose: 'describe_surroundings' },
        confirmationRequired: false,
        ...overrides,
      },
    },
  }
}

function errorBody(code, status) {
  return {
    status,
    body: { success: false, error: { code, message: 'x', retryable: false } },
  }
}

const jpeg = () =>
  new File([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])], 'foto.jpg', {
    type: 'image/jpeg',
  })

test.beforeEach(() => {
  conversationSession.startNewSession()
})

test('comandos locais respondem sem chamar o backend', async () => {
  const calls = mockFetch([])
  const options = { captureImage: async () => jpeg() }

  const ajuda = await processAgentConversation('VIA, o que você sabe fazer?', options)
  assert.match(ajuda.response, /descrever/)

  const cancelar = await processAgentConversation('deixa pra lá', options)
  assert.match(cancelar.response, /cancelei/)

  assert.equal(calls.length, 0)
})

test('encerrar volta à espera e troca a sessão', async () => {
  const before = conversationSession.getSessionId()
  const calls = mockFetch([{ body: { success: true, sessionId: before, status: 'ended' } }])

  const turn = await processAgentConversation('tchau VIA', {
    captureImage: async () => jpeg(),
  })

  assert.equal(turn.endConversation, true)
  assert.equal(conversationSession.hasActiveSession(), false)

  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(calls[0].url, '/api/agent/end')
  assert.equal(calls[0].body.sessionId, before)
})

test('pedido com foto envia a imagem e fala a resposta final', async () => {
  const calls = mockFetch([requiresTool(), completed('Um copo azul.')])
  const avisos = []

  const turn = await processAgentConversation('o que tem na minha frente?', {
    captureImage: async () => jpeg(),
    announceCapture: async () => {
      avisos.push('aviso')
    },
  })

  assert.equal(turn.response, 'Um copo azul.')
  assert.deepEqual(avisos, ['aviso'])
  assert.equal(calls[1].url, '/api/agent/tool-result')
  assert.equal(calls[1].body.status, 'completed')
  assert.equal(calls[1].body.result.mimeType, 'image/jpeg')
})

test('falha da câmera fecha a ferramenta no backend com a frase do erro', async () => {
  const calls = mockFetch([requiresTool(), completed('A câmera está sem permissão.')])

  const turn = await processAgentConversation('lê esse rótulo', {
    captureImage: async () => {
      throw new CameraCaptureError('permission_denied')
    },
  })

  assert.equal(turn.response, 'A câmera está sem permissão.')
  assert.equal(calls[1].body.status, 'failed')
  assert.equal(calls[1].body.error.code, 'CAPTURE_FAILED')
  assert.match(calls[1].body.error.message, /permissão para usar a câmera/)
})

test('erro do backend vira frase falada', async () => {
  mockFetch([errorBody('RATE_LIMITED', 429)])
  const erros = []

  const turn = await processAgentConversation('que horas são?', {
    captureImage: async () => jpeg(),
    onError: (error) => erros.push(error),
  })

  assert.equal(turn.failed, true)
  assert.match(turn.response, /muitos pedidos/)
  assert.equal(erros.length, 1)
})

test('sessão encerrada no backend: cria outra e tenta uma vez', async () => {
  const before = conversationSession.getSessionId()
  const calls = mockFetch([errorBody('SESSION_NOT_FOUND', 404), completed('Oi!')])

  const turn = await processAgentConversation('oi', {
    captureImage: async () => jpeg(),
  })

  assert.equal(turn.response, 'Oi!')
  assert.notEqual(calls[1].body.sessionId, before)
})

test('cancelamento é relançado, não vira frase', async () => {
  mockFetch([completed('não deveria chegar')])
  const controller = new AbortController()
  controller.abort()

  await assert.rejects(
    processAgentConversation('oi', {
      captureImage: async () => jpeg(),
      signal: controller.signal,
    }),
    { name: 'AbortError' },
  )
})

test('confirmação: só tira a foto depois de um sim', async () => {
  const toolCall = {
    id: 'call-confirm',
    name: 'capture_image',
    arguments: { purpose: 'read_text' },
    confirmationRequired: true,
  }
  let capturas = 0
  const captureImage = async () => {
    capturas += 1
    return jpeg()
  }

  const recusada = await executeAgentTool('s1', toolCall, {
    captureImage,
    confirmCapture: async () => false,
  })
  assert.equal(recusada.status, 'failed')
  assert.equal(recusada.error.code, 'USER_DECLINED')
  assert.equal(capturas, 0)

  const semPergunta = await executeAgentTool('s2', toolCall, { captureImage })
  assert.equal(semPergunta.error.code, 'CONFIRMATION_REQUIRED')

  const aceita = await executeAgentTool('s3', toolCall, {
    captureImage,
    confirmCapture: async () => true,
  })
  assert.equal(aceita.status, 'completed')
  assert.equal(capturas, 1)
})

test('não pede confirmação para ferramenta inválida', async () => {
  let perguntas = 0

  const result = await executeAgentTool(
    's4',
    {
      id: 'call-x',
      name: 'capture_image',
      arguments: { purpose: 'qualquer_coisa' },
      confirmationRequired: true,
    },
    {
      captureImage: async () => jpeg(),
      confirmCapture: async () => {
        perguntas += 1
        return true
      },
    },
  )

  assert.equal(result.error.code, 'INVALID_TOOL_ARGUMENTS')
  assert.equal(perguntas, 0)
})

test('compressão reduz as dimensões quando a qualidade não basta', async () => {
  const tentativas = []
  const blob = await encodeWithinLimit(async (scale, quality) => {
    tentativas.push([scale, quality])
    // Só cabe com metade do tamanho.
    return new Blob([new Uint8Array(scale <= 0.5 ? 10 : 100)])
  }, 50)

  assert.equal(blob.size, 10)
  assert.equal(tentativas.at(-1)[0], 0.5)
  assert.ok(tentativas.some(([scale]) => scale === 0.75))
})

test('compressão desiste quando nada cabe', async () => {
  const blob = await encodeWithinLimit(async () => new Blob([new Uint8Array(100)]), 50)
  assert.equal(blob, null)
})

test('erros da câmera viram motivos conhecidos', () => {
  const erro = (name) => Object.assign(new Error('x'), { name })

  assert.equal(mapMediaError(erro('NotAllowedError')), 'permission_denied')
  assert.equal(mapMediaError(erro('NotFoundError')), 'not_found')
  assert.equal(mapMediaError(erro('NotReadableError')), 'in_use')
  assert.equal(mapMediaError(erro('Qualquer')), 'capture_failed')
})
