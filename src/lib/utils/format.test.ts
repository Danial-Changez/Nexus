import test from 'node:test'
import assert from 'node:assert/strict'
import { fmtInterval } from './format.ts'

test('fmtInterval spells out every unit, so short and odd intervals read correctly', () => {
  assert.equal(fmtInterval(30), '30 s')
  assert.equal(fmtInterval(60), '1 min')
  assert.equal(fmtInterval(90), '1 min 30 s')
  assert.equal(fmtInterval(5400), '1 h 30 min')
  assert.equal(fmtInterval(86400), '24 h')
})
