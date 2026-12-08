import { appendFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { UsageLedger } from '../src/ledger.ts'
import { normalizeUsage, readSessionLog, recordsFromEvents, zstdFrames } from '../src/scan.ts'
import { attempt, header, message, requestHeader, tempDir, writeLog } from './support.ts'

describe('normalizeUsage', () => {
  it('keeps the provider total and fills it in when missing', () => {
    expect(normalizeUsage({ inputTokens: 202, outputTokens: 212, totalTokens: 36849, cacheReadTokens: 36435 }))
      .toEqual({ input: 202, output: 212, cacheRead: 36435, cacheWrite: 0, reasoning: 0, total: 36849 })
    expect(normalizeUsage({ inputTokens: 10, outputTokens: 5, cacheWriteTokens: 3, reasoningTokens: 9 }))
      .toEqual({ input: 10, output: 5, cacheRead: 0, cacheWrite: 3, reasoning: 5, total: 18 })
  })

  it('drops empty and malformed usage', () => {
    expect(normalizeUsage({ inputTokens: 0, outputTokens: 0, totalTokens: 0 })).toBeUndefined()
    expect(normalizeUsage(undefined)).toBeUndefined()
    expect(normalizeUsage({ inputTokens: -4, outputTokens: 'x' })).toBeUndefined()
  })
})

describe('recordsFromEvents', () => {
  it('counts replies, failed attempts and compaction, with routes', () => {
    const records = recordsFromEvents([
      header('session-a', '/w'),
      requestHeader(0, 'deepseek', 'chat'),
      attempt(1, 1000, { inputTokens: 50, outputTokens: 0 }),
      attempt(2, 1001, { inputTokens: 0, outputTokens: 0, totalTokens: 0 }),
      message(3, 2000, 'm1', { inputTokens: 100, outputTokens: 20, cacheReadTokens: 30 }, { provider: 'deepseek', model: 'reasoner' }),
      { type: 'compaction/summary', seq: 4, time: 3000, data: { compactionId: 'c1', provider: 'deepseek', model: 'chat', usage: { inputTokens: 400, outputTokens: 40 } } },
    ])
    expect(records.map((r) => [r.kind, `${r.provider}/${r.model}`, r.total, r.key])).toEqual([
      ['attempt', 'deepseek/chat', 50, 'session-a#1'],
      ['message', 'deepseek/reasoner', 150, 'm1'],
      ['compaction', 'deepseek/chat', 440, 'compaction:c1'],
    ])
    expect(records.every((r) => r.cwd === '/w' && !r.subagent && r.sessionId === 'session-a')).toBe(true)
  })

  it('counts an answer by a backup model under that model', async () => {
    const main = { provider: 'home', model: 'own' }
    const usage = { inputTokens: 100, outputTokens: 20 }
    const backup = { type: 'plugin:dsh-backup-model/usage', ignorable: true, seq: 1, time: 900, data: { provider: 'cloud', model: 'flash', insteadOf: main, usage } }
    const events = [header('session-a', '/w'), requestHeader(0, 'home', 'own'), backup, message(2, 1000, 'm1', usage, main), message(3, 2000, 'm2', usage, main)]
    const routes = [['cloud', 'flash'], ['home', 'own']]
    expect(recordsFromEvents(events).map((r) => [r.provider, r.model])).toEqual(routes)
    const file = await writeLog(await tempDir(), 'w', 'session-a', [events])
    expect((await readSessionLog(file)).map((r) => [r.provider, r.model])).toEqual(routes)
  })

  it('skips the copied history of a seeded session', () => {
    const records = recordsFromEvents([
      header('session-fork', '/w', { isSeeded: true }),
      message(0, 1000, 'parent-1', { inputTokens: 100, outputTokens: 10 }),
      { type: 'session/end-seed', seq: 1, time: 1500 },
      message(2, 2000, 'fork-1', { inputTokens: 7, outputTokens: 3 }),
    ])
    expect(records.map((r) => r.key)).toEqual(['fork-1'])
  })

  it('marks subagent sessions', () => {
    const records = recordsFromEvents([header('session-sub', '/w', { delegationDepth: 1, origin: 'subagent' }), message(0, 1, 's1', { inputTokens: 1, outputTokens: 1 })])
    expect(records[0]?.subagent).toBe(true)
  })
})

describe('reading logs', () => {
  it('decodes every zstd frame of a log, not just the first', async () => {
    const root = await tempDir()
    const file = await writeLog(root, 'ws', 'session-a', [
      [header('session-a', '/w')],
      [message(0, 1000, 'm1', { inputTokens: 1, outputTokens: 1 })],
      [message(1, 2000, 'm2', { inputTokens: 2, outputTokens: 2 }), message(2, 3000, 'm3', { inputTokens: 3, outputTokens: 3 })],
    ])
    const records = await readSessionLog(file)
    expect(records.map((r) => r.key)).toEqual(['m1', 'm2', 'm3'])
  })

  it('reads what is complete when the last frame is cut off', async () => {
    const root = await tempDir()
    const file = await writeLog(root, 'ws', 'session-a', [[header('session-a', '/w'), message(0, 1000, 'm1', { inputTokens: 1, outputTokens: 1 })]])
    const partial = zstdCompressSync(Buffer.from(`${JSON.stringify(message(1, 2000, 'm2', { inputTokens: 2, outputTokens: 2 }))}\n`))
    await appendFile(file, partial.subarray(0, partial.length - 5))
    expect((await readSessionLog(file)).map((r) => r.key)).toEqual(['m1'])
    expect([...zstdFrames(Buffer.concat([partial, partial]))]).toHaveLength(2)
  })

  it('reads plain jsonl logs too', async () => {
    const root = await tempDir()
    const file = join(root, 'session.v4.jsonl')
    await writeFile(file, [header('session-p', '/w'), message(0, 1, 'p1', { inputTokens: 4, outputTokens: 4 })].map((e) => JSON.stringify(e)).join('\n'))
    expect((await readSessionLog(file)).map((r) => r.total)).toEqual([8])
  })
})

describe('UsageLedger', () => {
  it('reads only changed logs, keeps an index, and counts a message once', async () => {
    const sessions = join(await tempDir(), 'sessions')
    const indexFile = join(await tempDir(), 'index.json')
    const a = await writeLog(sessions, 'ws', 'session-a', [[header('session-a', '/w'), message(0, 1000, 'm1', { inputTokens: 1, outputTokens: 1 })]])
    // A mirror or copy of the same message elsewhere is not counted twice.
    await writeLog(sessions, 'ws2', 'session-b', [[header('session-b', '/v'), message(0, 1000, 'm1', { inputTokens: 1, outputTokens: 1 }), message(1, 1100, 'm2', { inputTokens: 5, outputTokens: 5 })]])
    const ledger = new UsageLedger({ sessionsDir: sessions, indexFile })
    expect((await ledger.records()).map((r) => r.key).sort()).toEqual(['m1', 'm2'])

    await appendFile(a, zstdCompressSync(Buffer.from(`${JSON.stringify(message(1, 2000, 'm3', { inputTokens: 9, outputTokens: 1 }))}\n`)))
    const [first, second] = await Promise.all([ledger.records(), ledger.records()])
    expect(first).toBe(second)
    expect(first?.map((r) => r.key).sort()).toEqual(['m1', 'm2', 'm3'])

    // A fresh ledger starts from the saved index.
    const restarted = new UsageLedger({ sessionsDir: join(sessions, 'missing'), indexFile })
    expect((await restarted.records()).map((r) => r.key).sort()).toEqual(['m1', 'm2', 'm3'])
  })
})
