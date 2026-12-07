#!/usr/bin/env node
/**
 * `dsh-token-usage`: the `/usage` report in a terminal, without DSH running.
 *
 * ```
 * dsh-token-usage                      overview and the last 14 days
 * dsh-token-usage month by model       the last 30 days, by model
 * dsh-token-usage 2026-11 --json       November's records as JSON
 * ```
 *
 * Reads `$DSH_HOME/sessions` (default `~/.dsh/sessions`); `--home <dir>`
 * points elsewhere. The CLI keeps no index; it reads every log each time.
 *
 * @module @natgurlain/dsh-token-usage/cli
 */

import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { UsageLedger } from './ledger.ts'
import { answer, parseQuery, USAGE_HINT } from './query.ts'
import { buildReport, dayOf, parsePeriod, type Prices } from './report.ts'
import { OpenRouterPrices } from './openrouter.ts'

const HELP = `Usage: dsh-token-usage ${USAGE_HINT} [--json] [--home <dsh home>] [--tz <zone>]

Counts the tokens of every DSH session from its logs.
  --json         print the report as JSON
  --home <dir>   DSH home (default $DSH_HOME or ~/.dsh)
  --tz <zone>    time zone for days (default this machine's)
  --openrouter   estimate costs at OpenRouter list prices (fetches openrouter.ai/api/v1/models)`

async function main(argv: readonly string[]): Promise<number> {
  const words: string[] = []
  let json = false
  let home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  let timeZone: string | undefined
  let openRouter = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string
    if (arg === '-h' || arg === '--help') {
      console.log(HELP)
      return 0
    }
    if (arg === '--json') json = true
    else if (arg === '--openrouter') openRouter = true
    else if (arg === '--home' || arg === '--tz') {
      const value = argv[++i]
      if (value === undefined) {
        console.error(`${arg} needs a value`)
        return 2
      }
      if (arg === '--home') home = resolve(value)
      else timeZone = value
    } else words.push(arg)
  }
  const query = parseQuery(words)
  if (typeof query === 'string') {
    console.error(`${query}\n${HELP}`)
    return 2
  }
  const records = await new UsageLedger({ sessionsDir: join(home, 'sessions'), dreamsDir: join(home, 'dreaming', 'dreams'), remoteDir: join(home, 'remote') }).records()
  let prices: Prices | undefined
  let note: string | undefined
  if (openRouter) {
    const list = new OpenRouterPrices({ cacheFile: join(home, 'token-usage', 'openrouter-prices.json') })
    await list.ready()
    const found = list.pricesFor(new Map(records.map((r) => [`${r.provider}/${r.model}`, r])).values())
    prices = found.prices
    const keys = Object.keys(found.sources)
    note = keys.length === 0 ? 'No model matched an OpenRouter price.' : `OpenRouter list prices: ${keys.map((key) => `${key} as ${found.sources[key]?.openRouterId ?? '?'}`).join(', ')}.`
  }
  if (json) {
    const today = dayOf(Date.now(), timeZone)
    const period = parsePeriod(query.period ?? 'all', today)
    if (period === undefined) {
      console.error(`Unknown period "${query.period ?? ''}"`)
      return 2
    }
    const report = buildReport(records, { period, by: query.by ?? 'day', ...(prices === undefined ? {} : { prices }), ...(timeZone === undefined ? {} : { timeZone }), ...(query.noSubagents === true ? { excludeSubagents: true } : {}) })
    console.log(JSON.stringify(report, null, 2))
    return 0
  }
  if (query.here === true) {
    console.error('"here" works inside a DSH conversation; in a terminal, use --home or filter with "by workspace".')
    return 2
  }
  console.log(answer(records, query, { ...(timeZone === undefined ? {} : { timeZone }), ...(prices === undefined ? {} : { prices }), ...(note === undefined ? {} : { priceNote: note }) }))
  return 0
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
