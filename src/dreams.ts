/**
 * Token usage of dsh-dreaming's background dreams.
 *
 * Dreams call the model outside any session, so they leave no session log.
 * dsh-dreaming 0.3.3+ saves each dream's model and summed usage in
 * `<dsh home>/dreaming/dreams/<id>/dream.json`; this reads those files. When
 * dsh-dreaming is not installed the folder does not exist and nothing is
 * added. Older dreams, which recorded no usage, are skipped.
 *
 * @module @natgurlain/dsh-token-usage/dreams
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { normalizeUsage, type UsageRecord } from './scan.ts'

interface DreamFile {
  id?: unknown
  updatedAt?: unknown
  store?: { key?: unknown; cwd?: unknown }
  model?: { provider?: unknown; model?: unknown }
  usage?: unknown
}

const text = (value: unknown): string | undefined => typeof value === 'string' && value !== '' ? value : undefined

/** One dream file as a usage record; undefined when it has no usage or model. */
export function dreamRecord(raw: unknown): UsageRecord | undefined {
  if (raw === null || typeof raw !== 'object') return undefined
  const dream = raw as DreamFile
  const id = text(dream.id)
  const time = Date.parse(text(dream.updatedAt) ?? '')
  const provider = text(dream.model?.provider)
  const model = text(dream.model?.model)
  const usage = normalizeUsage(dream.usage)
  if (id === undefined || Number.isNaN(time) || provider === undefined || model === undefined || usage === undefined) return undefined
  const cwd = text(dream.store?.cwd)
  return {
    key: `dream:${id}`,
    time,
    // One row per memory store in the Sessions breakdown, not one per dream.
    sessionId: `dreaming:${text(dream.store?.key) ?? cwd ?? 'global'}`,
    ...(cwd === undefined ? {} : { cwd }),
    subagent: false,
    title: cwd === undefined ? 'Dreaming (global memory)' : 'Dreaming',
    kind: 'dream',
    provider,
    model,
    ...usage,
  }
}

/** Reads dream files, re-reading only those that changed. */
export class DreamUsage {
  private cache = new Map<string, { mtimeMs: number; record: UsageRecord | undefined }>()

  /** `dreamsDir` is `<dsh home>/dreaming/dreams`. */
  constructor(private readonly dreamsDir: string) {}

  async records(): Promise<UsageRecord[]> {
    let ids: string[]
    try {
      ids = await readdir(this.dreamsDir)
    } catch {
      return [] // dsh-dreaming is not installed, or has not dreamed yet.
    }
    const records: UsageRecord[] = []
    const next = new Map<string, { mtimeMs: number; record: UsageRecord | undefined }>()
    for (const id of ids) {
      const file = join(this.dreamsDir, id, 'dream.json')
      const info = await stat(file).catch(() => undefined)
      if (info === undefined) continue
      let entry = this.cache.get(file)
      if (entry === undefined || entry.mtimeMs !== info.mtimeMs) {
        const parsed = await readFile(file, 'utf8').then((body) => JSON.parse(body) as unknown, () => undefined)
        entry = { mtimeMs: info.mtimeMs, record: dreamRecord(parsed) }
      }
      next.set(file, entry)
      if (entry.record !== undefined) records.push(entry.record)
    }
    this.cache = next
    return records
  }
}
