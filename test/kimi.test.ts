import { describe, expect, it } from "vitest";
import { breakdownText, formatBalance, toneForBalance } from "../src/balance";
import { parseKimiBalance } from "../src/parse/kimi";

const wrapped = (data: Record<string, unknown>) => ({ code: 0, data, status: true });
const body = (over: Record<string, unknown> = {}) => wrapped({ available_balance: 49.59, voucher_balance: 46.59, cash_balance: 3, ...over });
const parse = (b: unknown, currency: "USD" | "CNY" = "USD") => {
  const balance = parseKimiBalance(b, currency);
  if (!balance) throw new Error("expected a balance");
  return balance;
};

describe("parseKimiBalance", () => {
  it("reads number or string amounts from the data wrapper", () => {
    expect(formatBalance(parse(body()))).toBe("$49.59 left");
    expect(formatBalance(parse(body({ available_balance: "49.59", voucher_balance: "46.59", cash_balance: "3" })))).toBe("$49.59 left");
    expect(breakdownText(parse(body({ voucher_balance: "46.59", cash_balance: "3.00" })))).toBe("voucher $46.59 · cash $3.00");
  });

  it("is not a balance response without a usable available_balance", () => {
    expect(parseKimiBalance(null, "USD")).toBeUndefined();
    expect(parseKimiBalance({ code: 0 }, "USD")).toBeUndefined();
    expect(parseKimiBalance(wrapped({ available_balance: null }), "USD")).toBeUndefined();
    expect(parseKimiBalance(wrapped({ available_balance: "x" }), "USD")).toBeUndefined();
    expect(parseKimiBalance({ available_balance: 5 }, "USD")).toBeUndefined(); // only the wrapped shape is documented
  });

  it("omits voucher or cash when missing, instead of showing zero", () => {
    expect(breakdownText(parse(body({ voucher_balance: null })))).toBe("cash $3.00");
    expect(breakdownText(parse(body({ cash_balance: undefined })))).toBe("voucher $46.59");
    expect(breakdownText(parse(wrapped({ available_balance: 1 })))).toBe("");
  });

  it("shows a negative cash balance with a minus sign before the symbol", () => {
    expect(breakdownText(parse(body({ cash_balance: -1.2 })))).toBe("voucher $46.59 · cash −$1.20");
  });

  it("China is billed in CNY", () => {
    const balance = parse(body(), "CNY");
    expect(formatBalance(balance)).toBe("¥49.59 left");
    expect(breakdownText(balance)).toBe("voucher ¥46.59 · cash ¥3.00");
  });

  it("tone: USD orange below $5, neutral at exactly $5, red at zero or below", () => {
    const tone = (v: number) => toneForBalance(parse(body({ available_balance: v })));
    expect(tone(5)).toBe("neutral");
    expect(tone(4.99)).toBe("warning");
    expect(tone(0.01)).toBe("warning");
    expect(tone(0)).toBe("failure");
    expect(tone(-2)).toBe("failure");
  });

  it("tone: CNY orange below ¥35, neutral at exactly ¥35, red at zero or below", () => {
    const tone = (v: number) => toneForBalance(parse(body({ available_balance: v }), "CNY"));
    expect(tone(35)).toBe("neutral");
    expect(tone(34.99)).toBe("warning");
    expect(tone(0)).toBe("failure");
    expect(tone(5)).toBe("warning"); // $5 is not the China threshold
  });

  it("an out-of-credit account is unavailable but still a real reading", () => {
    expect(parse(body({ available_balance: 0 })).isAvailable).toBe(false);
    expect(parse(body({ available_balance: 1 })).isAvailable).toBe(true);
  });
});
