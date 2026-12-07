/**
 * Testes da camada HTTP dos endpoints (VIA-19).
 * O Gemini é simulado; sessão e limite de requisições usam a memória local.
 */

import type { VercelRequest, VercelResponse } from '@vercel/node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const geminiMocks = vi.hoisted(() => ({
  createInteraction: vi.fn(),
  describe: vi.fn(),
}))

vi.mock('./agent/agentService.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./agent/agentService.js')>()),
  createGeminiInteraction: geminiMocks.createInteraction,
}))

vi.mock('./gemini.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./gemini.js')>()),
  generateImageDescription: geminiMocks.describe,
}))

import agentHandler from '../api/agent/index.js'
import endHandler from '../api/agent/end.js'
import toolResultHandler from '../api/agent/tool-result.js'
import describeHandler from '../api/describe.js'
import { GeminiServiceError } from './gemini.js'

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString('base64')

let ipCounter = 0

interface FakeResponse {
  statusCode: number
  headers: Record<string, string>
  body: unknown
  ended: boolean
}

function call(
  handler: (req: VercelRequest, res: VercelResponse) => unknown,
  options: {
    method?: string
    url?: string
    headers?: Record<string, string>
    body?: unknown
    ip?: string
  } = {},
) {
  const ip = options.ip ?? `10.0.${Math.floor(ipCounter / 250)}.${ipCounter++ % 250}`

  const req = {
    method: options.method ?? 'POST',
    url: options.url ?? '/api/agent',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': ip,
      ...options.headers,
    },
    body: options.body,
    socket: { remoteAddress: ip },
  } as unknown as VercelRequest

  const result: FakeResponse = {
    statusCode: 200,
    headers: {},
    body: undefined,
    ended: false,
  }

  const res = {
    get statusCode() {
      return result.statusCode
    },
    status(code: number) {
      result.statusCode = code
      return res
    },
    json(body: unknown) {
      result.body = body
      result.ended = true
      return res
    },
    end() {
      result.ended = true
      return res
    },
    setHeader(name: string, value: string) {
      result.headers[name.toLowerCase()] = value
      return res
    },
  } as unknown as VercelResponse

  return Promise.resolve(handler(req, res)).then(() => result)
}

const newSessionId = () => crypto.randomUUID()

beforeEach(() => {
  vi.stubEnv('FRONTEND_ORIGIN', 'https://via.exemplo')
  vi.stubEnv('VERCEL_ENV', '')
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '')
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '')
  geminiMocks.createInteraction.mockReset()
  geminiMocks.describe.mockReset()
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('Verificações comuns dos endpoints do agente', () => {
  it('bloqueia origem não autorizada', async () => {
    const res = await call(agentHandler, {
      headers: { origin: 'https://site-malicioso.exemplo' },
      body: { sessionId: newSessionId(), message: 'oi' },
    })

    expect(res.statusCode).toBe(403)
    expect(res.body).toMatchObject({
      success: false,
      error: { code: 'ORIGIN_NOT_ALLOWED' },
    })
  })

  it('libera a origem configurada com cabeçalhos CORS', async () => {
    geminiMocks.createInteraction.mockResolvedValueOnce({
      id: 'int-1',
      output_text: 'Olá.',
    })

    const res = await call(agentHandler, {
      headers: { origin: 'https://via.exemplo' },
      body: { sessionId: newSessionId(), message: 'oi' },
    })

    expect(res.statusCode).toBe(200)
    expect(res.headers['access-control-allow-origin']).toBe('https://via.exemplo')
    expect(res.headers['cache-control']).toBe('no-store')
  })

  it('responde ao preflight sem processar', async () => {
    const res = await call(agentHandler, {
      method: 'OPTIONS',
      headers: { origin: 'https://via.exemplo' },
    })

    expect(res.statusCode).toBe(204)
    expect(geminiMocks.createInteraction).not.toHaveBeenCalled()
  })

  it('recusa método e tipo de conteúdo errados', async () => {
    const get = await call(agentHandler, { method: 'GET' })
    expect(get.statusCode).toBe(405)
    expect(get.headers.allow).toBe('POST, OPTIONS')

    const text = await call(agentHandler, {
      headers: { 'content-type': 'text/plain' },
      body: 'oi',
    })
    expect(text.statusCode).toBe(415)
  })

  it('recusa corpo grande demais', async () => {
    const byHeader = await call(agentHandler, {
      headers: { 'content-length': String(20 * 1024) },
      body: {},
    })
    expect(byHeader.statusCode).toBe(413)

    const byBody = await call(agentHandler, {
      body: { sessionId: newSessionId(), message: 'x'.repeat(17 * 1024) },
    })
    expect(byBody.statusCode).toBe(413)
  })

  it('recusa JSON inválido e campos errados', async () => {
    const broken = await call(agentHandler, { body: '{"sessionId":' })
    expect(broken.statusCode).toBe(400)
    expect(broken.body).toMatchObject({ error: { code: 'INVALID_REQUEST' } })

    const badSession = await call(agentHandler, {
      body: { sessionId: 'abc', message: 'oi' },
    })
    expect(badSession.statusCode).toBe(400)
  })

  it('aplica o limite de 30 pedidos por minuto por IP', async () => {
    const ip = '192.168.50.1'

    for (let index = 0; index < 30; index += 1) {
      const res = await call(agentHandler, {
        ip,
        body: { sessionId: newSessionId(), message: 'VIA' },
      })
      expect(res.statusCode).toBe(200)
    }

    const blocked = await call(agentHandler, {
      ip,
      body: { sessionId: newSessionId(), message: 'VIA' },
    })

    expect(blocked.statusCode).toBe(429)
    expect(blocked.body).toMatchObject({
      error: { code: 'RATE_LIMITED', retryable: true },
    })
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0)
  })
})

describe('Tradução de falhas para HTTP', () => {
  it.each([
    [new GeminiServiceError('timeout'), 504, 'AI_TIMEOUT'],
    [new GeminiServiceError('unavailable'), 503, 'AI_SERVICE_UNAVAILABLE'],
    [new GeminiServiceError('configuration'), 503, 'AI_SERVICE_UNAVAILABLE'],
    [new Error('inesperado'), 500, 'INTERNAL_ERROR'],
  ])('%s vira HTTP %i', async (error, status, code) => {
    geminiMocks.createInteraction.mockRejectedValueOnce(error)

    const res = await call(agentHandler, {
      body: { sessionId: newSessionId(), message: 'o que é fotossíntese' },
    })

    expect(res.statusCode).toBe(status)
    expect(res.body).toMatchObject({
      success: false,
      error: { code, retryable: true },
    })
  })

  it('não expõe detalhes internos na mensagem de erro', async () => {
    geminiMocks.createInteraction.mockRejectedValueOnce(
      new Error('chave AIzaSECRETA no stack'),
    )

    const res = await call(agentHandler, {
      body: { sessionId: newSessionId(), message: 'oi tudo bem' },
    })

    expect(JSON.stringify(res.body)).not.toContain('AIza')
  })

  it('armazenamento de sessão ausente em produção vira 503', async () => {
    vi.stubEnv('VERCEL_ENV', 'production')

    // O cache do store em memória já pode existir; só o rate limit
    // percebe a falta do Upstash de forma determinística.
    const res = await call(agentHandler, {
      body: { sessionId: newSessionId(), message: 'oi' },
    })

    expect(res.statusCode).toBe(503)
    expect(res.body).toMatchObject({
      error: { code: 'SERVICE_UNAVAILABLE', retryable: true },
    })
  })
})

describe('Fluxo completo pelos endpoints', () => {
  it('pedido de foto, envio da imagem e encerramento', async () => {
    const sessionId = newSessionId()

    geminiMocks.createInteraction
      .mockResolvedValueOnce({
        id: 'int-1',
        steps: [
          {
            type: 'function_call',
            id: 'call-1',
            name: 'capture_image',
            arguments: { purpose: 'describe_surroundings' },
          },
        ],
      })
      .mockResolvedValueOnce({ id: 'int-2', output_text: 'Uma mesa.' })

    const asked = await call(agentHandler, {
      body: { sessionId, message: 'o que tem na minha frente?' },
    })

    expect(asked.body).toMatchObject({
      status: 'requires_tool',
      toolCall: { id: 'call-1', name: 'capture_image' },
    })

    const answered = await call(toolResultHandler, {
      url: '/api/agent/tool-result',
      body: {
        sessionId,
        toolCallId: 'call-1',
        toolName: 'capture_image',
        status: 'completed',
        result: { imageBase64: JPEG, mimeType: 'image/jpeg' },
      },
    })

    expect(answered.body).toMatchObject({
      status: 'completed',
      response: { text: 'Uma mesa.' },
    })

    const repeated = await call(toolResultHandler, {
      url: '/api/agent/tool-result',
      body: {
        sessionId,
        toolCallId: 'call-1',
        toolName: 'capture_image',
        status: 'completed',
        result: { imageBase64: JPEG, mimeType: 'image/jpeg' },
      },
    })

    expect(repeated.statusCode).toBe(409)

    const ended = await call(endHandler, {
      url: '/api/agent/end',
      body: { sessionId },
    })

    expect(ended.body).toEqual({ success: true, sessionId, status: 'ended' })

    const afterEnd = await call(agentHandler, {
      body: { sessionId, message: 'oi' },
    })

    expect(afterEnd.statusCode).toBe(404)
  })

  it('imagem inválida no tool-result vira 4xx sem chamar a IA', async () => {
    const sessionId = newSessionId()

    geminiMocks.createInteraction.mockResolvedValueOnce({
      id: 'int-1',
      steps: [
        {
          type: 'function_call',
          id: 'call-1',
          name: 'capture_image',
          arguments: {},
        },
      ],
    })

    await call(agentHandler, {
      body: { sessionId, message: 'o que tem aqui?' },
    })

    const png = await call(toolResultHandler, {
      url: '/api/agent/tool-result',
      body: {
        sessionId,
        toolCallId: 'call-1',
        toolName: 'capture_image',
        status: 'completed',
        result: { imageBase64: JPEG, mimeType: 'image/png' },
      },
    })

    expect(png.statusCode).toBe(422)
    expect(geminiMocks.createInteraction).toHaveBeenCalledTimes(1)
  })

  it('registra métricas de tempo sem conteúdo do usuário', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined)
    geminiMocks.createInteraction.mockResolvedValueOnce({
      id: 'int-1',
      output_text: 'Olá.',
    })

    await call(agentHandler, {
      body: { sessionId: newSessionId(), message: 'mensagem secreta do usuário' },
    })

    const metric = info.mock.calls.find(([label]) => label === '[VIA] métrica')
    expect(metric?.[1]).toMatchObject({
      endpoint: '/api/agent',
      status: 200,
      aiCalls: 1,
    })
    expect(JSON.stringify(info.mock.calls)).not.toContain('mensagem secreta')
  })
})

describe('POST /api/describe', () => {
  it('descreve imagem válida', async () => {
    geminiMocks.describe.mockResolvedValueOnce('Uma mesa.')

    const res = await call(describeHandler, {
      url: '/api/describe',
      body: { imageBase64: JPEG, mimeType: 'image/jpeg' },
    })

    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ description: 'Uma mesa.' })
  })

  it('mantém o formato de erro antigo', async () => {
    const res = await call(describeHandler, {
      url: '/api/describe',
      body: { imageBase64: 'abc', mimeType: 'image/jpeg' },
    })

    expect(res.statusCode).toBe(400)
    expect(res.body).toEqual({
      error: { code: 'INVALID_IMAGE', message: expect.any(String) },
    })
  })

  it('aplica o limite próprio de 10 pedidos por minuto', async () => {
    geminiMocks.describe.mockResolvedValue('Uma mesa.')
    const ip = '192.168.60.1'

    for (let index = 0; index < 10; index += 1) {
      await call(describeHandler, {
        url: '/api/describe',
        ip,
        body: { imageBase64: JPEG, mimeType: 'image/jpeg' },
      })
    }

    const blocked = await call(describeHandler, {
      url: '/api/describe',
      ip,
      body: { imageBase64: JPEG, mimeType: 'image/jpeg' },
    })

    expect(blocked.statusCode).toBe(429)

    // O limite do describe não consome o do agente.
    const agent = await call(agentHandler, {
      ip,
      body: { sessionId: newSessionId(), message: 'VIA' },
    })

    expect(agent.statusCode).toBe(200)
  })
})
