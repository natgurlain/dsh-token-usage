import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import * as plugin from '../src/index.ts'
import { header, message, tempDir, writeLog } from './support.ts'

type Handler = (invocation: { rawInput: string; agent?: unknown }) => Promise<{ kind: string; text: string }>

function fakeContext() {
  const tools = new Map<string, { execute: (args: unknown, exec: object) => Promise<{ text: string }> }>()
  const disposers: Array<() => void> = []
  let command: { name: string; handler: Handler } | undefined
  const routes = new Map<string, (request: Request) => Promise<Response>>()
  const services: Record<string, unknown> = {
    commands: { register: (definition: { name: string; handler: Handler }) => { command = definition; return () => { command = undefined } } },
    connection: { fetch: { register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => { routes.set(route.path, route.fetch); return () => routes.delete(route.path) } } },
  }
  const ctx = {
    get: (name: string) => services[name],
    effect: (fn: () => () => void) => { disposers.push(fn()) },
    tools: { register: (tool: { name: string; execute: never }) => { tools.set(tool.name, tool); return () => tools.delete(tool.name) } },
  }
  return { ctx, tools, disposers, routes, command: () => command }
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
})
