import assert from 'node:assert/strict'
import test from 'node:test'

import { createAgentClient, parseAgentReply } from '../src/services/agent/agentClient.ts'

const SESSION = '3f1c2b9a-4d5e-4f60-8a7b-1c2d3e4f5a6b'

function fakeFetch(status, body, calls = []) {
  return async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) })
    return { ok: status < 400, status, json: async () => body }
  }
}

test('interpreta resposta final e pedido de ferramenta', () => {
  assert.deepEqual(
    parseAgentReply({ success: true, status: 'completed', response: { type: 'final', text: ' Olá ' } }),
    { kind: 'speak', type: 'final', text: 'Olá' },
  )

  const tool = parseAgentReply({
    success: true,
    status: 'requires_tool',
    toolCall: { id: 'c1', name: 'capture_image', arguments: { purpose: 'read_text' } },
  })
  assert.equal(tool.kind, 'tool')
  // Sem o campo, por segurança, exige confirmação.
  assert.equal(tool.toolCall.confirmationRequired, true)
})

test('rejeita formato inesperado', () => {
  assert.throws(() => parseAgentReply({ success: true, status: 'completed' }), { code: 'INVALID_RESPONSE' })
  assert.throws(() => parseAgentReply('oi'), { code: 'INVALID_RESPONSE' })
})

test('envia mensagem com sessionId e locale', async () => {
  const calls = []
  const client = createAgentClient({
    baseUrl: 'https://api.exemplo/',
    isOnline: () => true,
    fetchImpl: fakeFetch(200, { success: true, status: 'completed', response: { type: 'final', text: 'ok' } }, calls),
  })

  await client.sendMessage(SESSION, 'oi', new AbortController().signal)

  assert.equal(calls[0].url, 'https://api.exemplo/api/agent')
  assert.deepEqual(calls[0].body, { sessionId: SESSION, message: 'oi', locale: 'pt-BR' })
})

test('converte erros do backend e da rede', async () => {
  const signal = new AbortController().signal

  const rateLimited = createAgentClient({
    baseUrl: '',
    isOnline: () => true,
    fetchImpl: fakeFetch(429, { success: false, error: { code: 'RATE_LIMITED', message: 'x', retryable: true } }),
  })
  await assert.rejects(rateLimited.sendMessage(SESSION, 'oi', signal), { code: 'RATE_LIMITED', retryable: true })

  const legacy = createAgentClient({
    baseUrl: '',
    isOnline: () => true,
    fetchImpl: fakeFetch(503, { error: { code: 'AI_UNAVAILABLE', message: 'x' } }),
  })
  await assert.rejects(legacy.sendMessage(SESSION, 'oi', signal), { code: 'AI_SERVICE_UNAVAILABLE' })

  const offline = createAgentClient({ baseUrl: '', isOnline: () => false, fetchImpl: fakeFetch(200, {}) })
  await assert.rejects(offline.sendMessage(SESSION, 'oi', signal), { code: 'OFFLINE' })

  const broken = createAgentClient({
    baseUrl: '',
    isOnline: () => true,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch')
    },
  })
  await assert.rejects(broken.sendMessage(SESSION, 'oi', signal), { code: 'NETWORK_ERROR' })
})

test('encerrar sessão nunca lança erro', async () => {
  const client = createAgentClient({
    baseUrl: '',
    isOnline: () => true,
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch')
    },
  })

  await client.endSession(SESSION)
})
