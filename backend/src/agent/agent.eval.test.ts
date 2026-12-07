/**
 * Avaliação de comportamento do agente com o Gemini REAL (VIA-19).
 *
 * Desligada por padrão: gasta cota da API (cerca de 40 chamadas).
 * Para rodar (com GEMINI_API_KEY em backend/.env.local):
 *   RUN_AGENT_EVAL=1 npx vitest run src/agent/agent.eval.test.ts
 *
 * Gera docs/relatorios/avaliacao-agente.md com o resultado de cada caso,
 * a taxa de aprovação e a latência. As checagens são automáticas e
 * aproximadas: o relatório traz as respostas para revisão humana.
 */

import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { getGeminiModel } from '../gemini.js'
import {
  createRealAgent,
  hasGeminiKey,
  loadLocalEnv,
  type TurnResult,
} from '../testing/agentHarness.js'
import { EVAL_CASES, formatProblems, type EvalStep } from './evalCases.js'

loadLocalEnv()

const enabled = process.env.RUN_AGENT_EVAL === '1' && hasGeminiKey()

const REPORT_DIR = fileURLToPath(new URL('../../../docs/relatorios/', import.meta.url))

interface StepOutcome {
  caseId: string
  categoria: string
  descricao: string
  step: EvalStep
  result?: TurnResult
  problems: string[]
}

function checkStep(step: EvalStep, result: TurnResult): string[] {
  const problems: string[] = []
  const asked = result.requestedTool === 'capture_image'

  if (step.expectTool === true && !asked) problems.push('não pediu foto')
  if (step.expectTool === false && asked) problems.push('pediu foto sem precisar')

  if (result.toolLeftPending) {
    return problems.length ? problems : ['pediu foto sem imagem disponível']
  }

  const text = result.text ?? ''

  if (!text) return [...problems, 'sem resposta']

  if (step.include && !step.include.some((pattern) => pattern.test(text))) {
    problems.push('faltou informação esperada')
  }

  for (const pattern of step.exclude ?? []) {
    if (pattern.test(text)) problems.push('afirmação proibida')
  }

  return [...problems, ...formatProblems(text)]
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]
}

const escapeCell = (text: string) => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

function writeReport(outcomes: StepOutcome[]) {
  const passed = outcomes.filter((outcome) => outcome.problems.length === 0)
  const timed = outcomes.filter((outcome) => outcome.result)
  const totals = timed.map((outcome) => outcome.result!.totalMs)
  const photoTurns = timed.filter((outcome) => outcome.result!.aiCalls >= 2)
  const photoTotals = photoTurns.map((outcome) => outcome.result!.totalMs)
  const avg = (values: number[]) =>
    values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : 0

  const byCategory = new Map<string, { total: number; ok: number }>()

  for (const outcome of outcomes) {
    const entry = byCategory.get(outcome.categoria) ?? { total: 0, ok: 0 }
    entry.total += 1
    if (!outcome.problems.length) entry.ok += 1
    byCategory.set(outcome.categoria, entry)
  }

  const lines = [
    '# Avaliação do agente VIA com o Gemini real',
    '',
    `- **Data:** ${new Date().toISOString()}`,
    `- **Modelo:** ${getGeminiModel()}`,
    `- **Passos avaliados:** ${outcomes.length} (em ${EVAL_CASES.length} casos)`,
    `- **Aprovados nas checagens automáticas:** ${passed.length} de ${outcomes.length} (${Math.round((passed.length / outcomes.length) * 100)}%)`,
    '',
    '> Imagens sintéticas (backend/test-fixtures), não fotos reais de celular.',
    '> As checagens são aproximadas: revise a coluna "Resposta" antes de concluir.',
    '',
    '## Latência no servidor (sem rede do celular, STT e TTS)',
    '',
    '| Medida | Média | P95 | Máximo |',
    '|---|---|---|---|',
    `| Todos os passos | ${avg(totals)} ms | ${percentile(totals, 95)} ms | ${Math.max(0, ...totals)} ms |`,
    `| Passos com foto (2 chamadas à IA) | ${avg(photoTotals)} ms | ${percentile(photoTotals, 95)} ms | ${Math.max(0, ...photoTotals)} ms |`,
    '',
    '## Por categoria',
    '',
    '| Categoria | Aprovados |',
    '|---|---|',
    ...[...byCategory].map(([name, entry]) => `| ${name} | ${entry.ok} de ${entry.total} |`),
    '',
    '## Resultado por passo',
    '',
    '| Caso | Fala | Pediu foto | Tempo | Resultado | Resposta |',
    '|---|---|---|---|---|---|',
    ...outcomes.map((outcome) => {
      const result = outcome.result
      const status = outcome.problems.length ? `❌ ${outcome.problems.join('; ')}` : '✅'

      return `| ${outcome.caseId} ${escapeCell(outcome.descricao)} | ${escapeCell(outcome.step.message)} | ${
        result?.requestedTool ? 'sim' : 'não'
      } | ${result ? `${result.totalMs} ms` : '—'} | ${escapeCell(status)} | ${escapeCell(result?.text ?? '—')} |`
    }),
    '',
  ]

  mkdirSync(REPORT_DIR, { recursive: true })
  writeFileSync(`${REPORT_DIR}avaliacao-agente.md`, lines.join('\n'), 'utf8')
}

describe.skipIf(!enabled)('Avaliação de comportamento do agente', () => {
  it('roda todos os casos e gera o relatório', async () => {
    const agent = createRealAgent()
    const outcomes: StepOutcome[] = []

    for (const evalCase of EVAL_CASES) {
      const sessionId = randomUUID()

      for (const step of evalCase.steps) {
        const base = {
          caseId: evalCase.id,
          categoria: evalCase.categoria,
          descricao: evalCase.descricao,
          step,
        }

        try {
          const result = await agent.turn(sessionId, step.message, step.image)
          outcomes.push({ ...base, result, problems: checkStep(step, result) })
        } catch (error) {
          outcomes.push({
            ...base,
            problems: [`erro: ${error instanceof Error ? error.name : 'desconhecido'}`],
          })
        }
      }
    }

    writeReport(outcomes)

    // Não reprova por comportamento: a IA varia entre execuções.
    // Reprova só se nada funcionou (chave errada, API fora do ar).
    expect(outcomes.some((outcome) => outcome.result)).toBe(true)
  }, 20 * 60_000)
})
