import { describe, expect, it } from "vitest";
import { OUT_OF_CREDIT, breakdownText, formatBalance, toneForBalance } from "../src/balance";
import type { Balance } from "../src/parse/deepseek";

const bal = (isAvailable: boolean, ...infos: Balance["infos"]): Balance => ({ isAvailable, infos });
const usd = (total: number) => ({ currency: "USD", total });
const cny = (total: number) => ({ currency: "CNY", total });

describe("formatBalance", () => {
  it("formats USD and CNY with symbols and two decimals", () => {
    expect(formatBalance(bal(true, usd(12.4)))).toBe("$12.40 left");
    expect(formatBalance(bal(true, cny(110)))).toBe("¥110.00 left");
  });

  it("shows unknown currencies by code", () => {
    expect(formatBalance(bal(true, { currency: "XYZ", total: 12.4 }))).toBe("12.40 XYZ left");
  });

  it("joins several currencies with a middle dot", () => {
    expect(formatBalance(bal(true, usd(1), cny(2)))).toBe("$1.00 left · ¥2.00 left");
  });

  it("says Out of credit when unavailable with no balances", () => {
    expect(formatBalance(bal(false))).toBe(OUT_OF_CREDIT);
  });
});

describe("breakdownText", () => {
  it("lists granted and topped-up per currency", () => {
    expect(breakdownText(bal(true, { currency: "USD", total: 12.4, granted: 2.4, toppedUp: 10 }))).toBe("granted $2.40 · topped up $10.00");
  });

  it("labels each currency when there are several", () => {
    const text = breakdownText(bal(true, { currency: "USD", total: 1, granted: 0, toppedUp: 1 }, { currency: "CNY", total: 2, granted: 2, toppedUp: 0 }));
    expect(text).toBe("USD: granted $0.00 · topped up $1.00 | CNY: granted ¥2.00 · topped up ¥0.00");
  });

  it("is empty when the API gave no breakdown", () => {
    expect(breakdownText(bal(true, usd(3)))).toBe("");
  });
});

describe("toneForBalance", () => {
  it.each([
    [bal(true, usd(5)), "neutral"],
    [bal(true, usd(4.99)), "warning"],
    [bal(true, cny(35)), "neutral"],
    [bal(true, cny(34.99)), "warning"],
    [bal(true, usd(100), cny(10)), "warning"],
    [bal(true, usd(100), cny(100)), "neutral"],
    [bal(true, { currency: "XYZ", total: 0.01 }), "neutral"],
    [bal(false, usd(100)), "failure"],
    [bal(false), "failure"],
  ] as const)("%j is %s", (balance, tone) => {
    expect(toneForBalance(balance)).toBe(tone);
  });
});
