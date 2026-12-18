import test from 'node:test'
import assert from 'node:assert/strict'
import { compare, prompts } from './compare.mjs'

function fixture() {
  const values = [9, 0, ['b','d','a','c'], [6,10], ['Ask','Plan'], 3, false, 'probe']
  return ['Falcon-H1-1.5B-Instruct', 'Olmo-3-7B-Instruct'].map((model, i) => ({
    model, modelDigest: String(i).repeat(64),
    answers: prompts.map(({ id }, j) => ({ id, raw: JSON.stringify(values[j]) }))
  }))
}

test('emits questions without answer keys and matches by id', () => {
  assert.equal(prompts.length, 8)
  assert.ok(prompts.every(p => Object.keys(p).join() === 'id,prompt'))
  const input = fixture()
  input[0].answers.reverse()
  const output = compare(input.reverse())
  assert.deepEqual(output.results.map(r => r.correct), [8, 8])
  assert.match(output.purpose, /No qualification/)
})
test('counts malformed, missing output and wrong types as misses', () => {
  const input = fixture()
  input[1].answers[0].raw = '9 is the answer'
  input[1].answers[1].raw = ''
  input[1].answers[6].raw = '"false"'
  assert.deepEqual(compare(input).results[1].misses, ['empty','range','missing'])
})
test('rejects unpaired, repeated, malformed or oversized records', () => {
  for (const change of [
    x => x.pop(),
    x => x[0].model = x[1].model,
    x => x[0].modelDigest = x[1].modelDigest,
    x => x[0].modelDigest = 'unknown',
    x => x[0].answers.pop(),
    x => x[0].answers[0].id = 'range',
    x => x[1].answers[0].raw = 'x'.repeat(1025)
  ]) {
    const input = fixture()
    change(input)
    assert.throws(() => compare(input))
  }
})
