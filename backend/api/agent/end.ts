import type {
  VercelRequest,
  VercelResponse,
} from '@vercel/node'

import { runAgentEndpoint } from '../../src/agent/agentHttp.js'
import {
  handleEndSession,
  parseEndSession,
} from '../../src/agent/agentService.js'

/** POST /api/agent/end — encerra a sessão e invalida chamadas pendentes. */
const MAX_REQUEST_BYTES = 4 * 1024

export default function handler(
  req: VercelRequest,
  res: VercelResponse,
) {
  return runAgentEndpoint(req, res, MAX_REQUEST_BYTES, (body, deps) =>
    handleEndSession(deps, parseEndSession(body)),
  )
}
