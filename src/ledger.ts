/**
 * The usage ledger: every billed model call across all session logs, kept
 * current incrementally. A log is read again only when its size or
 * modification time changed, and a rewritten copy of a host conversation only
 * when its content changed too; the per-log results are saved to an index file
 * (`<root>/index.json`, 0600) so a restart does not re-read old logs.
 *
 * @module @natgurlain/dsh-token-usage/ledger
 */

import { DreamUsage } from './dreams.ts'
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { findRemoteLogs, readRemoteLog, remoteFolders } from './remote.ts'
import { findSessionLogs, readSessionLog, type LogFile, type UsageRecord } from './scan.ts'

const INDEX_VERSION = 2

interface IndexEntry {
  size: number
  mtimeMs: number
  /** SHA-256 of a host conversation's copy, which dsh-remote may rewrite unchanged. */
  hash?: string
  records: UsageRecord[]
}

interface IndexFile {
  version: number
  logs: Record<string, IndexEntry>
}

export interface LedgerOptions {
  /** `<dsh home>/sessions`. */
  sessionsDir: string
  /** Where the index is kept; omit to keep it in memory only. */
  indexFile?: string
  /** dsh-dreaming's dream records, `<dsh home>/dreaming/dreams`; skipped when absent. */
  dreamsDir?: string
  /** dsh-remote's folder, `<dsh home>/remote`, with its copies of host conversations; skipped when absent. */
  remoteDir?: string
}

export class UsageLedger {
  private logs = new Map<string, IndexEntry>()
  private loaded: Promise<void> | undefined
  private pending: Promise<void> | undefined
  private reading: Promise<UsageRecord[]> | undefined
  private readonly dreams: DreamUsage | undefined

  constructor(private readonly options: LedgerOptions) {
    this.dreams = options.dreamsDir === undefined ? undefined : new DreamUsage(options.dreamsDir)
  }

  /** All records, after reading any log that changed. Concurrent calls share one refresh. */
  records(): Promise<UsageRecord[]> {
    this.reading ??= this.update().then(() => this.collect()).finally(() => { this.reading = undefined })
    return this.reading
  }

  /**
   * The records known after at most `waitMs`, with `updating` set while changed
   * logs are still being read. Waits for all of them when nothing is known yet.
   */
  async recordsWithin(waitMs: number): Promise<{ records: UsageRecord[]; updating: boolean }> {
    await this.load()
    if (this.logs.size === 0) return { records: await this.records(), updating: false }
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(true) }, waitMs) })
    const updating = await Promise.race([this.update().then(() => false), late]).finally(() => { clearTimeout(timer) })
    return { records: await this.collect(), updating }
  }

  private update(): Promise<void> {
    this.pending ??= this.refresh().finally(() => { this.pending = undefined })
    return this.pending
  }

  private load(): Promise<void> {
    this.loaded ??= this.readIndex()
    return this.loaded
  }

  private async readIndex(): Promise<void> {
    if (this.options.indexFile === undefined) return
    try {
      const parsed = JSON.parse(await readFile(this.options.indexFile, 'utf8')) as IndexFile
      if (parsed.version === INDEX_VERSION && parsed.logs !== null && typeof parsed.logs === 'object') {
        this.logs = new Map(Object.entries(parsed.logs))
      }
    } catch {
      // No index yet, or an unreadable one: rebuild it.
    }
  }

  private async save(): Promise<void> {
    const file = this.options.indexFile
    if (file === undefined) return
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    const temp = join(dirname(file), `.index.${process.pid}.${Date.now()}.tmp`)
    const body: IndexFile = { version: INDEX_VERSION, logs: Object.fromEntries(this.logs) }
    await writeFile(temp, JSON.stringify(body), { mode: 0o600 })
    await rename(temp, file)
  }

  private async refresh(): Promise<void> {
    await this.load()
    const { remoteDir } = this.options
    const files: Array<LogFile & { copy?: true; read: () => Promise<UsageRecord[]> }> = [
      ...(await findSessionLogs(this.options.sessionsDir)).map((file) => ({ ...file, read: () => readSessionLog(file.path) })),
      ...(remoteDir === undefined ? [] : await findRemoteLogs(remoteDir)).map((file) => ({ ...file, copy: true as const, read: () => readRemoteLog(file) })),
    ]
    let changed = false
    for (const file of files) {
      const known = this.logs.get(file.path)
      if (known !== undefined && known.size === file.size && known.mtimeMs === file.mtimeMs) continue
      const hash = file.copy === true ? await readFile(file.path).then((body) => createHash('sha256').update(body).digest('hex'), () => undefined) : undefined
      const same = hash !== undefined && known?.hash === hash
      const records = same ? known.records : await file.read().catch(() => undefined)
      if (records === undefined) continue
      this.logs.set(file.path, { size: file.size, mtimeMs: file.mtimeMs, ...(hash === undefined ? {} : { hash }), records })
      changed = true
    }
    // A deleted session's tokens were still spent: keep its records.
    if (changed) await this.save().catch(() => undefined)
  }

  private async collect(): Promise<UsageRecord[]> {
    const { remoteDir } = this.options
    const seen = new Set<string>()
    const all: UsageRecord[] = []
    for (const entry of this.logs.values()) {
      for (const record of entry.records) {
        if (seen.has(record.key)) continue
        seen.add(record.key)
        all.push(record)
      }
    }
    for (const record of await this.dreams?.records() ?? []) {
      if (seen.has(record.key)) continue
      seen.add(record.key)
      all.push(record)
    }
    all.sort((a, b) => a.time - b.time)
    const folders = remoteDir === undefined ? new Map<string, string>() : await remoteFolders(remoteDir)
    if (folders.size === 0) return all
    return all.map((record) => {
      const folder = record.cwd === undefined ? undefined : folders.get(record.cwd)
      return folder === undefined ? record : { ...record, cwd: folder }
    })
  }
}
