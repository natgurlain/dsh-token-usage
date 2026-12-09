import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as plugin from '../src/index.ts'
import { header, message, tempDir, writeLog } from './support.ts'

type Handler = (invocation: { rawInput: string; agent?: unknown }) => Promise<{ kind: string; text: string }>

function fakeContext(extra: Record<string, unknown> = {}) {
  const tools = new Map<string, { execute: (args: unknown, exec: object) => Promise<{ text: string }> }>()
  const disposers: Array<() => void> = []
  let command: { name: string; handler: Handler } | undefined
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const services: Record<string, unknown> = {
    ...extra,
    commands: { register: (definition: { name: string; handler: Handler }) => { command = definition; return () => { command = undefined } } },
    connection: { fetch: { register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => { routes.set(route.path, route.fetch); return () => routes.delete(route.path) } } },
  }
  const listeners = new Map<string, (...args: unknown[]) => unknown>()
  const ctx = {
    on: (name: string, listener: (...args: unknown[]) => unknown) => { listeners.set(name, listener) },
    get: (name: string) => services[name],
    effect: (fn: () => () => void) => { disposers.push(fn()) },
    tools: { register: (tool: { name: string; execute: never }) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  }
  return { ctx, tools, disposers, routes, listeners, command: () => command }
}

describe('the plugin', () => {
  it('mounts /usage and token_usage over the session logs', async () => {
    const home = await tempDir()
    const sessions = join(home, 'sessions')
    const now = Date.now()
    await writeLog(sessions, 'ws-a', 'session-a', [[header('session-a', '/a'), message(0, now, 'a1', { inputTokens: 1000, outputTokens: 200 }, { provider: 'deepseek', model: 'chat' })]])
    await writeLog(sessions, 'ws-b', 'session-b', [[header('session-b', '/b'), message(0, now, 'b1', { inputTokens: 3000, outputTokens: 0, cacheReadTokens: 6000 }, { provider: 'deepseek', model: 'reasoner' })]])

    const config = (plugin.Config as unknown as (value: unknown) => plugin.ResolvedConfig)({ root: join(home, 'token-usage'), sessionsDir: sessions, remoteDir: join(home, 'remote'), dreamsDir: join(home, 'dreams'), prices: { 'deepseek/chat': { input: 1, output: 2 } }, openRouter: { enabled: false } })
    expect(config.prices['deepseek/chat']).toEqual({ input: 1, output: 2 })
    const fake = fakeContext()
    plugin.apply(fake.ctx as never, config)
    expect(fake.command()?.name).toBe('usage')
    expect([...fake.tools.keys()]).toEqual(['token_usage'])

    const overview = await fake.command()!.handler({ rawInput: '' })
    expect(overview.kind).toBe('success')
    expect(overview.text).toMatch(/^Today 10.2k \(\$0.001\*?\)/)

    const here = await fake.command()!.handler({ rawInput: 'today by model here', agent: { id: 'session-b' } })
    expect(here.text).toContain('today')
    expect(here.text).toContain('in /b: 9.00k tokens')
    expect(here.text).not.toContain('deepseek/chat')

    const bad = await fake.command()!.handler({ rawInput: 'today tomorrow' })
    expect(bad.kind).toBe('error')

    const tool = await fake.tools.get('token_usage')!.execute({ period: 'week', group_by: 'workspace' }, { agent: { id: 'session-a', session: { header: { cwd: '/a' } } } })
    expect(tool.text).toContain('Workspace')
    expect(tool.text).toMatch(/\/b +9.00k/)

    const report = fake.routes.get('/api/token-usage.report')
    expect(report).toBeDefined()
    const response = await report!(new Request('http://h/api/token-usage.report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"period":"today"}' }))
    const snapshot = await response.json() as { totals: { total: number }; models: Array<{ key: string }> }
    expect(snapshot.totals.total).toBe(10_200)
    expect(snapshot.models.map((row) => row.key)).toEqual(['deepseek/reasoner', 'deepseek/chat'])

    for (const dispose of fake.disposers) dispose()
    expect(fake.command()).toBeUndefined()
    expect(fake.tools.size).toBe(0)
    expect(fake.routes.size).toBe(0)
  })

  it('shows the names from DSH settings, and the ids of a model it no longer knows', async () => {
    const home = await tempDir()
    const sessions = join(home, 'sessions')
    const now = Date.now()
    await writeLog(sessions, 'ws', 'session', [[
      header('session', '/a'),
      message(0, now, 'a1', { inputTokens: 3000, outputTokens: 0 }, { provider: 'my-server', model: 'qwen4-35b' }),
      message(1, now, 'a2', { inputTokens: 2000, outputTokens: 0 }, { provider: 'my-server', model: 'broken' }),
      message(2, now, 'a3', { inputTokens: 1000, outputTokens: 0 }, { provider: 'gone', model: 'old' }),
    ]])
    const config = (plugin.Config as unknown as (value: unknown) => plugin.ResolvedConfig)({ root: join(home, 'token-usage'), sessionsDir: sessions, remoteDir: join(home, 'remote'), dreamsDir: join(home, 'dreams'), openRouter: { enabled: false } })
    const fake = fakeContext({ llm: {
      listProviders: () => [{ id: 'my-server', name: 'My server' }],
      resolveModelInfo: async (_provider: string, model: string) => {
        if (model === 'broken') throw new Error('no such model')
        return { name: 'Qwen4 35B' }
      },
    } })
    plugin.apply(fake.ctx as never, config)
    const response = await fake.routes.get('/api/token-usage.report')!(new Request('http://h/api/token-usage.report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"period":"today"}' }))
    const snapshot = await response.json() as { models: Array<{ key: string; label: string }> }
    expect(snapshot.models.map((row) => [row.key, row.label])).toEqual([
      ['my-server/qwen4-35b', 'Qwen4 35B · My server'],
      ['my-server/broken', 'broken · My server'],
      ['gone/old', 'gone/old'],
    ])
    const text = (await fake.command()!.handler({ rawInput: 'today by model' })).text
    expect(text).toContain('Qwen4 35B · My server')
    for (const dispose of fake.disposers) dispose()
  })

  afterEach(() => { vi.useRealTimers() })

  it('reports a crossed spending limit once: desktop, the conversation and the Usage page', async () => {
    const home = await tempDir()
    const sessions = join(home, 'sessions')
    const now = Date.now()
    await writeLog(sessions, 'ws-a', 'session-a', [[
      header('session-a', '/a'),
      message(0, now, 'a1', { inputTokens: 900_000, outputTokens: 0 }, { provider: 'nearai', model: 'flash' }),
      message(1, now, 'a2', { inputTokens: 50_000_000, outputTokens: 0 }, { provider: 'inkling-local', model: 'qwen' }),
    ]])
    const config = (plugin.Config as unknown as (value: unknown) => plugin.ResolvedConfig)({
      root: join(home, 'token-usage'), sessionsDir: sessions, remoteDir: join(home, 'remote'), dreamsDir: join(home, 'dreams'),
      prices: { 'nearai/flash': { input: 1, output: 1 }, 'inkling-local/qwen': { input: 1, output: 1 } },
      openRouter: { enabled: false },
      alerts: { daily: 1, monthly: 20, ignore: ['inkling-local'] },
    })
    expect(config.alerts.thresholds).toEqual([80, 100])
    const told: string[][] = []
    const written: Array<[unknown, string, unknown]> = []
    const notified = new Promise<void>((resolve) => {
      vi.spyOn(plugin.internals, 'notifyDesktop').mockImplementation((title, text) => { told.push([title, text]); resolve() })
    })
    vi.spyOn(plugin.internals, 'appendRecord').mockImplementation(async () => (session, type, data) => { written.push([session, type, data]) })
    const chat = { header: { cwd: '/a' } }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const fake = fakeContext({ sessions: { get: (id: string) => id === 'session-a' ? chat : undefined } })
    plugin.apply(fake.ctx as never, config)

    fake.listeners.get('session/event')?.({}, { type: 'assistant/message' })
    await vi.advanceTimersByTimeAsync(31_000)
    await notified
    await vi.waitUntil(() => written.length > 0)
    expect(told).toEqual([['DSH spending: 80% of the daily limit', 'Today\'s spending is about $0.900, 90% of the $1.00 daily limit.']])
    expect(written).toHaveLength(1)
    expect(written[0]?.[0]).toBe(chat)
    expect(written[0]?.[1]).toBe('plugin:dsh-token-usage/alert')
    vi.useRealTimers()

    const saved = JSON.parse(await readFile(join(home, 'token-usage', 'alerts.json'), 'utf8')) as { fired: Record<string, number> }
    expect(Object.keys(saved.fired)).toHaveLength(1)

    const response = await fake.routes.get('/api/token-usage.report')!(new Request('http://h/api/token-usage.report', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"period":"today"}' }))
    const snapshot = await response.json() as { limits: { limits: Array<{ id: string; spent: number }>; alerts: Array<{ text: string }> } }
    expect(snapshot.limits.limits.map((limit) => [limit.id, Math.round(limit.spent * 100)])).toEqual([['total:daily', 90], ['total:monthly', 90]])
    expect(snapshot.limits.alerts.map((alert) => alert.text)).toEqual([told[0]?.[1]])

    const overview = await fake.command()!.handler({ rawInput: '' })
    expect(overview.text).toContain('Spending limits: today $0.900 of $1.00 (90%) · this month $0.900 of $20.00 (4%)')
    for (const dispose of fake.disposers) dispose()
    vi.restoreAllMocks()
  })
})
