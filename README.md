<div align="center">

<img src="icon.svg" width="96" alt="">

# dsh-token-usage

**Where your DeepSeek Harness tokens go, by day, model, project and session.**<br>
Counts every model call in every session straight from DSH's own logs: conversations, subagents, retries and compaction.

[![npm](https://img.shields.io/npm/v/%40natgurlain%2Fdsh-token-usage?label=npm)](https://www.npmjs.com/package/@natgurlain/dsh-token-usage)
[![CI](https://github.com/natgurlain/dsh-token-usage/actions/workflows/ci.yml/badge.svg)](https://github.com/natgurlain/dsh-token-usage/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![DSH](https://img.shields.io/badge/DSH-0.2.2--rc.1%20to%200.2.3--alpha.4-success)

[Quick start](#quick-start) · [Usage page](#usage-page) · [Commands](#commands) · [What is counted](#what-is-counted) · [Costs](#costs) · [Spending alerts](#spending-alerts) · [Configuration](#configuration)

</div>

---

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/natgurlain/dsh-token-usage/main/docs/usage-dark.png">
    <img src="https://raw.githubusercontent.com/natgurlain/dsh-token-usage/main/docs/usage-light.png" width="720" alt="The Usage page in DSH settings: totals, a stacked bar chart of tokens per day, and a per-model table with OpenRouter-equivalent costs">
  </picture>
  <br><sub>Settings → Usage (sample data)</sub>
</p>

```text
Today 4.21M · 7 days 18.6M · 30 days 61.3M · all time 142M tokens

Token usage, the last 14 days: 29.4M tokens in 812 model calls across 23 sessions.
Input 1.92M · cache read 26.8M · cache write 0 · output 684k (reasoning 211k)

Day         Total  Input  Cache rd  Output  Calls
2026-12-04  4.21M   288k     3.83M   94.1k     97  ██████
2026-12-03  10.9M   702k     9.94M    251k    264  ████████████████
2026-12-01  3.48M   231k     3.17M   78.0k     88  █████
2026-11-28  6.02M   395k     5.48M    143k    201  █████████
2026-11-25  4.79M   304k     4.37M    118k    162  ███████
```

<sub>Open <b>Settings → Usage</b> for the chart, type <code>/usage</code> in any conversation, ask the agent "how many tokens did I use this week?", or run <code>npx @natgurlain/dsh-token-usage</code> in a terminal.</sub>

## Why

- **Every session, not just this one.** DSH shows the context of the conversation in front of you; this adds up all of them, across every workspace.
- **Exact, not estimated.** The numbers are the usage each provider reported, as DSH logged it. Nothing is re-tokenized.
- **Nothing counted twice, nothing missed.** Forked and resumed sessions skip the history they copied; failed and retried calls and compaction summaries count, because they were billed.
- **Fast after the first run.** An index remembers each log's results and re-reads only logs that changed.
- **A page to look at.** Settings → Usage charts tokens per day, with totals and a breakdown by model, workspace and session.
- **What your local models would cost.** Models you run yourself are priced at OpenRouter's list price for the same model.
- **Spending alerts.** Set a daily or monthly limit, for everything, a project or a model. You get one notification per threshold, on the desktop, in the conversation and on the page.
- **Read-only.** The plugin never writes to your sessions. Its one outbound request is a public, anonymous fetch of OpenRouter's price list, which you can turn off.

## Quick start

In the DeepSeek Harness app, open **Plugins → Add plugin**, enter `@natgurlain/dsh-token-usage` and install. For `dsh web`:

```sh
dsh plugin --profile web add @natgurlain/dsh-token-usage
```

Restart DSH, then open **Settings → Usage** or type `/usage`.

No install needed for the terminal report:

```sh
npx @natgurlain/dsh-token-usage month by model
```

<details>
<summary><b>Install from a checkout</b></summary>

You need Node.js 24.9+ and pnpm.

```sh
git clone https://github.com/natgurlain/dsh-token-usage.git && cd dsh-token-usage
pnpm install && pnpm run build
dsh plugin --profile web add -w "@natgurlain/dsh-token-usage@link:$PWD"
```

For the desktop app's own profile, run the same `plugin` command with the CLI bundled in the app (`/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh` on macOS) and `--profile desktop`.

</details>

## Usage page

**Settings → Usage** in the DSH app shows:

- Totals for today, 7, 30 or 90 days, or all time: total tokens, uncached input, cache reads, output and the estimated cost.
- A stacked bar per day (input, cache read, output). Hover a bar for its numbers. Short periods show the days before them, dimmed.
- Models, Workspaces and Sessions tabs, each with its share of the period.
- With [spending limits](#spending-alerts) set: each limit's spending today or this month, and the alerts of the day and month.

The page refreshes every minute while it is open. It reads the same index as `/usage`, through a local route of the DSH host (`POST /api/token-usage.report`).

## Commands

```text
/usage                          overview, then the last 14 days by day
/usage today | yesterday        one day
/usage week | month             the last 7 or 30 days, by day
/usage 90                       the last 90 days
/usage 2026-11                  a month;  2026-11-03 a day;  2026-11-01..2026-11-15 a range
/usage month by model           group by day, model, workspace, session or kind
/usage week sessions here       only this conversation's workspace
/usage all kind nosub           leave subagent sessions out
```

The agent gets the same report through a read-only `token_usage` tool (`period`, `group_by`, `this_workspace`, `limit`), so "which project burned the most tokens last month?" just works.

The terminal command takes the same words, plus `--json` (the report as JSON), `--home <dir>` (another DSH home; default `$DSH_HOME` or `~/.dsh`), `--tz <zone>` and `--openrouter` (estimate costs at OpenRouter list prices).

## What is counted

DSH logs every model call of a session in `~/.dsh/sessions/<workspace>/<session>/session.v4.jsonl.zstd`, with the usage the provider reported. The plugin reads:

| Event | What it is |
|---|---|
| `assistant/message` | a completed reply step, with its provider and model |
| `assistant/attempt` | a failed or retried call that still reported usage (attributed to the session's model at the time) |
| `compaction/summary` | the call that summarizes a long conversation |

With [dsh-dreaming](https://github.com/natgurlain/dsh-dreaming) 0.3.3 or later installed, its background dreams count too, as kind `dreaming` and one Sessions row per workspace ("Dreaming"). They run outside any session, so they are read from `~/.dsh/dreaming/dreams/*/dream.json` instead. Without dsh-dreaming that folder does not exist and nothing is added.

**Total** is prompt plus output as the provider reported it: uncached input, cache reads, cache writes and output (reasoning is part of output). Cache reads usually dominate in long agent sessions and are billed far cheaper, which is why they have their own column.

Days are your machine's local days (or `timeZone`). Subagent sessions are included and marked. A deleted session's tokens stay counted once the index has seen them.

Conversations you run on another machine with [dsh-remote](https://github.com/natgurlain/dsh-remote) (0.3.7 or later) count too, under `host:/folder`. dsh-remote keeps a copy of their logs on this machine, updated when a turn ends and every two minutes during a long one; what ran while this machine was disconnected is added when it reconnects.

Not counted, because DSH does not log their usage: the small title-generation call at the start of a conversation, and anything outside DSH.

## Costs

Give prices (USD per million tokens) and every report gets a cost column. Keys are `provider/model` or a bare model name; cache prices default to the input price.

```yaml
- insert:
    - id: token-usage
      name: '@natgurlain/dsh-token-usage'
      config:
        prices:
          deepseek-official/deepseek-flash: { input: 0.14, output: 0.28, cacheRead: 0.014 }
          inkling-2-mini: { input: 0, output: 0 }
```

### OpenRouter prices for everything else

Models you run on your own GPU have no bill, but it is useful to know what they would cost. For every model without a configured price, the plugin looks up OpenRouter's public model list (`GET https://openrouter.ai/api/v1/models`, no key and nothing about you sent), and uses the list price of the same model:

- `inkling-local/qwen4-35b-a3b` is priced as `qwen/qwen4-35b-a3b`.
- `nearai/deepseek-ai/DeepSeek-V4.1-Flash-1017` is priced as `deepseek/deepseek-v4.1-flash-1017`.

A model matches by its exact OpenRouter id, or else by its bare name when exactly one OpenRouter model has it. When the name differs or is ambiguous, map it yourself:

```yaml
        openRouter:
          models:
            my-finetune: qwen/qwen4-35b-a3b
            local/twin: b/twin
```

These costs are marked `≈` on the page and noted under reports. They are what the same tokens would cost on OpenRouter, not a bill. Prices you configure always win; set a local model to `{ input: 0, output: 0 }` to count it as free. The list is cached for a day in `~/.dsh/token-usage/openrouter-prices.json`, and the last saved copy is used offline. Set `openRouter.enabled: false` to never fetch it. The terminal command fetches it only with `--openrouter`.

Calls with no price at all are left out of the cost and flagged with `*`.

## Spending alerts

Set limits in US dollars, and the plugin tells you when spending passes 80% and 100% of one. The costs are the ones the reports show: your configured prices first, then OpenRouter list prices.

```yaml
- insert:
    - id: token-usage
      name: '@natgurlain/dsh-token-usage'
      config:
        alerts:
          daily: 1            # USD per day, everything together
          monthly: 10         # USD per calendar month
          ignore: [inkling-local]
          projects:
            ~/repos/big-project: { daily: 0.5 }
            jupyter:/home/me/research: { monthly: 5 }
          models:
            nearai: { daily: 1 }
```

- **Periods.** A day and a month are your local ones (or `timeZone`). Each new day or month starts from zero.
- **Once per threshold.** Each threshold of each limit is reported once per day or month. When one call jumps past several thresholds, you hear about the highest only. The plugin remembers what it reported in `~/.dsh/token-usage/alerts.json`, so a restart stays quiet.
- **Where you see it.** A desktop notification (macOS Notification Center, or `notify-send` on Linux). A short notice in the conversation whose call passed the threshold; for a subagent, in its parent chat. A Spending limits card on the Usage page.
- **What counts.** Every priced call: conversations, subagents, retries, compaction, dreams, and conversations on other machines through dsh-remote. Calls with no price, calls priced at zero and anything in `ignore` never count.
- **Models you run yourself.** They are priced at OpenRouter's list price, so they would count. Put their provider in `ignore` (or price them at zero) to keep them out of your limits. They still show their estimated cost in the reports.
- **Projects** are folders. Subfolders count. A folder on another machine is written `host:/folder`, as the reports show it.
- **Models** are `provider/model`, a bare model name, or a whole provider.
- **When it checks.** A few seconds after a reply is logged (at most every 30 seconds), and every `checkMinutes` for conversations on other machines and dreams.

The notice in a conversation is a DSH plugin record. It is never sent to the model. It is not written into conversations that dsh-remote mirrors from another machine; those get the desktop notification only.

Nothing is blocked. Costs are known only after a call returns, and many are estimates, so stopping requests at a limit would cut off work in the middle of a task. The notification is the alarm; you decide what to do.

## Configuration

Set these in `cordis.patch.yml` or in the profile's plugin settings.

| Key | Default | |
|---|---|---|
| `prices` | `{}` | USD per million tokens by `provider/model` or model: `input`, `output`, optional `cacheRead`, `cacheWrite` |
| `openRouter.enabled` | `true` | price unpriced models at OpenRouter list prices |
| `openRouter.refreshHours` | `24` | how long the cached price list is used |
| `openRouter.models` | `{}` | manual matches, `provider/model` or model to an OpenRouter id |
| `timeZone` | this machine's | IANA zone for days, like `Europe/Warsaw` |
| `root` | `~/.dsh/token-usage` | where the index is kept (0600) |
| `sessionsDir` | `~/.dsh/sessions` | session logs to read |
| `dreamsDir` | `~/.dsh/dreaming/dreams` | dsh-dreaming's dream records, counted when present |
| `remoteDir` | `~/.dsh/remote` | dsh-remote's folder; conversations on other machines are counted when present |
| `alerts.daily` | none | USD limit per local day |
| `alerts.monthly` | none | USD limit per calendar month |
| `alerts.thresholds` | `[80, 100]` | percentages of a limit to report |
| `alerts.projects` | `{}` | folder (or `host:/folder`) to `{ daily, monthly }` |
| `alerts.models` | `{}` | `provider/model`, model or provider to `{ daily, monthly }` |
| `alerts.ignore` | `[]` | providers, `provider/model` or models that never count |
| `alerts.desktop` | `true` | show a desktop notification |
| `alerts.conversation` | `true` | add a notice to the conversation that passed the threshold |
| `alerts.checkMinutes` | `5` | minutes between checks when no reply triggers one |

## Not yet

- Claude Code and Codex transcripts next to DSH's.
- An opt-in way to stop requests at a limit.

## Development

```sh
pnpm install
pnpm test            # vitest, with synthetic multi-frame zstd session logs
pnpm run typecheck
pnpm run build
node lib/cli.js      # the report for your own ~/.dsh
```

Releases: bump `package.json`, push a `vX.Y.Z` tag, and the release workflow tests, attests and publishes to npm through trusted publishing.

## More DSH plugins

| | Plugin | What it does |
|---|---|---|
| <img src="https://github.com/natgurlain/dsh-browser-agent/blob/main/packages/browser/bridge-browser/icon.svg?raw=true" width="36" alt=""> | [**dsh-browser-agent**](https://github.com/natgurlain/dsh-browser-agent) | An AI agent for your real browser that asks before it acts |
| <img src="https://github.com/natgurlain/dsh-dreaming/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-dreaming**](https://github.com/natgurlain/dsh-dreaming) | Turns past sessions into reviewed, versioned memory while you're idle |
| <img src="https://github.com/natgurlain/dsh-remote/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-remote**](https://github.com/natgurlain/dsh-remote) | Work on a remote machine over SSH; keys and models stay local |
| <img src="https://github.com/natgurlain/dsh-free-web-search/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-free-web-search**](https://github.com/natgurlain/dsh-free-web-search) | `web_search` without paying for a search API |
| <img src="https://github.com/natgurlain/dsh-self-context/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-self-context**](https://github.com/natgurlain/dsh-self-context) | The agent keeps a working graph and folds finished steps, so long tasks fit in context |
| <img src="https://github.com/natgurlain/dsh-prompt-improver/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-prompt-improver**](https://github.com/natgurlain/dsh-prompt-improver) | An Improve button for the composer that knows your project's files |
| <img src="https://github.com/natgurlain/dsh-code-checker/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-code-checker**](https://github.com/natgurlain/dsh-code-checker) | Shows the agent the type errors and missing imports an edit introduced, right after the edit |
| <img src="https://github.com/natgurlain/dsh-health-check/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-health-check**](https://github.com/natgurlain/dsh-health-check) | One page showing whether models, plugins, SSH hosts and the browser work |
| <img src="https://github.com/natgurlain/dsh-backup-model/blob/main/icon.svg?raw=true" width="36" alt=""> | [**dsh-backup-model**](https://github.com/natgurlain/dsh-backup-model) | When a model server can't be reached, requests go to a model you chose |

## License

[MIT](LICENSE) © 2026 Nat Gurlain
