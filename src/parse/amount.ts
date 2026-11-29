/** Amounts arrive as strings ("12.40") or numbers; anything that is not a finite number (null, "", "abc") is unknown. */
export const amount = (v: unknown): number | undefined => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : undefined;
};
