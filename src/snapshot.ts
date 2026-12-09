/**
 * The Usage page's data: one JSON snapshot per period, served on dsh's
 * authenticated `/api` channel as `POST /api/token-usage.report`.
 *
 * The page asks for a period (`today`, `week`, `month`, `90`, `all`, or any
 * word `/usage` takes) and gets the totals, a zero-filled daily series for
 * the chart, the overview sums, and the top models, workspaces and sessions.
 *
 * @module @natgurlain/dsh-token-usage/snapshot
 */

import { buildReport, dayOf, emptyTotals, parsePeriod, shiftDay, type Period, type Prices, type Row, type Totals } from './report.ts'
import type { ModelNames } from './names.ts'
import type { LimitsView } from './alerts.ts'
import type { UsageRecord } from './scan.ts'

export const REPORT_API_PATH = '/api/token-usage.report'

export interface DayPoint extends Totals {
  day: string
  /** False for the context days a short period's chart shows before it. */
  inPeriod: boolean
}

export interface UsageSnapshot {
  ok: true
  period: Period
  today: string
  priced: boolean
  totals: Totals
  sessions: number
  overview: { today: number; week: number; month: number; all: number }
  days: DayPoint[]
  models: Row[]
  workspaces: Row[]
  sessionRows: Row[]
  /** When the logs were last read (epoch ms). */
  generatedAt: number
  /** Changed logs are still being read: ask again shortly. */
  updating?: true
  /** `provider/model` → the OpenRouter model whose list price was used. */
  priceSources: Record<string, string>
  /** When the OpenRouter list was fetched, when it was used. */
  pricesAsOf?: number
  /** Spending limits and this period's alerts, when limits are set. */
  limits?: LimitsView
}

/** What a report is built from. */
export interface LoadedUsage {
  records: readonly UsageRecord[]
  /** Changed logs are still being read, so the records are not all current. */
  updating?: boolean
  prices: Prices
  /** `provider/model` → its readable name. */
  names?: ModelNames
  priceSources?: Record<string, string>
  pricesAsOf?: number
}

export interface SnapshotOptions {
  prices?: Prices
  names?: ModelNames
  timeZone?: string
  now?: number
  /** Most rows per breakdown table. */
  limit?: number
}

/** The longest daily series the chart draws; older days are left out of the chart only. */
export const MAX_CHART_DAYS = 180
/** The shortest: a short period is drawn with the days before it for context. */
export const MIN_CHART_DAYS = 7

export function buildSnapshot(records: readonly UsageRecord[], periodWord: string, options: SnapshotOptions = {}): UsageSnapshot | undefined {
  const now = options.now ?? Date.now()
  const today = dayOf(now, options.timeZone)
  const period = parsePeriod(periodWord, today)
  if (period === undefined) return undefined
  const base = {
    ...(options.prices === undefined ? {} : { prices: options.prices }),
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
    ...(options.names === undefined ? {} : { names: options.names }),
  }
  const limit = options.limit ?? 50
  const report = (by: 'day' | 'model' | 'workspace' | 'session') => buildReport(records, { ...base, period, by })
  const byDay = report('day')
  // The chart's own series: every day of its range, even idle ones, with context
  // days before a short period (their totals do not count in the period's).
  const chartEnd = period.to ?? shiftDay(today, 1)
  const contextFrom = shiftDay(chartEnd, -MIN_CHART_DAYS)
  const chartFrom = period.from === undefined ? undefined : contextFrom < period.from ? contextFrom : period.from
  const chartDays = buildReport(records, { ...base, period: { label: 'chart', ...(chartFrom === undefined ? {} : { from: chartFrom }), to: chartEnd }, by: 'day' })
  const total = (word: string): number => buildReport(records, { ...base, period: parsePeriod(word, today) ?? { label: word }, by: 'kind' }).totals.total

  const firstActive = chartDays.rows.at(-1)?.key ?? today
  const first = chartFrom ?? (contextFrom < firstActive ? contextFrom : firstActive)
  const start = shiftDay(chartEnd, -MAX_CHART_DAYS) > first ? shiftDay(chartEnd, -MAX_CHART_DAYS) : first
  const known = new Map(chartDays.rows.map((row) => [row.key, row]))
  const days: DayPoint[] = []
  for (let day = start; day < chartEnd; day = shiftDay(day, 1)) {
    const row = known.get(day)
    const { key: _key, label: _label, ...totals } = row ?? { key: day, label: day, ...emptyTotals() }
    days.push({ day, inPeriod: (period.from === undefined || day >= period.from) && (period.to === undefined || day < period.to), ...totals })
  }

  return {
    ok: true,
    period,
    today,
    priced: byDay.priced,
    totals: byDay.totals,
    sessions: byDay.sessions,
    overview: { today: total('today'), week: total('week'), month: total('month'), all: total('all') },
    days,
    models: report('model').rows.slice(0, limit),
    workspaces: report('workspace').rows.slice(0, limit),
    sessionRows: report('session').rows.slice(0, limit),
    generatedAt: now,
    priceSources: {},
  }
}

/** The slice of `ctx.connection.fetch` used here (the same one dsh-browser-agent uses). */
export interface FetchRegistry {
  register(route: {
    readonly path: string
    readonly methods: readonly ('GET' | 'HEAD' | 'POST')[]
    readonly requestBody: 'buffered' | 'streaming'
    readonly fetch: (request: Request) => Promise<Response>
  }): () => unknown
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

/**
 * Handle `POST /api/token-usage.report` with `{ "period": "week" }`. dsh has
 * already authenticated the caller as the host's owner; a JSON content type
 * also keeps a cross-site page from sending it without a preflight.
 */
export async function handleReportRequest(
  request: Request,
  load: () => Promise<LoadedUsage>,
  options: Omit<SnapshotOptions, 'now' | 'prices'> & { limits?: (usage: LoadedUsage) => Promise<LimitsView | undefined> },
): Promise<Response> {
  if (!/^application\/json\b/iu.test(request.headers.get('content-type') ?? '')) return json({ ok: false, error: 'bad-request' }, 415)
  let body: { period?: unknown } | null
  try {
    body = await request.json() as { period?: unknown } | null
  } catch {
    return json({ ok: false, error: 'bad-request' }, 400)
  }
  const word = typeof body?.period === 'string' && body.period.length <= 40 ? body.period : 'month'
  try {
    const usage = await load()
    const { limits, ...snapshotOptions } = options
    const snapshot = buildSnapshot(usage.records, word, { ...snapshotOptions, prices: usage.prices, ...(usage.names === undefined ? {} : { names: usage.names }) })
    if (snapshot === undefined) return json({ ok: false, error: 'bad-period' }, 400)
    if (usage.updating === true) snapshot.updating = true
    const used = new Set(snapshot.models.map((row) => row.key))
    snapshot.priceSources = Object.fromEntries(Object.entries(usage.priceSources ?? {}).filter(([key]) => used.has(key)))
    if (usage.pricesAsOf !== undefined && Object.keys(snapshot.priceSources).length > 0) snapshot.pricesAsOf = usage.pricesAsOf
    const view = await limits?.(usage).catch(() => undefined)
    if (view !== undefined) snapshot.limits = view
    return json(snapshot)
  } catch (error) {
    return json({ ok: false, error: 'failed', message: error instanceof Error ? error.message : String(error) }, 500)
  }
}
