import type { Balance } from "./parse/balance";
import { parseDeepSeekBalance } from "./parse/deepseek";
import { parseKimiBalance } from "./parse/kimi";
import { parseOpenRouterBalance } from "./parse/openrouter";

/** An API-key balance provider. The manifest, commands, poller and add actions are all derived from this table. */
export interface BalanceProvider {
  /** `credentials.add("api-key", {provider: id})` and the poller key suffix. */
  id: string;
  label: string;
  /** The host the credential is bound to (and listed in the manifest's network). */
  host: string;
  /** Command id, e.g. "add-deepseek". */
  command: string;
  /** "Add DeepSeek Key…" */
  addTitle: string;
  url: string;
  /** Undefined when the body is not what the endpoint documents. */
  parse(body: unknown): Balance | undefined;
}

export const DEEPSEEK_URL = "https://api.deepseek.com/user/balance";
export const OPENROUTER_URL = "https://openrouter.ai/api/v1/key";
export const KIMI_URL = "https://api.moonshot.ai/v1/users/me/balance";
export const KIMI_CN_URL = "https://api.moonshot.cn/v1/users/me/balance";

export const PROVIDERS: readonly BalanceProvider[] = [
  { id: "deepseek", label: "DeepSeek", host: "api.deepseek.com", command: "add-deepseek", addTitle: "Add DeepSeek Key…", url: DEEPSEEK_URL, parse: parseDeepSeekBalance },
  { id: "openrouter", label: "OpenRouter", host: "openrouter.ai", command: "add-openrouter", addTitle: "Add OpenRouter Key…", url: OPENROUTER_URL, parse: parseOpenRouterBalance },
  { id: "kimi", label: "Kimi", host: "api.moonshot.ai", command: "add-kimi", addTitle: "Add Kimi Key…", url: KIMI_URL, parse: (body) => parseKimiBalance(body, "USD") },
  { id: "kimi-cn", label: "Kimi (China)", host: "api.moonshot.cn", command: "add-kimi-cn", addTitle: "Add Kimi (China) Key…", url: KIMI_CN_URL, parse: (body) => parseKimiBalance(body, "CNY") },
];
