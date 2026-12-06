
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  HeedWakeWordDetector,
} from '../src/services/voice/wakeWord/adapters/HeedWakeWordDetector.ts'

function createMockEnvironment() {
  const calls = []

  const detectionCallbacks = []
  const errorCallbacks = []

  let sessionCount = 0
  let engineCount = 0

  const session = {
    release: async () => {
      calls.push('session.release')
    },
  }

  const track = {
    stop: () => calls.push('track.stop'),
  }

  const stream = {
    getTracks: () => [track],
  }

  function createAudioNode(name) {
    return {
      connect: () => calls.push(`${name}.connect`),
      disconnect: () => calls.push(`${name}.disconnect`),
    }
  }

  function createAudioContext() {
    calls.push('audioContext.create')

    const source = createAudioNode('source')
    const processor = createAudioNode('processor')
    const gain = createAudioNode('gain')

    processor.onaudioprocess = null

    const context = {
      state: 'running',
      sampleRate: 48000,
      destination: {},

      createMediaStreamSource: () => {
        calls.push('source.create')
        return source
      },

      createScriptProcessor: (bufferSize, inputChannels, outputChannels) => {
        calls.push('processor.create')

        assert.equal(bufferSize, 4096)
        assert.equal(inputChannels, 1)
        assert.equal(outputChannels, 1)

        return processor
      },

      createGain: () => {
        calls.push('gain.create')
        gain.gain = { value: 1 }
        return gain
      },

      resume: async () => {
        calls.push('audioContext.resume')
      },

      close: async () => {
        calls.push('audioContext.close')
        context.state = 'closed'
      },
    }

    return context
  }

  function createEngine(
    _session,
    sampleRate,
    _onSnapshot,
    onDetection,
    onError,
  ) {
    calls.push('engine.create')

    assert.equal(sampleRate, 48000)

    engineCount += 1

    detectionCallbacks.push(onDetection)
    errorCallbacks.push(onError)

    return {
      pushAudio: () => {
        calls.push('engine.pushAudio')
      },

      stop: async () => {
        calls.push('engine.stop')
      },
    }
  }

  const dependencies = {
    createSession: async (modelPath) => {
      calls.push('session.create')
      sessionCount += 1

      assert.equal(modelPath, '/models/wake.browser.onnx')

      return session
    },

    getUserMedia: async (constraints) => {
      calls.push('microphone.request')

      assert.equal(constraints.audio.channelCount, 1)
      assert.equal(constraints.audio.echoCancellation, false)
      assert.equal(constraints.audio.noiseSuppression, false)
      assert.equal(constraints.audio.autoGainControl, false)
      assert.equal(constraints.video, false)

      return stream
    },

    createAudioContext,

    createEngine,
  }

  return {
    calls,
    dependencies,
    session,
    stream,

    get sessionCount() {
      return sessionCount
    },

    get engineCount() {
      return engineCount
    },

    detect(index = detectionCallbacks.length - 1) {
      detectionCallbacks[index]?.()
    },

    fail(index = errorCallbacks.length - 1, error = new Error('inference failed')) {
      errorCallbacks[index]?.(error)
    },
  }
}

test('inicializa o detector e carrega o modelo uma única vez', async () => {
  const mock = createMockEnvironment()

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  await Promise.all([
    detector.start(),
    detector.start(),
  ])

  await detector.start()

  assert.equal(mock.sessionCount, 1)
  assert.equal(mock.engineCount, 1)

  assert.equal(
    mock.calls.filter((call) => call === 'microphone.request').length,
    1,
  )
})

test('emite detecção somente enquanto está escutando', async () => {
  const mock = createMockEnvironment()

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  const detections = []

  detector.onDetection((detection) => {
    detections.push(detection)
  })

  mock.detect()

  assert.equal(detections.length, 0)

  await detector.start()

  mock.detect()

  await Promise.resolve()

  assert.equal(detections.length, 1)
  assert.equal(detections[0].label, 'VIA')
  assert.equal(typeof detections[0].detectedAt, 'number')

  await detector.stop()

  mock.detect()

  await Promise.resolve()

  assert.equal(detections.length, 1)
})

test('stop libera o áudio, mas permite reiniciar usando o mesmo modelo', async () => {
  const mock = createMockEnvironment()

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  await detector.start()
  await detector.stop()

  assert.ok(mock.calls.includes('track.stop'))
  assert.ok(mock.calls.includes('engine.stop'))
  assert.ok(mock.calls.includes('audioContext.close'))

  await detector.start()

  assert.equal(mock.sessionCount, 1)
  assert.equal(mock.engineCount, 2)

  assert.equal(
    mock.calls.filter((call) => call === 'microphone.request').length,
    2,
  )
})

test('dispose libera o áudio e o modelo definitivamente', async () => {
  const mock = createMockEnvironment()

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  await detector.start()
  await detector.dispose()

  assert.ok(mock.calls.includes('track.stop'))
  assert.ok(mock.calls.includes('engine.stop'))
  assert.ok(mock.calls.includes('audioContext.close'))
  assert.ok(mock.calls.includes('session.release'))

  await detector.dispose()

  assert.equal(
    mock.calls.filter((call) => call === 'session.release').length,
    1,
  )

  await assert.rejects(
    detector.start(),
    /encerrado/,
  )
})

test('converte falha de carregamento do modelo em evento de erro', async () => {
  const failure = new Error('model initialization failed')

  const mock = createMockEnvironment()

  mock.dependencies.createSession = async () => {
    throw failure
  }

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  const errors = []

  detector.onError((error) => errors.push(error))

  await assert.rejects(
    detector.start(),
    /model initialization failed/,
  )

  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'initialization_failed')
})

test('classifica corretamente a negativa de permissão do microfone', async () => {
  const mock = createMockEnvironment()

  mock.dependencies.getUserMedia = async () => {
    throw new DOMException(
      'Permission denied',
      'NotAllowedError',
    )
  }

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  const errors = []

  detector.onError((error) => errors.push(error))

  await assert.rejects(detector.start())

  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'microphone_denied')
})

test('encaminha falhas do mecanismo de inferência', async () => {
  const mock = createMockEnvironment()

  const detector = new HeedWakeWordDetector(
    {},
    mock.dependencies,
  )

  const errors = []

  detector.onError((error) => errors.push(error))

  await detector.start()

  mock.fail(
    undefined,
    new Error('inference failed'),
  )

  assert.equal(errors.length, 1)
  assert.equal(errors[0].code, 'processing_failed')

  await detector.dispose()
})
