import { isRecord } from "../window";

/** One currency's balance. `granted` and `toppedUp` are absent when the API omitted them. */
export interface BalanceInfo {
  currency: string;
  total: number;
  granted?: number;
  toppedUp?: number;
}

export interface Balance {
  isAvailable: boolean;
  infos: BalanceInfo[];
}

/** Amounts arrive as strings ("12.40") or numbers; anything that is not a finite number is unknown. */
const amount = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};

const readInfo = (v: unknown): BalanceInfo[] => {
  if (!isRecord(v) || typeof v.currency !== "string" || v.currency.trim() === "") return [];
  const total = amount(v.total_balance);
  if (total === undefined) return [];
  const granted = amount(v.granted_balance);
  const toppedUp = amount(v.topped_up_balance);
  return [{ currency: v.currency.trim().toUpperCase(), total, ...(granted !== undefined ? { granted } : {}), ...(toppedUp !== undefined ? { toppedUp } : {}) }];
};

/** Parses GET api.deepseek.com/user/balance. Undefined when the body is not a balance response; bad entries are skipped. */
export function parseDeepSeekBalance(body: unknown): Balance | undefined {
  if (!isRecord(body) || typeof body.is_available !== "boolean" || !Array.isArray(body.balance_infos)) return undefined;
  return { isAvailable: body.is_available, infos: body.balance_infos.flatMap(readInfo) };
}
