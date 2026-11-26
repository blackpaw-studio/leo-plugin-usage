import { describe, expect, it } from "vitest";
import { FAILURE_BACKOFF_MS } from "../src/retry";
import { OFFLINE, hasData, initialState, isDue, reduce } from "../src/state";
import type { Balance } from "../src/parse/deepseek";
import type { UsageWindow } from "../src/window";

const NOW = 1_000_000;
const w: UsageWindow[] = [{ key: "session", label: "Session", percent: 40 }];

describe("account state reducer", () => {
  it("starts loading with no data", () => {
    expect(initialState()).toMatchObject({ status: "loading", windows: [] });
  });

  it("ok replaces windows and stamps the update time", () => {
    const s = reduce(initialState(), { kind: "ok", windows: w }, NOW);
    expect(s).toMatchObject({ status: "ok", windows: w, updatedAtMs: NOW });
  });

  it("an ok response without windows reads as no usage data", () => {
    const s = reduce(initialState(), { kind: "ok", windows: [] }, NOW);
    expect(s).toMatchObject({ status: "error", message: "No usage data", windows: [] });
  });

  it("a failure after a good fetch goes stale and keeps the last values", () => {
    const good = reduce(initialState(), { kind: "ok", windows: w }, NOW);
    const s = reduce(good, { kind: "failed", message: "HTTP 500" }, NOW + 5);
    expect(s).toMatchObject({ status: "stale", windows: w, updatedAtMs: NOW, message: "HTTP 500" });
  });

  it("a failure with nothing to show is an error", () => {
    expect(reduce(initialState(), { kind: "failed", message: "HTTP 500" }, NOW)).toMatchObject({
      status: "error",
      message: "HTTP 500",
    });
  });

  it("401 is expired and drops values", () => {
    const good = reduce(initialState(), { kind: "ok", windows: w }, NOW);
    expect(reduce(good, { kind: "unauthorized" }, NOW)).toMatchObject({ status: "expired", windows: [] });
  });

  it("an offline machine goes stale with values, backing off like other failures", () => {
    const good = reduce(initialState(), { kind: "ok", windows: w }, NOW);
    expect(reduce(good, { kind: "offline" }, NOW + 5)).toMatchObject({
      status: "stale",
      windows: w,
      message: OFFLINE,
      nextAttemptAtMs: NOW + 5 + FAILURE_BACKOFF_MS,
    });
  });

  it("an offline machine with nothing to show is an error", () => {
    expect(reduce(initialState(), { kind: "offline" }, NOW)).toMatchObject({ status: "error", message: OFFLINE });
  });

  it("credentialNeedsAuthorization is needsAuthorization", () => {
    expect(reduce(initialState(), { kind: "needsAuthorization" }, NOW).status).toBe("needsAuthorization");
  });

  it("a success clears an earlier backoff and message", () => {
    const limited = reduce(initialState(), { kind: "rateLimited" }, NOW);
    const s = reduce(limited, { kind: "ok", windows: w }, NOW + 1);
    expect(s.nextAttemptAtMs).toBeUndefined();
    expect(s.message).toBeUndefined();
  });

  it("429 backs the account off for the stated delay and keeps stale values", () => {
    const good = reduce(initialState(), { kind: "ok", windows: w }, NOW);
    const s = reduce(good, { kind: "rateLimited", retryAfterMs: 120_000 }, NOW + 10);
    expect(s).toMatchObject({ status: "stale", message: "Rate limited", nextAttemptAtMs: NOW + 10 + 120_000 });
    expect(isDue(s, NOW + 10 + 120_000 - 1)).toBe(false);
    expect(isDue(s, NOW + 10 + 120_000)).toBe(true);
  });

  it("consecutive 429s without a delay double the default and a success resets it", () => {
    const first = reduce(initialState(), { kind: "rateLimited" }, NOW);
    const second = reduce(first, { kind: "rateLimited" }, NOW);
    expect([first.nextAttemptAtMs, second.nextAttemptAtMs]).toEqual([NOW + 300_000, NOW + 600_000]);
    const ok = reduce(second, { kind: "ok", windows: w }, NOW);
    expect(reduce(ok, { kind: "rateLimited" }, NOW).nextAttemptAtMs).toBe(NOW + 300_000);
  });

  it("an account with no backoff is always due", () => {
    expect(isDue(initialState(), NOW)).toBe(true);
  });

  describe("balance accounts", () => {
    const balance: Balance = { isAvailable: true, infos: [{ currency: "USD", total: 12.4 }] };

    it("a balance outcome is ok with the balance and no windows", () => {
      const s = reduce(initialState(), { kind: "balance", balance }, NOW);
      expect(s).toMatchObject({ status: "ok", balance, windows: [], updatedAtMs: NOW });
      expect(hasData(s)).toBe(true);
    });

    it("an unavailable account with no balances is still a reading", () => {
      const s = reduce(initialState(), { kind: "balance", balance: { isAvailable: false, infos: [] } }, NOW);
      expect(s).toMatchObject({ status: "ok" });
    });

    it("an available account with no balances reads as no data", () => {
      const s = reduce(initialState(), { kind: "balance", balance: { isAvailable: true, infos: [] } }, NOW);
      expect(s).toMatchObject({ status: "error", message: "No balance data" });
      expect(s.balance).toBeUndefined();
    });

    it("a failure keeps the last balance as stale, with the usual backoff", () => {
      const good = reduce(initialState(), { kind: "balance", balance }, NOW);
      const s = reduce(good, { kind: "failed", message: "HTTP 500" }, NOW + 1);
      expect(s).toMatchObject({ status: "stale", balance, message: "HTTP 500", nextAttemptAtMs: NOW + 1 + FAILURE_BACKOFF_MS });
    });

    it("a 401 drops the balance and backs off", () => {
      const good = reduce(initialState(), { kind: "balance", balance }, NOW);
      const s = reduce(good, { kind: "unauthorized" }, NOW + 1);
      expect(s).toMatchObject({ status: "expired", nextAttemptAtMs: NOW + 1 + FAILURE_BACKOFF_MS });
      expect(s.balance).toBeUndefined();
    });

    it("a 429 keeps the balance stale and doubles like any account", () => {
      const good = reduce(initialState(), { kind: "balance", balance }, NOW);
      const s = reduce(good, { kind: "rateLimited" }, NOW + 1);
      expect(s).toMatchObject({ status: "stale", balance, rateLimitStreak: 1 });
    });
  });
});
