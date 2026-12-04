/**
 * `@natgurlain/dsh-token-usage`: token usage for DeepSeek Harness.
 *
 * Counts the tokens of every model call in every session (conversations,
 * subagents, failed attempts and compaction) from DSH's own session logs,
 * and reports them by day, model, workspace or session. The user types
 * `/usage`; the agent has a read-only `token_usage` tool; `dsh-token-usage`
 * prints the same report in a terminal.
 *
 * @module @natgurlain/dsh-token-usage
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { defineTool, type ToolDefinition } from '@deepseek-ai/dsh-tools'
import { dshHomePath } from '@deepseek-ai/dsh-home-paths'
import { join } from 'node:path'
import { UsageLedger } from './ledger.ts'
import { answer, parseQuery, USAGE_HINT, type Query, type QueryContext } from './query.ts'
import { GROUPS, type GroupBy, type Prices } from './report.ts'
import type { UsageRecord } from './scan.ts'

export { UsageLedger } from './ledger.ts'
export { readSessionLog, recordsFromEvents, findSessionLogs, normalizeUsage, type UsageRecord, type UsageKind } from './scan.ts'
export { buildReport, renderReport, parsePeriod, dayOf, type Report, type Row, type Totals, type Price, type Prices, type GroupBy, type Period } from './report.ts'
export { answer, parseQuery, type Query } from './query.ts'

export const name = 'token-usage'
export const inject = ['tools']

export interface Config {
  prices?: Prices
  timeZone?: string
  root?: string
  sessionsDir?: string
}

export type ResolvedConfig = Required<Pick<Config, 'prices'>> & Omit<Config, 'prices'>

const Price = z.object({
  input: z.number().min(0).required().description('USD per million uncached input tokens.'),
  output: z.number().min(0).required().description('USD per million output tokens.'),
  cacheRead: z.number().min(0).description('USD per million cache-read tokens; defaults to the input price.'),
  cacheWrite: z.number().min(0).description('USD per million cache-write tokens; defaults to the input price.'),
})

export const Config: z<Config, ResolvedConfig> = z.object({
  prices: z.dict(Price).default({}).description('Prices by "provider/model" or model name, to show costs next to tokens.'),
  timeZone: z.string().description('IANA time zone for days, like Europe/Warsaw; defaults to this machine\'s.'),
  root: z.string().description('Where the usage index is kept; defaults to ~/.dsh/token-usage.'),
  sessionsDir: z.string().description('Session logs to read; defaults to ~/.dsh/sessions.'),
}) as unknown as z<Config, ResolvedConfig>

type Result = { kind: 'success' | 'error'; text: string }

interface CommandRegistryLike {
  register(definition: {
    name: string
    description: string
    input?: { hint: string }
    handler: (invocation: { rawInput: string; agent?: AgentLike }) => Promise<Result>
  }): () => void
}

interface AgentLike { id?: unknown; session?: { header?: { cwd?: string } } }

const TEXT_OUTPUT = {
  schema: { type: 'object', additionalProperties: false, properties: { text: { type: 'string', required: true } } },
  render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: (value as { text: string }).text }],
} as const

/** The caller's working directory: from the agent, else from its own logged calls. */
function cwdOf(agent: AgentLike | undefined, records: readonly UsageRecord[]): string | undefined {
  const direct = agent?.session?.header?.cwd
  if (typeof direct === 'string' && direct !== '') return direct
  if (agent?.id === undefined) return undefined
  const id = String(agent.id)
  return records.findLast((record) => record.sessionId === id)?.cwd
}

export function apply(ctx: Context, config: ResolvedConfig): void {
  const ledger = new UsageLedger({
    sessionsDir: config.sessionsDir ?? dshHomePath('sessions'),
    indexFile: join(config.root ?? dshHomePath('token-usage'), 'index.json'),
  })
  const run = async (query: Query, agent: AgentLike | undefined): Promise<string> => {
    const records = await ledger.records()
    const cwd = cwdOf(agent, records)
    const context: QueryContext = {
      prices: config.prices,
      ...(config.timeZone === undefined ? {} : { timeZone: config.timeZone }),
      ...(cwd === undefined ? {} : { cwd }),
    }
    return answer(records, query, context)
  }

  const commands = ctx.get('commands' as never) as CommandRegistryLike | undefined
  if (typeof commands?.register === 'function') {
    ctx.effect(() => commands.register({
      name: 'usage',
      description: 'Tokens used across all sessions, by day, model, workspace or session',
      input: { hint: USAGE_HINT },
      handler: async (invocation) => {
        const query = parseQuery(invocation.rawInput.trim().split(/\s+/).filter((word) => word !== ''))
        if (typeof query === 'string') return { kind: 'error', text: `${query} Usage: /usage ${USAGE_HINT}` }
        try {
          return { kind: 'success', text: await run(query, invocation.agent) }
        } catch (error) {
          return { kind: 'error', text: error instanceof Error ? error.message : String(error) }
        }
      },
    }), 'token-usage: /usage command')
  }

  const tool: ToolDefinition = defineTool({
    name: 'token_usage',
    description: 'Report how many tokens the user has used in DeepSeek Harness, across all sessions (including subagents, retries and compaction), from the session logs. Read-only. Use when the user asks about token usage, spend or which model or project used the most.',
    parameters: {
      period: { type: 'string', description: 'today, yesterday, week (last 7 days), month (last 30 days), all, a number of days like 14, a day 2026-12-01, a month 2026-12, or a range 2026-11-01..2026-11-30. Omit for an overview.' },
      group_by: { type: 'string', enum: [...GROUPS], description: 'How to break the period down; default day.' },
      this_workspace: { type: 'boolean', description: 'Only sessions in this conversation\'s working directory.' },
      limit: { type: 'number', description: 'Most rows to show; default 30.' },
    },
    timeoutMs: 60_000,
    output: TEXT_OUTPUT,
    execute: async (args, exec) => {
      const a = args as { period?: string; group_by?: GroupBy; this_workspace?: boolean; limit?: number }
      const query: Query = {
        ...(a.period === undefined || a.period === '' ? {} : { period: a.period }),
        ...(a.group_by === undefined ? {} : { by: a.group_by }),
        ...(a.this_workspace === true ? { here: true } : {}),
        ...(typeof a.limit === 'number' && a.limit >= 1 ? { limit: Math.floor(a.limit) } : {}),
      }
      return { text: await run(query, (exec as { agent?: AgentLike }).agent) }
    },
  })
  ctx.effect(() => ctx.tools.register(tool), 'token-usage: token_usage tool')
}
