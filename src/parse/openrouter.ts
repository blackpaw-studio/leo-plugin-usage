import { signedMoney, LOW_BELOW } from "../money";
import { isRecord } from "../window";
import { amount } from "./amount";
import type { Balance, BalanceView } from "./balance";

const usd = (v: number): string => signedMoney("USD", v);

const viewFor = (f: {
  limit?: number;
  remaining?: number;
  usage?: number;
  monthly?: number;
  reset?: string;
  disabled: boolean;
}): BalanceView => {
  if (f.remaining === undefined) {
    // No cap: nothing to run out of unless the key is disabled.
    const headline = f.monthly !== undefined ? usd(f.monthly) + " this month" : usd(f.usage ?? 0) + " used";
    return { headline, ...(f.usage !== undefined ? { detail: usd(f.usage) + " all time" } : {}), tone: f.disabled ? "failure" : "neutral" };
  }
  const used = f.usage ?? (f.limit !== undefined ? f.limit - f.remaining : undefined);
  const cap = f.limit ?? (f.usage !== undefined ? f.usage + f.remaining : undefined);
  const parts = [...(used !== undefined && cap !== undefined ? ["used " + usd(used) + " of " + usd(cap)] : []), ...(f.reset ? ["resets " + f.reset] : [])];
  const tone = f.disabled || f.remaining <= 0 ? "failure" : f.remaining < LOW_BELOW.USD ? "warning" : "neutral";
  return { headline: usd(f.remaining) + " left", ...(parts.length > 0 ? { detail: parts.join(" · ") } : {}), tone };
};

/** Parses GET openrouter.ai/api/v1/key (fields under `data`, or flat). Undefined when no amount is usable. */
export function parseOpenRouterBalance(body: unknown): Balance | undefined {
  if (!isRecord(body)) return undefined;
  const f = isRecord(body.data) ? body.data : body;
  const limit = amount(f.limit);
  const remaining = amount(f.limit_remaining);
  const usage = amount(f.usage);
  const monthly = amount(f.usage_monthly);
  if (remaining === undefined && usage === undefined && monthly === undefined) return undefined;
  const reset = typeof f.limit_reset === "string" && f.limit_reset.trim() !== "" ? f.limit_reset.trim() : undefined;
  const view = viewFor({ limit, remaining, usage, monthly, reset, disabled: f.disabled === true });
  return { isAvailable: view.tone !== "failure", infos: [], view };
}
