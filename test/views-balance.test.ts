import { describe, expect, it } from "vitest";
import type { GroupNode } from "../src/api";
import type { Balance } from "../src/parse/deepseek";
import type { Account } from "../src/poller";
import { KEY_REJECTED } from "../src/state";
import { fullRoot, sidebarRoot } from "../src/views";

const NOW = Date.UTC(2026, 0, 1, 12, 0, 0);
const usd = (total: number): Balance => ({ isAvailable: true, infos: [{ currency: "USD", total, granted: 2.4, toppedUp: total - 2.4 }] });

const ds = (over: Partial<Account["state"]> = {}): Account => ({
  handle: { id: "d1", kind: "api-key", provider: "deepseek", name: "DeepSeek" },
  label: "DeepSeek",
  state: { status: "ok", windows: [], balance: usd(12.4), updatedAtMs: NOW - 3 * 60_000, ...over },
});
const claude: Account = {
  handle: { id: "c1", kind: "claude-code", label: ".claude", path: "~/.claude" },
  label: "claude",
  state: { status: "ok", windows: [{ key: "session", label: "Session", percent: 99, resetsAtMs: NOW + 3_600_000 }], updatedAtMs: NOW },
};

const groups = (root: unknown): GroupNode[] => (Array.isArray(root) ? root : [root]).filter((n): n is GroupNode => n.type === "Group");
const sidebar = (a: Account): GroupNode => groups(sidebarRoot([a], NOW))[0];
const full = (a: Account): GroupNode => groups(fullRoot([a], NOW))[0];

describe("balance account in the sidebar", () => {
  it("shows icon, name and one balance line, with no meter", () => {
    const g = sidebar(ds());
    expect(g).toMatchObject({ title: "DeepSeek", sfSymbol: "network", subtitle: "$12.40 left", children: [] });
    expect(g.accessory).toBeUndefined();
  });

  it("joins several currencies on the one line", () => {
    const balance: Balance = { isAvailable: true, infos: [{ currency: "USD", total: 10 }, { currency: "CNY", total: 70 }] };
    expect(sidebar(ds({ balance })).subtitle).toBe("$10.00 left · ¥70.00 left");
  });

  it("flags a low balance in warning and an empty one as Out of credit in failure", () => {
    expect(sidebar(ds({ balance: usd(4.5) })).accessory).toMatchObject({ color: "warning" });
    const out = sidebar(ds({ balance: { isAvailable: false, infos: [] } }));
    expect(out.accessory).toMatchObject({ text: "Out of credit", color: "failure" });
    expect(out.subtitle).toBe("Out of credit");
  });

  it("shows the key rejection copy on a 401 and offers no sign-in command", () => {
    const g = sidebar(ds({ status: "expired", balance: undefined }));
    expect(g.subtitle).toBe(KEY_REJECTED);
    expect(JSON.stringify(g.actions)).not.toContain("Sign-in");
  });

  it("goes stale with the old balance and a clock", () => {
    const g = sidebar(ds({ status: "stale", message: "HTTP 500" }));
    expect(g.subtitle).toBe("$12.40 left");
    expect(g.accessory).toMatchObject({ sfSymbol: "clock", text: "3m ago" });
  });

  it("offers Refresh, Remove, and the Add actions including DeepSeek", () => {
    const titles = (sidebar(ds()).actions ?? []).map((a) => a.title);
    expect(titles).toEqual(["Refresh", "Add Claude Account…", "Add Codex Account…", "Add DeepSeek Key…", "Remove Account"]);
    expect(JSON.stringify(sidebar(ds()).actions)).toContain('"provider":"deepseek"');
  });

  it("is ignored by the header's highest-usage summary", () => {
    const only = sidebarRoot([ds({ balance: usd(0.5) })], NOW);
    expect((only as unknown[]).some((n) => (n as { type: string }).type === "Accessory")).toBe(false);
    const mixed = sidebarRoot([ds(), claude], NOW) as Array<{ type: string; text?: string }>;
    expect(mixed[0]).toMatchObject({ type: "Accessory", text: "99%" });
  });
});

describe("balance account in the full view", () => {
  it("leads with the total and puts granted and topped-up on a second line", () => {
    const g = full(ds());
    expect(g.subtitle).toContain("$12.40 left");
    expect(g.subtitle).toContain("Updated 3m ago");
    expect(g.children).toEqual([{ type: "Text", runs: [{ text: "granted $2.40 · topped up $10.00", tone: "secondary" }] }]);
  });

  it("has no breakdown line when the API reported none", () => {
    expect(full(ds({ balance: { isAvailable: true, infos: [{ currency: "USD", total: 3 }] } })).children).toEqual([]);
  });

  it("shows the rejection copy and retry state like other accounts", () => {
    expect(full(ds({ status: "expired", balance: undefined })).subtitle).toContain(KEY_REJECTED);
    const limited = full(ds({ status: "stale", message: "Rate limited", nextAttemptAtMs: NOW + 5 * 60_000 }));
    expect(limited.subtitle).toContain("$12.40 left");
    expect(limited.subtitle).toContain("Rate limited · retrying at");
  });
});

describe("usage accounts are unchanged", () => {
  it("keeps the 5h and 7d inline meters for Claude", () => {
    const g = sidebar(claude);
    expect(g.children.map((c) => (c as { label: string }).label)).toEqual(["5h", "7d"]);
  });
});
