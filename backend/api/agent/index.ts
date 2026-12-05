import type {
  VercelRequest,
  VercelResponse,
} from '@vercel/node'

import { runAgentEndpoint } from '../../src/agent/agentHttp.js'
import {
  handleAgentMessage,
  parseAgentMessage,
} from '../../src/agent/agentService.js'

/** POST /api/agent — envia a fala reconhecida ao agente (VIA-13). */
const MAX_REQUEST_BYTES = 16 * 1024

export default function handler(
  req: VercelRequest,
  res: VercelResponse,
) {
  return runAgentEndpoint(req, res, MAX_REQUEST_BYTES, (body, deps) =>
    handleAgentMessage(deps, parseAgentMessage(body)),
  )
}
