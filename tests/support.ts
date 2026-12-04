import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'

export type Ev = Record<string, unknown>

export const header = (id: string, cwd: string, extra: Ev = {}): Ev => ({ type: 'session', version: 4, id, createdAt: 0, cwd, isSeeded: false, delegationDepth: 0, ...extra })

export const message = (seq: number, time: number, id: string, usage: Ev, route = { provider: 'p', model: 'm' }): Ev => ({
  type: 'assistant/message',
  seq,
  time,
  data: { turn: 1, step: seq, message: { role: 'assistant', id, content: [], source: { kind: 'model', ...route } }, usage, stream: [] },
})

export const attempt = (seq: number, time: number, usage: Ev): Ev => ({
  type: 'assistant/attempt',
  seq,
  time,
  data: { turn: 1, step: seq, stream: [{ type: 'chunk', time, chunk: { type: 'usage', usage } }, { type: 'chunk', time, chunk: { type: 'finish', reason: { kind: 'error' } } }] },
})

export const requestHeader = (seq: number, provider: string, model: string): Ev => ({ type: 'request/header', seq, time: 0, data: { header: { config: { provider, model } }, reason: 'turn' } })

export async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'dsh-token-usage-'))
}

/** Write a session log the way DSH does: one zstd frame per batch of lines. */
export async function writeLog(sessionsDir: string, workspace: string, id: string, batches: Ev[][]): Promise<string> {
  const dir = join(sessionsDir, workspace, id)
  await mkdir(dir, { recursive: true })
  const frames = batches.map((batch) => zstdCompressSync(Buffer.from(batch.map((event) => `${JSON.stringify(event)}\n`).join(''))))
  const file = join(dir, 'session.v4.jsonl.zstd')
  await writeFile(file, Buffer.concat(frames))
  return file
}
