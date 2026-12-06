import assert from 'node:assert/strict'
import test from 'node:test'

import { matchLocalCommand, parseYesNo } from '../src/services/agent/localCommands.ts'

test('reconhece ajuda, cancelar e encerrar', () => {
  assert.equal(matchLocalCommand('Ajuda'), 'ajuda')
  assert.equal(matchLocalCommand('VIA, o que você sabe fazer?'), 'ajuda')
  assert.equal(matchLocalCommand('deixa pra lá'), 'cancelar')
  assert.equal(matchLocalCommand('Cancela, por favor'), 'cancelar')
  assert.equal(matchLocalCommand('tchau VIA'), 'encerrar')
  assert.equal(matchLocalCommand('é só isso, obrigado'), 'encerrar')
  assert.equal(matchLocalCommand('Encerrar.'), 'encerrar')
})

test('não sequestra pedidos que contêm as palavras', () => {
  assert.equal(matchLocalCommand('me ajuda a ler esse rótulo'), null)
  assert.equal(matchLocalCommand('o que tem na minha frente'), null)
  assert.equal(matchLocalCommand('como cancelar uma assinatura'), null)
  assert.equal(matchLocalCommand('me ajuda VIA'), null)
  assert.equal(matchLocalCommand(''), null)
})

test('interpreta sim e não', () => {
  assert.equal(parseYesNo('Sim'), 'sim')
  assert.equal(parseYesNo('pode tirar'), 'sim')
  assert.equal(parseYesNo('Não, obrigado'), 'nao')
  assert.equal(parseYesNo('agora não'), 'nao')
  assert.equal(parseYesNo('qual a cor do copo'), null)
})
