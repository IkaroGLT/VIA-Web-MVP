
/**
 * Gerenciamento da sessão conversacional do VIA.
 *
 * Mantém somente o identificador da sessão em memória.
 * Não armazena mensagens, imagens, áudios ou dados pessoais.
 */

export type SessionIdFactory = () => string

function createUuid(): string {
  if (
    typeof globalThis.crypto === 'undefined' ||
    typeof globalThis.crypto.randomUUID !== 'function'
  ) {
    throw new Error(
      'Não foi possível gerar o identificador da conversa neste navegador.',
    )
  }

  return globalThis.crypto.randomUUID()
}

export class ConversationSessionManager {
  private sessionId: string | null = null
  private readonly generateId: SessionIdFactory

  constructor(generateId: SessionIdFactory = createUuid) {
    this.generateId = generateId
  }

  /**
   * Retorna a sessão atual ou cria uma nova.
   */
  getSessionId(): string {
    if (!this.sessionId) {
      this.sessionId = this.generateId()
    }

    return this.sessionId
  }

  /**
   * Inicia uma conversa independente da anterior.
   */
  startNewSession(): string {
    this.sessionId = this.generateId()
    return this.sessionId
  }

  /**
   * Limpa somente o identificador mantido localmente.
   * O encerramento remoto deve ser solicitado separadamente.
   */
  clearSession(): void {
    this.sessionId = null
  }

  hasActiveSession(): boolean {
    return this.sessionId !== null
  }
}

/**
 * Instância compartilhada durante a execução da aplicação.
 */
export const conversationSession = new ConversationSessionManager()
