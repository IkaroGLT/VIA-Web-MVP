import assert from 'node:assert/strict'
import test from 'node:test'

import {
  getAllowedVoiceEvents,
  isVoiceSessionClosed,
  transitionVoiceState,
} from '../src/services/voice/voiceMachine.ts'

test('inicia a sessão e chega ao modo de espera', () => {
  const initialized = transitionVoiceState('INITIALIZING', 'INITIALIZATION_SUCCEEDED')

  assert.equal(initialized.accepted, true)
  assert.equal(initialized.state, 'STANDBY')
})

test('permite o fluxo de conversa com execução de ferramenta', () => {
  const events = [
    ['INITIALIZING', 'INITIALIZATION_SUCCEEDED', 'STANDBY'],
    ['STANDBY', 'ACTIVATION_REQUESTED', 'ACTIVATING'],
    ['ACTIVATING', 'ACTIVATION_CONFIRMED', 'LISTENING'],
    ['LISTENING', 'REQUEST_RECEIVED', 'PROCESSING'],
    ['PROCESSING', 'TOOL_REQUIRED', 'EXECUTING_TOOL'],
    ['EXECUTING_TOOL', 'TOOL_COMPLETED', 'PROCESSING'],
    ['PROCESSING', 'RESPONSE_READY', 'SPEAKING'],
    ['SPEAKING', 'SPEECH_FINISHED', 'LISTENING'],
  ]

  let state = 'INITIALIZING'

  for (const [current, event, expected] of events) {
    assert.equal(state, current)
    const result = transitionVoiceState(state, event)
    assert.equal(result.accepted, true)
    assert.equal(result.state, expected)
    state = result.state
  }
})

test('rejeita eventos inválidos sem modificar o estado', () => {
  const result = transitionVoiceState('STANDBY', 'REQUEST_RECEIVED')

  assert.equal(result.accepted, false)
  assert.equal(result.state, 'STANDBY')
  assert.equal(result.previousState, 'STANDBY')
})

test('permite interromper a fala e escolher como retomar', () => {
  const interrupted = transitionVoiceState('SPEAKING', 'INTERRUPT')
  assert.equal(interrupted.state, 'INTERRUPTED')

  const resumed = transitionVoiceState(interrupted.state, 'RESUME_LISTENING')
  assert.equal(resumed.state, 'LISTENING')

  const returnedToStandby = transitionVoiceState('INTERRUPTED', 'RETURN_TO_STANDBY')
  assert.equal(returnedToStandby.state, 'STANDBY')
})

test('encaminha falhas para recuperação e permite nova tentativa', () => {
  const recovering = transitionVoiceState('PROCESSING', 'FAILURE')
  assert.equal(recovering.state, 'RECOVERING')

  const retrying = transitionVoiceState(recovering.state, 'RETRY')
  assert.equal(retrying.state, 'INITIALIZING')
})

test('permite encerrar a sessão a partir de estados ativos', () => {
  for (const state of ['INITIALIZING', 'STANDBY', 'LISTENING', 'PROCESSING', 'SPEAKING']) {
    const result = transitionVoiceState(state, 'CLOSE_SESSION')
    assert.equal(result.accepted, true)
    assert.equal(result.state, 'CLOSED')
  }
})

test('estado encerrado é terminal', () => {
  const result = transitionVoiceState('CLOSED', 'ACTIVATION_REQUESTED')

  assert.equal(isVoiceSessionClosed('CLOSED'), true)
  assert.equal(result.accepted, false)
  assert.equal(result.state, 'CLOSED')
  assert.deepEqual(getAllowedVoiceEvents('CLOSED'), [])
})

test('modo de espera só aceita ativação ou encerramento', () => {
  assert.deepEqual(
    getAllowedVoiceEvents('STANDBY'),
    ['ACTIVATION_REQUESTED', 'CLOSE_SESSION'],
  )
})
