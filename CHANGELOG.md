# Changelog

## 0.4.0 (2026-12-09)

- Spending limits and alerts. Set a daily or monthly limit in US dollars, for everything, a project folder or a model. When spending passes a threshold (80% and 100% by default), you get one desktop notification, a notice in the conversation that passed it and a line on the Usage page. Each threshold is reported once per day or month, also across restarts.
- Subagents, dreams and conversations on other machines through dsh-remote count toward the limits. Unpriced calls, free calls and anything in `alerts.ignore` do not.
- `/usage` shows how much of each limit is used.
- Nothing is ever blocked.

## 0.3.3 (2026-12-08)

- An answer by a backup model (dsh-backup-model) counts under that model.
- Models show the names from DSH's settings instead of their ids.

## 0.3.2 (2026-12-08)

- The Usage page opens at once after a restart.
- Works on DSH 0.2.3-alpha.4.

## 0.3.1 (2026-12-07)

- Reports take milliseconds instead of seconds.

## 0.3.0 (2026-12-07)

- Conversations run on other machines with dsh-remote count, under `host:/folder`.

## 0.2.2 (2026-12-05)

- dsh-dreaming's dreams count as their own kind.

## 0.2.1 (2026-12-04)

- README with a screenshot of the Usage page.

## 0.2.0 (2026-12-04)

- Settings → Usage page.
- OpenRouter list prices for models without a configured price.

## 0.1.0 (2026-12-04)

- Token usage across all DSH sessions: `/usage`, the `token_usage` tool and the `dsh-token-usage` command.
