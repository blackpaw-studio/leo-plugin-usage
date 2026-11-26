/**
 * API v2 additions the usage plugin codes against (spec: docs/superpowers/specs/2026-11-21-usage-plugin.md).
 * Kept local so this package does not depend on the shared SDK typings catching up.
 *
 * The `api-key` credential kind (handle shape, `add(kind, options?)`, the new failure reasons) is written by hand
 * from leoterm's plan docs/plans/2026-11-25-plugin-api-key-credentials.md, not vendored from a Leo build.
 * Re-vendor and diff against Leo's plugins/sdk/leo.d.ts once the host side lands.
 */
import type { Accessory, Action, Events, FetchInit, FetchResponse, Leo, Node, SlotID, Text } from "../sdk/leo";

/** Usage-account kinds: Leo reads the credential from a local or remote agent config directory. */
export type CredentialKind = "claude-code" | "codex";

/** A user-granted usage account. `id` is opaque; `path` is for display only. */
export interface AccountHandle {
  id: string;
  kind: CredentialKind;
  label: string;
  path: string;
  /** Display name of the Leo machine the account lives on. Absent for accounts on this machine. */
  machine?: string;
}

/** A user-pasted API key. Leo keeps the key; the plugin only ever sees this handle. */
export interface ApiKeyHandle {
  id: string;
  kind: "api-key";
  /** The manifest provider slug the key was added for. */
  provider: string;
  /** The name the user gave it; defaults to the provider's manifest label. */
  name: string;
}

export type Handle = AccountHandle | ApiKeyHandle;

export type CredentialFailureReason =
  | "credentialPermissionDenied"
  | "unknownCredential"
  | "credentialHeaderConflict"
  | "credentialNeedsAuthorization"
  | "credentialHostMismatch"
  | "credentialMachineUnavailable"
  | "credentialInvalid"
  | "gestureRequired";

export type MeterTone = "neutral" | "success" | "warning" | "failure";

export interface MeterNode {
  type: "Meter";
  label: string;
  /** 0…1, clamped by the host. */
  value: number;
  valueText?: string;
  detail?: string;
  tone: MeterTone;
}

export interface GroupNode {
  type: "Group";
  title: string;
  subtitle?: string;
  sfSymbol?: string;
  /** Hosts that predate this field ignore it and stack the meters. */
  meterLayout?: "stacked" | "inline";
  accessory?: Omit<Accessory, "type"> & { type: "Accessory" };
  children: Array<MeterNode | Accessory | Text>;
  actions?: Action[];
}

export type UsageNode = GroupNode | MeterNode | Node;
export type UsageRoot = UsageNode | UsageNode[];

export interface Credentials {
  /** Gesture-only: call synchronously inside a callback or command handler, before any await. Null when the user cancels. */
  add(kind: CredentialKind): Promise<AccountHandle | null>;
  /** Gesture-only. `provider` is required for `api-key` and forbidden for the other kinds. */
  add(kind: "api-key", options: { provider: string }): Promise<ApiKeyHandle | null>;
  /** Gesture-only. */
  authorize(id: string): Promise<null>;
  list(): Promise<Handle[]>;
  remove(id: string): Promise<null>;
}

export type UsageFetchInit = FetchInit & { credential?: string };

/** v2 adds `credentialsChanged`: this plugin's grant set changed (including removal from Settings). No payload. */
export type EventsV2 = Events & { credentialsChanged: () => void | Promise<void> };

export type LeoV2 = Omit<Leo, "fetch" | "render" | "on"> & {
  on<E extends keyof EventsV2>(event: E, fn: EventsV2[E]): void;
  fetch(url: string, init?: UsageFetchInit): Promise<FetchResponse>;
  render(slot: SlotID, tree: UsageRoot): void;
  credentials: Credentials;
};
