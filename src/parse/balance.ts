import type { MeterTone } from "../api";

/** One currency's balance. `granted` and `toppedUp` are absent when the API omitted them. */
export interface BalanceInfo {
  currency: string;
  total: number;
  granted?: number;
  toppedUp?: number;
}

/** A provider's own wording and tone, for balances that do not fit the per-currency `infos` (OpenRouter, Kimi). */
export interface BalanceView {
  /** The sidebar line, e.g. "$12.40 left". */
  headline: string;
  /** The full view's extra part, e.g. "voucher $46.59 · cash $3.00". Absent when there is nothing to add. */
  detail?: string;
  tone: Extract<MeterTone, "neutral" | "warning" | "failure">;
}

export interface Balance {
  isAvailable: boolean;
  infos: BalanceInfo[];
  /** When present it replaces the generic formatting and tone derived from `infos`. */
  view?: BalanceView;
}
