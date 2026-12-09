import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { describeAlert, emptyState, evaluate, limitsOf, limitsView, newAlerts, pruneState, SpendAlerts, type Alert, type AlertsConfig } from '../src/alerts.ts'
import { ALERT_RECORD, noticeInConversation, type SessionLike } from '../src/notices.ts'
import type { Prices } from '../src/report.ts'
import type { UsageRecord } from '../src/scan.ts'
import { tempDir } from './support.ts'

const UTC = 'UTC'
/** $1 per million tokens in and out: a record of N million tokens costs $N. */
const prices: Prices = {
  'paid/flash': { input: 1, output: 1 },
  'local/qwen': { input: 1, output: 1 },
  'free/zero': { input: 0, output: 0 },
}

let n = 0
/** A call costing `dollars` at `iso`. */
function call(iso: string, dollars: number, extra: Partial<UsageRecord> = {}): UsageRecord {
  n += 1
  const tokens = Math.round(dollars * 1_000_000)
  return { key: `k${n}`, time: Date.parse(iso), sessionId: `session-${n}`, cwd: '/w/app', subagent: false, kind: 'message', provider: 'paid', model: 'flash', input: tokens, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, total: tokens, ...extra }
}

const NOW = Date.parse('2026-12-09T15:00:00Z')

describe('limits', () => {
  it('reads daily and monthly limits for the total, folders and models, and skips empty ones', () => {
    const limits = limitsOf({ daily: 1, monthly: 0, projects: { '~/repos/x/': { monthly: 5 } }, models: { nearai: { daily: 2 } } }, '/home/me')
    expect(limits.map((limit) => limit.id)).toEqual(['total:daily', 'project:/home/me/repos/x:monthly', 'model:nearai:daily'])
  })

  it('finds the thresholds reached and the call that passed each one', () => {
    const records = [call('2026-12-09T09:00:00Z', 0.5), call('2026-12-09T10:00:00Z', 0.35, { sessionId: 'session-culprit' }), call('2026-12-09T11:00:00Z', 0.1)]
    const [daily] = evaluate(records, prices, { daily: 1 }, { now: NOW, timeZone: UTC })
    expect(daily?.spent).toBeCloseTo(0.95)
    expect(daily?.reached).toEqual([80])
    expect(daily?.culprits[80]?.sessionId).toBe('session-culprit')
    expect(daily?.periodKey).toBe('2026-12-09')
  })

  it('never counts unpriced, free or ignored calls', () => {
    const records = [
      call('2026-12-09T09:00:00Z', 5, { provider: 'local', model: 'qwen' }),
      call('2026-12-09T09:00:00Z', 5, { provider: 'free', model: 'zero' }),
      call('2026-12-09T09:00:00Z', 5, { provider: 'mystery', model: 'x' }),
      call('2026-12-09T09:00:00Z', 0.2),
    ]
    const [daily] = evaluate(records, prices, { daily: 1, ignore: ['local'] }, { now: NOW, timeZone: UTC })
    expect(daily?.spent).toBeCloseTo(0.2)
    expect(daily?.reached).toEqual([])
  })

  it('counts a folder with its subfolders, host folders, and models by provider or id', () => {
    const records = [
      call('2026-12-09T09:00:00Z', 1, { cwd: '/w/app/sub' }),
      call('2026-12-09T09:00:00Z', 1, { cwd: '/w/application' }),
      call('2026-12-09T09:00:00Z', 1, { cwd: 'jupyter:/home/p/x', subagent: true }),
      call('2026-12-09T09:00:00Z', 1, { provider: 'nearai', model: 'deepseek-ai/V4', cwd: '/z' }),
    ]
    const config: AlertsConfig = { projects: { '/w/app': { daily: 10 }, 'jupyter:/home/p': { daily: 10 } }, models: { nearai: { daily: 10 }, 'paid/flash': { daily: 10 } } }
    const spent = Object.fromEntries(evaluate(records, { ...prices, 'nearai/deepseek-ai/V4': { input: 1, output: 1 } }, config, { now: NOW, timeZone: UTC }).map((status) => [status.id, status.spent]))
    expect(spent).toEqual({ 'project:/w/app:daily': 1, 'project:jupyter:/home/p:daily': 1, 'model:nearai:daily': 1, 'model:paid/flash:daily': 3 })
  })

  it('uses local days and months', () => {
    // 01:00 on 10 December in Los Angeles.
    const now = Date.parse('2026-12-10T09:00:00Z')
    const records = [
      call('2026-12-01T07:30:00Z', 4), // 30 November, 23:30 there: last month
      call('2026-12-10T07:30:00Z', 2), // 9 December, 23:30 there: yesterday
      call('2026-12-10T08:30:00Z', 0.5), // 10 December, 00:30 there: today
    ]
    const la = Object.fromEntries(evaluate(records, prices, { daily: 1, monthly: 10 }, { now, timeZone: 'America/Los_Angeles' }).map((status) => [status.id, [status.periodKey, status.spent]]))
    expect(la).toEqual({ 'total:daily': ['2026-12-10', 0.5], 'total:monthly': ['2026-12', 2.5] })
    const utc = Object.fromEntries(evaluate(records, prices, { daily: 1, monthly: 10 }, { now, timeZone: UTC }).map((status) => [status.id, [status.periodKey, status.spent]]))
    expect(utc).toEqual({ 'total:daily': ['2026-12-10', 2.5], 'total:monthly': ['2026-12', 6.5] })
  })
})

describe('alerts', () => {
  it('reports each threshold once per period, and only the highest of a jump', () => {
    const state = emptyState()
    const config: AlertsConfig = { daily: 1, thresholds: [50, 80, 100] }
    const first = newAlerts(evaluate([call('2026-12-09T09:00:00Z', 0.6)], prices, config, { now: NOW, timeZone: UTC }), state, NOW)
    expect(first.map((alert) => alert.threshold)).toEqual([50])

    const records = [call('2026-12-09T09:00:00Z', 0.6), call('2026-12-09T10:00:00Z', 0.7, { sessionId: 'session-big' })]
    const jump = newAlerts(evaluate(records, prices, config, { now: NOW, timeZone: UTC }), state, NOW)
    expect(jump).toHaveLength(1)
    expect(jump[0]).toMatchObject({ threshold: 100, sessionId: 'session-big', periodKey: '2026-12-09' })
    expect(Object.keys(state.fired).sort()).toEqual(['total:daily|2026-12-09|100', 'total:daily|2026-12-09|50', 'total:daily|2026-12-09|80'])

    expect(newAlerts(evaluate(records, prices, config, { now: NOW, timeZone: UTC }), state, NOW)).toEqual([])

    const tomorrow = NOW + 86_400_000
    const next = newAlerts(evaluate([call('2026-12-10T09:00:00Z', 0.9)], prices, config, { now: tomorrow, timeZone: UTC }), state, tomorrow)
    expect(next.map((alert) => [alert.periodKey, alert.threshold])).toEqual([['2026-12-10', 80]])
  })

  it('forgets alerts older than any period', () => {
    const state = emptyState()
    state.fired['total:daily|2026-10-01|80'] = Date.parse('2026-10-01T12:00:00Z')
    state.fired['total:monthly|2026-12|80'] = Date.parse('2026-12-01T12:00:00Z')
    expect(Object.keys(pruneState(state, NOW).fired)).toEqual(['total:monthly|2026-12|80'])
  })

  it('says what happened in plain words', () => {
    expect(describeAlert({ scope: 'total', period: 'daily', threshold: 80, amount: 1, spent: 0.85 })).toEqual({
      title: 'DSH spending: 80% of the daily limit',
      text: 'Today\'s spending is about $0.850, 85% of the $1.00 daily limit.',
    })
    expect(describeAlert({ scope: 'project', target: '/w/app', period: 'monthly', threshold: 100, amount: 10, spent: 12.5 })).toEqual({
      title: 'DSH spending: monthly limit reached',
      text: 'This month\'s spending in /w/app is about $12.50, over the $10.00 monthly limit (125%).',
    })
  })

  it('keeps its state across restarts, so a restart does not notify again', async () => {
    const home = await tempDir()
    const stateFile = join(home, 'token-usage', 'alerts.json')
    let records = [call('2026-12-09T09:00:00Z', 0.9)]
    const told: string[] = []
    const make = (): SpendAlerts => new SpendAlerts({
      config: { daily: 1 },
      stateFile,
      timeZone: UTC,
      now: () => NOW,
      load: async () => ({ records, prices }),
      notify: (_alert, words) => { told.push(words.title) },
    })
    expect((await make().check()).map((alert) => alert.threshold)).toEqual([80])
    expect(told).toEqual(['DSH spending: 80% of the daily limit'])
    expect((await stat(stateFile)).mode & 0o777).toBe(0o600)

    const restarted = make()
    expect(await restarted.check()).toEqual([])
    records = [...records, call('2026-12-09T10:00:00Z', 0.2)]
    expect((await restarted.check()).map((alert) => alert.threshold)).toEqual([100])
    expect(told).toHaveLength(2)
    const saved = JSON.parse(await readFile(stateFile, 'utf8')) as { recent: Alert[] }
    expect(saved.recent.map((alert) => alert.threshold)).toEqual([80, 100])

    const view = limitsView(evaluate(records, prices, { daily: 1 }, { now: NOW, timeZone: UTC }), saved.recent)
    expect(view.limits[0]).toMatchObject({ label: 'Today', text: '$1.10 of $1.00' })
    expect(view.alerts.map((alert) => alert.threshold)).toEqual([100, 80])
  })

  it('keeps notifying the others when one notification fails', async () => {
    const home = await tempDir()
    const told: string[] = []
    const alerts = new SpendAlerts({
      config: { daily: 1, monthly: 1 },
      stateFile: join(home, 'alerts.json'),
      timeZone: UTC,
      now: () => NOW,
      load: async () => ({ records: [call('2026-12-09T09:00:00Z', 2)], prices }),
      notify: (alert) => { if (alert.period === 'daily') throw new Error('no'); told.push(alert.limitId) },
    })
    expect(await alerts.check()).toHaveLength(2)
    expect(told).toEqual(['total:monthly'])
  })
})

describe('the notice in the conversation', () => {
  const alert: Alert = { key: 'k', limitId: 'total:daily', scope: 'total', period: 'daily', periodKey: '2026-12-09', threshold: 80, amount: 1, spent: 0.85, time: NOW, sessionId: 'session-sub', cwd: '/w/app', subagent: true }

  function sessions(map: Record<string, SessionLike>) {
    return { get: (id: string) => map[id] }
  }

  it('goes into the chat a subagent belongs to', async () => {
    const chat: SessionLike = { header: { cwd: '/w/app' } }
    const written: Array<[SessionLike, string, unknown]> = []
    const ok = await noticeInConversation(alert, 'Today\'s spending…', {
      sessions: sessions({ 'session-sub': { header: { cwd: '/w/app', origin: 'subagent', parentSession: 'session-chat' } }, 'session-chat': chat }),
      append: async () => (session, type, data) => { written.push([session, type, data]) },
    })
    expect(ok).toBe(true)
    expect(written).toHaveLength(1)
    expect(written[0]?.[0]).toBe(chat)
    expect(written[0]?.[1]).toBe(ALERT_RECORD)
    expect(written[0]?.[2]).toMatchObject({ scope: 'total', period: 'daily', threshold: 80, amount: 1, subagent: true, text: 'Today\'s spending…' })
  })

  it('is never written into a conversation mirrored from another machine, or without a way to write it', async () => {
    const written: unknown[] = []
    const append = async () => (_session: SessionLike, _type: string, data: unknown) => { written.push(data) }
    const live = sessions({ 'session-sub': { header: { cwd: '/w/app' } }, 'session-mirror': { header: { cwd: '/home/me/.dsh/remote/jupyter/host/home/p' } }, 'session-mapped': { header: { cwd: '/stand-in' } } })
    expect(await noticeInConversation({ ...alert, cwd: 'jupyter:/home/p' }, 't', { sessions: live, append })).toBe(false)
    expect(await noticeInConversation({ ...alert, sessionId: 'session-mirror' }, 't', { sessions: live, append, remoteDir: '/home/me/.dsh/remote' })).toBe(false)
    expect(await noticeInConversation({ ...alert, sessionId: 'session-mapped' }, 't', { sessions: live, append, remoteFolders: async () => new Map([['/stand-in', 'jupyter:/x']]) })).toBe(false)
    expect(await noticeInConversation({ ...alert, sessionId: 'session-gone' }, 't', { sessions: live, append })).toBe(false)
    expect(await noticeInConversation(alert, 't', { sessions: live, append: async () => undefined })).toBe(false)
    expect(written).toEqual([])
  })
})
