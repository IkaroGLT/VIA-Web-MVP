
import { HeedWakeWordDetector } from './adapters/HeedWakeWordDetector.ts'

export function createHeedWakeWordDetector(): HeedWakeWordDetector {
  return new HeedWakeWordDetector()
}
