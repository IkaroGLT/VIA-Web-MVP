/**
 * Remove a frase de ativação ("me ajuda, VIA" e variações) do início
 * do texto reconhecido pelo STT. Só o início é tratado, para que
 * "via" no meio da frase ("paguei via Pix") não seja removido.
 */

const OPTIONAL_GREETINGS = ['ei', 'oi', 'ola', 'ok', 'hey']

/** Sequências aceitas, da mais longa para a mais curta. */
const WAKE_SEQUENCES: string[][] = [
  ['me', 'ajuda', 'via'],
  ['me', 'ajude', 'via'],
  ['via', 'me', 'ajuda'],
  ['via', 'me', 'ajude'],
  ['ajuda', 'via'],
  ['ajude', 'via'],
  ['via'],
]

function normalizeToken(token: string): string {
  return token
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

function matchesAt(
  tokens: string[],
  start: number,
  sequence: string[],
): boolean {
  return sequence.every(
    (word, offset) => tokens[start + offset] === word,
  )
}

export interface WakePhraseResult {
  /** Texto do pedido, sem a frase de ativação. */
  request: string
  /** Indica se uma frase de ativação foi encontrada no início. */
  hadWakePhrase: boolean
}

export function stripWakePhrase(text: string): WakePhraseResult {
  const originalTokens = text.trim().split(/\s+/).filter(Boolean)
  const tokens = originalTokens.map(normalizeToken)

  let index = 0

  // Tokens que viram vazios (pontuação isolada) são ignorados.
  const skipEmpty = () => {
    while (index < tokens.length && tokens[index] === '') {
      index += 1
    }
  }

  skipEmpty()

  if (OPTIONAL_GREETINGS.includes(tokens[index] ?? '')) {
    index += 1
    skipEmpty()
  }

  const sequence = WAKE_SEQUENCES.find((candidate) =>
    matchesAt(tokens, index, candidate),
  )

  if (!sequence) {
    return {
      request: text.trim(),
      hadWakePhrase: false,
    }
  }

  index += sequence.length
  skipEmpty()

  const request = originalTokens
    .slice(index)
    .join(' ')
    .replace(/^[\s,.;:!?-]+/, '')
    .trim()

  return {
    request,
    hadWakePhrase: true,
  }
}
