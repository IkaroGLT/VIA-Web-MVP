/**
 * Registro fechado de ferramentas do VIA (VIA-14).
 * O agente só pode solicitar o que estiver aqui; qualquer outro nome é rejeitado.
 * As ferramentas são executadas pelo frontend: o backend apenas solicita.
 */

export const CAPTURE_IMAGE = 'capture_image'

export const CAPTURE_PURPOSES = [
  'describe_surroundings',
  'read_text',
  'identify_object',
  'answer_question',
] as const

export type CapturePurpose = (typeof CAPTURE_PURPOSES)[number]

interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  /** Ação pedida pela IA sem solicitação explícita exige confirmação no frontend. */
  confirmationRequired: boolean
  /** Normaliza e valida os argumentos vindos do modelo. */
  sanitizeArguments: (args: unknown) => Record<string, unknown>
}

const TOOLS: Record<string, ToolDefinition> = {
  [CAPTURE_IMAGE]: {
    name: CAPTURE_IMAGE,
    description:
      'Captura uma foto com a câmera traseira do celular do usuário. ' +
      'Use somente quando a resposta depender do que está diante do usuário agora.',
    parameters: {
      type: 'object',
      properties: {
        purpose: {
          type: 'string',
          enum: [...CAPTURE_PURPOSES],
          description: 'Motivo da captura.',
        },
      },
      required: ['purpose'],
    },
    // O pedido do usuário que levou à captura já a autoriza (contrato, 6.1).
    confirmationRequired: false,
    sanitizeArguments: (args) => {
      const purpose =
        typeof args === 'object' &&
        args !== null &&
        'purpose' in args
          ? (args as { purpose?: unknown }).purpose
          : undefined

      return {
        purpose: CAPTURE_PURPOSES.includes(purpose as CapturePurpose)
          ? purpose
          : 'describe_surroundings',
      }
    },
  },
}

export function isAllowedTool(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(TOOLS, name)
}

export function getTool(name: string): ToolDefinition | undefined {
  return isAllowedTool(name) ? TOOLS[name] : undefined
}

/** Declarações enviadas ao Gemini. */
export function getGeminiToolDeclarations() {
  return Object.values(TOOLS).map((tool) => ({
    type: 'function' as const,
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }))
}
