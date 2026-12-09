/**
 * Where a spending alert is shown besides the Usage page: a desktop
 * notification, and a notice in the conversation whose call crossed the
 * threshold.
 *
 * The notice is a DSH plugin record (`plugin:dsh-token-usage/alert`), the
 * same kind dsh-backup-model writes: it is never sent to a model, DSH skips
 * it when the plugin is gone, and the chat page draws it (client.js). It is
 * written only into a conversation that is open on this machine, and never
 * into one dsh-remote mirrors from another machine, whose log must match the
 * host's.
 *
 * @module @natgurlain/dsh-token-usage/notices
 */

import { execFile } from 'node:child_process'
import type { Alert } from './alerts.ts'

export const ALERT_RECORD = 'plugin:dsh-token-usage/alert'

/** What the record holds; the chat page writes its own sentence from it. */
export interface AlertRecord {
  scope: Alert['scope']
  target?: string
  period: Alert['period']
  threshold: number
  amount: number
  spent: number
  /** The sentence as the host wrote it, for readers without the page's dictionaries. */
  text: string
  /** A subagent of this chat crossed it. */
  subagent?: true
}

/** Show a desktop notification (macOS or Linux); text goes in as an argument, never through a shell. */
export function notifyDesktop(title: string, message: string): void {
  if (process.platform === 'darwin') {
    execFile('/usr/bin/osascript', ['-e', 'on run argv', '-e', 'display notification (item 2 of argv) with title (item 1 of argv)', '-e', 'end run', title, message], { timeout: 10_000 }, () => undefined)
  } else if (process.platform === 'linux') {
    execFile('notify-send', ['--app-name=DSH', title, message], { timeout: 10_000 }, () => undefined)
  }
}

/** The slice of a live DSH session used here. */
export interface SessionLike {
  header?: { cwd?: string; origin?: string; parentSession?: string }
}

/** The slice of `ctx.sessions` used here. */
export interface SessionsLike {
  get(id: string): SessionLike | undefined
}

export type AppendRecord = (session: SessionLike, type: string, data: unknown) => unknown

/** A conversation folder on another machine, as the ledger writes it: `host:/folder`. */
const REMOTE_CWD = /^[^/:]+:\//

export interface ConversationNoticeOptions {
  sessions: SessionsLike | undefined
  /** `appendPluginRecord` from DSH's session store, when this DSH has it. */
  append: () => Promise<AppendRecord | undefined>
  /** dsh-remote's folder: its stand-in folders for host conversations live below it. */
  remoteDir?: string
  /** dsh-remote's stand-in folders (placeholder → `host:/folder`). */
  remoteFolders?: () => Promise<ReadonlyMap<string, string>>
}

/**
 * Write the notice into the conversation that crossed the threshold (its
 * parent chat for a subagent). Returns whether it was written.
 */
export async function noticeInConversation(alert: Alert, text: string, options: ConversationNoticeOptions): Promise<boolean> {
  if (alert.sessionId === undefined || options.sessions === undefined) return false
  if (alert.cwd !== undefined && REMOTE_CWD.test(alert.cwd)) return false
  let session = options.sessions.get(alert.sessionId)
  if (session === undefined) return false
  let subagent = false
  for (let depth = 0; depth < 8 && session.header?.origin === 'subagent' && session.header.parentSession !== undefined; depth += 1) {
    const parent: SessionLike | undefined = options.sessions.get(session.header.parentSession)
    if (parent === undefined || parent === session) break
    session = parent
    subagent = true
  }
  const cwd = session.header?.cwd
  if (cwd !== undefined) {
    if (options.remoteDir !== undefined && (cwd === options.remoteDir || cwd.startsWith(`${options.remoteDir}/`))) return false
    if ((await options.remoteFolders?.())?.has(cwd) === true) return false
  }
  const append = await options.append()
  if (append === undefined) return false
  const record: AlertRecord = {
    scope: alert.scope,
    ...(alert.target === undefined ? {} : { target: alert.target }),
    period: alert.period,
    threshold: alert.threshold,
    amount: alert.amount,
    spent: alert.spent,
    text,
    ...(subagent || alert.subagent === true ? { subagent: true as const } : {}),
  }
  append(session, ALERT_RECORD, record)
  return true
}

/** DSH's `appendPluginRecord`, loaded from the host on first use; undefined on a DSH without it. */
export function hostAppendRecord(): () => Promise<AppendRecord | undefined> {
  let loaded: Promise<AppendRecord | undefined> | undefined
  // A variable specifier: resolved by DSH's loader at run time, not bundled or type-checked.
  const specifier = '@deepseek-ai/dsh-session-store'
  return () => {
    loaded ??= import(specifier).then(
      (module: { appendPluginRecord?: unknown }) => typeof module.appendPluginRecord === 'function' ? module.appendPluginRecord as AppendRecord : undefined,
      () => undefined,
    )
    return loaded
  }
}
