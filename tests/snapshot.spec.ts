import { describe, expect, it } from 'vitest'
import { buildSnapshot, handleReportRequest } from '../src/snapshot.ts'
import type { UsageRecord } from '../src/scan.ts'

let n = 0
function rec(iso: string, total: number, extra: Partial<UsageRecord> = {}): UsageRecord {
  n += 1
  return { key: `k${n}`, time: Date.parse(iso), sessionId: 's1', cwd: '/w', subagent: false, kind: 'message', provider: 'p', model: 'm', input: total - 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, total, ...extra }
}

const NOW = Date.parse('2026-12-04T18:00:00Z')
const records = [
  rec('2026-11-20T10:00:00Z', 1000),
  rec('2026-12-02T10:00:00Z', 200, { model: 'x', sessionId: 's2', title: 'Fix the build' }),
  rec('2026-12-04T10:00:00Z', 300),
]

describe('buildSnapshot', () => {
  it('builds a zero-filled daily series for the period with the breakdowns', () => {
    const snap = buildSnapshot(records, 'week', { timeZone: 'UTC', now: NOW })!
    expect(snap.days.map((d) => d.day)).toEqual(['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'])
    expect(snap.days.map((d) => d.total)).toEqual([0, 0, 0, 0, 200, 0, 300])
    expect(snap.days.every((d) => d.inPeriod)).toBe(true)
    expect(snap.totals.total).toBe(500)
    expect(snap.overview).toEqual({ today: 300, week: 500, month: 1500, all: 1500 })
    expect(snap.models.map((r) => r.key)).toEqual(['p/m', 'p/x'])
    expect(snap.sessionRows.map((r) => r.label)).toEqual(['s1 · w', 'Fix the build · w'])
  })

  it('shows context days before a short period, outside its totals', () => {
    const snap = buildSnapshot(records, 'today', { timeZone: 'UTC', now: NOW })!
    expect(snap.days).toHaveLength(7)
    expect(snap.days.filter((d) => d.inPeriod).map((d) => d.day)).toEqual(['2026-12-04'])
    expect(snap.days.find((d) => d.day === '2026-12-02')?.total).toBe(200)
    expect(snap.totals.total).toBe(300)
  })

  it('starts all time at the first active day and rejects unknown periods', () => {
    const snap = buildSnapshot(records, 'all', { timeZone: 'UTC', now: NOW })!
    expect(snap.days[0]?.day).toBe('2026-11-20')
    expect(snap.days.at(-1)?.day).toBe('2026-12-04')
    expect(buildSnapshot(records, 'whenever', { now: NOW })).toBeUndefined()
  })
})

describe('handleReportRequest', () => {
  const load = async () => ({ records, prices: { 'p/m': { input: 1, output: 1 } }, priceSources: { 'p/m': 'vendor/m', 'p/unused': 'vendor/u' }, pricesAsOf: 123 })
  const post = (body: string, type = 'application/json') => new Request('http://h/api/token-usage.report', { method: 'POST', headers: { 'content-type': type }, body })

  it('answers a snapshot with the price sources it used', async () => {
    const response = await handleReportRequest(post('{"period":"all"}'), load, { timeZone: 'UTC' })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const body = await response.json() as { ok: boolean; priced: boolean; priceSources: Record<string, string>; pricesAsOf: number }
    expect(body.ok).toBe(true)
    expect(body.priced).toBe(true)
    expect(body.priceSources).toEqual({ 'p/m': 'vendor/m' })
    expect(body.pricesAsOf).toBe(123)
  })

  it('refuses non-JSON, malformed bodies and unknown periods', async () => {
    expect((await handleReportRequest(post('period=all', 'text/plain'), load, {})).status).toBe(415)
    expect((await handleReportRequest(post('{'), load, {})).status).toBe(400)
    expect((await handleReportRequest(post('{"period":"someday"}'), load, {})).status).toBe(400)
  })
})
