/**
 * Test double for the plugin host bridge (`Leo`, plugins/sdk/leo.d.ts).
 *
 *   const stub = createStubLeo();
 *   stub.route("GET", "https://api.github.com/user", { status: 200, body: { login: "x" } });
 *   createPlugin(stub.leo, stub.clock);          // code under test only sees `stub.leo`
 *   await stub.emit("activate");                 // drive host events
 *   stub.lastRender(slot);                       // inspect what was drawn
 *   await stub.tick(60);                         // advance virtual time, firing timers
 *
 * Behaviour:
 * - render: recorded in `renders` (in order); `rendersFor`/`lastRender` look up by slot.
 *   Slots are compared by their JSON form, so build them with the same key order.
 * - on/emit: handlers per event (including the v2 `credentialsChanged`, which carries no payload); `emit` awaits all of them and returns the first
 *   defined result (the CallbackResult for `callback`).
 * - fetch: routed by "METHOD url" (method upper-cased, default GET). `route(m, url, ...entries)`
 *   queues a sequence: calls consume entries in order and the last one repeats, so
 *   `route("GET", u, ok200, notModified304)` is a 200 followed by 304s. An entry is a
 *   `StubResponse` or `{ reject }` (the promise rejects, like the host's rate limit or a
 *   disallowed host). Unrouted requests reject loudly. Every call lands in `fetches`.
 * - `{ hang: true }` entries never settle (a stalled connection).
 * - host limits: like LeoPluginRateLimiter, a fetch is rejected (never queued) when 4 are already in
 *   flight or 60 were admitted in the last rolling minute. `hostRejections` records each rejection;
 *   `maxInFlight` is the high-water mark. Rejections reject the promise, like the real host.
 * - secrets: backed by the `secretStore` Map.
 * - agents.list: returns a copy of the array set via `setAgents`.
 * - agents.usage: per-agent value set via `setUsage` (default null); `denyUsage` makes it reject.
 * - timer/after: virtual time only. `tick(sec)` advances `clock` and runs due callbacks in
 *   order, awaiting each. Enforces the host's minimums (timer >= 60 s, after >= 1 s).
 *   The host's "after only runs while a slot is visible" rule is not modelled.
 * - credentials (API v2): `add` consumes `queueAdd` picks (null = cancel, default cancel) and records the
 *   handle in the list; `list/remove/authorize` act on that list. Gesture rule: `add` and `authorize` are
 *   gesture-only, so they must be called while a `callback`/`command` handler is running synchronously
 *   (before its first await); otherwise they reject with `gestureRequired`, like the host prelude.
 * - fetch `credential`: recorded on `RecordedFetch`; an unknown id rejects `unknownCredential`.
 * - log: recorded in `logs`.
 */
import type {
  AgentRef,
  AgentSnapshot,
  FetchResponse,
  JSONValue,
  SlotID,
  TimerHandle,
  UsageSnapshot,
} from "../sdk/leo";
import type { AccountHandle, ApiKeyHandle, CredentialKind, EventsV2, Handle, LeoV2, UsageFetchInit, UsageRoot } from "../src/api";
import type { Clock } from "../src/clock";

export interface StubResponse {
  status?: number;
  headers?: Record<string, string>;
  /** Strings go through verbatim; anything else is JSON-stringified. */
  body?: string | JSONValue;
  bodyEncoding?: "utf8" | "base64";
}
export interface StubRejection {
  reject: string;
}
/** The request never completes, like a stalled connection. It holds its in-flight slot forever. */
export interface StubHang {
  hang: true;
}
export type StubEntry = StubResponse | StubRejection | StubHang;

export interface RecordedFetch {
  credential: string | undefined;
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string | undefined;
}
export interface RecordedRender {
  slot: SlotID;
  tree: UsageRoot;
}
export interface RecordedLog {
  level: string;
  message: string;
}

export interface StubClock extends Clock {
  /** Move time forward without firing timers (tick() does both). */
  advance(ms: number): void;
}

export interface StubLeo {
  /** Pass this to the code under test. */
  readonly leo: LeoV2;
  readonly clock: StubClock;
  readonly renders: readonly RecordedRender[];
  readonly fetches: readonly RecordedFetch[];
  readonly logs: readonly RecordedLog[];
  /** Fetches the modelled host refused (over 4 in flight, or over 60 in a rolling minute). */
  readonly hostRejections: readonly string[];
  /** Highest number of fetches in flight at once. */
  readonly maxInFlight: number;
  readonly secretStore: Map<string, string>;
  rendersFor(slot: SlotID): readonly UsageRoot[];
  lastRender(slot: SlotID): UsageRoot | undefined;
  route(method: string, url: string, ...entries: StubEntry[]): void;
  setAgents(agents: readonly AgentSnapshot[]): void;
  /** Set what `leo.agents.usage(agent)` resolves to; `null` is "no data yet", `{}` "harness reports none". */
  setUsage(agent: AgentRef, usage: UsageSnapshot | null): void;
  /** Make `leo.agents.usage` reject, like a missing `agents: ["usage"]` permission. */
  denyUsage(): void;
  /** Every agent `leo.agents.usage` was asked about, in order. */
  readonly usageReads: readonly AgentRef[];
  emit<E extends keyof EventsV2>(event: E, ...args: Parameters<EventsV2[E]>): Promise<Awaited<ReturnType<EventsV2[E]>> | undefined>;
  /** What the user would pick in the next `credentials.add(kind)` panel; `null` cancels. Queued per kind. */
  queueAdd(kind: CredentialKind, ...picks: Array<AccountHandle | null>): void;
  /** Same for `credentials.add("api-key", {provider})`; queued per provider. */
  queueAddApiKey(provider: string, ...picks: Array<ApiKeyHandle | null>): void;
  /** Handles `credentials.list()` returns. */
  setCredentials(handles: readonly Handle[]): void;
  /** Make the next `credentials.list()` reject with this message. */
  failNextList(message: string): void;
  /** Make the next `credentials.authorize(id)` reject with this reason. */
  failAuthorize(reason: string): void;
  /** Every credentials call, in order (`add:claude-code`, `authorize:<id>`, `remove:<id>`, `list`). */
  readonly credentialCalls: readonly string[];
  /** Advance virtual time by `sec` seconds, running due timers in order. */
  tick(sec: number): Promise<void>;
}

export const START_MS = Date.UTC(2026, 0, 1, 12, 0, 0);

const HOST_MAX_IN_FLIGHT = 4;
const HOST_MAX_PER_WINDOW = 60;
const HOST_WINDOW_MS = 60_000;
const MIN_TIMER_SEC = 60;
const MIN_AFTER_SEC = 1;

const slotKey = (slot: SlotID): string => JSON.stringify(slot);
const routeKey = (method: string, url: string): string => method.toUpperCase() + " " + url;

const toFetchResponse = (entry: StubResponse): FetchResponse => {
  const body = entry.body ?? "";
  return {
    status: entry.status ?? 200,
    headers: entry.headers ?? {},
    body: typeof body === "string" ? body : JSON.stringify(body),
    bodyEncoding: entry.bodyEncoding ?? "utf8",
  };
};

interface ScheduledTimer {
  due: number;
  intervalSec: number | null;
  fn: () => void | Promise<void>;
  cancelled: boolean;
}

export function createStubLeo(startMs: number = START_MS): StubLeo {
  let nowMs = startMs;
  const clock: StubClock = {
    now: () => nowMs,
    advance: (ms) => {
      nowMs += ms;
    },
  };

  const renders: RecordedRender[] = [];
  const fetches: RecordedFetch[] = [];
  const logs: RecordedLog[] = [];
  const hostRejections: string[] = [];
  let admitted: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const secretStore = new Map<string, string>();
  const handlers = new Map<keyof EventsV2, Array<EventsV2[keyof EventsV2]>>();
  const routes = new Map<string, { entries: StubEntry[]; next: number }>();
  const timers: ScheduledTimer[] = [];
  let agents: AgentSnapshot[] = [];
  const usages = new Map<string, UsageSnapshot | null>();
  const usageReads: AgentRef[] = [];
  let usageDenied = false;
  const agentKey = (a: AgentRef): string => a.machine + "/" + a.name;

  const schedule = (sec: number, intervalSec: number | null, fn: () => void | Promise<void>): TimerHandle => {
    const timer: ScheduledTimer = { due: nowMs + sec * 1000, intervalSec, fn, cancelled: false };
    timers.push(timer);
    return {
      cancel: () => {
        timer.cancelled = true;
      },
    };
  };

  const credentialCalls: string[] = [];
  let handles: Handle[] = [];
  const addQueues = new Map<string, Array<Handle | null>>();
  let authorizeFailure: string | null = null;
  let listFailure: string | null = null;
  let gestureDepth = 0;
  /** Run a host-dispatched handler with the gesture open for its synchronous part only. */
  const withGesture = <T>(fn: () => T): T => {
    gestureDepth += 1;
    try {
      return fn();
    } finally {
      gestureDepth -= 1;
    }
  };
  const requireGesture = (): void => {
    if (gestureDepth === 0) throw new Error("gestureRequired");
  };

  const leo: LeoV2 = {
    credentials: {
      add: (async (kind: CredentialKind | "api-key", options?: { provider: string }) => {
        requireGesture();
        // The host's rule: `provider` is required for api-key and forbidden for the account kinds.
        if (kind === "api-key" ? typeof options?.provider !== "string" : options !== undefined) throw new Error("credentialPermissionDenied");
        const queueKey = kind === "api-key" ? "api-key:" + options?.provider : kind;
        credentialCalls.push("add:" + queueKey);
        const pick = addQueues.get(queueKey)?.shift() ?? null;
        if (pick) handles = [...handles.filter((h) => h.id !== pick.id), pick];
        return pick;
      }) as LeoV2["credentials"]["add"],
      authorize: async (id) => {
        requireGesture();
        credentialCalls.push("authorize:" + id);
        if (authorizeFailure !== null) {
          const reason = authorizeFailure;
          authorizeFailure = null;
          throw new Error(reason);
        }
        return null;
      },
      list: async () => {
        credentialCalls.push("list");
        if (listFailure !== null) {
          const message = listFailure;
          listFailure = null;
          throw new Error(message);
        }
        return handles.map((h) => ({ ...h }));
      },
      remove: async (id) => {
        credentialCalls.push("remove:" + id);
        handles = handles.filter((h) => h.id !== id);
        return null;
      },
    },
    render: (slot, tree) => {
      renders.push({ slot, tree });
    },
    on: (event, fn) => {
      handlers.set(event, [...(handlers.get(event) ?? []), fn]);
    },
    fetch: async (url: string, init: UsageFetchInit = {}) => {
      const method = (init.method ?? "GET").toUpperCase();
      fetches.push({ credential: init.credential, method, url, headers: { ...(init.headers ?? {}) }, body: init.body });
      admitted = admitted.filter((t) => nowMs - t < HOST_WINDOW_MS);
      const refusal =
        admitted.length >= HOST_MAX_PER_WINDOW ? "rate limited" : inFlight >= HOST_MAX_IN_FLIGHT ? "too many in flight" : null;
      if (refusal !== null) {
        hostRejections.push(refusal + ": " + routeKey(method, url));
        throw new Error("stubLeo host: " + refusal);
      }
      admitted.push(nowMs);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        await Promise.resolve(); // hold the slot across a turn, so concurrent callers overlap
        const route = routes.get(routeKey(method, url));
        if (init.credential !== undefined && !handles.some((h) => h.id === init.credential)) {
          throw new Error("unknownCredential");
        }
        if (!route) throw new Error("stubLeo: no route for " + routeKey(method, url));
        const entry = route.entries[Math.min(route.next, route.entries.length - 1)];
        route.next += 1;
        if ("hang" in entry) return new Promise<never>(() => {});
        if ("reject" in entry) throw new Error(entry.reject);
        return toFetchResponse(entry);
      } finally {
        inFlight -= 1;
      }
    },
    secrets: {
      get: async (key) => secretStore.get(key) ?? null,
      set: async (key, value) => {
        secretStore.set(key, value);
        return null;
      },
      delete: async (key) => {
        secretStore.delete(key);
        return null;
      },
    },
    agents: { list: async () => agents.map((a) => ({ ...a })), usage: async (agent) => {
        usageReads.push(agent);
        if (usageDenied) throw new Error("permission denied");
        return usages.get(agentKey(agent)) ?? null;
      },
    },
    timer: (intervalSec, fn) => {
      if (intervalSec < MIN_TIMER_SEC) throw new Error("stubLeo: timer interval must be >= " + MIN_TIMER_SEC);
      return schedule(intervalSec, intervalSec, fn);
    },
    after: (sec, fn) => {
      if (sec < MIN_AFTER_SEC) throw new Error("stubLeo: after delay must be >= " + MIN_AFTER_SEC);
      return schedule(sec, null, fn);
    },
    log: (level, message) => {
      logs.push({ level, message });
    },
  };

  const nextDue = (limit: number): ScheduledTimer | undefined =>
    timers
      .filter((t) => !t.cancelled && t.due <= limit)
      .reduce<ScheduledTimer | undefined>((best, t) => (best && best.due <= t.due ? best : t), undefined);

  return {
    leo,
    clock,
    renders,
    fetches,
    logs,
    hostRejections,
    get maxInFlight() {
      return maxInFlight;
    },
    secretStore,
    rendersFor: (slot) => renders.filter((r) => slotKey(r.slot) === slotKey(slot)).map((r) => r.tree),
    lastRender: (slot) => renders.filter((r) => slotKey(r.slot) === slotKey(slot)).pop()?.tree,
    route: (method, url, ...entries) => {
      if (entries.length === 0) throw new Error("stubLeo: route needs at least one entry");
      routes.set(routeKey(method, url), { entries, next: 0 });
    },
    usageReads,
    credentialCalls,
    queueAdd: (kind, ...picks) => {
      addQueues.set(kind, [...(addQueues.get(kind) ?? []), ...picks]);
    },
    queueAddApiKey: (provider, ...picks) => {
      const key = "api-key:" + provider;
      addQueues.set(key, [...(addQueues.get(key) ?? []), ...picks]);
    },
    setCredentials: (list) => {
      handles = list.map((h) => ({ ...h }));
    },
    failNextList: (message) => {
      listFailure = message;
    },
    failAuthorize: (reason) => {
      authorizeFailure = reason;
    },
    setUsage: (agent, usage) => {
      usages.set(agentKey(agent), usage);
    },
    denyUsage: () => {
      usageDenied = true;
    },
    setAgents: (list) => {
      agents = list.map((a) => ({ ...a }));
    },
    emit: (async (event: keyof EventsV2, ...args: unknown[]) => {
      const gestured = event === "callback" || event === "command";
      const results = await Promise.all(
        (handlers.get(event) ?? []).map((fn) => {
          const call = (): unknown => (fn as (...a: unknown[]) => unknown)(...args);
          return gestured ? withGesture(call) : call();
        }),
      );
      return results.find((r) => r !== undefined);
    }) as StubLeo["emit"],
    tick: async (sec) => {
      const target = nowMs + sec * 1000;
      for (let t = nextDue(target); t; t = nextDue(target)) {
        nowMs = Math.max(nowMs, t.due);
        if (t.intervalSec === null) t.cancelled = true;
        else t.due += t.intervalSec * 1000;
        await t.fn();
      }
      nowMs = target;
    },
  };
}
