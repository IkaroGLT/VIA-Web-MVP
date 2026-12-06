import assert from 'node:assert/strict'
import test from 'node:test'

import { createAgentConversation } from '../src/services/agent/agentConversation.ts'
import { AJUDA_AGENTE, CAPTURA, DESPEDIDA, ERROS_AGENTE, FALHA_CAMERA, QUALIDADE } from '../src/services/agent/agentMessages.ts'
import { AgentClientError } from '../src/services/agent/agentTypes.ts'

const signal = () => new AbortController().signal

const speak = (text) => ({ kind: 'speak', type: 'final', text })
const capturePedido = (confirmationRequired = false, name = 'capture_image') => ({
  kind: 'tool',
  toolCall: { id: 'c1', name, arguments: { purpose: 'describe_surroundings' }, confirmationRequired },
})
const fotoBoa = { ok: true, imageBase64: '/9j/2Q==', mimeType: 'image/jpeg', quality: { meanLuminance: 120 } }

function criar({ replies = [], toolReplies = [], capture = async () => fotoBoa, confirm } = {}) {
  const log = { messages: [], toolResults: [], ended: [], announced: [], captures: 0 }
  let ids = 0

  const client = {
    async sendMessage(sessionId, message) {
      log.messages.push({ sessionId, message })
      const next = replies.shift()
      if (next instanceof Error) throw next
      return next
    },
    async sendToolResult(payload) {
      log.toolResults.push(payload)
      const next = toolReplies.shift()
      if (next instanceof Error) throw next
      return next
    },
    async endSession(sessionId) {
      log.ended.push(sessionId)
    },
  }

  const conversation = createAgentConversation({
    client,
    createSessionId: () => `sessao-${++ids}`,
    capture: async (s) => {
      log.captures += 1
      return capture(s)
    },
    announce: async (text) => {
      log.announced.push(text)
    },
    announceInBackground: (text) => log.announced.push(text),
    confirm,
  })

  return { conversation, log }
}

test('resposta direta do agente', async () => {
  const { conversation, log } = criar({ replies: [speak('São três horas.')] })
  const turn = await conversation.processRequest({ transcript: 'que horas são' }, signal())

  assert.deepEqual(turn, { response: 'São três horas.' })
  assert.equal(log.messages[0].sessionId, 'sessao-1')
})

test('captura a foto quando o agente pede e envia o resultado', async () => {
  const { conversation, log } = criar({
    replies: [capturePedido()],
    toolReplies: [speak('Uma mesa com um copo.')],
  })

  const turn = await conversation.processRequest({ transcript: 'o que tem na minha frente' }, signal())

  assert.equal(turn.response, 'Uma mesa com um copo.')
  assert.deepEqual(log.announced, [CAPTURA.inicio, CAPTURA.concluida])
  assert.deepEqual(log.toolResults[0], {
    sessionId: 'sessao-1',
    toolCallId: 'c1',
    toolName: 'capture_image',
    status: 'completed',
    result: { imageBase64: '/9j/2Q==', mimeType: 'image/jpeg' },
  })
})

test('foto escura não é enviada', async () => {
  const { conversation, log } = criar({
    replies: [capturePedido()],
    capture: async () => ({ ...fotoBoa, quality: { meanLuminance: 5, issue: 'too_dark' } }),
  })

  const turn = await conversation.processRequest({ transcript: 'o que é isso' }, signal())

  assert.equal(turn.response, QUALIDADE.too_dark)
  assert.equal(log.toolResults.length, 0)
})

test('falha da câmera é falada', async () => {
  const { conversation } = criar({
    replies: [capturePedido()],
    capture: async () => ({ ok: false, reason: 'permission_denied' }),
  })

  const turn = await conversation.processRequest({ transcript: 'o que é isso' }, signal())
  assert.equal(turn.response, FALHA_CAMERA.permission_denied)
})

test('pede confirmação quando exigido e respeita o não', async () => {
  const { conversation, log } = criar({ replies: [capturePedido(true)], confirm: async () => false })

  const turn = await conversation.processRequest({ transcript: 'acho que tem algo aqui' }, signal())

  assert.equal(turn.response, CAPTURA.recusada)
  assert.equal(log.captures, 0)
})

test('sem forma de confirmar, não executa', async () => {
  const { conversation, log } = criar({ replies: [capturePedido(true)] })
  await conversation.processRequest({ transcript: 'olha isso' }, signal())
  assert.equal(log.captures, 0)
})

test('recusa ferramenta fora da lista', async () => {
  const { conversation, log } = criar({ replies: [capturePedido(false, 'delete_files')] })
  const turn = await conversation.processRequest({ transcript: 'apague tudo' }, signal())

  assert.equal(log.captures, 0)
  assert.equal(log.toolResults.length, 0)
  assert.match(turn.response, /Não consigo/)
})

test('comandos locais não chamam o backend', async () => {
  const { conversation, log } = criar()

  assert.deepEqual(await conversation.processRequest({ transcript: 'ajuda' }, signal()), { response: AJUDA_AGENTE })
  assert.equal((await conversation.processRequest({ transcript: 'cancela' }, signal())).response.length > 0, true)
  assert.equal(log.messages.length, 0)
})

test('encerrar fecha a sessão e volta à espera', async () => {
  const { conversation, log } = criar({ replies: [speak('Oi.')] })

  await conversation.processRequest({ transcript: 'oi' }, signal())
  const turn = await conversation.processRequest({ transcript: 'tchau' }, signal())

  assert.deepEqual(turn, { response: DESPEDIDA, endConversation: true })
  assert.deepEqual(log.ended, ['sessao-1'])
  assert.equal(conversation.getSessionId(), 'sessao-2')
})

test('erros viram frases faladas', async () => {
  const { conversation } = criar({ replies: [new AgentClientError('OFFLINE', 'x', true)] })
  const turn = await conversation.processRequest({ transcript: 'oi' }, signal())
  assert.equal(turn.response, ERROS_AGENTE.OFFLINE)
})

test('sessão expirada: cria outra e tenta de novo uma vez', async () => {
  const { conversation, log } = criar({
    replies: [new AgentClientError('SESSION_NOT_FOUND', 'x'), speak('Pronto.')],
  })

  const turn = await conversation.processRequest({ transcript: 'oi' }, signal())

  assert.equal(turn.response, 'Pronto.')
  assert.deepEqual(log.messages.map((m) => m.sessionId), ['sessao-1', 'sessao-2'])
})

test('cancelamento não vira frase: propaga para o controlador', async () => {
  const controller = new AbortController()
  const { conversation, log } = criar({ replies: [capturePedido()] })

  const pending = conversation.processRequest({ transcript: 'o que tem aqui' }, controller.signal)
  controller.abort()

  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(log.toolResults.length, 0)
})

test('limita fotos seguidas no mesmo pedido', async () => {
  const { conversation, log } = criar({
    replies: [capturePedido()],
    toolReplies: [capturePedido(), capturePedido()],
  })

  const turn = await conversation.processRequest({ transcript: 'o que tem aqui' }, signal())

  assert.equal(turn.response, ERROS_AGENTE.UNKNOWN)
  assert.equal(log.captures, 2)
})
