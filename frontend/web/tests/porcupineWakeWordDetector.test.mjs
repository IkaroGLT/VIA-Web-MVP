import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PorcupineWakeWordDetector,
} from '../src/services/voice/wakeWord/adapters/PorcupineWakeWordDetector.ts'

function createRuntime() {
  const calls = []
  let detectionCallback
  let errorCallback

  const handle = {
    release: async () => calls.push('release'),
    terminate: async () => calls.push('terminate'),
  }

  return {
    calls,
    handle,
    runtime: {
      create: async (_config, onDetection, onError) => {
        calls.push('create')
        detectionCallback = onDetection
        errorCallback = onError
        return handle
      },
      subscribe: async () => calls.push('subscribe'),
      unsubscribe: async () => calls.push('unsubscribe'),
    },
    detect(label = 'VIA') {
      detectionCallback?.(label)
    },
    fail(error) {
      errorCallback?.(error)
    },
  }
}

const config = {
  accessKey: 'test-access-key',
  keyword: { publicPath: '/models/via.ppn', label: 'VIA' },
  model: { publicPath: '/models/porcupine_params.pv' },
}

test('inicializa e assina o processador de áudio uma única vez', async () => {
  const mock = createRuntime()
  const detector = new PorcupineWakeWordDetector(mock.runtime, config)

  await detector.start()
  await detector.start()

  assert.deepEqual(mock.calls, ['create', 'subscribe'])
})

test('emite detecção somente enquanto está escutando', async () => {
  const mock = createRuntime()
  const detector = new PorcupineWakeWordDetector(mock.runtime, config)
  const detections = []

  detector.onDetection((detection) => detections.push(detection))

  mock.detect()
  await detector.start()
  mock.detect('VIA')
  await detector.stop()
  mock.detect('VIA')

  assert.equal(detections.length, 1)
  assert.equal(detections[0].label, 'VIA')
  assert.equal(typeof detections[0].detectedAt, 'number')
})

test('libera os recursos ao encerrar e impede nova inicialização', async () => {
  const mock = createRuntime()
  const detector = new PorcupineWakeWordDetector(mock.runtime, config)

  await detector.start()
  await detector.dispose()

  assert.deepEqual(mock.calls, [
    'create',
    'subscribe',
    'unsubscribe',
    'release',
    'terminate',
  ])

  await assert.rejects(detector.start(), /encerrado/)
})

test('converte falha de inicialização em evento e propaga o erro', async () => {
  const failure = new Error('model initialization failed')
  const runtime = createRuntime()
  runtime.runtime.create = async () => {
    throw failure
  }

  const detector = new PorcupineWakeWordDetector(runtime.runtime, config)
  const errors = []
  detector.onError((error) => errors.push(error))

  await assert.rejects(detector.start(), /model initialization failed/)

  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'initialization_failed')
})
