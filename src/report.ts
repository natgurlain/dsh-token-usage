/**
 * Summing usage records into reports: periods, groupings, optional prices,
 * and a plain-text rendering for the `/usage` command, the tool and the CLI.
 *
 * @module @natgurlain/dsh-token-usage/report
 */

import { basename } from 'node:path'
import type { UsageRecord } from './scan.ts'

export type GroupBy = 'day' | 'model' | 'workspace' | 'session' | 'kind'
export const GROUPS: readonly GroupBy[] = ['day', 'model', 'workspace', 'session', 'kind']

/** USD per million tokens. Cache prices default to the input price. */
export interface Price {
  input: number
  output: number
  cacheRead?: number
  cacheWrite?: number
}

export type Prices = Record<string, Price>

export interface Totals {
  calls: number
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  reasoning: number
  total: number
  /** USD; undefined when no call in the group has a price. */
  cost?: number
  /** Calls without a price, when some have one. */
  unpriced: number
}

export interface Row extends Totals {
  key: string
  label: string
}

/** A half-open range of local days, `from` inclusive, `to` exclusive (YYYY-MM-DD). */
export interface Period {
  label: string
  from?: string
  to?: string
}

export function emptyTotals(): Totals {
  return { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: 0, unpriced: 0 }
}

/** The price of a route: `provider/model` first, then the bare model name. */
export function priceFor(prices: Prices, provider: string, model: string): Price | undefined {
  return prices[`${provider}/${model}`] ?? prices[model]
}

export function costOf(record: Pick<UsageRecord, 'input' | 'output' | 'cacheRead' | 'cacheWrite'>, price: Price): number {
  return (
    record.input * price.input
    + record.cacheRead * (price.cacheRead ?? price.input)
    + record.cacheWrite * (price.cacheWrite ?? price.input)
    + record.output * price.output
  ) / 1_000_000
}

function add(totals: Totals, record: UsageRecord, prices: Prices): void {
  totals.calls += 1
  totals.input += record.input
  totals.output += record.output
  totals.cacheRead += record.cacheRead
  totals.cacheWrite += record.cacheWrite
  totals.reasoning += record.reasoning
  totals.total += record.total
  const price = priceFor(prices, record.provider, record.model)
  if (price === undefined) totals.unpriced += 1
  else totals.cost = (totals.cost ?? 0) + costOf(record, price)
}

/** Zone offsets are whole quarter hours, so every time in one has the same local day. */
const QUARTER_HOUR = 900_000
const zones = new Map<string, { format: Intl.DateTimeFormat; days: Map<number, string> }>()

/**
 * The local calendar day of a time, as YYYY-MM-DD. Called for every record of
 * every report: creating an `Intl.DateTimeFormat` each time took seconds.
 */
export function dayOf(time: number, timeZone?: string): string {
  if (timeZone === undefined) {
    // Not cached: this machine's zone can change while DSH runs.
    const date = new Date(time)
    return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
  }
  let zone = zones.get(timeZone)
  if (zone === undefined) {
    zone = { format: new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }), days: new Map() }
    zones.set(timeZone, zone)
  }
  const quarter = Math.floor(time / QUARTER_HOUR)
  let day = zone.days.get(quarter)
  if (day === undefined) {
    const parts = zone.format.formatToParts(new Date(time))
    const get = (type: string): string => parts.find((part) => part.type === type)?.value ?? '00'
    day = `${get('year')}-${get('month')}-${get('day')}`
    zone.days.set(quarter, day)
  }
  return day
}

/** Add days to a YYYY-MM-DD date (calendar arithmetic, no time zone involved). */
export function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const DAY = /^\d{4}-\d{2}-\d{2}$/

/**
 * Parse a period: `today`, `yesterday`, `week` (last 7 days), `month` (last
 * 30 days), `all`, a number of days (`14`, `14d`), a day (`2026-12-01`), a
 * month (`2026-12`) or a range (`2026-11-01..2026-11-30`, inclusive).
 */
export function parsePeriod(input: string | undefined, today: string): Period | undefined {
  const word = (input ?? '').trim().toLowerCase()
  const lastDays = (n: number, label: string): Period => ({ label, from: shiftDay(today, 1 - n), to: shiftDay(today, 1) })
  if (word === '' || word === 'all') return { label: 'all time' }
  if (word === 'today') return lastDays(1, `today (${today})`)
  if (word === 'yesterday') {
    const day = shiftDay(today, -1)
    return { label: `yesterday (${day})`, from: day, to: today }
  }
  if (word === 'week') return lastDays(7, 'the last 7 days')
  if (word === 'month') return lastDays(30, 'the last 30 days')
  const days = /^(\d{1,4})d?$/.exec(word)
  if (days !== null) {
    const n = Number(days[1])
    return n >= 1 ? lastDays(n, n === 1 ? `today (${today})` : `the last ${n} days`) : undefined
  }
  if (DAY.test(word)) return { label: word, from: word, to: shiftDay(word, 1) }
  const month = /^(\d{4})-(\d{2})$/.exec(word)
  if (month !== null) {
    const from = `${word}-01`
    const next = new Date(`${from}T00:00:00Z`)
    next.setUTCMonth(next.getUTCMonth() + 1)
    return { label: word, from, to: next.toISOString().slice(0, 10) }
  }
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(word)
  if (range !== null && range[1] !== undefined && range[2] !== undefined && range[1] <= range[2]) {
    return { label: `${range[1]} to ${range[2]}`, from: range[1], to: shiftDay(range[2], 1) }
  }
  return undefined
}

export interface ReportOptions {
  period: Period
  by: GroupBy
  prices?: Prices
  timeZone?: string
  /** `provider/model` → the name to show for it. */
  names?: Readonly<Record<string, string>>
  /** Only sessions in this working directory. */
  cwd?: string
  /** Leave out subagent sessions. */
  excludeSubagents?: boolean
}

export interface Report {
  period: Period
  by: GroupBy
  rows: Row[]
  totals: Totals
  priced: boolean
  /** Distinct sessions in the period. */
  sessions: number
}

function groupKey(record: UsageRecord, by: GroupBy, timeZone: string | undefined, names: ReportOptions['names']): { key: string; label: string } {
  switch (by) {
    case 'day': {
      const day = dayOf(record.time, timeZone)
      return { key: day, label: day }
    }
    case 'model': {
      const key = `${record.provider}/${record.model}`
      return { key, label: names?.[key] ?? key }
    }
    case 'workspace':
      return record.cwd === undefined ? { key: '', label: '(no folder)' } : { key: record.cwd, label: record.cwd }
    case 'session': {
      const name = record.title ?? record.sessionId.replace(/^session-/, '').slice(0, 8)
      const where = record.cwd === undefined ? '' : ` · ${basename(record.cwd)}`
      return { key: record.sessionId, label: `${name}${record.subagent ? ' (subagent)' : ''}${where}` }
    }
    case 'kind':
      return { key: record.kind, label: record.kind === 'message' ? 'replies' : record.kind === 'attempt' ? 'failed or retried calls' : record.kind === 'dream' ? 'dreaming' : 'compaction' }
  }
}

export function buildReport(records: readonly UsageRecord[], options: ReportOptions): Report {
  const prices = options.prices ?? {}
  const rows = new Map<string, Row>()
  const totals = emptyTotals()
  const sessions = new Set<string>()
  for (const record of records) {
    if (options.excludeSubagents === true && record.subagent) continue
    if (options.cwd !== undefined && record.cwd !== options.cwd) continue
    const day = dayOf(record.time, options.timeZone)
    if (options.period.from !== undefined && day < options.period.from) continue
    if (options.period.to !== undefined && day >= options.period.to) continue
    const { key, label } = groupKey(record, options.by, options.timeZone, options.names)
    let row = rows.get(key)
    if (row === undefined) {
      row = { key, label, ...emptyTotals() }
      rows.set(key, row)
    }
    add(row, record, prices)
    add(totals, record, prices)
    if (record.kind !== 'dream') sessions.add(record.sessionId)
  }
  const sorted = [...rows.values()]
  if (options.by === 'day') sorted.sort((a, b) => b.key.localeCompare(a.key))
  else sorted.sort((a, b) => b.total - a.total)
  return { period: options.period, by: options.by, rows: sorted, totals, priced: totals.cost !== undefined, sessions: sessions.size }
}

/** 1234 → 1.2k, 1234567 → 1.23M. */
export function compact(n: number): string {
  if (n < 1000) return String(n)
  const units: Array<[number, string]> = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'k']]
  for (const [size, unit] of units) {
    if (n >= size) {
      const value = n / size
      return `${value >= 100 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)}${unit}`
    }
  }
  return String(n)
}

export function usd(n: number): string {
  return n >= 100 ? `$${n.toFixed(0)}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`
}

const BAR_WIDTH = 16

/** Render a report as aligned plain text. */
export function renderReport(report: Report, options: { limit?: number } = {}): string {
  const { totals } = report
  const head = `Token usage, ${report.period.label}: ${compact(totals.total)} tokens in ${totals.calls} model calls across ${report.sessions} sessions${report.priced ? `, about ${usd(totals.cost ?? 0)}` : ''}.`
  if (totals.calls === 0) return `${head}\nNothing recorded in this period.`
  const breakdown = `Input ${compact(totals.input)} · cache read ${compact(totals.cacheRead)} · cache write ${compact(totals.cacheWrite)} · output ${compact(totals.output)}${totals.reasoning > 0 ? ` (reasoning ${compact(totals.reasoning)})` : ''}`
  const limit = options.limit ?? 30
  const shown = report.rows.slice(0, limit)
  const max = Math.max(...shown.map((row) => row.total), 1)
  const columns = ['Total', 'Input', 'Cache rd', 'Output', 'Calls', ...(report.priced ? ['Cost'] : [])]
  const cells = shown.map((row) => [
    compact(row.total), compact(row.input), compact(row.cacheRead), compact(row.output), String(row.calls),
    ...(report.priced ? [row.cost === undefined ? '-' : `${usd(row.cost)}${row.unpriced > 0 ? '*' : ''}`] : []),
  ])
  const labelWidth = Math.min(Math.max(report.by.length, ...shown.map((row) => row.label.length)), 48)
  const widths = columns.map((column, i) => Math.max(column.length, ...cells.map((row) => (row[i] ?? '').length)))
  const clip = (label: string): string => label.length > labelWidth ? `…${label.slice(label.length - labelWidth + 1)}` : label
  const line = (label: string, values: readonly string[], bar: string): string =>
    [clip(label).padEnd(labelWidth), ...values.map((value, i) => value.padStart(widths[i] ?? 0)), bar].join('  ').trimEnd()
  const header = line(report.by[0]?.toUpperCase() + report.by.slice(1), columns, '')
  const body = shown.map((row, i) => line(row.label, cells[i] ?? [], '█'.repeat(Math.max(1, Math.round(row.total / max * BAR_WIDTH)))))
  const more = report.rows.length > shown.length ? [`… and ${report.rows.length - shown.length} more`] : []
  const notes = report.priced && totals.unpriced > 0 ? [`* ${totals.unpriced} calls have no price configured and are not in the cost.`] : []
  return [head, breakdown, '', header, ...body, ...more, ...notes].join('\n')
}
