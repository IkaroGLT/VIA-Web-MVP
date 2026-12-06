import assert from 'node:assert/strict'
import test from 'node:test'

import { analyzeImageQuality } from '../src/services/camera/imageQuality.ts'

function pixels(value, count = 16) {
  return Array.from({ length: count * 4 }, (_, index) => (index % 4 === 3 ? 255 : value))
}

test('detecta foto escura e estourada', () => {
  assert.equal(analyzeImageQuality(pixels(5)).issue, 'too_dark')
  assert.equal(analyzeImageQuality(pixels(252)).issue, 'too_bright')
  assert.equal(analyzeImageQuality([]).issue, 'too_dark')
})

test('aceita foto com brilho normal', () => {
  const report = analyzeImageQuality(pixels(120))
  assert.equal(report.issue, undefined)
  assert.equal(report.meanLuminance, 120)
})
