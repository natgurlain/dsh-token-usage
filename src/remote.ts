/**
 * Conversations that ran on another machine through dsh-remote.
 *
 * Their logs live on that host; dsh-remote keeps a copy of each here, in
 * `<dsh home>/remote/<host>/logs/<session>.json.gz`, as
 * `{ header, events, inheritedEventCount }` with the host's own events. On
 * this machine a host folder is stood in for by a placeholder folder, listed
 * in `<host>/folders.json`; usage is reported under the real one, written
 * `host:/folder`. Without dsh-remote the folder does not exist and nothing
 * is added.
 *
 * @module @natgurlain/dsh-token-usage/remote
 */

import { readdir, readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip } from 'node:zlib'
import { findSessionLogs, readSessionLog, recordsFromEvents, type LogFile, type UsageRecord } from './scan.ts'

const unzip = promisify(gunzip)

export interface RemoteLogFile extends LogFile {
  host: string
}

const list = async (dir: string): Promise<string[]> => readdir(dir).catch(() => [])

/** Every log of every host under `<dsh home>/remote`. */
export async function findRemoteLogs(remoteDir: string): Promise<RemoteLogFile[]> {
  const found: RemoteLogFile[] = []
  for (const host of await list(remoteDir)) {
    for (const name of await list(join(remoteDir, host, 'logs'))) {
      if (!name.endsWith('.json.gz')) continue
      const path = join(remoteDir, host, 'logs', name)
      const info = await stat(path).catch(() => undefined)
      if (info?.isFile() === true) found.push({ path, size: info.size, mtimeMs: info.mtimeMs, host })
    }
    // dsh-remote before 0.2 ran host conversations from here and logged them as DSH does.
    for (const file of await findSessionLogs(join(remoteDir, host, 'sessions'))) found.push({ ...file, host })
  }
  return found
}

/** Read one host log's usage, its folders written `host:/folder`. */
export async function readRemoteLog(file: RemoteLogFile): Promise<UsageRecord[]> {
  let records: UsageRecord[]
  if (file.path.endsWith('.json.gz')) {
    const log = JSON.parse((await unzip(await readFile(file.path))).toString('utf8')) as { header?: Record<string, unknown>; events?: unknown }
    if (!Array.isArray(log.events)) throw new Error(`${file.path}: no events`)
    // Copies from before dsh-remote 0.3.7 have no header; the file is named after the session.
    const id = file.path.slice(file.path.lastIndexOf('/') + 1).replace(/\.json\.gz$/, '')
    records = recordsFromEvents([{ id, ...log.header, type: 'session' }, ...log.events as Array<Record<string, unknown>>])
  } else {
    records = await readSessionLog(file.path)
  }
  return records.map((record) => record.cwd === undefined ? record : { ...record, cwd: `${file.host}:${record.cwd}` })
}

/** Placeholder folder here → `host:/folder`, for what ran here about a host folder (its dreams). */
export async function remoteFolders(remoteDir: string): Promise<Map<string, string>> {
  const folders = new Map<string, string>()
  for (const host of await list(remoteDir)) {
    const saved = await readFile(join(remoteDir, host, 'folders.json'), 'utf8').then((body) => JSON.parse(body) as unknown).catch(() => undefined)
    if (saved === null || typeof saved !== 'object') continue
    for (const [placeholder, folder] of Object.entries(saved)) if (typeof folder === 'string') folders.set(placeholder, `${host}:${folder}`)
  }
  return folders
}
