import test from 'node:test'
import assert from 'node:assert/strict'
import { drawXLabels, niceMax } from './chart.ts'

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

function xLabels(w: number) {
  const drawn: { left: number; right: number }[] = []
  const ctx = {
    textAlign: 'left',
    measureText: (text: string) => ({ width: text.length * 6 }),
    fillText(text: string, x: number) {
      const width = text.length * 6
      const left = this.textAlign === 'left' ? x : this.textAlign === 'right' ? x - width : x - width / 2
      drawn.push({ left, right: left + width })
    },
  }
  const start = Date.UTC(2026, 11, 13, 12)
  const timestamps = Array.from({ length: 60 }, (_, i) => new Date(start + i * 60_000).toISOString())
  drawXLabels(ctx as unknown as CanvasRenderingContext2D, { l: 0, r: 0, t: 0, b: 0 }, w, 100, timestamps)
  return drawn
}

test('x-axis labels thin out on narrow charts so none overlap', () => {
  assert.equal(xLabels(1300).length, 5)
  assert.equal(xLabels(280).length, 3, 'a phone-width chart')
  for (const w of [120, 200, 280, 400, 520, 800, 1300]) {
    const drawn = xLabels(w)
    for (let i = 1; i < drawn.length; i++) assert.ok(drawn[i].left > drawn[i - 1].right, `labels overlap at ${w} px`)
  }
})
