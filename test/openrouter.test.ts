import { describe, expect, it } from "vitest";
import { formatBalance, breakdownText, toneForBalance, OUT_OF_CREDIT } from "../src/balance";
import { parseOpenRouterBalance } from "../src/parse/openrouter";

const capped = (over: Record<string, unknown> = {}) => ({ limit: 20, limit_remaining: 12.4, usage: 7.6, usage_monthly: 7.6, disabled: false, ...over });
const parse = (body: unknown) => {
  const balance = parseOpenRouterBalance(body);
  if (!balance) throw new Error("expected a balance");
  return balance;
};

describe("parseOpenRouterBalance", () => {
  it("reads from the data wrapper or the flat shape", () => {
    expect(formatBalance(parse({ data: capped() }))).toBe("$12.40 left");
    expect(formatBalance(parse(capped()))).toBe("$12.40 left");
  });

  it("accepts string numbers and treats null as missing", () => {
    expect(formatBalance(parse({ data: capped({ limit: "20", limit_remaining: "12.4", usage: "7.6" }) }))).toBe("$12.40 left");
    expect(formatBalance(parse({ data: { limit: null, limit_remaining: null, usage: 3, usage_monthly: null } }))).toBe("$3.00 used");
  });

  it("is not a balance response without any usable amount", () => {
    expect(parseOpenRouterBalance(null)).toBeUndefined();
    expect(parseOpenRouterBalance({ data: {} })).toBeUndefined();
    expect(parseOpenRouterBalance({ data: { limit_remaining: "abc", usage: null } })).toBeUndefined();
  });

  it("capped key: sidebar shows what is left, full view shows used of cap, plus the reset", () => {
    const balance = parse({ data: capped() });
    expect(formatBalance(balance)).toBe("$12.40 left");
    expect(breakdownText(balance)).toBe("used $7.60 of $20.00");
    expect(breakdownText(parse({ data: capped({ limit_reset: "monthly" }) }))).toBe("used $7.60 of $20.00 · resets monthly");
  });

  it("capped key: used is cap minus remaining, not all-time usage", () => {
    expect(breakdownText(parse({ data: capped({ usage: 150, usage_monthly: 7.6 }) }))).toBe("used $7.60 of $20.00");
  });

  it("uncapped key: this month from usage_monthly, else used; all time in the full view; never toned", () => {
    const month = parse({ data: { limit: null, limit_remaining: null, usage: 40, usage_monthly: 7.6 } });
    expect(formatBalance(month)).toBe("$7.60 this month");
    expect(breakdownText(month)).toBe("$40.00 all time");
    expect(toneForBalance(month)).toBe("neutral");
    const noMonth = parse({ data: { limit_remaining: null, usage: 40 } });
    expect(formatBalance(noMonth)).toBe("$40.00 used");
    expect(breakdownText(noMonth)).toBe("$40.00 all time");
  });

  it("tone: orange below $5 left, neutral at exactly $5, red at zero or below or when disabled", () => {
    const tone = (over: Record<string, unknown>) => toneForBalance(parse({ data: capped(over) }));
    expect(tone({ limit_remaining: 5 })).toBe("neutral");
    expect(tone({ limit_remaining: 4.99 })).toBe("warning");
    expect(tone({ limit_remaining: 0.01 })).toBe("warning");
    expect(tone({ limit_remaining: 0 })).toBe("failure");
    expect(tone({ limit_remaining: -1 })).toBe("failure");
    expect(tone({ disabled: true })).toBe("failure");
    expect(toneForBalance(parse({ data: { limit_remaining: null, usage: 1, disabled: true } }))).toBe("failure");
  });

  it("an out-of-credit key is unavailable but still a real reading", () => {
    const balance = parse({ data: capped({ limit_remaining: 0 }) });
    expect(balance.isAvailable).toBe(false);
    expect(formatBalance(balance)).toBe("$0.00 left");
    expect(OUT_OF_CREDIT).toBe("Out of credit");
  });
});
