/**
 * Frases faladas pelo fluxo do agente (VIA-17 e VIA-18).
 * Frases curtas, sem termos técnicos e dizendo o que fazer em seguida.
 * Nenhuma cita botões da tela.
 */

/** Orientação inicial, falada uma vez ao ligar o modo de voz (VIA-18). */
export const ORIENTACAO_INICIAL =
  'Modo de voz ligado. Quando precisar, diga VIA. ' +
  'Depois de me chamar, diga ajuda para saber o que eu faço.'

export const AJUDA_AGENTE =
  'Eu posso descrever o que está à sua frente, ler textos e rótulos e responder perguntas sobre a foto. ' +
  'Por exemplo, diga: o que tem na minha frente? ' +
  'Para cancelar um pedido, diga cancelar. Para terminar a conversa, diga encerrar. ' +
  'Minhas descrições podem conter erros e não garantem sua segurança.'

export const CANCELADO = 'Tudo bem, cancelei. Pode pedir outra coisa.'
export const DESPEDIDA = 'Até logo. Quando precisar, é só me chamar.'

export const CAPTURA = {
  aviso: 'Vou tirar uma foto. Aponte o celular para a frente e segure firme.',
  confirmar: 'Posso tirar uma foto para responder? Diga sim ou não.',
} as const

const ERROS_AGENTE: Record<string, string> = {
  OFFLINE: 'Estou sem internet. Verifique a conexão e tente de novo.',
  NETWORK_ERROR: 'Não consegui falar com o servidor. Tente de novo.',
  AI_TIMEOUT: 'A resposta demorou demais. Tente de novo.',
  AI_SERVICE_UNAVAILABLE:
    'O serviço de inteligência artificial está fora do ar agora. Tente daqui a pouco.',
  SERVICE_UNAVAILABLE: 'O serviço está fora do ar agora. Tente daqui a pouco.',
  RATE_LIMITED:
    'Foram muitos pedidos em pouco tempo. Espere um minuto e tente de novo.',
  SESSION_NOT_FOUND: 'A conversa anterior expirou. Pode repetir o pedido.',
  INVALID_TOOL_CALL: 'Esse pedido expirou. Pode pedir de novo.',
  IMAGE_TOO_LARGE: 'Não consegui enviar a foto. Peça de novo.',
  INVALID_IMAGE: 'Não consegui enviar a foto. Peça de novo.',
  INVALID_REQUEST:
    'Não consegui entender esse pedido. Tente falar de outro jeito.',
  INVALID_RESPONSE: 'Recebi uma resposta estranha do servidor. Tente de novo.',
  INTERNAL_ERROR: 'Algo deu errado no servidor. Tente de novo.',
}

export const ERRO_DESCONHECIDO = 'Algo deu errado. Tente de novo.'

/** Frase falada para um código de erro do agente. */
export function spokenAgentError(code: string | undefined): string {
  return (code && ERROS_AGENTE[code]) || ERRO_DESCONHECIDO
}
