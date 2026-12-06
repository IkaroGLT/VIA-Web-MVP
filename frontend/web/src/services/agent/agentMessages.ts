/**
 * Frases faladas pelo fluxo do agente (VIA-17 e VIA-18).
 * Mesmas regras de services/mensagens.ts: frases curtas, sem termos técnicos
 * e sempre dizendo o que fazer em seguida. Nenhuma cita botões da tela.
 */

import type { CaptureFailureReason } from '../camera/cameraCapture.ts'
import type { ImageQualityIssue } from '../camera/imageQuality.ts'
import type { AgentErrorCode } from './agentTypes.ts'

/** Orientação inicial, falada ao ligar o modo de voz (VIA-18). */
export const ORIENTACAO_INICIAL =
  'VIA pronto. Quando precisar, diga VIA. ' +
  'Depois de me chamar, diga ajuda para saber o que eu faço.'

export const AJUDA_AGENTE =
  'Eu posso descrever o que está à sua frente, ler textos e rótulos e responder perguntas sobre a foto. ' +
  'Por exemplo, diga: o que tem na minha frente? ' +
  'Para cancelar um pedido, diga cancelar. Para terminar a conversa, diga encerrar. ' +
  'Minhas descrições podem conter erros e não garantem sua segurança.'

export const CANCELADO = 'Tudo bem, cancelei. Pode pedir outra coisa.'
export const DESPEDIDA = 'Até logo. Quando precisar, é só me chamar.'

export const CAPTURA = {
  inicio: 'Vou tirar uma foto. Aponte o celular para a frente e segure firme.',
  concluida: 'Foto tirada. Analisando.',
  confirmar: 'Posso tirar uma foto para responder? Diga sim ou não.',
  recusada: 'Tudo bem, não vou tirar a foto.',
} as const

export const QUALIDADE: Record<ImageQualityIssue, string> = {
  too_dark: 'A foto ficou muito escura. Procure um lugar com mais luz e peça de novo.',
  too_bright: 'A foto ficou clara demais. Afaste o celular da luz forte e peça de novo.',
}

export const FALHA_CAMERA: Record<CaptureFailureReason, string> = {
  permission_denied:
    'Não tenho permissão para usar a câmera. Peça ajuda para liberar a câmera nas configurações do navegador.',
  not_supported: 'A câmera não funciona neste navegador.',
  not_found: 'Não encontrei uma câmera neste aparelho.',
  in_use: 'A câmera está ocupada por outro aplicativo. Feche o outro aplicativo e peça de novo.',
  capture_failed: 'Não consegui tirar a foto. Peça de novo.',
}

export const FERRAMENTA_NAO_PERMITIDA = 'Não consigo fazer essa ação.'

export const ERROS_AGENTE: Record<AgentErrorCode, string> = {
  OFFLINE: 'Estou sem internet. Verifique a conexão e tente de novo.',
  NETWORK_ERROR: 'Não consegui falar com o servidor. Tente de novo.',
  CLIENT_TIMEOUT: 'A resposta demorou demais. Tente de novo.',
  AI_TIMEOUT: 'A resposta demorou demais. Tente de novo.',
  AI_SERVICE_UNAVAILABLE:
    'O serviço de inteligência artificial está fora do ar agora. Tente daqui a pouco.',
  SERVICE_UNAVAILABLE: 'O serviço está fora do ar agora. Tente daqui a pouco.',
  RATE_LIMITED: 'Foram muitos pedidos em pouco tempo. Espere um minuto e tente de novo.',
  SESSION_NOT_FOUND: 'A conversa anterior expirou. Pode repetir o pedido.',
  INVALID_TOOL_CALL: 'Esse pedido expirou. Pode pedir de novo.',
  IMAGE_TOO_LARGE: 'Não consegui enviar a foto. Peça de novo.',
  INVALID_IMAGE: 'Não consegui enviar a foto. Peça de novo.',
  INVALID_REQUEST: 'Não consegui entender esse pedido. Tente falar de outro jeito.',
  INVALID_RESPONSE: 'Recebi uma resposta estranha do servidor. Tente de novo.',
  INTERNAL_ERROR: 'Algo deu errado no servidor. Tente de novo.',
  UNKNOWN: 'Algo deu errado. Tente de novo.',
}
