import { describe, expect, it } from 'vitest'

import {
  getGeminiToolDeclarations,
  getTool,
  isAllowedTool,
} from './toolRegistry.js'

describe('Registro de ferramentas', () => {
  it('permite apenas capture_image', () => {
    expect(isAllowedTool('capture_image')).toBe(true)
    expect(isAllowedTool('describe_image')).toBe(false)
    expect(isAllowedTool('toString')).toBe(false)
    expect(isAllowedTool('__proto__')).toBe(false)
  })

  it('declara somente as ferramentas registradas ao Gemini', () => {
    expect(getGeminiToolDeclarations().map((tool) => tool.name)).toEqual([
      'capture_image',
    ])
  })

  it('normaliza argumentos inválidos', () => {
    const tool = getTool('capture_image')!

    expect(tool.sanitizeArguments({ purpose: 'read_text' })).toEqual({
      purpose: 'read_text',
    })
    expect(
      tool.sanitizeArguments({ purpose: 'rm -rf', extra: 1 }),
    ).toEqual({ purpose: 'describe_surroundings' })
    expect(tool.sanitizeArguments(null)).toEqual({
      purpose: 'describe_surroundings',
    })
  })
})
