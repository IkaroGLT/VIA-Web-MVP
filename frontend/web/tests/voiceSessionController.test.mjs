
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  VoiceSessionController,
} from '../src/services/voice/voiceSessionController.ts'

const semFala = {
  ok: false,
  reason: 'no_speech',
}

function criarDependencias(overrides = {}) {
  return {
    activationPrompt: 'Estou ouvindo.',
    speak: async () => ({ terminou: true }),
    listen: async () => semFala,
    processRequest: async () => ({
      response: 'Solicitação processada.',
    }),
    ...overrides,
  }
}

test('inicializa e permanece em espera até uma ativação', () => {
  const controller = new VoiceSessionController(
    criarDependencias(),
  )

  assert.equal(controller.getState(), 'INITIALIZING')
  assert.equal(controller.initialize(), true)
  assert.equal(controller.getState(), 'STANDBY')
})

test('encaminha linguagem natural ao agente e fala a resposta', async () => {
  const falas = []
  const solicitacoes = []

  const resultados = [
    {
      ok: true,
      input: {
        transcript: 'Qual objeto está à minha frente?',
      },
    },
    semFala,
    semFala,
  ]

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },

      listen: async () => resultados.shift() ?? semFala,

      processRequest: async (input) => {
        solicitacoes.push(input)

        return {
          response: 'Há uma cadeira à sua frente.',
        }
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.deepEqual(solicitacoes, [
    {
      transcript: 'Qual objeto está à minha frente?',
    },
  ])

  assert.deepEqual(falas, [
    'Estou ouvindo.',
    'Há uma cadeira à sua frente.',
    'Você ainda precisa de ajuda?',
  ])

  assert.equal(controller.getState(), 'STANDBY')
})

test('pergunta uma única vez após silêncio e retorna ao standby', async () => {
  const falas = []
  let escutas = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },

      listen: async () => {
        escutas += 1
        return semFala
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.equal(escutas, 2)

  assert.deepEqual(falas, [
    'Estou ouvindo.',
    'Você ainda precisa de ajuda?',
  ])

  assert.equal(controller.getState(), 'STANDBY')
})

test('não inicia reconhecimento enquanto a síntese está falando', async () => {
  let falando = false
  let ouvindo = false

  const controller = new VoiceSessionController(
    criarDependencias({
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
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.equal(controller.getState(), 'STANDBY')
})

test('interrompe uma escuta pendente e permite retomar', async () => {
  let sinalDaPrimeiraEscuta = null
  let quantidadeEscutas = 0
  let cancelamentos = 0

  let iniciouEscuta

  const escutaIniciada = new Promise((resolve) => {
    iniciouEscuta = resolve
  })

  const controller = new VoiceSessionController(
    criarDependencias({
      listen: (signal) => {
        quantidadeEscutas += 1

        if (quantidadeEscutas === 1) {
          sinalDaPrimeiraEscuta = signal
          iniciouEscuta()

          return new Promise(() => {})
        }

        return Promise.resolve(semFala)
      },

      cancelListening: () => {
        cancelamentos += 1
      },
    }),
  )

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
  assert.equal(quantidadeEscutas, 3)
})

test('falhas no processamento passam pela recuperação', async () => {
  let erros = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      listen: async () => ({
        ok: true,
        input: {
          transcript: 'Descreva o que está à minha frente.',
        },
      }),

      processRequest: async () => {
        throw new Error('Falha simulada')
      },

      onError: () => {
        erros += 1
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.equal(erros, 1)
  assert.equal(controller.getState(), 'STANDBY')
})

test('falha de reconhecimento é comunicada por voz sem chamar o agente', async () => {
  const falas = []
  let processamentos = 0
  let chamadasDeEscuta = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },

      listen: async () => {
        chamadasDeEscuta += 1

        return {
          ok: false,
          reason: 'microphone_denied',
        }
      },

      processRequest: async () => {
        processamentos += 1

        return {
          response: 'Não deveria ser chamado.',
        }
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.deepEqual(falas, [
    'Estou ouvindo.',
    'Não consegui acessar o microfone. Verifique a permissão do navegador.',
  ])

  assert.equal(processamentos, 0)
  assert.equal(chamadasDeEscuta, 1)
  assert.equal(controller.getState(), 'STANDBY')
})

test('encerrar cancela operações pendentes e mantém estado terminal', async () => {
  let iniciouEscuta

  const escutaIniciada = new Promise((resolve) => {
    iniciouEscuta = resolve
  })

  let cancelamentosDeFala = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      listen: async () => {
        iniciouEscuta()
        return new Promise(() => {})
      },

      cancelSpeech: () => {
        cancelamentosDeFala += 1
      },
    }),
  )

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

test('callbacks externos com erro não impedem transições nem cancelamento', async () => {
  const controller = new VoiceSessionController(
    criarDependencias({
      listen: async () => new Promise(() => {}),

      onStateChange: () => {
        throw new Error('Erro no callback de estado')
      },

      onError: () => {
        throw new Error('Erro no callback de erro')
      },
    }),
  )

  assert.equal(controller.initialize(), true)

  const ativacao = controller.activate()

  await Promise.resolve()
  await Promise.resolve()

  assert.equal(controller.interrupt(), true)

  await ativacao

  assert.equal(controller.getState(), 'INTERRUPTED')
})

test('reconhecimento não suportado é comunicado e retorna ao standby', async () => {
  const falas = []
  let processamentos = 0
  let chamadasDeEscuta = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },

      listen: async () => {
        chamadasDeEscuta += 1
        return { ok: false, reason: 'not_supported' }
      },

      processRequest: async () => {
        processamentos += 1
        return { response: 'Não deveria ser chamado.' }
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.deepEqual(falas, [
    'Estou ouvindo.',
    'O reconhecimento de voz não está disponível neste navegador.',
  ])

  assert.equal(processamentos, 0)
  assert.equal(chamadasDeEscuta, 1)
  assert.equal(controller.getState(), 'STANDBY')
})

test('dois erros consecutivos de reconhecimento retornam ao standby', async () => {
  const falas = []
  let processamentos = 0
  let chamadasDeEscuta = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },

      listen: async () => {
        chamadasDeEscuta += 1
        return { ok: false, reason: 'recognition_error' }
      },

      processRequest: async () => {
        processamentos += 1
        return { response: 'Não deveria ser chamado.' }
      },
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.equal(chamadasDeEscuta, 2)
  assert.equal(processamentos, 0)
  assert.equal(falas.length, 3)
  assert.equal(falas[0], 'Estou ouvindo.')
  assert.equal(controller.getState(), 'STANDBY')
})

test('volta à espera após uma resposta que encerra a conversa', async () => {
  const falas = []
  let escutas = 0

  const controller = new VoiceSessionController(
    criarDependencias({
      speak: async (text) => {
        falas.push(text)
        return { terminou: true }
      },
      listen: async () => {
        escutas += 1
        return { ok: true, input: { transcript: 'tchau' } }
      },
      processRequest: async () => ({
        response: 'Até logo.',
        endConversation: true,
      }),
    }),
  )

  controller.initialize()
  await controller.activate()

  assert.deepEqual(falas, ['Estou ouvindo.', 'Até logo.'])
  assert.equal(escutas, 1)
  assert.equal(controller.getState(), 'STANDBY')
})
