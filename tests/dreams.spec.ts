import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { dreamRecord, DreamUsage } from '../src/dreams.ts'
import { UsageLedger } from '../src/ledger.ts'
import { buildReport } from '../src/report.ts'
import { header, message, tempDir, writeLog } from './support.ts'

const USAGE = { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 3000, cacheWriteTokens: 0, reasoningTokens: 50, totalTokens: 4200 }
const dream = (id: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'completed', createdAt: '2026-12-05T01:57:00.000Z', updatedAt: '2026-12-05T02:00:00.000Z',
  store: { key: 'ws-1', cwd: '/work/app' }, sessions: [], progress: 'no changes', baseVersion: 0,
  model: { provider: 'local', model: 'qwen4-35b-a3b' }, usage: USAGE, ...extra,
})

async function writeDreams(dir: string, dreams: Array<Record<string, unknown>>): Promise<void> {
  for (const d of dreams) {
    await mkdir(join(dir, String(d.id)), { recursive: true })
    await writeFile(join(dir, String(d.id), 'dream.json'), JSON.stringify(d))
  }
}

describe('dream usage', () => {
  it('turns a dream with usage into one record, and skips dreams that recorded none', () => {
    expect(dreamRecord(dream('d-1'))).toMatchObject({ key: 'dream:d-1', kind: 'dream', sessionId: 'dreaming:ws-1', cwd: '/work/app', provider: 'local', model: 'qwen4-35b-a3b', input: 1000, cacheRead: 3000, output: 200, total: 4200 })
    expect(dreamRecord(dream('d-g', { store: { key: 'global' } }))?.title).toBe('Dreaming (global memory)')
    // dsh-dreaming before 0.3.3 saved neither the model nor the usage.
    expect(dreamRecord(dream('d-old', { model: undefined, usage: undefined }))).toBeUndefined()
    expect(dreamRecord(dream('d-0', { usage: { inputTokens: 0 } }))).toBeUndefined()
    expect(dreamRecord('nonsense')).toBeUndefined()
  })

  it('adds nothing when dsh-dreaming is not installed', async () => {
    expect(await new DreamUsage(join(await tempDir(), 'dreaming', 'dreams')).records()).toEqual([])
  })

  it('counts dreams next to sessions without counting them as sessions', async () => {
    const home = await tempDir()
    const sessions = join(home, 'sessions')
    const dreams = join(home, 'dreaming', 'dreams')
    const time = Date.parse('2026-12-05T10:00:00Z')
    await writeLog(sessions, 'ws', 's1', [[header('s1', '/work/app'), message(0, time, 'm1', { inputTokens: 500, outputTokens: 100 })]])
    await writeDreams(dreams, [dream('d-1'), dream('d-2', { updatedAt: '2026-12-04T02:00:00.000Z' }), dream('d-old', { model: undefined, usage: undefined })])
    await mkdir(join(dreams, 'd-broken'))
    const records = await new UsageLedger({ sessionsDir: sessions, dreamsDir: dreams }).records()
    expect(records.map((r) => r.key)).toEqual(['dream:d-2', 'dream:d-1', 'm1'])
    const report = buildReport(records, { period: { label: 'all' }, by: 'kind' })
    expect(report.sessions).toBe(1)
    expect(report.rows.map((r) => [r.label, r.total])).toEqual([['dreaming', 8400], ['replies', 600]])
    expect(buildReport(records, { period: { label: 'all' }, by: 'session' }).rows.map((r) => r.label)).toEqual(['Dreaming · app', 's1 · app'])
  })
})
