# OpenRouter and Kimi balances

Status: approved by Evan 2026-11-28.
Scope: plugin only. It uses Leo 0.40.1's `api-key` credentials. Leo needs no change.

## Providers

The existing DeepSeek provider is the pattern to follow: manifest credential, network host, command, poller entry, parser, balance formatting and views.

| provider | label | host | command |
|---|---|---|---|
| `openrouter` | OpenRouter | `openrouter.ai` | Add OpenRouter Key… |
| `kimi` | Kimi | `api.moonshot.ai` | Add Kimi Key… |
| `kimi-cn` | Kimi (China) | `api.moonshot.cn` | Add Kimi (China) Key… |

The two Kimi regions have separate accounts. `.ai` bills in USD and `.cn` in CNY.

## OpenRouter: `GET https://openrouter.ai/api/v1/key`

- Read the fields from `data` when it is present, otherwise from the top level. Fields: `limit`, `limit_remaining`, `limit_reset`, `usage`, `usage_monthly`, `disabled`.
- Parse numbers defensively, because they may arrive as strings. Treat `null` as missing.

**Key with a cap** (`limit_remaining` is a number):
- Sidebar: `$12.40 left`.
- Full view: `used $7.60 of $20.00`. Append ` · resets <limit_reset>` when `limit_reset` is set.

**Key with no cap** (`limit_remaining` is null):
- Sidebar: `$7.60 this month`, from `usage_monthly`. If that is missing, use `$<usage> used`.
- Full view: `$<usage> all time`.

**Tone:**
- Red, labelled "Out of credit": `disabled` is true, or a capped key has ≤ 0 left.
- Orange: a capped key has less than $5 left.
- Otherwise neutral. An uncapped key is always neutral.

## Kimi: `GET https://<host>/v1/users/me/balance`

- Read from `data` (the response is wrapped as `{code, data, status}`). Fields: `available_balance`, `voucher_balance`, `cash_balance`. Numbers may be strings.
- The currency comes from the provider: `kimi` is USD and `kimi-cn` is CNY.
- Sidebar: `$49.59 left`, or `¥…` for China.
- Full view: `voucher $46.59 · cash $3.00`. A negative cash balance shows as `cash −$1.20`.
- Tone:
  - Red, "Out of credit": `available_balance` ≤ 0.
  - Orange: below $5, or below ¥35 for China.
  - Otherwise neutral.

## Shared

- Behaviour stays the same as DeepSeek for these: 401 shows "Key rejected · remove and add it again", stale handling keeps the last balance, refresh and backoff, the header ignores balance accounts, and the empty state offers an add action.
- Generalise the DeepSeek-specific pieces rather than copying them: the provider table in `plugin.ts`, the poller map, the empty-state add callbacks and the `Balance` type location. Keep the existing DeepSeek output byte-identical.
- Each new provider must stay the first `await`-free call in its command handler (the gesture rule).
- Version: no bump in this change. The release is a separate step.

## Testing (TDD)

- **Parsers:** string or number values, the `data` wrapper and the flat shape, missing and null fields, a negative cash balance.
- **Formatting and tone:**
  - every threshold boundary, including exactly $5 and ¥35
  - capped and uncapped OpenRouter keys
  - `disabled`
  - the `usage_monthly` fallback
- **Wiring:**
  - each manifest command calls `credentials.add("api-key", {provider})`
  - the poller sends each provider to its URL
  - the manifest hosts are exactly in `network`
- **Unchanged:** the existing DeepSeek tests still pass without edits.
