import { readFileSync, statSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

const cases = JSON.parse(readFileSync(new URL('./cases.json', import.meta.url), 'utf8'))
export const prompts = cases.map(({ id, prompt }) => ({ id, prompt }))
const candidates = ['Falcon-H1-1.5B-Instruct', 'Olmo-3-7B-Instruct']

export function compare(records) {
  if (!Array.isArray(records) || records.length !== candidates.length) throw Error('Expected one record for each candidate')
  const results = candidates.map(model => {
    const match = records.filter(row => row?.model === model)
    if (match.length !== 1) throw Error('Missing or repeated candidate')
    const { answers, modelDigest } = match[0]
    if (!/^[0-9a-f]{64}$/.test(String(modelDigest)) || typeof modelDigest !== 'string') throw Error('Expected lowercase artifact SHA-256')
    if (!Array.isArray(answers) || answers.length !== cases.length) throw Error('Expected all answers')
    const misses = []
    for (const { id, answer } of cases) {
      const rows = answers.filter(row => row?.id === id)
      if (rows.length !== 1) throw Error('Missing or repeated case')
      const raw = rows[0].raw
      if (typeof raw !== 'string' || raw.length > 1024) throw Error('Expected a bounded response string')
      let actual
      try { actual = JSON.parse(raw) } catch { misses.push(id); continue }
      if (!isDeepStrictEqual(answer, actual)) misses.push(id)
    }
    return { model, modelDigest, correct: cases.length - misses.length, total: cases.length, misses }
  })
  if (results[0].modelDigest === results[1].modelDigest) throw Error('Expected distinct artifacts')
  return { purpose: 'Exercise only. No qualification or routing decision.', results }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = process.argv[2]
  if (!file) console.log(JSON.stringify(prompts, null, 2))
  else {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size > 65536) throw Error('Expected a small comparison file')
    console.log(JSON.stringify(compare(JSON.parse(readFileSync(file, 'utf8'))), null, 2))
  }
}
