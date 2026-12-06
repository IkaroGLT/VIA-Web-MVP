import { Buffer } from 'node:buffer'

import type {
  VercelRequest,
  VercelResponse,
} from '@vercel/node'

import { ApiInputError } from './image-validation.js'

/**
 * Utilidades HTTP compartilhadas pelos endpoints do VIA.
 * Extraídas de api/describe.ts para não duplicar CORS, leitura de JSON e IP.
 */

export function getHeader(
  req: VercelRequest,
  name: string,
): string | undefined {
  const value = req.headers[name.toLowerCase()]

  if (Array.isArray(value)) {
    return value[0]
  }

  return value
}


export function applyCors(
  req: VercelRequest,
  res: VercelResponse,
): boolean {
  const origin = getHeader(req, 'origin')

  const allowedOrigins = (
    process.env.FRONTEND_ORIGINS ??
    process.env.FRONTEND_ORIGIN ??
    ''
  )
    .split(',')
    .map((value) => value.trim().replace(/\/+$/, ''))
    .filter(Boolean)

  if (origin && !allowedOrigins.includes(origin)) {
    return false
  }

  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
  }

  res.setHeader('Vary', 'Origin')
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  res.setHeader('Access-Control-Max-Age', '600')

  return true
}


export function parseRequestBody(body: unknown): unknown {
  if (typeof body === 'string' || Buffer.isBuffer(body)) {
    try {
      return JSON.parse(
        Buffer.isBuffer(body) ? body.toString('utf8') : body,
      )
    } catch {
      throw new ApiInputError(
        400,
        'INVALID_REQUEST',
        'O conteúdo da requisição não é um JSON válido.',
      )
    }
  }

  return body
}

export function getClientIp(req: VercelRequest): string {
  const realIp = getHeader(req, 'x-real-ip')?.trim()

  if (realIp) {
    return realIp
  }

  const forwarded = getHeader(req, 'x-forwarded-for')

  if (forwarded) {
    const clientIp = forwarded.split(',')[0]?.trim()

    if (clientIp) {
      return clientIp
    }
  }

  return req.socket.remoteAddress || 'unknown'
}

export type SendError = (
  status: number,
  code: string,
  message: string,
) => unknown

/**
 * Aplica as verificações comuns de um endpoint POST com JSON.
 * Retorna true quando a requisição pode seguir; caso contrário já respondeu.
 */
export function guardJsonPost(
  req: VercelRequest,
  res: VercelResponse,
  maxRequestBytes: number,
  sendError: SendError,
): boolean {
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')

  if (!applyCors(req, res)) {
    sendError(403, 'ORIGIN_NOT_ALLOWED', 'Origem não autorizada.')
    return false
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end()
    return false
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST, OPTIONS')
    sendError(405, 'METHOD_NOT_ALLOWED', 'Método HTTP não permitido.')
    return false
  }

  const contentType = getHeader(req, 'content-type')
    ?.split(';')[0]
    .trim()
    .toLowerCase()

  if (contentType !== 'application/json') {
    sendError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Utilize Content-Type application/json.',
    )
    return false
  }

  const contentLength = Number(getHeader(req, 'content-length'))

  if (Number.isFinite(contentLength) && contentLength > maxRequestBytes) {
    sendError(
      413,
      'REQUEST_TOO_LARGE',
      'A requisição ultrapassa o tamanho permitido.',
    )
    return false
  }

  return true
}

/** Lê o corpo JSON e garante que ele não ultrapasse o limite. */
export function readJsonBody(
  req: VercelRequest,
  maxRequestBytes: number,
): unknown {
  const body = parseRequestBody(req.body)
  const serialized = JSON.stringify(body ?? null)

  if (Buffer.byteLength(serialized, 'utf8') > maxRequestBytes) {
    throw new ApiInputError(
      413,
      'REQUEST_TOO_LARGE',
      'A requisição ultrapassa o tamanho permitido.',
    )
  }

  return body
}
