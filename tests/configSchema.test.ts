/** Config schema tests — defaults merge, legacy migration, dirty input, token-free snapshots. */
import { describe, expect, it } from "vitest";
import {
  defaultConfig,
  normalizeLauncherConfig,
  publicSnapshot,
  type LauncherConfig,
} from "../src/services/configSchema.ts";

function collectKeys(value: unknown, keys: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
    return keys;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      keys.push(key);
      collectKeys(child, keys);
    }
  }
  return keys;
}

describe("normalizeLauncherConfig", () => {
  it("递归补齐缺失默认值并保留用户设置", () => {
    const result = normalizeLauncherConfig({ github: { mirror: "ghproxy" } });
    expect(result.config.github.mirror).toBe("ghproxy");
    expect(result.config.github.custom_mirror_url).toBe("");
    expect(result.config.sync.port).toBe(9999);
    expect(result.config.sync.token).toBe("");
    expect(result.config.webui.port).toBe(8300);
    expect(result.changed).toBe(true);
    expect(result.migrations).toEqual([]);
  });

  it("旧 autostart 布尔迁移为 startup 并移除旧键", () => {
    const enabled = normalizeLauncherConfig({ autostart: true });
    expect(enabled.config.startup).toBe("st");
    expect("autostart" in enabled.config).toBe(false);
    expect(enabled.migrations).toContain("autostart-to-startup");

    const disabled = normalizeLauncherConfig({ autostart: false });
    expect(disabled.config.startup).toBe("menu");
    expect("autostart" in disabled.config).toBe(false);
  });

  it("已存在 startup 时迁移不覆盖用户选择", () => {
    const result = normalizeLauncherConfig({ autostart: true, startup: "webui" });
    expect(result.config.startup).toBe("webui");
    expect("autostart" in result.config).toBe(false);
  });

  it("脏输入回退为完整默认配置并标记变化", () => {
    for (const raw of [null, undefined, "invalid", 42, [1, 2]]) {
      const result = normalizeLauncherConfig(raw);
      expect(result.config.github.mirror).toBe("github");
      expect(result.config.sync.saved_servers).toEqual([]);
      expect(result.changed).toBe(true);
    }
  });

  it("修复被手改成错误类型的已知字段", () => {
    const result = normalizeLauncherConfig({
      startup: "nonsense",
      sync: { enabled: "yes", port: "9999", host: 42, saved_servers: ["ok", 7] },
      webui: "broken",
      downloads: "nope",
    });
    expect(result.changed).toBe(true);
    expect(result.config.startup).toBe("menu");
    expect(result.config.sync.enabled).toBe(false);
    expect(result.config.sync.port).toBe(9999);
    expect(result.config.sync.host).toBe("0.0.0.0");
    expect(result.config.sync.saved_servers).toEqual(["ok"]);
    expect(result.config.webui.port).toBe(8300);
    expect(result.config.downloads).toEqual([]);
  });

  it("保留未知扩展键", () => {
    const result = normalizeLauncherConfig({ custom: { keep: true } });
    expect((result.config as Record<string, unknown>).custom).toEqual({ keep: true });
  });

  it("已完整的配置不改动", () => {
    const result = normalizeLauncherConfig(defaultConfig());
    expect(result.changed).toBe(false);
    expect(result.migrations).toEqual([]);
  });
});

describe("publicSnapshot", () => {
  it("删除 sync.token 与 webui.token，且不修改原配置", () => {
    const config = defaultConfig();
    config.sync.token = "sync-secret";
    (config.webui as Record<string, unknown>).token = "webui-secret";
    const snapshot = publicSnapshot(config);

    expect(collectKeys(snapshot as unknown)).not.toContain("token");
    expect(config.sync.token).toBe("sync-secret");
    expect((config.webui as Record<string, unknown>).token).toBe("webui-secret");
    expect(JSON.stringify(snapshot)).not.toContain("sync-secret");
    expect(JSON.stringify(snapshot)).not.toContain("webui-secret");
  });

  it("递归删除未知嵌套的 token 键", () => {
    const config = defaultConfig();
    (config.sync as Record<string, unknown>).extra = { token: "nested-secret", keep: "ok" };
    (config.webui as Record<string, unknown>).auth = { token: "webui-nested" };
    const snapshot = publicSnapshot(config);

    expect(JSON.stringify(snapshot)).not.toContain("nested-secret");
    expect(JSON.stringify(snapshot)).not.toContain("webui-nested");
    expect((snapshot.sync as unknown as Record<string, unknown>).extra).toEqual({ keep: "ok" });
  });

  it("redacts saved server URLs", () => {
    const config: LauncherConfig = defaultConfig();
    config.sync.saved_servers = [
      "http://192.168.1.10:9999#token=abc123",
      "http://example.com:9999/path?secret=hidden-value",
    ];
    const snapshot = publicSnapshot(config);
    expect(snapshot.sync.saved_servers).toEqual([
      "http://192.168.1.10:9999#token=<hidden>",
      "http://example.com:9999/path?<hidden>",
    ]);
    expect(JSON.stringify(snapshot)).not.toContain("abc123");
    expect(JSON.stringify(snapshot)).not.toContain("hidden-value");
  });
});
