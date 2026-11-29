import { LOW_BELOW, signedMoney } from "../money";
import { isRecord } from "../window";
import { amount } from "./amount";
import type { Balance } from "./balance";

/** Parses GET <host>/v1/users/me/balance, wrapped as `{code, data, status}`. `currency` comes from the host: USD for .ai, CNY for .cn. */
export function parseKimiBalance(body: unknown, currency: string): Balance | undefined {
  if (!isRecord(body) || !isRecord(body.data)) return undefined;
  const available = amount(body.data.available_balance);
  if (available === undefined) return undefined;
  const voucher = amount(body.data.voucher_balance);
  const cash = amount(body.data.cash_balance);
  const detail = [
    ...(voucher !== undefined ? ["voucher " + signedMoney(currency, voucher)] : []),
    ...(cash !== undefined ? ["cash " + signedMoney(currency, cash)] : []),
  ].join(" · ");
  const low = LOW_BELOW[currency];
  const tone = available <= 0 ? "failure" : low !== undefined && available < low ? "warning" : "neutral";
  return {
    isAvailable: available > 0,
    infos: [],
    view: { headline: signedMoney(currency, available) + " left", ...(detail !== "" ? { detail } : {}), tone },
  };
}
