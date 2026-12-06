/**
 * Comandos resolvidos no próprio celular, sem chamar a IA (VIA-18).
 * São instantâneos e funcionam mesmo com o serviço de IA fora do ar.
 *
 * Só reconhece quando a frase inteira é o comando, para não sequestrar
 * pedidos como "me ajuda a ler esse rótulo".
 */

export type LocalCommand = 'ajuda' | 'cancelar' | 'encerrar'

function normalize(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Remove chamado e cortesias das pontas da frase. */
function stripFillers(text: string): string {
  let result = ` ${text} `

  const leading = [
    ' ei via ',
    ' oi via ',
    ' me ajuda via ',
    ' me ajude via ',
    ' via ',
    ' por favor ',
  ]
  const trailing = [' via ', ' por favor ', ' obrigado ', ' obrigada ']

  let changed = true

  while (changed) {
    changed = false

    for (const word of leading) {
      if (result.startsWith(word)) {
        result = ` ${result.slice(word.length)}`
        changed = true
      }
    }

    for (const word of trailing) {
      if (result.endsWith(word)) {
        result = `${result.slice(0, -word.length)} `
        changed = true
      }
    }
  }

  return result.trim()
}

const COMMANDS: Record<LocalCommand, string[]> = {
  ajuda: [
    'ajuda',
    'socorro como funciona',
    'como funciona',
    'o que voce faz',
    'o que voce sabe fazer',
    'o que voce pode fazer',
    'quais sao os comandos',
    'comandos',
  ],
  cancelar: [
    'cancelar',
    'cancela',
    'cancele',
    'deixa pra la',
    'deixa para la',
    'esquece',
    'esqueca',
    'nao precisa',
  ],
  encerrar: [
    'encerrar',
    'encerra',
    'encerre',
    'tchau',
    'ate logo',
    'ate mais',
    'sair',
    'desligar',
    'pode parar',
    'e so isso',
    'era so isso',
    'so isso',
    'terminar',
    'fim',
  ],
}

export function matchLocalCommand(transcript: string): LocalCommand | null {
  const phrase = stripFillers(normalize(transcript))

  if (!phrase) return null

  for (const [command, phrases] of Object.entries(COMMANDS) as [
    LocalCommand,
    string[],
  ][]) {
    if (phrases.includes(phrase)) return command
  }

  return null
}

export type YesNo = 'sim' | 'nao' | null

const YES = new Set([
  'sim',
  'pode',
  'pode sim',
  'pode tirar',
  'tira',
  'claro',
  'ok',
  'okay',
  'beleza',
  'isso',
  'quero',
  'por favor',
  'sim por favor',
])

const NO = new Set([
  'nao',
  'nao precisa',
  'nao quero',
  'nao pode',
  'agora nao',
  'cancela',
  'cancelar',
  'deixa pra la',
])

/** Interpreta a resposta a uma pergunta de confirmação. */
export function parseYesNo(transcript: string): YesNo {
  const phrase = normalize(transcript)
  const withoutVia = stripFillers(phrase)

  for (const candidate of [phrase, withoutVia]) {
    if (YES.has(candidate)) return 'sim'
    if (NO.has(candidate)) return 'nao'
  }

  if (/^nao\b/.test(withoutVia)) return 'nao'
  if (/^sim\b/.test(withoutVia)) return 'sim'

  return null
}
