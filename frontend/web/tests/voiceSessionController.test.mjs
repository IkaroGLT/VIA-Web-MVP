import assert from 'node:assert/strict'
import test from 'node:test'

import {
  VoiceSessionController,
  type VoiceRecognitionResult,
  type VoiceSessionDependencies,
} from '../src/services/voice/voiceSessionController.ts'

const semFala: VoiceRecognitionResult = { ok: false, motivo: 'nao_ouvi' }

function criarDependencias(
  overrides: Partial<VoiceSessionDependencies> = {},
): VoiceSessionDependencies {
  return {
    activationPrompt: 'Estou ouvindo.',
    speak: async () => ({ terminou: true }),
    listen: async () => semFala,
    executeCommand: async () => 'Comando concluído.',
    recognitionFailureMessage: () => 'Não entendi. Tente novamente.',
    ...overrides,
  }
}

test('inicializa e permanece em espera até uma ativação', () => {
  const controller = new VoiceSessionController(criarDependencias())

  assert.equal(controller.getState(), 'INITIALIZING')
  assert.equal(controller.initialize(), true)
  assert.equal(controller.getState(), 'STANDBY')
})

test('ativa, executa comandos, fala a resposta e retorna à espera após silêncio', async () => {
  const falas: string[] = []
  const comandos: string[] = []
  const resultados: VoiceRecognitionResult[] = [
    { ok: true, comando: 'ajuda', ouvido: 'ajuda' },
    semFala,
  ]

  const controller = new VoiceSessionController(criarDependencias({
    speak: async (text) => {
      falas.push(text)
      return { terminou: true }
    },
    listen: async () => resultados.shift() ?? semFala,
    executeCommand: async (command) => {
      comandos.push(command)
      return 'Posso ajudar.'
    },
  }))

  controller.initialize()
  await controller.activate()

  assert.deepEqual(falas, ['Estou ouvindo.', 'Posso ajudar.'])
  assert.deepEqual(comandos, ['ajuda'])
  assert.equal(controller.getState(), 'STANDBY')
})

test('não inicia reconhecimento enquanto a síntese está falando', async () => {
  let falando = false
  let ouvindo = false

  const controller = new VoiceSessionController(criarDependencias({
    speak: async () => {
      assert.equal(ouvindo, false)
      falando = true
      await Promise.resolve()
      falando = false
      return { terminou: true }
    },
    listen: async () => {
      assert.equal(falando, false)
      ouvindo = true
      await Promise.resolve()
      ouvindo = false
      return semFala
    },
  }))

  controller.initialize()
  await controller.activate()

  assert.equal(controller.getState(), 'STANDBY')
  assert.equal(falando, false)
  assert.equal(ouvindo, false)
})

test('interrompe uma escuta pendente e permite retomar', async () => {
  let sinalDaPrimeiraEscuta: AbortSignal | null = null
  let quantidadeEscutas = 0
  let cancelamentos = 0
  let iniciouEscuta!: () => void
  const escutaIniciada = new Promise<void>((resolve) => { iniciouEscuta = resolve })

  const controller = new VoiceSessionController(criarDependencias({
    listen: (signal) => {
      quantidadeEscutas += 1
      if (quantidadeEscutas === 1) {
        sinalDaPrimeiraEscuta = signal
        iniciouEscuta()
        return new Promise<VoiceRecognitionResult>(() => {})
      }
      return Promise.resolve(semFala)
    },
    cancelListening: () => { cancelamentos += 1 },
  }))

  controller.initialize()
  const ativacao = controller.activate()
  await escutaIniciada

  assert.equal(controller.interrupt(), true)
  await ativacao

  assert.equal(controller.getState(), 'INTERRUPTED')
  assert.equal(sinalDaPrimeiraEscuta?.aborted, true)
  assert.equal(cancelamentos, 1)

  await controller.resume()
  assert.equal(controller.getState(), 'STANDBY')
  assert.equal(quantidadeEscutas, 2)
})

test('falhas na execução passam pela recuperação e retornam à espera', async () => {
  let erros = 0
  const controller = new VoiceSessionController(criarDependencias({
    listen: async () => ({ ok: true, comando: 'descrever', ouvido: 'descrever' }),
    executeCommand: async () => { throw new Error('Falha simulada') },
    onError: () => { erros += 1 },
  }))

  controller.initialize()
  await controller.activate()

  assert.equal(erros, 1)
  assert.equal(controller.getState(), 'STANDBY')
})

test('encerrar cancela operações pendentes e mantém o estado terminal', async () => {
  let iniciouEscuta!: () => void
  const escutaIniciada = new Promise<void>((resolve) => { iniciouEscuta = resolve })
  let cancelamentosDeFala = 0

  const controller = new VoiceSessionController(criarDependencias({
    listen: async () => {
      iniciouEscuta()
      return new Promise<VoiceRecognitionResult>(() => {})
    },
    cancelSpeech: () => { cancelamentosDeFala += 1 },
  }))

  controller.initialize()
  const ativacao = controller.activate()
  await escutaIniciada

  assert.equal(controller.close(), true)
  await ativacao

  assert.equal(controller.getState(), 'CLOSED')
  assert.equal(controller.close(), false)
  await controller.resume()
  assert.equal(controller.getState(), 'CLOSED')
  assert.equal(cancelamentosDeFala, 1)
})

test('o comando parar interrompe a sessão sem executar uma ação nem falar resposta', async () => {
  let executou = false
  const falas: string[] = []
  const controller = new VoiceSessionController(criarDependencias({
    speak: async (text) => {
      falas.push(text)
      return { terminou: true }
    },
    listen: async () => ({ ok: true, comando: 'parar', ouvido: 'parar' }),
    executeCommand: async () => {
      executou = true
      return 'Não deveria executar.'
    },
  }))

  controller.initialize()
  await controller.activate()

  assert.equal(controller.getState(), 'INTERRUPTED')
  assert.equal(executou, false)
  assert.deepEqual(falas, ['Estou ouvindo.'])
})
