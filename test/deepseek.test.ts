import { describe, expect, it } from "vitest";
import { parseDeepSeekBalance } from "../src/parse/deepseek";

const usd = { currency: "USD", total_balance: "12.40", granted_balance: "2.40", topped_up_balance: "10.00" };
const cny = { currency: "CNY", total_balance: 110, granted_balance: 10, topped_up_balance: 100 };

describe("parseDeepSeekBalance", () => {
  it("reads string amounts", () => {
    expect(parseDeepSeekBalance({ is_available: true, balance_infos: [usd] })).toEqual({
      isAvailable: true,
      infos: [{ currency: "USD", total: 12.4, granted: 2.4, toppedUp: 10 }],
    });
  });

  it("reads numeric amounts and several currencies, in order", () => {
    const balance = parseDeepSeekBalance({ is_available: true, balance_infos: [usd, cny] });
    expect(balance?.infos.map((i) => [i.currency, i.total])).toEqual([["USD", 12.4], ["CNY", 110]]);
  });

  it("skips entries without a usable currency or total", () => {
    const balance = parseDeepSeekBalance({
      is_available: true,
      balance_infos: [{ currency: "USD", total_balance: "abc" }, { total_balance: "1" }, null, "x", { currency: "", total_balance: "1" }, cny],
    });
    expect(balance?.infos).toHaveLength(1);
    expect(balance?.infos[0].currency).toBe("CNY");
  });

  it("treats missing granted and topped-up as unknown, not zero", () => {
    const balance = parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "3" }] });
    expect(balance?.infos[0]).toEqual({ currency: "USD", total: 3 });
  });

  it("drops non-finite amounts", () => {
    const balance = parseDeepSeekBalance({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "NaN" }, { currency: "CNY", total_balance: "Infinity" }] });
    expect(balance?.infos).toEqual([]);
  });

  it("keeps an unavailable account with no balances", () => {
    expect(parseDeepSeekBalance({ is_available: false, balance_infos: [] })).toEqual({ isAvailable: false, infos: [] });
  });

  it("is undefined for bodies that are not a balance response", () => {
    expect(parseDeepSeekBalance(null)).toBeUndefined();
    expect(parseDeepSeekBalance([])).toBeUndefined();
    expect(parseDeepSeekBalance({ balance_infos: [usd] })).toBeUndefined();
    expect(parseDeepSeekBalance({ is_available: true })).toBeUndefined();
  });
});
