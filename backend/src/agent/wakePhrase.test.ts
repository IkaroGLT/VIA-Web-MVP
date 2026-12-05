import { describe, expect, it } from 'vitest'

import { stripWakePhrase } from './wakePhrase.js'

describe('Frase de ativação do VIA', () => {
  it.each([
    ['Me ajuda, VIA, o que tem na minha frente?', 'o que tem na minha frente?'],
    ['me ajude via que horas são', 'que horas são'],
    ['VIA, me ajuda: leia o rótulo', 'leia o rótulo'],
    ['Ei VIA o que é isso', 'o que é isso'],
    ['ajuda via qual a cor do copo', 'qual a cor do copo'],
    ['Vía, descreva', 'descreva'],
  ])('remove "%s"', (input, expected) => {
    expect(stripWakePhrase(input)).toEqual({
      request: expected,
      hadWakePhrase: true,
    })
  })

  it.each(['me ajuda VIA', 'VIA', 'VIA!', 'oi, via.'])(
    'reconhece chamado vazio "%s"',
    (input) => {
      expect(stripWakePhrase(input).request).toBe('')
    },
  )

  it('não remove "via" no meio da frase', () => {
    expect(stripWakePhrase('paguei via Pix?')).toEqual({
      request: 'paguei via Pix?',
      hadWakePhrase: false,
    })
  })

  it('mantém pedidos sem frase de ativação', () => {
    expect(stripWakePhrase('  o que tem aqui  ').request).toBe('o que tem aqui')
  })
})
