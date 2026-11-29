export const SYMBOLS: Record<string, string> = { USD: "$", CNY: "¥" };
/** Balance below which a currency reads as running low. Currencies not listed never warn. */
export const LOW_BELOW: Record<string, number> = { USD: 5, CNY: 35 };

/** "$12.40", "¥3.00", "−$1.20"; an unknown currency reads "12.40 EUR". */
export const signedMoney = (currency: string, value: number): string => {
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value).toFixed(2);
  return SYMBOLS[currency] !== undefined ? sign + SYMBOLS[currency] + abs : sign + abs + " " + currency;
};
