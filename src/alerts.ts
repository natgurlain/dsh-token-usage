/**
 * Spending limits and alerts.
 *
 * Limits are in US dollars, on the same costs the reports show: configured
 * prices first, then OpenRouter list prices. There is a daily and a monthly
 * limit for everything, and optional ones per project folder and per model.
 * Days and months are local (or `timeZone`).
 *
 * Each limit has thresholds, 80% and 100% by default. When the spending of
 * the current day or month passes one, it is reported once: the state file
 * (`<root>/alerts.json`, 0600) remembers which thresholds of which period
 * fired, so a restart does not report them again. When a jump passes several
 * thresholds at once, only the highest is reported.
 *
 * Calls without a price, calls that cost nothing and models in `ignore` never
 * count, so models you run yourself make no noise once they are ignored or
 * priced at zero. Nothing is ever blocked.
 *
 * @module @natgurlain/dsh-token-usage/alerts
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { costOf, dayOf, priceFor, usd, type Prices } from './report.ts'
import type { UsageRecord } from './scan.ts'

export type LimitPeriod = 'daily' | 'monthly'
export type LimitScope = 'total' | 'project' | 'model'

export interface LimitPair {
  daily?: number
  monthly?: number
}

export interface AlertsConfig extends LimitPair {
  /** Percentages of a limit that are reported; default 80 and 100. */
  thresholds?: number[]
  /** Folder (or `host:/folder`) → its limits; subfolders count. */
  projects?: Record<string, LimitPair>
  /** `provider/model`, a model or a provider → its limits. */
  models?: Record<string, LimitPair>
  /** Providers, `provider/model` or models whose calls never count. */
  ignore?: string[]
  /** A desktop notification; default on. */
  desktop?: boolean
  /** A notice in the conversation that crossed the threshold; default on. */
  conversation?: boolean
  /** How often to check without a trigger (host conversations, dreams); default 5. */
  checkMinutes?: number
}

export const DEFAULT_THRESHOLDS: readonly number[] = [80, 100]

export interface LimitDefinition {
  /** Stable id: `total:daily`, `project:/a:monthly`, `model:nearai:daily`. */
  id: string
  scope: LimitScope
  /** The folder or model key; undefined for the total. */
  target?: string
  period: LimitPeriod
  /** USD. */
  amount: number
}

export interface LimitStatus extends LimitDefinition {
  /** The day (YYYY-MM-DD) or month (YYYY-MM) it applies to. */
  periodKey: string
  /** USD spent in the period. */
  spent: number
  /** spent / amount × 100. */
  percent: number
  /** Thresholds reached, lowest first. */
  reached: number[]
  /** For each reached threshold, the call that passed it. */
  culprits: Record<number, UsageRecord>
}

export interface Alert {
  /** `<limit id>|<period key>|<threshold>`. */
  key: string
  limitId: string
  scope: LimitScope
  target?: string
  period: LimitPeriod
  periodKey: string
  threshold: number
  amount: number
  spent: number
  /** When it was reported (epoch ms). */
  time: number
  /** The conversation whose call passed it. */
  sessionId?: string
  cwd?: string
  subagent?: boolean
}

const expandHome = (path: string, home: string): string => path === '~' ? home : path.startsWith('~/') ? join(home, path.slice(2)) : path
const stripSlash = (path: string): string => path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path

/** True when a route is the key: a provider, `provider/model` or a model. */
export function matchesRoute(key: string, record: Pick<UsageRecord, 'provider' | 'model'>): boolean {
  return key === record.provider || key === record.model || key === `${record.provider}/${record.model}`
}

/** True when a call ran in the folder or below it. */
export function inFolder(folder: string, cwd: string | undefined): boolean {
  if (cwd === undefined) return false
  return cwd === folder || cwd.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0

export function hasLimits(config: AlertsConfig | undefined): boolean {
  return config !== undefined && limitsOf(config).length > 0
}

/** Every limit the config sets; zero or missing amounts are off. */
export function limitsOf(config: AlertsConfig, home = homedir()): LimitDefinition[] {
  const out: LimitDefinition[] = []
  const add = (scope: LimitScope, target: string | undefined, pair: LimitPair | undefined): void => {
    for (const period of ['daily', 'monthly'] as const) {
      const amount = pair?.[period]
      if (!positive(amount)) continue
      out.push({ id: `${scope}${target === undefined ? '' : `:${target}`}:${period}`, scope, ...(target === undefined ? {} : { target }), period, amount })
    }
  }
  add('total', undefined, config)
  for (const [folder, pair] of Object.entries(config.projects ?? {})) add('project', stripSlash(expandHome(folder, home)), pair)
  for (const [model, pair] of Object.entries(config.models ?? {})) add('model', model, pair)
  return out
}

export function thresholdsOf(config: AlertsConfig): number[] {
  const list = (config.thresholds ?? DEFAULT_THRESHOLDS).filter(positive)
  return [...new Set(list.length === 0 ? DEFAULT_THRESHOLDS : list)].sort((a, b) => a - b)
}

export interface EvaluateOptions {
  now?: number
  timeZone?: string
  home?: string
}

/** Spending against every limit, for the current day and month. */
export function evaluate(records: readonly UsageRecord[], prices: Prices, config: AlertsConfig, options: EvaluateOptions = {}): LimitStatus[] {
  const limits = limitsOf(config, options.home)
  if (limits.length === 0) return []
  const today = dayOf(options.now ?? Date.now(), options.timeZone)
  const month = today.slice(0, 7)
  const ignore = config.ignore ?? []
  const thresholds = thresholdsOf(config)

  // This month's calls that cost something, in time order, with their cost and day.
  const priced: Array<{ record: UsageRecord; cost: number; day: string }> = []
  for (const record of records) {
    const day = dayOf(record.time, options.timeZone)
    if (day.slice(0, 7) !== month) continue
    if (ignore.some((key) => matchesRoute(key, record))) continue
    const price = priceFor(prices, record.provider, record.model)
    if (price === undefined) continue
    const cost = costOf(record, price)
    if (!(cost > 0)) continue
    priced.push({ record, cost, day })
  }
  priced.sort((a, b) => a.record.time - b.record.time)

  return limits.map((limit) => {
    let spent = 0
    const reached: number[] = []
    const culprits: Record<number, UsageRecord> = {}
    for (const { record, cost, day } of priced) {
      if (limit.period === 'daily' && day !== today) continue
      if (limit.scope === 'project' && !inFolder(limit.target ?? '', record.cwd)) continue
      if (limit.scope === 'model' && !matchesRoute(limit.target ?? '', record)) continue
      spent += cost
      for (const threshold of thresholds) {
        if (culprits[threshold] === undefined && spent >= limit.amount * threshold / 100) {
          culprits[threshold] = record
          reached.push(threshold)
        }
      }
    }
    return { ...limit, periodKey: limit.period === 'daily' ? today : month, spent, percent: spent / limit.amount * 100, reached, culprits }
  })
}

/** What the state file keeps. */
export interface AlertStateFile {
  version: 1
  /** Alert key → when it fired. */
  fired: Record<string, number>
  /** The latest alerts, newest last. */
  recent: Alert[]
}

/** Alerts are remembered this long; longer than any period. */
const KEEP_MS = 40 * 86_400_000
const MAX_RECENT = 50

/**
 * The alerts statuses call for that have not fired yet: one per limit and
 * period, at its highest new threshold. Marks them (and every lower
 * threshold) fired in `state`.
 */
export function newAlerts(statuses: readonly LimitStatus[], state: AlertStateFile, now: number): Alert[] {
  const out: Alert[] = []
  for (const status of statuses) {
    const fresh = status.reached.filter((threshold) => state.fired[`${status.id}|${status.periodKey}|${threshold}`] === undefined)
    if (fresh.length === 0) continue
    for (const threshold of fresh) state.fired[`${status.id}|${status.periodKey}|${threshold}`] = now
    const threshold = fresh.at(-1) as number
    const culprit = status.culprits[threshold]
    const alert: Alert = {
      key: `${status.id}|${status.periodKey}|${threshold}`,
      limitId: status.id,
      scope: status.scope,
      ...(status.target === undefined ? {} : { target: status.target }),
      period: status.period,
      periodKey: status.periodKey,
      threshold,
      amount: status.amount,
      spent: status.spent,
      time: now,
      ...(culprit === undefined ? {} : { sessionId: culprit.sessionId, subagent: culprit.subagent }),
      ...(culprit?.cwd === undefined ? {} : { cwd: culprit.cwd }),
    }
    out.push(alert)
    state.recent.push(alert)
  }
  return out
}

export function emptyState(): AlertStateFile {
  return { version: 1, fired: {}, recent: [] }
}

/** Forget alerts older than any period they could belong to. */
export function pruneState(state: AlertStateFile, now: number): AlertStateFile {
  const fired = Object.fromEntries(Object.entries(state.fired).filter(([, time]) => now - time < KEEP_MS))
  const recent = state.recent.filter((alert) => now - alert.time < KEEP_MS).slice(-MAX_RECENT)
  return { version: 1, fired, recent }
}

export async function readState(file: string): Promise<AlertStateFile> {
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8')) as Partial<AlertStateFile>
    if (parsed.version === 1 && parsed.fired !== null && typeof parsed.fired === 'object' && Array.isArray(parsed.recent)) {
      return { version: 1, fired: parsed.fired, recent: parsed.recent }
    }
  } catch {
    // None yet, or unreadable: start empty.
  }
  return emptyState()
}

export async function writeState(file: string, state: AlertStateFile): Promise<void> {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const temp = join(dirname(file), `.alerts.${process.pid}.${Date.now()}.tmp`)
  await writeFile(temp, JSON.stringify(state), { mode: 0o600 })
  await rename(temp, file)
}

const pct = (value: number): string => `${Math.floor(value)}%`

/** `where` part of a sentence: ` in /a`, ` on nearai`, or nothing. */
function where(alert: Pick<Alert, 'scope' | 'target'>, names?: Readonly<Record<string, string>>): string {
  if (alert.scope === 'project') return ` in ${alert.target ?? ''}`
  if (alert.scope === 'model') return ` on ${names?.[alert.target ?? ''] ?? alert.target ?? ''}`
  return ''
}

/** A short title and sentence for an alert. */
export function describeAlert(alert: Pick<Alert, 'scope' | 'target' | 'period' | 'threshold' | 'amount' | 'spent'>, names?: Readonly<Record<string, string>>): { title: string; text: string } {
  const period = alert.period === 'daily' ? 'daily' : 'monthly'
  const title = alert.threshold >= 100
    ? `DSH spending: ${period} limit${alert.threshold > 100 ? ` ${alert.threshold}%` : ''} reached`
    : `DSH spending: ${alert.threshold}% of the ${period} limit`
  const when = alert.period === 'daily' ? 'Today\'s' : 'This month\'s'
  const share = alert.spent >= alert.amount
    ? `over the ${usd(alert.amount)} ${period} limit (${pct(alert.spent / alert.amount * 100)})`
    : `${pct(alert.spent / alert.amount * 100)} of the ${usd(alert.amount)} ${period} limit`
  return { title, text: `${when} spending${where(alert, names)} is about ${usd(alert.spent)}, ${share}.` }
}

/** One line per limit, for `/usage`: `Limits: today $0.12 of $1.00 (12%) · …`. */
export function limitsLine(statuses: readonly LimitStatus[], names?: Readonly<Record<string, string>>): string | undefined {
  if (statuses.length === 0) return undefined
  const parts = statuses.map((status) => `${status.period === 'daily' ? 'today' : 'this month'}${where(status, names)} ${usd(status.spent)} of ${usd(status.amount)} (${pct(status.percent)})`)
  return `Spending limits: ${parts.join(' · ')}`
}

/** What the Usage page shows about limits. */
export interface LimitsView {
  limits: Array<Pick<LimitStatus, 'id' | 'scope' | 'target' | 'period' | 'periodKey' | 'amount' | 'spent' | 'percent'> & { label: string; text: string }>
  /** Alerts of the current day and month, newest first. */
  alerts: Array<Alert & { title: string; text: string }>
}

export function limitsView(statuses: readonly LimitStatus[], recent: readonly Alert[], names?: Readonly<Record<string, string>>): LimitsView {
  const current = new Set(statuses.map((status) => `${status.id}|${status.periodKey}`))
  return {
    limits: statuses.map((status) => ({
      id: status.id, scope: status.scope, ...(status.target === undefined ? {} : { target: status.target }),
      period: status.period, periodKey: status.periodKey, amount: status.amount, spent: status.spent, percent: status.percent,
      label: `${status.period === 'daily' ? 'Today' : 'This month'}${where(status, names)}`,
      text: `${usd(status.spent)} of ${usd(status.amount)}`,
    })),
    alerts: recent.filter((alert) => current.has(`${alert.limitId}|${alert.periodKey}`)).slice().reverse().map((alert) => ({ ...alert, ...describeAlert(alert, names) })),
  }
}

export interface SpendAlertsOptions {
  config: AlertsConfig
  stateFile: string
  timeZone?: string
  /** The records and prices to check, as the reports use them. */
  load: () => Promise<{ records: readonly UsageRecord[]; prices: Prices; names?: Readonly<Record<string, string>> }>
  /** Called once per new alert. */
  notify: (alert: Alert, words: { title: string; text: string }) => void | Promise<void>
  now?: () => number
}

/** Checks spending and reports each new alert once, across restarts. */
export class SpendAlerts {
  private state: Promise<AlertStateFile> | undefined
  private running: Promise<Alert[]> | undefined
  private again = false

  constructor(private readonly options: SpendAlertsOptions) {}

  private now(): number {
    return this.options.now?.() ?? Date.now()
  }

  private loadState(): Promise<AlertStateFile> {
    this.state ??= readState(this.options.stateFile)
    return this.state
  }

  /** The alerts kept so far (for the page). */
  async recent(): Promise<Alert[]> {
    return (await this.loadState()).recent
  }

  /** Check now; a check asked for while one runs runs once more after it. Returns the new alerts. */
  check(): Promise<Alert[]> {
    if (this.running !== undefined) {
      this.again = true
      return this.running
    }
    this.running = this.run().finally(() => {
      this.running = undefined
      if (this.again) {
        this.again = false
        void this.check()
      }
    })
    return this.running
  }

  private async run(): Promise<Alert[]> {
    const { records, prices, names } = await this.options.load()
    const now = this.now()
    const statuses = evaluate(records, prices, this.options.config, { now, ...(this.options.timeZone === undefined ? {} : { timeZone: this.options.timeZone }) })
    const state = pruneState(await this.loadState(), now)
    const alerts = newAlerts(statuses, state, now)
    this.state = Promise.resolve(state)
    if (alerts.length === 0) return alerts
    // Saved before anyone is told, so a crash in between never repeats an alert.
    await writeState(this.options.stateFile, state).catch(() => undefined)
    for (const alert of alerts) {
      try {
        await this.options.notify(alert, describeAlert(alert, names))
      } catch {
        // One failed notification must not stop the others.
      }
    }
    return alerts
  }
}
