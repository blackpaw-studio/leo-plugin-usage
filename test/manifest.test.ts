import { describe, expect, it } from "vitest";
import manifest from "../leo-plugin.json";
import pkg from "../package.json";

describe("manifest", () => {
  it("needs API v2 for credentials and Meter/Group", () => {
    expect(manifest.apiVersion).toBe(2);
  });

  it("lists each credential kind's bound host in network", () => {
    expect(manifest.permissions.credentials).toEqual([
      "claude-code",
      "codex",
      { kind: "api-key", provider: "deepseek", label: "DeepSeek", host: "api.deepseek.com" },
      { kind: "api-key", provider: "openrouter", label: "OpenRouter", host: "openrouter.ai" },
      { kind: "api-key", provider: "kimi", label: "Kimi", host: "api.moonshot.ai" },
      { kind: "api-key", provider: "kimi-cn", label: "Kimi (China)", host: "api.moonshot.cn" },
    ]);
    expect(manifest.permissions.network).toEqual(expect.arrayContaining(["api.anthropic.com", "chatgpt.com", "api.deepseek.com"]));
    expect(manifest.permissions.secrets).toBe(true);
  });

  it("loads dist/main.js, which is built outside macos/", () => {
    expect(manifest.main).toBe("dist/main.js");
    expect(pkg.scripts.build).toContain("--outfile=dist/main.js");
    expect(pkg.scripts.build).not.toContain("macos/");
  });

  it("binds every api-key host to the network allowlist", () => {
    const keys = manifest.permissions.credentials.filter((c): c is Exclude<typeof c, string> => typeof c !== "string");
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) expect(manifest.permissions.network).toContain(key.host);
  });

  it("contributes the sidebar section and the commands", () => {
    expect(manifest.contributes.sidebarSections).toEqual([{ id: "usage", title: "Usage" }]);
    expect(manifest.contributes.commands.map((c) => c.id)).toEqual(["show", "add-claude", "add-codex", "add-deepseek", "add-openrouter", "add-kimi", "add-kimi-cn", "refresh"]);
  });
});
