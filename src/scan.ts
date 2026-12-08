/**
 * Reading token usage out of DSH's session logs.
 *
 * Every model call DSH makes for a conversation is logged with the usage the
 * provider reported:
 *
 * - `assistant/message`: a completed step, `data.usage`, with the route in
 *   `data.message.source`.
 * - `assistant/attempt`: a failed or retried call, its usage in the last
 *   `usage` chunk of `data.stream`. It has no route of its own, so it takes
 *   the route of the session's latest `request/header`.
 * - `compaction/summary`: the summary call that compacts a long conversation,
 *   `data.usage` with `data.provider` and `data.model`.
 *
 * When dsh-backup-model let another model answer, DSH still logs the answer
 * under the model the chat asked for. The plugin's own entry just before it
 * (`plugin:dsh-backup-model/usage`) names the one that answered.
 *
 * A seeded session (a fork or a resume) starts with a copy of another log
 * up to `session/end-seed`; that copy is skipped so nothing counts twice.
 * A session still being written (a trailing partial frame or line) yields
 * what was complete.
 *
 * @module @natgurlain/dsh-token-usage/scan
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdDecompressSync } from 'node:zlib'

/** `dream`: a dsh-dreaming background dream, read from its own files (see dreams.ts). */
export type UsageKind = 'message' | 'attempt' | 'compaction' | 'dream'

/** One billed model call. */
export interface UsageRecord {
  /** Unique across logs: message id, or session id + seq. */
  key: string
  /** Epoch milliseconds. */
  time: number
  sessionId: string
  /** The session's working directory, when it has one. */
  cwd?: string
  /** True for subagent sessions. */
  subagent: boolean
  /** The session's latest title, when it has one. */
  title?: string
  kind: UsageKind
  provider: string
  model: string
  /** Prompt tokens that were not read from or written to a cache. */
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  /** Subset of output, when reported. */
  reasoning: number
  /** Prompt plus output, as the provider reported it (or the sum of the buckets). */
  total: number
}

interface RawUsage {
  inputTokens?: unknown
  outputTokens?: unknown
  totalTokens?: unknown
  cacheReadTokens?: unknown
  cacheWriteTokens?: unknown
  reasoningTokens?: unknown
}

interface Event {
  type?: unknown
  seq?: unknown
  time?: unknown
  data?: Record<string, unknown>
  [key: string]: unknown
}

const count = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0

/** Normalize a provider usage object; undefined when it reports nothing. */
export function normalizeUsage(raw: unknown): Pick<UsageRecord, 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'reasoning' | 'total'> | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const usage = raw as RawUsage
  const input = count(usage.inputTokens)
  const output = count(usage.outputTokens)
  const cacheRead = count(usage.cacheReadTokens)
  const cacheWrite = count(usage.cacheWriteTokens)
  const reasoning = Math.min(count(usage.reasoningTokens), output)
  const sum = input + output + cacheRead + cacheWrite
  const total = Math.max(count(usage.totalTokens), sum)
  if (total === 0) return undefined
  return { input, output, cacheRead, cacheWrite, reasoning, total }
}

function lastStreamUsage(stream: unknown): unknown {
  if (!Array.isArray(stream)) return undefined
  for (let i = stream.length - 1; i >= 0; i--) {
    const entry = stream[i] as { type?: unknown; chunk?: { type?: unknown; usage?: unknown } } | undefined
    if (entry?.type === 'chunk' && entry.chunk?.type === 'usage') return entry.chunk.usage
  }
  return undefined
}

const BACKUP_USAGE = 'plugin:dsh-backup-model/usage'

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

/** Fold one session's events (in log order) into usage records. */
export function recordsFromEvents(events: Iterable<Event>): UsageRecord[] {
  const records: UsageRecord[] = []
  let sessionId = 'unknown'
  let cwd: string | undefined
  let subagent = false
  let seeding = false
  let route = { provider: 'unknown', model: 'unknown' }
  let title: string | undefined
  /** Answers by a backup model whose own log entry is still to come. */
  const backups: Array<{ provider: string; model: string; insteadOf: string; total: number; output: number }> = []
  const add = (record: UsageRecord): void => {
    const at = backups.findIndex((entry) => entry.insteadOf === `${record.provider}/${record.model}` && entry.total === record.total && entry.output === record.output)
    const [backup] = at === -1 ? [] : backups.splice(at, 1)
    records.push(backup === undefined ? record : { ...record, provider: backup.provider, model: backup.model })
  }

  for (const event of events) {
    const type = event.type
    if (type === 'session') {
      sessionId = text(event.id) ?? sessionId
      cwd = text(event.cwd)
      subagent = event.origin === 'subagent' || count(event.delegationDepth) > 0
      seeding = event.isSeeded === true
      continue
    }
    if (type === 'session/end-seed') {
      seeding = false
      continue
    }
    if (type === 'session/title') {
      title = text((event.data as { title?: unknown } | undefined)?.title) ?? title
      continue
    }
    const data = event.data
    if (data === undefined || data === null || typeof data !== 'object') continue
    if (type === 'request/header') {
      const config = (data.header as { config?: { provider?: unknown; model?: unknown } } | undefined)?.config
      const provider = text(config?.provider)
      const model = text(config?.model)
      if (provider !== undefined && model !== undefined) route = { provider, model }
      continue
    }
    if (seeding) continue

    if (type === BACKUP_USAGE) {
      const insteadOf = data.insteadOf as { provider?: unknown; model?: unknown } | undefined
      const provider = text(data.provider)
      const model = text(data.model)
      const usage = normalizeUsage(data.usage)
      if (provider !== undefined && model !== undefined && usage !== undefined) backups.push({ provider, model, insteadOf: `${String(insteadOf?.provider)}/${String(insteadOf?.model)}`, total: usage.total, output: usage.output })
      continue
    }

    const time = typeof event.time === 'number' ? event.time : undefined
    if (time === undefined) continue
    const seq = typeof event.seq === 'number' ? event.seq : undefined
    const base = { time, sessionId, subagent, ...(cwd === undefined ? {} : { cwd }) }

    if (type === 'assistant/message') {
      const usage = normalizeUsage(data.usage ?? lastStreamUsage(data.stream))
      if (usage === undefined) continue
      const message = data.message as { id?: unknown; source?: { provider?: unknown; model?: unknown } } | undefined
      const provider = text(message?.source?.provider) ?? route.provider
      const model = text(message?.source?.model) ?? route.model
      route = { provider, model }
      add({ key: text(message?.id) ?? `${sessionId}#${seq}`, kind: 'message', provider, model, ...base, ...usage })
    } else if (type === 'assistant/attempt') {
      const usage = normalizeUsage(lastStreamUsage(data.stream))
      if (usage === undefined) continue
      add({ key: `${sessionId}#${seq}`, kind: 'attempt', ...route, ...base, ...usage })
    } else if (type === 'compaction/summary') {
      const usage = normalizeUsage(data.usage)
      if (usage === undefined) continue
      const key = text(data.compactionId) === undefined ? `${sessionId}#${seq}` : `compaction:${data.compactionId as string}`
      add({ key, kind: 'compaction', provider: text(data.provider) ?? route.provider, model: text(data.model) ?? route.model, ...base, ...usage })
    }
  }
  if (title !== undefined) for (const record of records) record.title = title
  return records
}

const ZSTD_MAGIC = 0xfd2fb528

/**
 * Split a buffer of concatenated zstd frames. DSH appends one frame per
 * write, and Node's zstd decoder stops after the first frame of its input,
 * so each frame is located here and decoded on its own. Skippable frames are
 * skipped; a truncated last frame (a log still being written) ends the list.
 */
export function* zstdFrames(buffer: Buffer): Generator<Buffer> {
  let at = 0
  while (at + 8 <= buffer.length) {
    const magic = buffer.readUInt32LE(at)
    if ((magic & 0xfffffff0) === 0x184d2a50) {
      at += 8 + buffer.readUInt32LE(at + 4)
      continue
    }
    if (magic !== ZSTD_MAGIC) return
    const descriptor = buffer[at + 4] ?? 0
    const fcsFlag = descriptor >> 6
    const singleSegment = (descriptor >> 5) & 1
    const checksum = (descriptor >> 2) & 1
    const dictFlag = descriptor & 3
    let cursor = at + 5 + (singleSegment === 1 ? 0 : 1) + [0, 1, 2, 4][dictFlag]! + [singleSegment, 2, 4, 8][fcsFlag]!
    for (;;) {
      if (cursor + 3 > buffer.length) return
      const header = buffer.readUIntLE(cursor, 3)
      const last = header & 1
      const type = (header >> 1) & 3
      const size = header >>> 3
      if (type === 3) return
      cursor += 3 + (type === 1 ? 1 : size)
      if (last === 1) break
    }
    cursor += checksum === 1 ? 4 : 0
    if (cursor > buffer.length) return
    yield buffer.subarray(at, cursor)
    at = cursor
  }
}

function* decodeLines(chunks: Iterable<Buffer>): Generator<Event> {
  const decoder = new TextDecoder()
  let carry = ''
  const parse = function* (text: string): Generator<Event> {
    for (const line of text.split('\n')) {
      if (line === '') continue
      try {
        yield JSON.parse(line) as Event
      } catch {
        // A torn line at the end of a log still being written.
      }
    }
  }
  for (const chunk of chunks) {
    const text = carry + decoder.decode(chunk, { stream: true })
    const end = text.lastIndexOf('\n')
    carry = end === -1 ? text : text.slice(end + 1)
    if (end !== -1) yield* parse(text.slice(0, end))
  }
  yield* parse(carry + decoder.decode())
}

function* decompressFrames(buffer: Buffer): Generator<Buffer> {
  for (const frame of zstdFrames(buffer)) {
    try {
      yield zstdDecompressSync(frame)
    } catch {
      return
    }
  }
}

const WANTED = new Set(['session', 'session/end-seed', 'session/title', 'request/header', 'assistant/message', 'assistant/attempt', 'compaction/summary', BACKUP_USAGE])

/** Read one session log (`session.v4.jsonl` or `.jsonl.zstd`). */
export async function readSessionLog(file: string): Promise<UsageRecord[]> {
  const buffer = await readFile(file)
  const chunks = file.endsWith('.zstd') ? decompressFrames(buffer) : [buffer]
  const events: Event[] = []
  for (const event of decodeLines(chunks)) {
    // Keep only what the fold needs; assistant streams can be large.
    if (typeof event.type !== 'string' || !WANTED.has(event.type)) continue
    events.push(event.type === 'assistant/message' ? slimMessage(event) : event)
  }
  return recordsFromEvents(events)
}

function slimMessage(event: Event): Event {
  const data = event.data ?? {}
  const message = data.message as { id?: unknown; source?: { provider?: unknown; model?: unknown } } | undefined
  return {
    type: event.type,
    seq: event.seq,
    time: event.time,
    data: {
      usage: data.usage ?? lastStreamUsage(data.stream),
      message: { id: message?.id, source: { provider: message?.source?.provider, model: message?.source?.model } },
    },
  }
}

export interface LogFile {
  path: string
  size: number
  mtimeMs: number
}

/** Every session log under `<dsh home>/sessions/<workspace>/<session>/`. */
export async function findSessionLogs(sessionsDir: string): Promise<LogFile[]> {
  const found: LogFile[] = []
  const list = async (dir: string): Promise<string[]> => readdir(dir).catch(() => [])
  for (const workspace of await list(sessionsDir)) {
    for (const session of await list(join(sessionsDir, workspace))) {
      for (const file of await list(join(sessionsDir, workspace, session))) {
        if (!/^session\.v\d+\.jsonl(\.zstd)?$/.test(file)) continue
        const path = join(sessionsDir, workspace, session, file)
        const info = await stat(path).catch(() => undefined)
        if (info?.isFile() === true) found.push({ path, size: info.size, mtimeMs: info.mtimeMs })
      }
    }
  }
  return found
}
