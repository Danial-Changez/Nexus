import test from 'node:test'
import assert from 'node:assert/strict'
import { niceMax } from './chart.ts'

const KB = 1024, MB = 1024 ** 2

test('niceMax picks a ceiling with round quarter ticks in a 1024 unit', () => {
  assert.equal(niceMax([], 1024), KB)
  assert.equal(niceMax([7 * KB]), 8 * KB)
  assert.equal(niceMax([170.9 * KB]), 200 * KB)
  assert.equal(niceMax([2.6 * MB]), 4 * MB)
  assert.equal(niceMax([4 * MB]), 4 * MB)
  assert.equal(niceMax([5 * MB]), 6 * MB)
  assert.equal(niceMax([1010 * KB]), MB)
  assert.equal(niceMax([-5, NaN, 3 * KB], 1024), 4 * KB)
})
