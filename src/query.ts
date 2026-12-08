/**
 * One query language for the `/usage` command, the `token_usage` tool and
 * the CLI: a period word, a grouping, and `here` for this workspace only.
 *
 * ```
 * /usage                        overview, then the last 14 days by day
 * /usage today | week | month   one period, by day
 * /usage 30 by model            the last 30 days, by model
 * /usage 2026-11 workspaces     November, by workspace
 * /usage week sessions here     this workspace's sessions this week
 * ```
 *
 * @module @natgurlain/dsh-token-usage/query
 */

import { buildReport, compact, dayOf, GROUPS, parsePeriod, renderReport, usd, type GroupBy, type Prices } from './report.ts'
import type { UsageRecord } from './scan.ts'

export interface Query {
  /** A period word for {@link parsePeriod}; undefined for the overview. */
  period?: string
  by?: GroupBy
  /** Only the caller's workspace. */
  here?: boolean
  noSubagents?: boolean
  limit?: number
}

const ALIASES: Record<string, GroupBy> = {
  day: 'day', days: 'day', daily: 'day',
  model: 'model', models: 'model',
  workspace: 'workspace', workspaces: 'workspace', folder: 'workspace', folders: 'workspace', project: 'workspace', projects: 'workspace',
  session: 'session', sessions: 'session', conversation: 'session', conversations: 'session',
  kind: 'kind', kinds: 'kind', type: 'kind',
}

/** Parse command words; returns an error message for words it does not know. */
export function parseQuery(words: readonly string[]): Query | string {
  const query: Query = {}
  for (const raw of words) {
    const word = raw.toLowerCase()
    if (word === 'by' || word === 'per') continue
    if (word === 'here') query.here = true
    else if (word === 'nosub' || word === 'no-subagents') query.noSubagents = true
    else if (ALIASES[word] !== undefined) query.by = ALIASES[word]
    else if (query.period === undefined) query.period = word
    else return `Unknown word "${raw}".`
  }
  return query
}

export const USAGE_HINT = '[today | yesterday | week | month | all | <days> | <YYYY-MM[-DD]> | <from>..<to>] [by day | model | workspace | session | kind] [here]'

export interface QueryContext {
  prices?: Prices
  timeZone?: string
  /** The caller's working directory, for `here`. */
  cwd?: string
  /** A line saying where estimated prices came from. */
  priceNote?: string
  /** `provider/model` → its readable name. */
  names?: Readonly<Record<string, string>>
  now?: number
}

/** Answer a query as plain text. */
export function answer(records: readonly UsageRecord[], query: Query, context: QueryContext = {}): string {
  const today = dayOf(context.now ?? Date.now(), context.timeZone)
  if (query.here === true && context.cwd === undefined) return 'This conversation has no working directory, so "here" has nothing to filter by.'
  const scope = {
    ...(context.prices === undefined ? {} : { prices: context.prices }),
    ...(context.timeZone === undefined ? {} : { timeZone: context.timeZone }),
    ...(context.names === undefined ? {} : { names: context.names }),
    ...(query.here === true && context.cwd !== undefined ? { cwd: context.cwd } : {}),
    ...(query.noSubagents === true ? { excludeSubagents: true } : {}),
  }
  const where = scope.cwd === undefined ? '' : ` in ${scope.cwd}`

  if (query.period === undefined && query.by === undefined) {
    const sum = (word: string): string => {
      const period = parsePeriod(word, today)
      const report = buildReport(records, { ...scope, period: period ?? { label: word }, by: 'kind' })
      return `${compact(report.totals.total)}${report.priced ? ` (${usd(report.totals.cost ?? 0)})` : ''}`
    }
    const overview = `Today ${sum('today')} · 7 days ${sum('week')} · 30 days ${sum('month')} · all time ${sum('all')} tokens${where}`
    const recent = buildReport(records, { ...scope, period: parsePeriod('14', today) ?? { label: 'the last 14 days' }, by: 'day' })
    return withNote(`${overview}\n\n${renderReport(recent, query.limit === undefined ? {} : { limit: query.limit })}`, recent.priced, context.priceNote)
  }

  const period = parsePeriod(query.period ?? (query.by === undefined || query.by === 'day' ? '30' : 'all'), today)
  if (period === undefined) return `Unknown period "${query.period ?? ''}". Usage: /usage ${USAGE_HINT}`
  const report = buildReport(records, { ...scope, period: { ...period, label: `${period.label}${where}` }, by: query.by ?? 'day' })
  return withNote(renderReport(report, query.limit === undefined ? {} : { limit: query.limit }), report.priced, context.priceNote)
}

function withNote(text: string, priced: boolean, note: string | undefined): string {
  return priced && note !== undefined ? `${text}\n${note}` : text
}

export { GROUPS }
