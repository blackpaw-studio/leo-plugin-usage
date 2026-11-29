import type { CallbackResult, JSONValue, SlotID } from "../sdk/leo";
import type { CredentialKind, Handle, LeoV2, UsageRoot } from "./api";
import type { Clock } from "./clock";
import { createPoller } from "./poller";
import { PROVIDERS as BALANCE_PROVIDERS } from "./providers";
import { CALLBACKS, fullRoot, sidebarRoot } from "./views";

export const SECTION_ID = "usage";
export const COMMANDS = {
  show: "show",
  addClaude: "add-claude",
  addCodex: "add-codex",
  refresh: "refresh",
} as const;

const KINDS: readonly CredentialKind[] = ["claude-code", "codex"];
/** What `credentials.add` is asked for: a usage account kind, or an API key for one of the manifest's providers. */
type AddRequest = { kind: CredentialKind } | { kind: "api-key"; provider: string };

const PROVIDER_IDS: readonly string[] = BALANCE_PROVIDERS.map((p) => p.id);

const isObj = (v: unknown): v is { [key: string]: JSONValue } => typeof v === "object" && v !== null && !Array.isArray(v);
const asKind = (v: unknown): CredentialKind | null => KINDS.find((k) => k === v) ?? null;
const asRequest = (body: { [key: string]: JSONValue }): AddRequest | null => {
  if (body.kind === "api-key") return PROVIDER_IDS.find((p) => p === body.provider) !== undefined ? { kind: "api-key", provider: String(body.provider) } : null;
  const kind = asKind(body.kind);
  return kind ? { kind } : null;
};
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

const note = (title: string, message?: string, sfSymbol?: string): UsageRoot => ({
  type: "EmptyState",
  title,
  ...(message !== undefined ? { message } : {}),
  ...(sfSymbol !== undefined ? { sfSymbol } : {}),
});

export function createPlugin(leo: LeoV2, clock: Clock): void {
  const sections = new Map<string, SlotID>();
  let showSlot: SlotID | null = null;
  let started: Promise<void> | null = null;
  let initialized: Promise<void> | null = null;

  const draw = (): void => {
    const accounts = poller.accounts();
    sections.forEach((slot) => leo.render(slot, sidebarRoot(accounts, clock.now())));
    if (showSlot) leo.render(showSlot, fullRoot(accounts, clock.now()));
  };

  const poller = createPoller(leo, clock, draw);

  /** Local setup only (timer + first grant sync). Never waits on the network. */
  const ready = (): Promise<void> => {
    initialized = initialized ?? poller.init().catch((e: unknown) => {
      initialized = null; // a rejected init must not stick; the next event retries
      throw e;
    });
    return initialized;
  };

  /** ready + the first network pass. */
  const start = (): Promise<void> => {
    started = started ?? ready().then(() => poller.refresh()).catch((e: unknown) => {
      started = null;
      throw e;
    });
    return started;
  };

  const safely =
    <A extends unknown[], R>(what: string, fn: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R | undefined> => {
      try {
        return await fn(...args);
      } catch (e) {
        leo.log("error", what + " failed: " + (e instanceof Error ? e.message : String(e)));
        return undefined;
      }
    };

  const added = (handle: Handle): UsageRoot =>
    handle.kind === "api-key" ? note("Added " + handle.name, "API key", "checkmark.circle.fill") : note("Added " + handle.label, handle.path, "checkmark.circle.fill");

  /** Gesture-only: `credentials.add` must be the first host call, before any await. */
  const addAccount = async (request: AddRequest, slot?: SlotID): Promise<void> => {
    const pending: Promise<Handle | null> = request.kind === "api-key" ? leo.credentials.add("api-key", { provider: request.provider }) : leo.credentials.add(request.kind);
    const handle = await pending;
    if (slot?.kind === "palette") {
      leo.render(slot, handle ? added(handle) : note("No account added", undefined, "xmark.circle"));
    }
    if (!handle) return;
    await poller.sync();
    await poller.refresh({ ids: [handle.id] });
  };

  /** Gesture-only, like add. */
  const authorize = async (id: string): Promise<void> => {
    const pending = leo.credentials.authorize(id);
    await pending;
    await poller.refresh({ ids: [id] });
  };

  const activate = async (slot?: SlotID): Promise<void> => {
    if (slot?.kind === "section" && slot.id === SECTION_ID) sections.set(JSON.stringify(slot), slot);
    await start();
    draw();
  };

  const command = (id: string, slot?: SlotID): Promise<void> => {
    switch (id) {
      case COMMANDS.addClaude:
        return addAccount({ kind: "claude-code" }, slot);
      case COMMANDS.addCodex:
        return addAccount({ kind: "codex" }, slot);
      case COMMANDS.show:
        return showUsage(slot);
      case COMMANDS.refresh:
        return refreshNow(slot);
      default: {
        const provider = BALANCE_PROVIDERS.find((p) => p.command === id);
        return provider ? addAccount({ kind: "api-key", provider: provider.id }, slot) : Promise.resolve();
      }
    }
  };

  const showUsage = async (slot?: SlotID): Promise<void> => {
    if (slot?.kind === "palette") showSlot = slot;
    await start();
    draw();
  };

  const refreshNow = async (slot?: SlotID): Promise<void> => {
    await start();
    await poller.refresh({ manual: true }); // a manual pass still waits out every account's backoff
    if (slot?.kind === "palette") leo.render(slot, note("Usage refreshed", undefined, "checkmark.circle.fill"));
  };

  /** The account's own Refresh action: the only way past a backoff, once a minute per account. */
  const refreshAccount = async (id: string): Promise<void> => {
    await start();
    await poller.refresh({ ids: [id], manual: true, bypassBackoff: [id] });
  };

  const callbackHandler = (id: string, payload: JSONValue): Promise<CallbackResult> => {
    const body = isObj(payload) ? payload : {};
    switch (id) {
      case CALLBACKS.add: {
        const request = asRequest(body);
        return request ? addAccount(request).then(() => null) : Promise.resolve(null);
      }
      case CALLBACKS.authorize: {
        const target = str(body.id);
        return target ? authorize(target).then(() => null) : Promise.resolve(null);
      }
      case CALLBACKS.refresh: {
        const target = str(body.id);
        return (target ? refreshAccount(target) : refreshNow()).then(() => null);
      }
      case CALLBACKS.remove: {
        const target = str(body.id);
        return target ? removeAccount(target).then(() => null) : Promise.resolve(null);
      }
      case CALLBACKS.rename: {
        const inner = isObj(body.payload) ? body.payload : {};
        const target = str(inner.id);
        const values = isObj(body.values) ? body.values : {};
        const label = str(values.label);
        return target && label !== null ? poller.rename(target, label).then(() => null) : Promise.resolve(null);
      }
      default:
        return Promise.resolve(null);
    }
  };

  const removeAccount = async (id: string): Promise<void> => {
    await leo.credentials.remove(id);
    await poller.sync();
  };

  /** Grants changed (e.g. removed in Settings): reconcile now, fetch new accounts through the queued pass. */
  const credentialsChanged = async (): Promise<void> => {
    await ready();
    await poller.sync(); // reconciles and redraws now
    // Fetch newly added accounts through the queued pass, but don't hold the reconcile path on the network.
    void poller.refresh().catch((e: unknown) => leo.log("error", "refresh failed: " + (e instanceof Error ? e.message : String(e))));
  };

  leo.on("credentialsChanged", safely("credentialsChanged", credentialsChanged));
  leo.on("activate", safely("activate", activate));
  leo.on("command", safely("command", command));
  leo.on("callback", safely("callback", callbackHandler));
}
