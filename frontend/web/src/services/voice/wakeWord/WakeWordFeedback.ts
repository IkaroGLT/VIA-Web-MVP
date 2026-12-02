export interface WakeWordFeedback {
  playActivation(): Promise<void>
}

export class SilentWakeWordFeedback implements WakeWordFeedback {
  async playActivation(): Promise<void> {
    // A interface permanece acessível mesmo quando o feedback sonoro não está configurado.
  }
}
