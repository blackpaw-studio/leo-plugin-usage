import { describe, expect, it } from "vitest";
import { createPlugin } from "../src/plugin";
import { CLAUDE_URL, CODEX_URL, DEEPSEEK_URL } from "../src/poller";
import type { ApiKeyHandle, GroupNode, Handle } from "../src/api";
import type { SlotID } from "../sdk/leo";
import claudeFull from "./fixtures/claude-full.json";
import claudePartial from "./fixtures/claude-partial.json";
import codexFull from "./fixtures/codex-full.json";
import { createStubLeo } from "./stubLeo";

const SECTION: SlotID = { kind: "section", id: "usage" };
const SHOW: SlotID = { kind: "palette", commandID: "show" };

const work: Handle = { id: "c1", kind: "claude-code", label: ".claude-work", path: "~/.claude-work" };
const home: Handle = { id: "c2", kind: "claude-code", label: ".claude", path: "~/.claude" };
const old: Handle = { id: "c3", kind: "claude-code", label: ".claude-old", path: "~/.claude-old" };
const codex: Handle = { id: "x1", kind: "codex", label: ".codex", path: "~/.codex" };

const boot = () => {
  const stub = createStubLeo();
  createPlugin(stub.leo, stub.clock);
  return stub;
};

const groupsOf = (tree: unknown): GroupNode[] => (Array.isArray(tree) ? tree : [tree]).filter((n) => n?.type === "Group");
/** Lets queued microtasks (a fire-and-forget refresh pass) finish. */
const flush = async (): Promise<void> => {
  for (let i = 0; i < 50; i += 1) await Promise.resolve();
};
const json = (tree: unknown): string => JSON.stringify(tree, null, 2) + "\n";

describe("sidebar", () => {
  it("shows the empty state with add actions before any account is granted", async () => {
    const stub = boot();
    await stub.emit("activate", SECTION);
    expect(stub.lastRender(SECTION)).toMatchObject({ type: "EmptyState" });
  });

  it("renders 3 Claude + 1 Codex accounts (sidebar tree fixture)", async () => {
    const stub = boot();
    stub.setCredentials([work, home, old, codex]);
    // One claude route cannot serve three accounts differently, so use the credential-agnostic URL in order.
    stub.route("GET", CLAUDE_URL, { body: claudeFull }, { body: claudePartial }, { status: 401 });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    const tree = stub.lastRender(SECTION);
    expect(groupsOf(tree).map((g) => g.title)).toEqual(["claude-work", "claude", "claude-old", "codex"]);
    await expect(json(tree)).toMatchFileSnapshot("./fixtures/trees/sidebar.json");
  });

  it("re-polls every five minutes and redraws", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    const before = stub.rendersFor(SECTION).length;
    await stub.tick(300);
    expect(stub.fetches).toHaveLength(2);
    expect(stub.rendersFor(SECTION).length).toBeGreaterThan(before);
  });
});

describe("Show Account Usage", () => {
  it("renders every window for all accounts (full tree fixture)", async () => {
    const stub = boot();
    stub.setCredentials([work, home, old, codex]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull }, { body: claudePartial }, { status: 401 });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    await stub.emit("command", "show", SHOW);
    const tree = stub.lastRender(SHOW);
    expect(groupsOf(tree)[0].children.filter((c) => c.type === "Meter")).toHaveLength(4);
    await expect(json(tree)).toMatchFileSnapshot("./fixtures/trees/full.json");
  });

  it("keeps the palette page live when state changes", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    await stub.emit("command", "show", SHOW);
    const before = stub.rendersFor(SHOW).length;
    await stub.tick(300);
    expect(stub.rendersFor(SHOW).length).toBeGreaterThan(before);
  });
});

describe("adding accounts", () => {
  it.each([
    ["add-claude", "claude-code", work, CLAUDE_URL, claudeFull],
    ["add-codex", "codex", codex, CODEX_URL, codexFull],
  ] as const)("%s command asks the host synchronously, then polls the new account", async (command, kind, handle, url, body) => {
    const stub = boot();
    stub.queueAdd(kind, handle);
    stub.route("GET", url, { body });
    await stub.emit("activate", SECTION);
    await stub.emit("command", command, { kind: "palette", commandID: command });
    expect(stub.credentialCalls).toContain("add:" + kind); // the stub rejects gestureRequired after any await
    expect(stub.fetches.map((f) => f.credential)).toEqual([handle.id]);
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual([handle.label.replace(/^\./, "")]);
  });

  it("the sidebar's Add Account callbacks also add synchronously", async () => {
    const stub = boot();
    stub.queueAdd("codex", codex);
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "add", { kind: "codex" });
    expect(stub.credentialCalls).toContain("add:codex");
    expect(groupsOf(stub.lastRender(SECTION))).toHaveLength(1);
  });

  it("a cancelled panel changes nothing and says so in the palette", async () => {
    const stub = boot();
    stub.queueAdd("claude-code", null);
    await stub.emit("activate", SECTION);
    const slot: SlotID = { kind: "palette", commandID: "add-claude" };
    await stub.emit("command", "add-claude", slot);
    expect(stub.fetches).toHaveLength(0);
    expect(stub.lastRender(slot)).toMatchObject({ type: "EmptyState", title: "No account added" });
  });

  it("ignores a malformed add payload without calling the host", async () => {
    const stub = boot();
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "add", { kind: "bogus" });
    expect(stub.credentialCalls.filter((c) => c.startsWith("add"))).toEqual([]);
  });
});

describe("adding a DeepSeek key", () => {
  const key: ApiKeyHandle = { id: "d1", kind: "api-key", provider: "deepseek", name: "DeepSeek" };
  const balance = { is_available: true, balance_infos: [{ currency: "USD", total_balance: "12.40", granted_balance: "2.40", topped_up_balance: "10.00" }] };

  it.each([
    ["the add-deepseek command", (stub: ReturnType<typeof boot>) => stub.emit("command", "add-deepseek", { kind: "palette", commandID: "add-deepseek" })],
    ["the sidebar's Add DeepSeek Key callback", (stub: ReturnType<typeof boot>) => stub.emit("callback", "add", { kind: "api-key", provider: "deepseek" })],
  ])("%s asks the host synchronously for an api-key, then polls the balance", async (_name, run) => {
    const stub = boot();
    stub.queueAddApiKey("deepseek", key);
    stub.route("GET", DEEPSEEK_URL, { body: balance });
    await stub.emit("activate", SECTION);
    await run(stub);
    expect(stub.credentialCalls).toContain("add:api-key:deepseek"); // the stub rejects gestureRequired after any await
    expect(stub.fetches.map((f) => [f.url, f.credential])).toEqual([[DEEPSEEK_URL, "d1"]]);
    expect(groupsOf(stub.lastRender(SECTION))).toMatchObject([{ title: "DeepSeek", subtitle: "$12.40 left" }]);
  });

  it("confirms in the palette, and a cancelled sheet changes nothing", async () => {
    const stub = boot();
    stub.queueAddApiKey("deepseek", key, null);
    stub.route("GET", DEEPSEEK_URL, { body: balance });
    await stub.emit("activate", SECTION);
    const slot: SlotID = { kind: "palette", commandID: "add-deepseek" };
    await stub.emit("command", "add-deepseek", slot);
    expect(stub.lastRender(slot)).toMatchObject({ type: "EmptyState", title: "Added DeepSeek" });
    stub.setCredentials([]);
    const cancelled: SlotID = { kind: "palette", commandID: "add-deepseek-2" };
    await stub.emit("command", "add-deepseek", cancelled);
    expect(stub.lastRender(cancelled)).toMatchObject({ title: "No account added" });
  });

  it("ignores an add payload naming a provider the plugin does not know", async () => {
    const stub = boot();
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "add", { kind: "api-key", provider: "mystery" });
    await stub.emit("callback", "add", { kind: "api-key" });
    expect(stub.credentialCalls.filter((c) => c.startsWith("add"))).toEqual([]);
  });

  it("removing the key removes the account", async () => {
    const stub = boot();
    stub.setCredentials([key]);
    stub.route("GET", DEEPSEEK_URL, { body: balance });
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "remove", { id: "d1" });
    expect(stub.credentialCalls).toContain("remove:d1");
    expect(groupsOf(stub.lastRender(SECTION))).toHaveLength(0);
  });
});

describe("account actions", () => {
  const withLocked = async () => {
    const stub = boot();
    stub.setCredentials([work]);
    stub.route("GET", CLAUDE_URL, { reject: "credentialNeedsAuthorization" }, { body: claudeFull });
    await stub.emit("activate", SECTION);
    return stub;
  };

  it("shows Locked, and Grant Access calls authorize synchronously then retries", async () => {
    const stub = await withLocked();
    expect(groupsOf(stub.lastRender(SECTION))[0].accessory).toMatchObject({ text: "Locked" });
    await stub.emit("callback", "authorize", { id: "c1" });
    expect(stub.credentialCalls).toContain("authorize:c1");
    expect(groupsOf(stub.lastRender(SECTION))[0].accessory).toBeUndefined();
  });

  it("a refused authorization is logged and the account stays locked", async () => {
    const stub = await withLocked();
    stub.failAuthorize("gestureRequired");
    await stub.emit("callback", "authorize", { id: "c1" });
    expect(stub.logs.some((l) => l.level === "error" && l.message.includes("gestureRequired"))).toBe(true);
    expect(groupsOf(stub.lastRender(SECTION))[0].accessory).toMatchObject({ text: "Locked" });
  });

  it("Refresh Usage never bypasses a 429 backoff", async () => {
    const stub = boot();
    stub.setCredentials([work]);
    stub.route("GET", CLAUDE_URL, { status: 429 }, { body: claudeFull });
    await stub.emit("activate", SECTION);
    await stub.emit("command", "refresh", { kind: "palette", commandID: "refresh" });
    expect(stub.fetches).toHaveLength(1);
  });

  it("an account's Refresh action bypasses its backoff, once per minute", async () => {
    const stub = boot();
    stub.setCredentials([work, codex]);
    stub.route("GET", CLAUDE_URL, { status: 429 }, { body: claudeFull });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    const refresh = groupsOf(stub.lastRender(SECTION))[0].actions?.find((a) => a.title === "Refresh");
    if (refresh?.type !== "callback") throw new Error("no Refresh callback");
    await stub.emit("callback", refresh.id, refresh.payload ?? null);
    expect(stub.fetches.map((f) => f.credential)).toEqual(["c1", "x1", "c1"]); // codex is fresh, so it was left alone
    expect(groupsOf(stub.lastRender(SECTION))[0].accessory).toBeUndefined();
    await stub.emit("callback", refresh.id, refresh.payload ?? null);
    expect(stub.fetches).toHaveLength(3);
  });

  it("shows when a rate-limited account will retry", async () => {
    const stub = boot();
    stub.setCredentials([work]);
    stub.route("GET", CLAUDE_URL, { status: 429, headers: { "Retry-After": "600" } });
    await stub.emit("activate", SECTION);
    expect(groupsOf(stub.lastRender(SECTION))[0].subtitle).toBe("Rate limited · retrying at 7:10 AM");
  });

  it("Remove drops the grant and the account", async () => {
    const stub = boot();
    stub.setCredentials([work, codex]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "remove", { id: "c1" });
    expect(stub.credentialCalls).toContain("remove:c1");
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual(["codex"]);
  });

  it("the sidebar's Remove Account action removes the grant, re-syncs, and the account disappears", async () => {
    const stub = boot();
    stub.setCredentials([work, codex]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    const action = groupsOf(stub.lastRender(SECTION))[0].actions?.find((a) => a.title === "Remove Account");
    if (action?.type !== "callback") throw new Error("no Remove Account callback");
    await stub.emit("callback", action.id, action.payload ?? null);
    expect(stub.credentialCalls).toContain("remove:c1");
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual(["codex"]);
    expect(JSON.parse(stub.secretStore.get("state") ?? "{}").order).toEqual(["x1"]);
  });

  it("Rename submits the form value as the account's label", async () => {
    const stub = boot();
    stub.setCredentials([work]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "rename", { formId: "rename", values: { label: "Work" }, payload: { id: "c1" } });
    expect(groupsOf(stub.lastRender(SECTION))[0].title).toBe("Work");
  });
});

describe("adding an account", () => {
  it("fetches only the new account", async () => {
    const stub = boot();
    stub.setCredentials([work, home, codex]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    expect(stub.fetches).toHaveLength(3);
    stub.queueAdd("claude-code", old);
    await stub.emit("callback", "add", { kind: "claude-code" });
    expect(stub.fetches.map((f) => f.credential)).toEqual(["c1", "c2", "x1", "c3"]);
    expect(groupsOf(stub.lastRender(SECTION))).toHaveLength(4);
  });
});

describe("startup recovery", () => {
  it("a failed first start is retried by the next activate, with one timer only", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    stub.failNextList("host not ready");
    await stub.emit("activate", SECTION);
    expect(stub.logs.some((l) => l.level === "error" && l.message.includes("host not ready"))).toBe(true);
    expect(stub.fetches).toHaveLength(0);
    await stub.emit("activate", SECTION);
    expect(stub.fetches).toHaveLength(1);
    await stub.tick(300);
    expect(stub.fetches).toHaveLength(2); // a single timer, not one per attempt
  });

  it("the poll timer is registered even when the first pass fails, and recovers on its tick", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    stub.failNextList("host not ready");
    await stub.emit("activate", SECTION);
    await stub.tick(300);
    expect(stub.fetches).toHaveLength(1);
    expect(groupsOf(stub.lastRender(SECTION))).toHaveLength(1);
  });
});

describe("credentialsChanged", () => {
  const showSlot = SHOW;

  it("a removal drops the account from both trees and the store with no timer tick", async () => {
    const stub = boot();
    stub.setCredentials([work, codex]);
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    stub.route("GET", CODEX_URL, { body: codexFull });
    await stub.emit("activate", SECTION);
    await stub.emit("command", "show", showSlot);
    stub.setCredentials([codex]); // removed from Settings
    await stub.emit("credentialsChanged");
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual(["codex"]);
    expect(groupsOf(stub.lastRender(showSlot)).map((g) => g.title)).toEqual(["codex"]);
    const stored = JSON.parse(stub.secretStore.get("state") ?? "{}");
    expect(stored.order).toEqual(["x1"]);
    expect(Object.keys(stored.snapshots)).toEqual(["x1"]);
  });

  it("an addition shows Loading and then fetches right away", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    await stub.emit("activate", SECTION);
    const before = stub.rendersFor(SECTION).length;
    stub.setCredentials([codex, work]);
    await stub.emit("credentialsChanged");
    await flush(); // the refresh for the new account is queued, not awaited by the handler
    const renders = stub.rendersFor(SECTION).slice(before).map((r) => JSON.stringify(r));
    expect(renders.some((r) => r.includes("Loading…"))).toBe(true);
    expect(stub.fetches.filter((f) => f.credential === "c1")).toHaveLength(1);
    expect(JSON.stringify(stub.lastRender(SECTION))).not.toContain("Loading…");
  });

  it("never overlaps requests with an in-flight pass", async () => {
    const stub = boot();
    stub.setCredentials([codex]);
    stub.route("GET", CODEX_URL, { body: codexFull });
    stub.route("GET", CLAUDE_URL, { body: claudeFull });
    const activating = stub.emit("activate", SECTION);
    stub.setCredentials([codex, work]);
    await Promise.all([activating, stub.emit("credentialsChanged")]);
    expect(stub.maxInFlight).toBe(1);
    expect(stub.fetches.some((f) => f.credential === "c1")).toBe(true);
  });
});

describe("empty state", () => {
  it("carries both add actions, and clicking each calls credentials.add synchronously", async () => {
    for (const [title, kind, handle, url, body] of [
      ["Add Claude Account…", "claude-code", work, CLAUDE_URL, claudeFull],
      ["Add Codex Account…", "codex", codex, CODEX_URL, codexFull],
    ] as const) {
      const stub = boot();
      await stub.emit("activate", SECTION);
      const tree = stub.lastRender(SECTION) as { type: string; actions?: Array<{ type: string; id: string; title: string; payload?: unknown }> };
      expect(tree.type).toBe("EmptyState");
      expect((tree.actions ?? []).map((a) => a.title)).toEqual(["Add Claude Account…", "Add Codex Account…", "Add DeepSeek Key…", "Add OpenRouter Key…", "Add Kimi Key…", "Add Kimi (China) Key…"]);
      const action = tree.actions?.find((a) => a.title === title);
      expect(action?.type).toBe("callback");
      stub.queueAdd(kind, handle);
      stub.route("GET", url, { body });
      await stub.emit("callback", action?.id ?? "", (action?.payload ?? null) as never); // stub rejects gestureRequired after any await
      expect(stub.credentialCalls).toContain("add:" + kind);
      expect(groupsOf(stub.lastRender(SECTION))).toHaveLength(1);
    }
  });
});

describe("credentialsChanged while a fetch is stalled", () => {
  it("a removal drops the account from both trees right away, without waiting on the network", async () => {
    const stub = boot();
    stub.setCredentials([work, codex]);
    stub.route("GET", CLAUDE_URL, { hang: true });
    stub.route("GET", CODEX_URL, { body: codexFull });
    void stub.emit("activate", SECTION); // its first pass stalls on work's fetch
    void stub.emit("command", "show", SHOW);
    await flush();
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual(["claude-work", "codex"]);
    stub.setCredentials([codex]);
    void stub.emit("credentialsChanged"); // not awaited: it must not depend on the stalled fetch
    await flush();
    expect(groupsOf(stub.lastRender(SECTION)).map((g) => g.title)).toEqual(["codex"]);
    expect(groupsOf(stub.lastRender(SHOW)).map((g) => g.title)).toEqual(["codex"]);
    expect(stub.maxInFlight).toBe(1);
  });
});
