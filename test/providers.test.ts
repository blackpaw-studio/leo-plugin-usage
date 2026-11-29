import { describe, expect, it } from "vitest";
import manifest from "../leo-plugin.json";
import type { ApiKeyHandle } from "../src/api";
import { createPlugin } from "../src/plugin";
import { KIMI_CN_URL, KIMI_URL, OPENROUTER_URL, createPoller } from "../src/poller";
import { PROVIDERS } from "../src/providers";
import { reduce, initialState } from "../src/state";
import { emptyPersisted, loadPersisted, savePersisted } from "../src/store";
import { createStubLeo } from "./stubLeo";
import type { SlotID } from "../sdk/leo";

const SECTION: SlotID = { kind: "section", id: "usage" };
const NEW = [
  { id: "openrouter", label: "OpenRouter", host: "openrouter.ai", command: "add-openrouter", title: "Add OpenRouter Key…", url: OPENROUTER_URL, body: { data: { limit: 20, limit_remaining: 12.4, usage: 7.6 } }, line: "$12.40 left" },
  { id: "kimi", label: "Kimi", host: "api.moonshot.ai", command: "add-kimi", title: "Add Kimi Key…", url: KIMI_URL, body: { code: 0, status: true, data: { available_balance: 49.59, voucher_balance: 46.59, cash_balance: 3 } }, line: "$49.59 left" },
  { id: "kimi-cn", label: "Kimi (China)", host: "api.moonshot.cn", command: "add-kimi-cn", title: "Add Kimi (China) Key…", url: KIMI_CN_URL, body: { code: 0, status: true, data: { available_balance: 49.59, voucher_balance: 46.59, cash_balance: 3 } }, line: "¥49.59 left" },
] as const;

describe("manifest", () => {
  it("lists exactly the providers' hosts and credentials, and an add command each", () => {
    expect(manifest.permissions.network).toEqual(["api.anthropic.com", "chatgpt.com", ...PROVIDERS.map((p) => p.host)]);
    expect(manifest.permissions.network).toEqual(expect.arrayContaining(["openrouter.ai", "api.moonshot.ai", "api.moonshot.cn"]));
    expect(manifest.permissions.credentials).toEqual(["claude-code", "codex", ...PROVIDERS.map((p) => ({ kind: "api-key", provider: p.id, label: p.label, host: p.host }))]);
    for (const n of NEW) {
      expect(manifest.contributes.commands).toContainEqual({ id: n.command, title: n.title, sfSymbol: "key" });
    }
  });
});

describe.each(NEW)("$label key", (n) => {
  const key: ApiKeyHandle = { id: "k1", kind: "api-key", provider: n.id, name: n.label };

  it("is added by its command with credentials.add('api-key', {provider}) first, and polled at its URL", async () => {
    const stub = createStubLeo();
    createPlugin(stub.leo, stub.clock);
    stub.queueAddApiKey(n.id, key);
    stub.route("GET", n.url, { body: n.body });
    await stub.emit("activate", SECTION);
    await stub.emit("command", n.command, { kind: "palette", commandID: n.command });
    expect(stub.credentialCalls).toContain("add:api-key:" + n.id);
    expect(stub.fetches.map((f) => [f.url, f.credential])).toEqual([[n.url, "k1"]]);
    const tree = stub.lastRender(SECTION) as Array<{ type: string; title?: string; subtitle?: string }>;
    expect(tree.filter((x) => x.type === "Group")).toMatchObject([{ title: n.label, subtitle: n.line }]);
  });

  it("the sidebar's add callback works for it too", async () => {
    const stub = createStubLeo();
    createPlugin(stub.leo, stub.clock);
    stub.queueAddApiKey(n.id, key);
    stub.route("GET", n.url, { body: n.body });
    await stub.emit("activate", SECTION);
    await stub.emit("callback", "add", { kind: "api-key", provider: n.id });
    expect(stub.credentialCalls).toContain("add:api-key:" + n.id);
  });

  it("a 401 reads 'Key rejected'", async () => {
    const stub = createStubLeo();
    stub.setCredentials([key]);
    stub.route("GET", n.url, { status: 401, body: {} });
    const poller = createPoller(stub.leo, stub.clock, () => undefined);
    await poller.sync();
    await poller.refresh();
    expect(poller.accounts()[0].state.status).toBe("expired");
  });
});

describe("the empty state", () => {
  it("offers every provider after Claude and Codex", async () => {
    const stub = createStubLeo();
    createPlugin(stub.leo, stub.clock);
    await stub.emit("activate", SECTION);
    const tree = stub.lastRender(SECTION) as { actions: Array<{ title: string }> };
    expect(tree.actions.map((a) => a.title)).toEqual(["Add Claude Account…", "Add Codex Account…", "Add DeepSeek Key…", ...NEW.map((n) => n.title)]);
  });
});

describe("a view-based balance", () => {
  const parsed = PROVIDERS.find((p) => p.id === "kimi")!.parse({ code: 0, data: { available_balance: 49.59, voucher_balance: 46.59, cash_balance: 3 } })!;

  it("is a good reading although it has no per-currency infos", () => {
    expect(reduce(initialState(), { kind: "balance", balance: parsed }, 1)).toMatchObject({ status: "ok", balance: parsed });
  });

  it("survives a restart and drops a malformed view", async () => {
    const { leo } = createStubLeo();
    await savePersisted(leo, { ...emptyPersisted(), order: ["a"], snapshots: { a: { windows: [], balance: parsed, updatedAtMs: 7 } } });
    expect((await loadPersisted(leo)).snapshots.a.balance).toEqual(parsed);
    await leo.secrets.set("state", JSON.stringify({ snapshots: { b: { windows: [], updatedAtMs: 1, balance: { isAvailable: true, infos: [], view: { headline: 5, tone: "neutral" } } } } }));
    expect((await loadPersisted(leo)).snapshots.b).toEqual({ windows: [], updatedAtMs: 1 });
  });
});
