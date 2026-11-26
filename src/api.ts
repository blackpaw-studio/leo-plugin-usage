/**
 * API v2 types the usage plugin codes against. Credentials, fetch and events come from the vendored SDK
 * (sdk/leo.d.ts); the tree types below are the plugin's own narrower shapes for what it renders.
 */
import type {
  Accessory,
  APIKeyHandle,
  AccountHandle,
  AccountKind,
  Action,
  CredentialHandle,
  Events,
  FetchInit,
  Leo,
  Node,
  SlotID,
} from "../sdk/leo";

/** Usage-account kinds: Leo reads the sign-in from a local or remote agent config directory. */
export type CredentialKind = AccountKind;
export type { AccountHandle };
/** A user-pasted API key; Leo keeps the key. */
export type ApiKeyHandle = APIKeyHandle;
export type Handle = CredentialHandle;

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
  children: Array<MeterNode | Accessory>;
  actions?: Action[];
}

export type UsageNode = GroupNode | MeterNode | Node;
export type UsageRoot = UsageNode | UsageNode[];

export type UsageFetchInit = FetchInit;
export type EventsV2 = Events;

/** `Leo`, with `render` taking the plugin's own tree shapes. */
export type LeoV2 = Omit<Leo, "render"> & { render(slot: SlotID, tree: UsageRoot): void };
