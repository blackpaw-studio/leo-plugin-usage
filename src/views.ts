import type { Accessory, AccessoryColor, Action, Form } from "../sdk/leo";
import type { GroupNode, Handle, MeterNode, MeterTone, UsageNode, UsageRoot } from "./api";
import { PROVIDERS } from "./providers";
import { OUT_OF_CREDIT, breakdownText, formatBalance, toneForBalance } from "./balance";
import { MAX_HELP_CHARS, MAX_LINE_CHARS, agoShort, clip, clockTime, percentText, resetsCompact, resetsIn, updatedAgo } from "./format";
import type { Account } from "./poller";
import { KEY_REJECTED, NO_DATA, OFFLINE, RATE_LIMITED, hasData, type AccountState } from "./state";
import { highestWindow, toneFor, worstTone } from "./tone";
import type { UsageWindow } from "./window";

/** Callback ids the plugin handles. */
export const CALLBACKS = {
  refresh: "refresh",
  add: "add",
  authorize: "authorize",
  remove: "remove",
  rename: "rename",
} as const;

// Every symbol must be on the host allowlist (LeoPluginSymbolAllowlist.swift); test/symbols.test.ts enforces it.
const KIND_SYMBOL: Record<Handle["kind"], string> = { "claude-code": "sparkle", codex: "terminal", "api-key": "network" };
const KIND_NAME: Record<Handle["kind"], string> = { "claude-code": "Claude Code", codex: "Codex", "api-key": "API key" };
/** Where the account lives, for the full view: the config directory, or nothing for a pasted key. */
const pathOf = (handle: Handle): string => (handle.kind === "api-key" ? "" : handle.path);
const machineOf = (handle: Handle): string | undefined => (handle.kind === "api-key" ? undefined : handle.machine);
const HEADER_SYMBOL = "speedometer";

const callback = (id: string, title: string, sfSymbol: string, payload?: Record<string, string>): Action => ({
  type: "callback",
  id,
  title,
  sfSymbol,
  ...(payload ? { payload } : {}),
});

const addActions: Action[] = [
  callback(CALLBACKS.add, "Add Claude Account…", "plus.circle", { kind: "claude-code" }),
  callback(CALLBACKS.add, "Add Codex Account…", "plus.circle", { kind: "codex" }),
  ...PROVIDERS.map((p) => callback(CALLBACKS.add, p.addTitle, "key", { kind: "api-key", provider: p.id })),
];

const removeAction = (account: Account): Action => callback(CALLBACKS.remove, "Remove Account", "minus.circle", { id: account.handle.id });

const refreshAction = (account: Account): Action => callback(CALLBACKS.refresh, "Refresh", "arrow.clockwise", { id: account.handle.id });

const accessory = (sfSymbol: string, text: string, color: AccessoryColor): Accessory => ({ type: "Accessory", sfSymbol, text, color });

const emptyState = (): UsageRoot => ({
  type: "EmptyState",
  title: "No accounts yet",
  message: "Add a Claude Code or Codex account to see its rate-limit usage, or an API key (DeepSeek, OpenRouter, Kimi) to see its balance.",
  sfSymbol: "plus.circle",
  actions: addActions,
});

const meter = (w: UsageWindow, nowMs: number, detail?: string): MeterNode => ({
  type: "Meter",
  label: w.label,
  value: w.percent / 100,
  valueText: percentText(w.percent),
  ...(detail !== undefined ? { detail } : w.resetsAtMs !== undefined ? { detail: resetsIn(w.resetsAtMs, nowMs) } : {}),
  tone: toneFor(w.percent),
});

const MISSING = "—";

/** Sidebar meter: short label, and the bare reset time as its detail when the window reports one. */
const compactMeter = (w: UsageWindow | undefined, label: string, nowMs: number, isStale: boolean): MeterNode =>
  w === undefined
    ? { type: "Meter", label, value: 0, valueText: MISSING, tone: "neutral" }
    : {
        type: "Meter",
        label,
        value: w.percent / 100,
        valueText: percentText(w.percent),
        ...(w.resetsAtMs !== undefined ? { detail: isStale && w.resetsAtMs <= nowMs ? "reset" : resetsCompact(w.resetsAtMs, nowMs) } : {}),
        tone: toneFor(w.percent),
      };

const SIDEBAR_WINDOWS: ReadonlyArray<readonly [UsageWindow["key"], string]> = [
  ["session", "5h"],
  ["weekly", "7d"],
];

/** 5h then 7d, each an empty placeholder when absent. Empty while the account has no data at all. */
/** Stale values past their reset read "reset" rather than "now": the percentage is from before it. */
const sidebarMeters = (windows: readonly UsageWindow[], nowMs: number, isStale: boolean): MeterNode[] =>
  windows.length === 0 ? [] : SIDEBAR_WINDOWS.map(([key, label]) => compactMeter(windows.find((w) => w.key === key), label, nowMs, isStale));

/** An empty bar for a window the provider didn't report: no invented 0%. */
const missingMeter = (label: string): MeterNode => ({
  type: "Meter",
  label,
  value: 0,
  valueText: MISSING,
  detail: MISSING,
  tone: "neutral",
});

/** Session and Weekly always lead, in that order, as placeholders when absent; other windows follow only when reported. */
const REQUIRED: ReadonlyArray<readonly [UsageWindow["key"], string]> = [
  ["session", "Session"],
  ["weekly", "Weekly"],
];

/** Session then Weekly, each a placeholder when absent. Empty while the account has no data at all. */
const requiredMeters = (windows: readonly UsageWindow[], nowMs: number, detail: string | undefined): MeterNode[] =>
  windows.length === 0
    ? []
    : REQUIRED.map(([key, label]) => {
        const w = windows.find((x) => x.key === key);
        return w ? meter(w, nowMs, detail) : missingMeter(label);
      });

const fullMeters = (windows: readonly UsageWindow[], nowMs: number, detail: string | undefined): MeterNode[] => {
  const extras = windows.filter((w) => !REQUIRED.some(([key]) => key === w.key)).map((w) => meter(w, nowMs, detail));
  return [...requiredMeters(windows, nowMs, detail), ...extras];
};

/** How the account's state shows in the title row, per the design's state table. */
const stateAccessory = (state: AccountState): Accessory | undefined => {
  switch (state.status) {
    case "stale":
      return { ...accessory("arrow.clockwise", "Stale", "warning"), ...(state.message !== undefined ? { help: clip(state.message, MAX_HELP_CHARS) } : {}) };
    case "expired":
      return accessory("xmark.circle", "Expired", "failure");
    case "needsAuthorization":
      return accessory("lock.fill", "Locked", "warning");
    case "error":
      return accessory("exclamationmark.triangle", "Error", "warning");
    default:
      return undefined;
  }
};

/** "Rate limited · retrying at 8:57 PM" while a rate-limit backoff is running. */
const retryDetail = (state: AccountState): string | undefined =>
  state.message === RATE_LIMITED && state.nextAttemptAtMs !== undefined ? RATE_LIMITED + " · retrying at " + clockTime(state.nextAttemptAtMs) : undefined;

const isOffline = (state: AccountState): boolean => state.message === OFFLINE;

const machineName = (handle: Handle): string => machineOf(handle) ?? "This machine";

const expiredText = ({ handle }: Account): string =>
  "Token expired — use this account in " +
  KIND_NAME[handle.kind] +
  (machineOf(handle) !== undefined ? " (on " + machineOf(handle) + ")" : "") +
  " to renew";

const stateText = (account: Account): string | undefined => {
  const { handle, state } = account;
  switch (state.status) {
    case "loading":
      return "Loading…";
    case "expired":
      return handle.kind === "api-key" ? KEY_REJECTED : expiredText(account);
    case "needsAuthorization":
      if (handle.kind === "api-key") return "Leo needs Keychain access to use this key";
      return handle.kind === "claude-code"
        ? "Leo needs Keychain access to read this account"
        : "Leo needs access to read this account";
    case "error":
      return retryDetail(state) ?? (isOffline(state) ? machineName(handle) + " is offline" : clip(state.message ?? NO_DATA, MAX_LINE_CHARS));
    default:
      return undefined;
  }
};

const signInCommand = (account: Account): string => {
  const { kind } = account.handle;
  const path = pathOf(account.handle);
  return kind === "claude-code" ? "CLAUDE_CONFIG_DIR=" + path + " claude" : "CODEX_HOME=" + path + " codex login";
};

/** The state's own call to action leads (Return runs the first action); Refresh follows. */
const leadingActions = (account: Account): Action[] => {
  switch (account.state.status) {
    case "expired":
      if (account.handle.kind === "api-key") return []; // nothing to sign in to: the key must be added again
      return [{ type: "copy", title: "Copy Sign-in Command", sfSymbol: "doc", text: signInCommand(account) }];
    case "needsAuthorization":
      return [callback(CALLBACKS.authorize, "Grant Access…", "key", { id: account.handle.id })];
    default:
      return [];
  }
};

const staleDetail = ({ handle, state }: Account): string | undefined => {
  if (state.status !== "stale") return undefined;
  if (retryDetail(state) !== undefined) return retryDetail(state);
  if (state.updatedAtMs === undefined) return undefined;
  const lead = isOffline(state) ? machineName(handle) + " is offline" : "Couldn't refresh";
  return clip(lead + " · values from " + clockTime(state.updatedAtMs), MAX_LINE_CHARS);
};

const renameForm = (account: Account): Form => ({
  type: "Form",
  id: CALLBACKS.rename,
  title: "Rename Account",
  fields: [
    { id: "label", type: "text", label: "Name", value: account.label },
    {
      id: "submit",
      type: "submit",
      label: "Rename",
      action: { type: "callback", id: CALLBACKS.rename, payload: { id: account.handle.id } },
    },
  ],
});

const group = (
  account: Account,
  children: GroupNode["children"],
  subtitle: string | undefined,
  actions: Action[],
  acc: Accessory | undefined = stateAccessory(account.state),
  layout: GroupNode["meterLayout"] = undefined,
): GroupNode => {
  return {
    type: "Group",
    title: account.label,
    ...(subtitle !== undefined ? { subtitle } : {}),
    sfSymbol: KIND_SYMBOL[account.handle.kind],
    ...(layout !== undefined ? { meterLayout: layout } : {}),
    ...(acc ? { accessory: acc } : {}),
    children,
    actions,
  };
};

/** Stale or offline values show a clock and their age; the reason goes in the tooltip. Other states use the shared accessory. */
const sidebarAccessory = (account: Account, nowMs: number): Accessory | undefined => {
  const { state } = account;
  if (state.status !== "stale") return stateAccessory(state);
  const help = staleDetail(account);
  return {
    ...accessory("clock", state.updatedAtMs !== undefined ? agoShort(state.updatedAtMs, nowMs) : "Stale", "neutral"),
    ...(help !== undefined ? { help: clip(help, MAX_HELP_CHARS) } : {}),
  };
};

/** Orange when low, red when out of credit; nothing while the balance is healthy or absent. */
const balanceAccessory = ({ state }: Account): Accessory | undefined => {
  if (state.balance === undefined) return undefined;
  switch (toneForBalance(state.balance)) {
    case "failure":
      return accessory("xmark.circle", OUT_OF_CREDIT, "failure");
    case "warning":
      return accessory("exclamationmark.triangle", "Low", "warning");
    default:
      return undefined;
  }
};

/** A low or out-of-credit balance keeps its tone even while stale; the clock only shows when the balance is healthy. */
const balanceSidebarAccessory = (account: Account, nowMs: number): Accessory | undefined => {
  const tone = balanceAccessory(account);
  if (account.state.status === "ok") return tone;
  if (tone === undefined) return sidebarAccessory(account, nowMs);
  const help = staleDetail(account);
  return help === undefined ? tone : { ...tone, help: clip(help, MAX_HELP_CHARS) };
};

/** One line, no meter: the balance, or the state's own explanation when there is none. */
const balanceSidebarGroup = (account: Account, nowMs: number): GroupNode => {
  const { state } = account;
  const line = state.balance !== undefined && hasData(state) ? formatBalance(state.balance) : stateText(account);
  const accessory = balanceSidebarAccessory(account, nowMs);
  // The stale clock carries the age; when a tone accessory replaced it, the age moves into the subtitle.
  const age = state.status === "stale" && state.updatedAtMs !== undefined && accessory?.sfSymbol !== "clock" ? agoShort(state.updatedAtMs, nowMs) : undefined;
  const subtitle = clip([line ?? KIND_NAME[account.handle.kind], age].filter((p): p is string => p !== undefined).join(" · "), MAX_LINE_CHARS);
  const actions = [...leadingActions(account), refreshAction(account), ...addActions, removeAction(account)];
  return group(account, [], subtitle, actions, accessory, "inline");
};

const sidebarGroup = (account: Account, nowMs: number): GroupNode => {
  if (account.handle.kind === "api-key") return balanceSidebarGroup(account, nowMs);
  const children = sidebarMeters(account.state.windows, nowMs, account.state.status === "stale");
  // Without meters the state explanation is the second line; with them the host hides the subtitle.
  const text = children.length === 0 ? stateText(account) : undefined;
  const subtitle = clip(text ?? KIND_NAME[account.handle.kind], MAX_LINE_CHARS);
  const actions = [...leadingActions(account), refreshAction(account), ...addActions, removeAction(account)];
  return group(account, children, subtitle, actions, sidebarAccessory(account, nowMs), "inline");
};

/** One subtitle line: total, granted and topped-up, then the freshness. A Group child cannot be Text, so there are no children. */
const balanceFullGroup = (account: Account, nowMs: number): GroupNode => {
  const { state } = account;
  const total = state.balance !== undefined && hasData(state) ? formatBalance(state.balance) : undefined;
  const status = staleDetail(account) ?? (state.updatedAtMs !== undefined && hasData(state) ? updatedAgo(state.updatedAtMs, nowMs) : stateText(account));
  const breakdown = state.balance === undefined ? "" : breakdownText(state.balance);
  const parts = [total, breakdown === "" ? undefined : breakdown, status];
  const subtitle = clip(parts.filter((part): part is string => part !== undefined).join(" · "), MAX_LINE_CHARS);
  const actions: Action[] = [
    ...leadingActions(account),
    refreshAction(account),
    { type: "pushView", title: "Rename…", sfSymbol: "tag", node: renameForm(account) },
    callback(CALLBACKS.remove, "Remove", "minus.circle", { id: account.handle.id }),
  ];
  return group(account, [], subtitle, actions, balanceAccessory(account) ?? stateAccessory(state));
};

const fullGroup = (account: Account, nowMs: number): GroupNode => {
  if (account.handle.kind === "api-key") return balanceFullGroup(account, nowMs);
  const { state, handle } = account;
  const updated = state.updatedAtMs !== undefined && state.windows.length > 0 ? updatedAgo(state.updatedAtMs, nowMs) : stateText(account);
  const where = machineOf(handle) !== undefined ? machineOf(handle) + " · " + pathOf(handle) : pathOf(handle);
  const subtitle = clip(updated === undefined ? where : where + " · " + updated, MAX_LINE_CHARS);
  const detail = staleDetail(account);
  return group(
    account,
    fullMeters(state.windows, nowMs, detail),
    subtitle,
    [
      ...leadingActions(account),
      refreshAction(account),
      { type: "pushView", title: "Rename…", sfSymbol: "tag", node: renameForm(account) },
      callback(CALLBACKS.remove, "Remove", "minus.circle", { id: handle.id }),
    ],
  );
};

const ACCESSORY_COLOR: Record<MeterTone, AccessoryColor> = {
  neutral: "neutral",
  success: "success",
  warning: "warning",
  failure: "failure",
};

/** The worst current meter across accounts, lifted by the host into the section header. */
const headerAccessory = (accounts: readonly Account[]): Accessory[] => {
  const tops = accounts.flatMap((a) => {
    const top = highestWindow(a.state.windows);
    return top ? [top] : [];
  });
  const worst = highestWindow(tops);
  if (!worst) return [];
  const tone = worstTone(tops.map((w) => toneFor(w.percent))) ?? "neutral";
  return [
    {
      type: "Accessory",
      sfSymbol: HEADER_SYMBOL,
      text: percentText(worst.percent),
      color: ACCESSORY_COLOR[tone],
      help: "Highest usage across accounts: " + worst.label,
    },
  ];
};

/** Sidebar section: header accessory first, then one compact Group per account. */
export function sidebarRoot(accounts: readonly Account[], nowMs: number): UsageRoot {
  if (accounts.length === 0) return emptyState();
  const nodes: UsageNode[] = [...headerAccessory(accounts), ...accounts.map((a) => sidebarGroup(a, nowMs))];
  return nodes;
}

/** "Show Account Usage": one Group per account with every window. */
export function fullRoot(accounts: readonly Account[], nowMs: number): UsageRoot {
  if (accounts.length === 0) return emptyState();
  return accounts.map((a) => fullGroup(a, nowMs));
}
