/**
 * Readable names for models: `Qwen4 35B · My server` instead of the ids from
 * DSH's settings, `my-server/qwen4-35b`.
 *
 * @module @natgurlain/dsh-token-usage/names
 */

/** The slice of `ctx.llm` used here. */
export interface LlmNames {
  listProviders?(): ReadonlyArray<{ id: string; name?: string }>
  resolveModelInfo?(provider: string, model: string, signal?: AbortSignal): Promise<{ name?: string }>
}

/** `provider/model` → its readable name. */
export type ModelNames = Readonly<Record<string, string>>

/** A name is a nicety: never hold up the report for one. */
const WAIT_MS = 1_000

/**
 * Names of the models DSH knows now. One whose provider was removed has none,
 * and keeps its ids.
 */
export async function modelNames(llm: LlmNames | undefined, routes: Iterable<{ provider: string; model: string }>): Promise<ModelNames> {
  const providers = new Map((llm?.listProviders?.() ?? []).map((provider) => [provider.id, provider.name]))
  const names: Record<string, string> = {}
  await Promise.all([...routes].map(async ({ provider, model }) => {
    if (!providers.has(provider)) return
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<undefined>((resolve) => { timer = setTimeout(() => { resolve(undefined) }, WAIT_MS) })
    const info = await Promise.race([Promise.resolve().then(() => llm?.resolveModelInfo?.(provider, model, AbortSignal.timeout(WAIT_MS))).catch(() => undefined), late])
    clearTimeout(timer)
    names[`${provider}/${model}`] = `${info?.name || model} · ${providers.get(provider) || provider}`
  }))
  return names
}
