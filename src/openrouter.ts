/**
 * OpenRouter list prices, to estimate what a model would cost there: useful
 * for models you run yourself (a local GPU server), which have no bill.
 *
 * The public `GET https://openrouter.ai/api/v1/models` list is fetched at most
 * once per `refreshHours` and only when a report needs prices; nothing about
 * the user or their sessions is sent. A failed fetch falls back to the last
 * saved copy. A DSH route matches an OpenRouter model by its bare model name
 * (`inkling-local/qwen4-35b-a3b` → `qwen/qwen4-35b-a3b`), case-insensitively,
 * ignoring variants like `:batch`; `models` in the config maps routes by hand.
 *
 * @module @natgurlain/dsh-token-usage/openrouter
 */

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Price, Prices } from './report.ts'

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models'

export interface OpenRouterModel {
  id: string
  pricing?: { prompt?: string; completion?: string; input_cache_read?: string; input_cache_write?: string }
}

interface PriceCache {
  fetchedAt: number
  models: Array<{ id: string; price: Price }>
}

/** USD per token as a string → USD per million tokens; undefined when unusable. */
function perMillion(value: string | undefined): number | undefined {
  if (value === undefined) return undefined
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1e6) / 1e6 : undefined
}

/** Turn OpenRouter's list into prices; models without prompt and completion prices (or priced below zero, like the router) are left out. */
export function parseModels(models: readonly OpenRouterModel[]): Array<{ id: string; price: Price }> {
  const out: Array<{ id: string; price: Price }> = []
  for (const model of models) {
    if (typeof model?.id !== 'string') continue
    const input = perMillion(model.pricing?.prompt)
    const output = perMillion(model.pricing?.completion)
    if (input === undefined || output === undefined) continue
    const cacheRead = perMillion(model.pricing?.input_cache_read)
    const cacheWrite = perMillion(model.pricing?.input_cache_write)
    out.push({ id: model.id, price: { input, output, ...(cacheRead === undefined ? {} : { cacheRead }), ...(cacheWrite === undefined ? {} : { cacheWrite }) } })
  }
  return out
}

const bare = (id: string): string => (id.split(':')[0] ?? id).split('/').at(-1)?.toLowerCase() ?? ''

/**
 * The OpenRouter model a DSH route corresponds to: an explicit mapping, the
 * same id (an `openrouter` provider), or the one base model (no `:variant`,
 * no `~` alias) with the same bare name. Two candidates are ambiguous: none.
 */
export function matchModel(provider: string, model: string, ids: ReadonlySet<string>, mapping: Record<string, string> = {}): string | undefined {
  const mapped = mapping[`${provider}/${model}`] ?? mapping[model]
  if (mapped !== undefined) return ids.has(mapped) ? mapped : undefined
  const lower = model.toLowerCase()
  if (ids.has(lower)) return lower
  if (ids.has(model)) return model
  const name = bare(model)
  if (name === '') return undefined
  const candidates = [...ids].filter((id) => !id.includes(':') && !id.startsWith('~') && bare(id) === name)
  return candidates.length === 1 ? candidates[0] : undefined
}

export interface OpenRouterOptions {
  /** Where the last list is saved. */
  cacheFile: string
  refreshHours?: number
  /** Manual matches: `provider/model` (or model) → OpenRouter id. */
  models?: Record<string, string>
  fetch?: typeof fetch
  now?: () => number
}

export interface PriceSource {
  /** The OpenRouter model whose list price was used. */
  openRouterId: string
  price: Price
}

export class OpenRouterPrices {
  private cache: PriceCache | undefined
  private loading: Promise<void> | undefined

  constructor(private readonly options: OpenRouterOptions) {}

  /** When the list in use was fetched; undefined before any list is known. */
  get fetchedAt(): number | undefined {
    return this.cache?.fetchedAt
  }

  private async read(): Promise<PriceCache | undefined> {
    try {
      const parsed = JSON.parse(await readFile(this.options.cacheFile, 'utf8')) as PriceCache
      return typeof parsed.fetchedAt === 'number' && Array.isArray(parsed.models) ? parsed : undefined
    } catch {
      return undefined
    }
  }

  private async refresh(): Promise<void> {
    const now = this.options.now?.() ?? Date.now()
    const maxAge = (this.options.refreshHours ?? 24) * 3_600_000
    this.cache ??= await this.read()
    if (this.cache !== undefined && now - this.cache.fetchedAt < maxAge) return
    try {
      const response = await (this.options.fetch ?? fetch)(OPENROUTER_MODELS_URL, { signal: AbortSignal.timeout(15_000), headers: { accept: 'application/json' } })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body = await response.json() as { data?: OpenRouterModel[] }
      const models = parseModels(Array.isArray(body.data) ? body.data : [])
      if (models.length === 0) throw new Error('empty model list')
      this.cache = { fetchedAt: now, models }
      await mkdir(dirname(this.options.cacheFile), { recursive: true, mode: 0o700 })
      const temp = join(dirname(this.options.cacheFile), `.openrouter.${process.pid}.${now}.tmp`)
      await writeFile(temp, JSON.stringify(this.cache), { mode: 0o600 })
      await rename(temp, this.options.cacheFile)
    } catch {
      // Offline or refused: keep the saved list (even a stale one), or price nothing.
    }
  }

  /**
   * Make sure a list is loaded; concurrent calls share one fetch. With `useSaved`
   * a saved list is used at once, however old, and a newer one fetched meanwhile.
   */
  async ready(useSaved = false): Promise<void> {
    if (useSaved) this.cache ??= await this.read()
    this.loading ??= this.refresh().finally(() => { this.loading = undefined })
    if (useSaved && this.cache !== undefined) return
    await this.loading
  }

  /** OpenRouter prices for the given routes, keyed `provider/model`. Call {@link ready} first. */
  pricesFor(routes: Iterable<{ provider: string; model: string }>): { prices: Prices; sources: Record<string, PriceSource> } {
    const prices: Prices = {}
    const sources: Record<string, PriceSource> = {}
    if (this.cache === undefined) return { prices, sources }
    const byId = new Map(this.cache.models.map((entry) => [entry.id, entry.price]))
    const ids = new Set(byId.keys())
    for (const { provider, model } of routes) {
      const key = `${provider}/${model}`
      if (key in prices) continue
      const id = matchModel(provider, model, ids, this.options.models)
      const price = id === undefined ? undefined : byId.get(id)
      if (id === undefined || price === undefined) continue
      prices[key] = price
      sources[key] = { openRouterId: id, price }
    }
    return { prices, sources }
  }
}

/** Configured prices win; OpenRouter fills in the routes they leave unpriced. */
export function mergePrices(configured: Prices, fromOpenRouter: Prices): Prices {
  const merged: Prices = { ...fromOpenRouter }
  for (const [key, price] of Object.entries(configured)) merged[key] = price
  // A bare-model configured price also outranks OpenRouter's provider/model entry.
  for (const key of Object.keys(fromOpenRouter)) {
    const model = key.slice(key.indexOf('/') + 1)
    if (configured[model] !== undefined) delete merged[key]
  }
  return merged
}
