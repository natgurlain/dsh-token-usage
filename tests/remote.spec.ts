import { mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { UsageLedger } from '../src/ledger.ts'
import { header, message, tempDir, writeLog, type Ev } from './support.ts'

async function copy(remoteDir: string, host: string, id: string, events: Ev[], head?: Ev): Promise<string> {
  await mkdir(join(remoteDir, host, 'logs'), { recursive: true })
  const file = join(remoteDir, host, 'logs', `${id}.json.gz`)
  await writeFile(file, gzipSync(JSON.stringify({ ...(head === undefined ? {} : { header: head }), events, inheritedEventCount: 0 })))
  return file
}

describe('conversations on other machines', () => {
  it('counts dsh-remote\'s copies once, under the folder on the host, and follows their updates', async () => {
    const home = await tempDir()
    const remoteDir = join(home, 'remote')
    const placeholder = join(remoteDir, 'box', 'workspaces', 'home_me_proj')
    await writeLog(join(home, 'sessions'), 'ws', 'local', [[header('local', '/mac'), message(0, 1, 'm1', { inputTokens: 10, outputTokens: 1 })]])
    // Ran here in the stand-in folder of a host folder.
    await writeLog(join(home, 'sessions'), 'ph', 'stand-in', [[header('stand-in', placeholder), message(0, 2, 'm2', { inputTokens: 20, outputTokens: 1 })]])
    const { type: _type, ...head } = header('far', '/home/me/proj', { origin: 'subagent' })
    const title = { type: 'session/title', seq: 1, time: 3, data: { title: 'Far away' } }
    // The host's header names no event type; a call already counted here (m1) is not counted again.
    const file = await copy(remoteDir, 'box', 'far', [message(0, 3, 'r1', { inputTokens: 100, outputTokens: 5 }), title, message(2, 4, 'm1', { inputTokens: 10, outputTokens: 1 })], head)
    await copy(remoteDir, 'box', 'old-copy', [message(0, 5, 'r2', { inputTokens: 7, outputTokens: 0 })])
    await writeFile(join(remoteDir, 'box', 'folders.json'), JSON.stringify({ [placeholder]: '/home/me/proj' }))
    await writeFile(join(remoteDir, 'box', 'logs', 'broken.json.gz'), 'not gzip')

    const options = { sessionsDir: join(home, 'sessions'), remoteDir, indexFile: join(home, 'index.json') }
    const ledger = new UsageLedger(options)
    const brief = async (from: UsageLedger) => (await from.records()).map((r) => [r.key, r.sessionId, r.cwd, r.subagent, r.title, r.total])
    expect(await brief(ledger)).toEqual([
      ['m1', 'local', '/mac', false, undefined, 11],
      ['m2', 'stand-in', 'box:/home/me/proj', false, undefined, 21],
      ['r1', 'far', 'box:/home/me/proj', true, 'Far away', 105],
      ['r2', 'old-copy', undefined, false, undefined, 7],
    ])

    await copy(remoteDir, 'box', 'far', [message(0, 3, 'r1', { inputTokens: 100, outputTokens: 5 }), title, message(2, 6, 'r3', { inputTokens: 50, outputTokens: 50 })], head)
    expect((await ledger.records()).at(-1)).toMatchObject({ key: 'r3', total: 100 })

    // Deleted on the host, so dsh-remote drops its copy: the tokens were still spent.
    await rm(file)
    expect((await new UsageLedger(options).records()).map((r) => r.key)).toContain('r3')
    expect(await readFile(options.indexFile, 'utf8')).toContain('box:/home/me/proj')
  })

  it('does not parse a copy again that was rewritten unchanged', async () => {
    const home = await tempDir()
    const remoteDir = join(home, 'remote')
    const file = await copy(remoteDir, 'box', 'far', [message(0, 3, 'r1', { inputTokens: 100, outputTokens: 5 })])
    const options = { sessionsDir: join(home, 'sessions'), remoteDir, indexFile: join(home, 'index.json') }
    await new UsageLedger(options).records()
    // Mark the indexed record, so that parsing the copy again would show.
    await writeFile(options.indexFile, (await readFile(options.indexFile, 'utf8')).replace('"total":105', '"total":999'))
    await utimes(file, new Date(5000), new Date(5000))
    expect((await new UsageLedger(options).records())[0]?.total).toBe(999)
    // The new time is indexed; a real change is read.
    expect(await readFile(options.indexFile, 'utf8')).toContain('"mtimeMs":5000')
    await copy(remoteDir, 'box', 'far', [message(0, 3, 'r1', { inputTokens: 200, outputTokens: 5 })])
    expect((await new UsageLedger(options).records())[0]?.total).toBe(205)
  })

  it('gives the page what is known while changed logs are still being read', async () => {
    const home = await tempDir()
    const remoteDir = join(home, 'remote')
    await copy(remoteDir, 'box', 'far', [message(0, 3, 'r1', { inputTokens: 100, outputTokens: 5 })])
    const options = { sessionsDir: join(home, 'sessions'), remoteDir, indexFile: join(home, 'index.json') }
    // Nothing known yet: waits for the logs, however short the limit.
    expect(await new UsageLedger(options).recordsWithin(0)).toMatchObject({ updating: false, records: [{ total: 105 }] })
    const many = Array.from({ length: 60_000 }, (_, seq) => message(seq, 3 + seq, `n${seq}`, { inputTokens: 1, outputTokens: 0 }))
    await copy(remoteDir, 'box', 'far', many)
    const ledger = new UsageLedger(options)
    expect(await ledger.recordsWithin(0)).toMatchObject({ updating: true, records: [{ total: 105 }] })
    expect(await ledger.records()).toHaveLength(60_000)
    expect((await ledger.recordsWithin(10_000)).updating).toBe(false)
  })
})
