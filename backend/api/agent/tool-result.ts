import type {
  VercelRequest,
  VercelResponse,
} from '@vercel/node'

import { runAgentEndpoint } from '../../src/agent/agentHttp.js'
import {
  handleToolResult,
  parseToolResult,
} from '../../src/agent/agentService.js'

/** POST /api/agent/tool-result — devolve o resultado de uma ferramenta (VIA-14). */
const MAX_REQUEST_BYTES = 3.2 * 1024 * 1024

export default function handler(
  req: VercelRequest,
  res: VercelResponse,
) {
  return runAgentEndpoint(req, res, MAX_REQUEST_BYTES, (body, deps) =>
    handleToolResult(deps, parseToolResult(body)),
  )
}
