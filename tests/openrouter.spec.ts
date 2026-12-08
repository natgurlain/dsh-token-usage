import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { matchModel, mergePrices, OpenRouterPrices, parseModels } from '../src/openrouter.ts'
import { tempDir } from './support.ts'

const LIST = [
  { id: 'qwen/qwen4-35b-a3b', pricing: { prompt: '0.00000006', completion: '0.00000036', input_cache_read: '0.000000003' } },
  { id: 'qwen/qwen4-35b-a3b:batch', pricing: { prompt: '0.00000003', completion: '0.0000002' } },
  { id: 'thinkingmachines/inkling-2-mini', pricing: { prompt: '0.00000006', completion: '0.00000024' } },
  { id: 'deepseek/deepseek-v4.1-flash-1017', pricing: { prompt: '0.00000002', completion: '0.0000002' } },
  { id: '~deepseek/deepseek-flash-latest', pricing: { prompt: '0.00000002', completion: '0.0000002' } },
  { id: 'a/twin', pricing: { prompt: '0.000001', completion: '0.000001' } },
  { id: 'b/twin', pricing: { prompt: '0.000002', completion: '0.000002' } },
  { id: 'openrouter/auto', pricing: { prompt: '-1', completion: '-1' } },
  { id: 'free/thing', pricing: {} },
]

describe('parseModels', () => {
  it('converts per-token strings to USD per million, dropping unusable entries', () => {
    const parsed = parseModels(LIST)
    expect(parsed.find((m) => m.id === 'qwen/qwen4-35b-a3b')?.price).toEqual({ input: 0.06, output: 0.36, cacheRead: 0.003 })
    expect(parsed.map((m) => m.id)).not.toContain('openrouter/auto')
    expect(parsed.map((m) => m.id)).not.toContain('free/thing')
  })
})

describe('matchModel', () => {
  const ids = new Set(parseModels(LIST).map((m) => m.id))
  it('matches local and other-provider routes by bare model name', () => {
    expect(matchModel('inkling-local', 'qwen4-35b-a3b', ids)).toBe('qwen/qwen4-35b-a3b')
    expect(matchModel('inkling-local', 'inkling-2-mini', ids)).toBe('thinkingmachines/inkling-2-mini')
    expect(matchModel('nearai', 'deepseek-ai/DeepSeek-V4.1-Flash-1017', ids)).toBe('deepseek/deepseek-v4.1-flash-1017')
    expect(matchModel('openrouter', 'deepseek/deepseek-v4.1-flash-1017', ids)).toBe('deepseek/deepseek-v4.1-flash-1017')
  })

  it('refuses ambiguous and unknown names, and follows manual matches', () => {
    expect(matchModel('local', 'twin', ids)).toBeUndefined()
    expect(matchModel('local', 'my-finetune', ids)).toBeUndefined()
    expect(matchModel('local', 'twin', ids, { 'local/twin': 'b/twin' })).toBe('b/twin')
    expect(matchModel('local', 'my-finetune', ids, { 'my-finetune': 'qwen/qwen4-35b-a3b' })).toBe('qwen/qwen4-35b-a3b')
    expect(matchModel('local', 'x', ids, { x: 'not/listed' })).toBeUndefined()
  })
})

describe('mergePrices', () => {
  it('lets configured prices win, including bare-model ones', () => {
    const merged = mergePrices({ 'qwen4-35b-a3b': { input: 0, output: 0 } }, { 'local/qwen4-35b-a3b': { input: 1, output: 1 }, 'local/other': { input: 2, output: 2 } })
    expect(merged['local/qwen4-35b-a3b']).toBeUndefined()
    expect(merged['qwen4-35b-a3b']).toEqual({ input: 0, output: 0 })
    expect(merged['local/other']).toEqual({ input: 2, output: 2 })
  })
})

describe('OpenRouterPrices', () => {
  it('fetches once, saves the list, refreshes when stale and falls back when offline', async () => {
    const cacheFile = join(await tempDir(), 'openrouter-prices.json')
    let calls = 0
    let online = true
    let now = 1_000_000
    const fetchList = (async () => {
      calls += 1
      if (!online) throw new Error('offline')
      return new Response(JSON.stringify({ data: LIST }), { status: 200 })
    }) as unknown as typeof fetch
    const prices = new OpenRouterPrices({ cacheFile, fetch: fetchList, now: () => now, refreshHours: 24 })
    await Promise.all([prices.ready(), prices.ready()])
    expect(calls).toBe(1)
    const found = prices.pricesFor([{ provider: 'inkling-local', model: 'qwen4-35b-a3b' }, { provider: 'x', model: 'unknown' }])
    expect(found.prices).toEqual({ 'inkling-local/qwen4-35b-a3b': { input: 0.06, output: 0.36, cacheRead: 0.003 } })
    expect(found.sources['inkling-local/qwen4-35b-a3b']?.openRouterId).toBe('qwen/qwen4-35b-a3b')
    expect(JSON.parse(await readFile(cacheFile, 'utf8')).fetchedAt).toBe(1_000_000)

    await prices.ready()
    expect(calls).toBe(1)

    // A day later and offline: the saved list is still used.
    now += 25 * 3_600_000
    online = false
    const restarted = new OpenRouterPrices({ cacheFile, fetch: fetchList, now: () => now })
    await restarted.ready()
    expect(calls).toBe(2)
    expect(Object.keys(restarted.pricesFor([{ provider: 'l', model: 'inkling-2-mini' }]).prices)).toEqual(['l/inkling-2-mini'])
    expect(restarted.fetchedAt).toBe(1_000_000)

    // The Usage page does not wait for the network when a list is saved.
    const slow = new OpenRouterPrices({ cacheFile, fetch: (() => new Promise(() => undefined)) as unknown as typeof fetch, now: () => now })
    await slow.ready(true)
    expect(slow.fetchedAt).toBe(1_000_000)
  })

  it('prices nothing when it never got a list', async () => {
    const prices = new OpenRouterPrices({ cacheFile: join(await tempDir(), 'none.json'), fetch: (async () => new Response('nope', { status: 503 })) as unknown as typeof fetch })
    await prices.ready()
    expect(prices.pricesFor([{ provider: 'l', model: 'qwen4-35b-a3b' }]).prices).toEqual({})
  })
})
