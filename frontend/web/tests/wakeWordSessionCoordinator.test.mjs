import assert from 'node:assert/strict'
import test from 'node:test'

import {
  VoiceSessionController,
} from '../src/services/voice/voiceSessionController.ts'
import {
  WakeWordSessionCoordinator,
} from '../src/services/voice/wakeWord/WakeWordSessionCoordinator.ts'

function createDetector() {
  const calls = []
  const detections = new Set()
  const errors = new Set()

  return {
    calls,
    detector: {
      start: async () => calls.push('start'),
      stop: async () => calls.push('stop'),
      dispose: async () => calls.push('dispose'),
      onDetection: (listener) => {
        detections.add(listener)
        return () => detections.delete(listener)
      },
      onError: (listener) => {
        errors.add(listener)
        return () => errors.delete(listener)
      },
    },
    detect() {
      for (const listener of detections) {
        listener({ label: 'VIA', detectedAt: Date.now() })
      }
    },
    fail(error) {
      for (const listener of errors) listener(error)
    },
  }
}

function createController(overrides = {}) {
  const spoken = []
  const controller = new VoiceSessionController({
    activationPrompt: 'Estou ouvindo.',
    speak: async (text) => {
      spoken.push(text)
      return { terminou: true }
    },
    listen: async () => ({ ok: false, reason: 'no_speech' }),
    processRequest: async () => ({ response: 'Resposta.' }),
    ...overrides,
  })

  return { controller, spoken }
}

test('detecta a palavra, pausa o Porcupine e retoma após a sessão', async () => {
  const detector = createDetector()
  const { controller, spoken } = createController()
  const feedback = []
  const coordinator = new WakeWordSessionCoordinator({
    detector: detector.detector,
    controller,
    feedback: {
      playActivation: async () => feedback.push('activation'),
    },
  })

  await coordinator.start()
  detector.detect()

  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(detector.calls, ['start', 'stop', 'start'])
  assert.deepEqual(feedback, ['activation'])
  assert.deepEqual(spoken, [
    'Estou ouvindo.',
    'Você ainda precisa de ajuda?',
  ])
  assert.equal(coordinator.getSnapshot().status, 'waiting_for_wake_word')

  await coordinator.dispose()
  assert.equal(coordinator.getSnapshot().status, 'disposed')
})

test('ignora detecções duplicadas durante a mesma conversa', async () => {
  let finishListening
  const pendingListening = new Promise((resolve) => {
    finishListening = resolve
  })
  const detector = createDetector()
  const { controller } = createController({
    listen: async () => pendingListening,
  })

  const coordinator = new WakeWordSessionCoordinator({
    detector: detector.detector,
    controller,
    feedback: { playActivation: async () => undefined },
  })

  await coordinator.start()
  detector.detect()
  detector.detect()

  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.deepEqual(detector.calls, ['start', 'stop'])

  controller.interrupt()
  finishListening({ ok: false, reason: 'no_speech' })
  await new Promise((resolve) => setTimeout(resolve, 0))

  await coordinator.dispose()
})

test('erro do detector desativa o modo de ativação e informa o estado', async () => {
  const detector = createDetector()
  const { controller } = createController()
  const coordinator = new WakeWordSessionCoordinator({
    detector: detector.detector,
    controller,
    feedback: { playActivation: async () => undefined },
  })

  await coordinator.start()
  detector.fail({
    code: 'microphone_denied',
    message: 'Microphone permission denied',
  })

  assert.equal(coordinator.getSnapshot().status, 'error')
  assert.equal(
    coordinator.getSnapshot().error?.code,
    'microphone_denied',
  )

  await coordinator.dispose()
})
