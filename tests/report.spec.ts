import { describe, expect, it, vi } from 'vitest'
import { answer, parseQuery } from '../src/query.ts'
import { buildReport, compact, dayOf, parsePeriod, renderReport } from '../src/report.ts'
import type { UsageRecord } from '../src/scan.ts'

const TZ = 'UTC'
const at = (day: string, hour = 12): number => Date.parse(`${day}T${String(hour).padStart(2, '0')}:00:00Z`)

let n = 0
function rec(day: string, total: number, extra: Partial<UsageRecord> = {}): UsageRecord {
  n += 1
  return { key: `k${n}`, time: at(day), sessionId: 'session-aaaaaaaa1', cwd: '/w', subagent: false, kind: 'message', provider: 'p', model: 'm', input: total - 10, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0, total, ...extra }
}

const records = [
  rec('2026-11-30', 1000),
  rec('2026-12-03', 2000, { provider: 'deepseek', model: 'chat', cwd: '/v', sessionId: 'session-bbbbbbbb' }),
  rec('2026-12-04', 3000),
  rec('2026-12-04', 500, { subagent: true, sessionId: 'session-cccccccc' }),
]

describe('parsePeriod', () => {
  const today = '2026-12-04'
  it('understands words, day counts, days, months and ranges', () => {
    expect(parsePeriod('today', today)).toMatchObject({ from: '2026-12-04', to: '2026-12-05' })
    expect(parsePeriod('yesterday', today)).toMatchObject({ from: '2026-12-03', to: '2026-12-04' })
    expect(parsePeriod('week', today)).toMatchObject({ from: '2026-11-28', to: '2026-12-05' })
    expect(parsePeriod('14d', today)).toMatchObject({ from: '2026-11-21', to: '2026-12-05' })
    expect(parsePeriod('2026-11', today)).toMatchObject({ from: '2026-11-01', to: '2026-12-01' })
    expect(parsePeriod('2026-12', today)).toMatchObject({ from: '2026-12-01', to: '2027-01-01' })
    expect(parsePeriod('2026-11-02..2026-11-03', today)).toMatchObject({ from: '2026-11-02', to: '2026-11-04' })
    expect(parsePeriod('all', today)).toEqual({ label: 'all time' })
    expect(parsePeriod('soon', today)).toBeUndefined()
    expect(parsePeriod('0', today)).toBeUndefined()
  })
})

describe('buildReport', () => {
  it('groups by day, newest first, within the period', () => {
    const report = buildReport(records, { period: parsePeriod('week', '2026-12-04')!, by: 'day', timeZone: TZ })
    expect(report.rows.map((r) => [r.key, r.total, r.calls])).toEqual([['2026-12-04', 3500, 2], ['2026-12-03', 2000, 1], ['2026-11-30', 1000, 1]])
    expect(report.sessions).toBe(3)
  })

  it('days follow the time zone', () => {
    const late = [rec('2026-12-04', 100, { time: Date.parse('2026-12-04T23:30:00Z') })]
    expect(buildReport(late, { period: { label: 'all' }, by: 'day', timeZone: 'UTC' }).rows[0]?.key).toBe('2026-12-04')
    expect(buildReport(late, { period: { label: 'all' }, by: 'day', timeZone: 'Europe/Warsaw' }).rows[0]?.key).toBe('2026-12-05')
  })

  it('groups by model and workspace, filters a workspace and subagents', () => {
    const all = { label: 'all' }
    expect(buildReport(records, { period: all, by: 'model', timeZone: TZ }).rows.map((r) => [r.key, r.total])).toEqual([['p/m', 4500], ['deepseek/chat', 2000]])
    expect(buildReport(records, { period: all, by: 'workspace', timeZone: TZ, cwd: '/v' }).totals.total).toBe(2000)
    expect(buildReport(records, { period: all, by: 'kind', timeZone: TZ, excludeSubagents: true }).totals.total).toBe(6000)
  })

  it('prices calls by provider/model or model, cache at the input price by default', () => {
    const priced = [rec('2026-12-04', 0, { input: 1_000_000, output: 1_000_000, cacheRead: 2_000_000, total: 4_000_000 }), rec('2026-12-04', 100, { provider: 'x', model: 'y' })]
    const report = buildReport(priced, { period: { label: 'all' }, by: 'model', timeZone: TZ, prices: { m: { input: 1, output: 2 } } })
    expect(report.totals.cost).toBeCloseTo(5)
    expect(report.totals.unpriced).toBe(1)
    const cheaperCache = buildReport(priced, { period: { label: 'all' }, by: 'model', timeZone: TZ, prices: { 'p/m': { input: 1, output: 2, cacheRead: 0.1 } } })
    expect(cheaperCache.totals.cost).toBeCloseTo(3.2)
    expect(renderReport(report)).toContain('$5.00')
    expect(renderReport(report)).toContain('1 calls have no price')
  })
})

describe('rendering and queries', () => {
  it('formats compact numbers', () => {
    expect([compact(999), compact(1234), compact(36849), compact(1_234_567), compact(390_000_000)]).toEqual(['999', '1.23k', '36.8k', '1.23M', '390M'])
  })

  it('parses command words', () => {
    expect(parseQuery(['month', 'by', 'model'])).toEqual({ period: 'month', by: 'model' })
    expect(parseQuery(['sessions', 'here', 'today'])).toEqual({ by: 'session', here: true, period: 'today' })
    expect(parseQuery(['today', 'tomorrow'])).toBe('Unknown word "tomorrow".')
  })

  it('answers the overview and a grouped period', () => {
    const now = at('2026-12-04', 18)
    const overview = answer(records, {}, { timeZone: TZ, now })
    expect(overview).toMatch(/^Today 3.50k · 7 days 6.50k · 30 days 6.50k · all time 6.50k tokens/)
    expect(overview).toContain('Token usage, the last 14 days: 6.50k tokens in 4 model calls across 3 sessions.')
    const here = answer(records, { period: 'all', by: 'model', here: true }, { timeZone: TZ, now, cwd: '/v' })
    expect(here).toContain('all time in /v: 2.00k tokens')
    expect(answer(records, { here: true }, { now })).toContain('no working directory')
    expect(answer(records, { period: 'whenever' }, { now })).toContain('Unknown period')
    expect(answer([], { period: 'today' }, { now })).toContain('Nothing recorded')
  })
})

describe('dayOf', () => {
  it('gives the calendar day on both sides of midnight, in any zone', () => {
    const at = (iso: string, zone?: string) => dayOf(Date.parse(iso), zone)
    expect(at('2026-12-06T22:59:59.999Z', 'Europe/Warsaw')).toBe('2026-12-06')
    expect(at('2026-12-06T23:00:00Z', 'Europe/Warsaw')).toBe('2026-12-07')
    // Summer time, and zones off by a half and a quarter hour.
    expect(at('2026-07-01T22:00:00Z', 'Europe/Warsaw')).toBe('2026-07-02')
    expect(at('2026-12-06T18:29:59Z', 'Asia/Kolkata')).toBe('2026-12-06')
    expect(at('2026-12-06T18:30:00Z', 'Asia/Kolkata')).toBe('2026-12-07')
    expect(at('2026-12-06T18:14:59Z', 'Asia/Kathmandu')).toBe('2026-12-06')
    expect(at('2026-12-06T18:15:00Z', 'Asia/Kathmandu')).toBe('2026-12-07')
    const here = Intl.DateTimeFormat().resolvedOptions().timeZone
    for (let t = Date.parse('2026-01-01T00:00:00Z'); t < Date.parse('2027-01-01T00:00:00Z'); t += 3_600_000 * 5) expect(dayOf(t)).toBe(dayOf(t, here))
  })

  it('does not create a formatter per record', () => {
    const Original = Intl.DateTimeFormat
    let created = 0
    vi.stubGlobal('Intl', { ...Intl, DateTimeFormat: class extends Original { constructor(...args: ConstructorParameters<typeof Original>) { super(...args); created += 1 } } })
    try {
      for (let i = 0; i < 1_000; i++) { dayOf(i * 60_000); dayOf(i * 60_000, 'Pacific/Auckland') }
      expect(created).toBe(1)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
