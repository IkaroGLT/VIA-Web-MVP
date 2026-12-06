/**
 * Sons curtos que anunciam estados importantes sem precisar de fala (VIA-18).
 * Gerados com Web Audio: nenhum arquivo extra e nenhuma dependência nova.
 *
 * - ativacao: dois tons subindo, quando o VIA é chamado.
 * - ouvindo: um tom curto, quando o microfone começa a ouvir o pedido.
 * - processando: um tom grave e suave, quando o pedido foi recebido.
 * - erro: dois tons descendo.
 */

export type Earcon = 'ativacao' | 'ouvindo' | 'processando' | 'erro'

interface Tone {
  frequency: number
  start: number
  duration: number
}

const PATTERNS: Record<Earcon, Tone[]> = {
  ativacao: [
    { frequency: 660, start: 0, duration: 0.09 },
    { frequency: 880, start: 0.11, duration: 0.12 },
  ],
  ouvindo: [{ frequency: 990, start: 0, duration: 0.08 }],
  processando: [{ frequency: 440, start: 0, duration: 0.12 }],
  erro: [
    { frequency: 520, start: 0, duration: 0.12 },
    { frequency: 330, start: 0.14, duration: 0.18 },
  ],
}

type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext }

let context: AudioContext | null = null

function getContext(): AudioContext | null {
  if (context) return context

  const Context =
    window.AudioContext ?? (window as AudioWindow).webkitAudioContext

  if (!Context) return null

  context = new Context()
  return context
}

/**
 * Toca um som e resolve quando ele termina.
 * Nunca rejeita: o som é um complemento, não pode travar o fluxo.
 */
export async function playEarcon(earcon: Earcon): Promise<void> {
  try {
    const audio = getContext()

    if (!audio) return

    if (audio.state === 'suspended') {
      await audio.resume()
    }

    const now = audio.currentTime
    let end = now

    for (const tone of PATTERNS[earcon]) {
      const oscillator = audio.createOscillator()
      const gain = audio.createGain()
      const start = now + tone.start
      const stop = start + tone.duration

      oscillator.type = 'sine'
      oscillator.frequency.value = tone.frequency

      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.015)
      gain.gain.exponentialRampToValueAtTime(0.0001, stop)

      oscillator.connect(gain).connect(audio.destination)
      oscillator.start(start)
      oscillator.stop(stop + 0.02)

      end = Math.max(end, stop)
    }

    await new Promise((resolve) =>
      setTimeout(resolve, Math.ceil((end - now) * 1000) + 30),
    )
  } catch {
    // Sem som disponível: o fluxo segue normalmente.
  }
}

/**
 * Libera o áudio do navegador. Precisa ser chamado dentro de um toque
 * do usuário (por exemplo, no botão que liga o modo de voz).
 */
export function unlockEarcons(): void {
  try {
    void getContext()?.resume()
  } catch {
    // Ignora: alguns navegadores não oferecem Web Audio.
  }
}
