import type { MeterTone } from "./api";
import type { Balance, BalanceInfo } from "./parse/deepseek";

export const OUT_OF_CREDIT = "Out of credit";

const SYMBOLS: Record<string, string> = { USD: "$", CNY: "¥" };
/** Balance below which a currency reads as running low. Currencies not listed never warn. */
const LOW_BELOW: Record<string, number> = { USD: 5, CNY: 35 };
const SEPARATOR = " · ";

const money = (currency: string, value: number): string =>
  SYMBOLS[currency] !== undefined ? SYMBOLS[currency] + value.toFixed(2) : value.toFixed(2) + " " + currency;

const left = (info: BalanceInfo): string => money(info.currency, info.total) + " left";

/** "$12.40 left", several currencies joined with " · "; "Out of credit" when the account is unavailable and holds nothing. */
export const formatBalance = (balance: Balance): string =>
  balance.infos.length === 0 && !balance.isAvailable ? OUT_OF_CREDIT : balance.infos.map(left).join(SEPARATOR);

const breakdown = (info: BalanceInfo): string =>
  [
    ...(info.granted !== undefined ? ["granted " + money(info.currency, info.granted)] : []),
    ...(info.toppedUp !== undefined ? ["topped up " + money(info.currency, info.toppedUp)] : []),
  ].join(SEPARATOR);

/** "granted $2.40 · topped up $10.00"; with several currencies each part is prefixed by its code. Empty when unreported. */
export const breakdownText = (balance: Balance): string => {
  const parts = balance.infos.flatMap((info) => (breakdown(info) === "" ? [] : [{ currency: info.currency, text: breakdown(info) }]));
  return parts.length > 1 ? parts.map((p) => p.currency + ": " + p.text).join(" | ") : (parts[0]?.text ?? "");
};

/** Red when the account cannot spend, orange when any currency is low, otherwise neutral. */
export const toneForBalance = (balance: Balance): MeterTone => {
  if (!balance.isAvailable) return "failure";
  return balance.infos.some((i) => LOW_BELOW[i.currency] !== undefined && i.total < LOW_BELOW[i.currency]) ? "warning" : "neutral";
};
