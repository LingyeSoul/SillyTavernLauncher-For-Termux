/** SillyTavern config tests — read-only reads, pure edits, atomic saves, legacy migration. */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  DEFAULT_STATE,
  applyStConfigAction,
  migrateLegacyWhitelist,
  readStConfig,
  saveStConfig,
  subnetFromIp,
  syncWhitelists,
  type StConfigState,
} from "../src/services/stConfig.ts";
import { cleanupDataDirs, makeDataDir } from "./helpers.ts";

afterAll(() => {
  cleanupDataDirs();
});

function tempStDir(): string {
  const dir = path.join(makeDataDir(), "SillyTavern");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const CONFIG_WITH_COMMENTS = `# launcher-managed comment
# keep this line
listen: true
port: 8123
hostWhitelist:
  enabled: true
  scan: false
  hosts:
    - localhost
    - 127.0.0.1
    - "[::1]"
whitelistMode: false
enableForwardedWhitelist: false
whitelist:
  - "::1"
  - 127.0.0.1
  - 192.168.1.*
unifiedWhitelist: true
`;

const BASE_STATE: StConfigState = {
  listen: false,
  port: 8000,
  hostWhitelistEnabled: false,
  hostWhitelistScan: true,
  hostWhitelistHosts: ["localhost", "127.0.0.1", "[::1]"],
  whitelistMode: true,
  enableForwardedWhitelist: true,
  whitelistIps: ["::1", "127.0.0.1"],
  unifiedWhitelist: false,
};

describe("readStConfig", () => {
  it("maps every field and never writes config.yaml or consumes whitelist.txt", () => {
    const dir = tempStDir();
    const configPath = path.join(dir, "config.yaml");
    const whitelistTxtPath = path.join(dir, "whitelist.txt");
    fs.writeFileSync(configPath, CONFIG_WITH_COMMENTS);
    fs.writeFileSync(whitelistTxtPath, "10.0.0.5\n");
    const before = fs.readFileSync(configPath);

    const result = readStConfig(dir);

    expect(result.warnings).toEqual([]);
    expect(result.state).toEqual({
      listen: true,
      port: 8123,
      hostWhitelistEnabled: true,
      hostWhitelistScan: false,
      hostWhitelistHosts: ["localhost", "127.0.0.1", "[::1]"],
      whitelistMode: false,
      enableForwardedWhitelist: false,
      whitelistIps: ["::1", "127.0.0.1", "192.168.1.*"],
      unifiedWhitelist: true,
    });
    expect(fs.readFileSync(configPath).equals(before)).toBe(true);
    expect(fs.existsSync(whitelistTxtPath)).toBe(true);
  });

  it("returns defaults for a missing config.yaml without creating it", () => {
    const dir = tempStDir();

    const result = readStConfig(dir);

    expect(result.state).toEqual(DEFAULT_STATE);
    expect(result.warnings).toEqual([]);
    expect(fs.existsSync(path.join(dir, "config.yaml"))).toBe(false);
  });

  it("returns defaults plus a warning for malformed YAML", () => {
    const dir = tempStDir();
    fs.writeFileSync(path.join(dir, "config.yaml"), "port: [unclosed\n");

    const result = readStConfig(dir);

    expect(result.state).toEqual(DEFAULT_STATE);
    expect(result.warnings[0]).toContain("加载配置文件时出错:");
  });
});

describe("applyStConfigAction", () => {
  it("updates a valid port and rejects invalid ports without mutating the input", () => {
    const snapshot = structuredClone(BASE_STATE);

    const valid = applyStConfigAction(BASE_STATE, { action: "port", port: 9000 });
    expect(valid.ok).toBe(true);
    expect(valid.next.port).toBe(9000);
    expect(valid.next).not.toBe(BASE_STATE);

    for (const port of [0, 65536, 1.5]) {
      const invalid = applyStConfigAction(BASE_STATE, { action: "port", port });
      expect(invalid.ok).toBe(false);
      expect(invalid.message).toBe("端口号必须在 1-65535 范围内");
      expect(invalid.next).not.toBe(BASE_STATE);
    }
    expect(BASE_STATE).toEqual(snapshot);
  });

  it("updates listen, whitelist, host whitelist, and unified flags purely", () => {
    const snapshot = structuredClone(BASE_STATE);

    const listen = applyStConfigAction(BASE_STATE, { action: "listen", enabled: true });
    expect(listen.next.listen).toBe(true);

    const whitelist = applyStConfigAction(BASE_STATE, {
      action: "whitelist",
      ips: ["10.0.0.1"],
      mode: false,
      forwarded: false,
    });
    expect(whitelist.next.whitelistIps).toEqual(["10.0.0.1"]);
    expect(whitelist.next.whitelistMode).toBe(false);
    expect(whitelist.next.enableForwardedWhitelist).toBe(false);

    const hostWhitelist = applyStConfigAction(BASE_STATE, {
      action: "host_whitelist",
      hosts: ["localhost"],
      enabled: true,
      scan: false,
    });
    expect(hostWhitelist.next.hostWhitelistHosts).toEqual(["localhost"]);
    expect(hostWhitelist.next.hostWhitelistEnabled).toBe(true);
    expect(hostWhitelist.next.hostWhitelistScan).toBe(false);

    const unified = applyStConfigAction(BASE_STATE, { action: "unified", enabled: true });
    expect(unified.next.unifiedWhitelist).toBe(true);
    expect(unified.next.hostWhitelistHosts).toEqual(["localhost", "[::1]", "127.0.0.1"]);

    expect(BASE_STATE).toEqual(snapshot);
  });

  it("fails auto_subnet when the local IP is unavailable", () => {
    const result = applyStConfigAction(BASE_STATE, { action: "auto_subnet", localIp: null });

    expect(result.ok).toBe(false);
    expect(result.message).toBe("无法获取本地IP，白名单未更新");
    expect(result.next).toEqual(BASE_STATE);
    expect(result.next).not.toBe(BASE_STATE);
  });

  it("adds the local subnet and keeps localhost entries on auto_subnet", () => {
    const snapshot = structuredClone(BASE_STATE);

    const result = applyStConfigAction(BASE_STATE, { action: "auto_subnet", localIp: "192.168.1.5" });

    expect(result.ok).toBe(true);
    expect(result.message).toBe("白名单已更新，添加网段: 192.168.1.*");
    expect(result.next.whitelistIps).toEqual(["192.168.1.*", "::1", "127.0.0.1"]);
    expect(BASE_STATE).toEqual(snapshot);
  });
});

describe("syncWhitelists", () => {
  it("copies IPs to hosts while preserving localhost", () => {
    const state = syncWhitelists(BASE_STATE, "ip");

    expect(state.hostWhitelistHosts).toEqual(["localhost", "[::1]", "127.0.0.1"]);
    expect(state.whitelistIps).toEqual(BASE_STATE.whitelistIps);
  });

  it("copies valid hosts to IPs and drops localhost/invalid entries", () => {
    const hostState: StConfigState = {
      ...BASE_STATE,
      hostWhitelistHosts: ["localhost", "127.0.0.1", "[::1]", "192.168.1.*", "not a host"],
    };

    const state = syncWhitelists(hostState, "host");

    expect(state.whitelistIps).toEqual(["127.0.0.1", "::1", "192.168.1.*"]);
    expect(hostState.hostWhitelistHosts).toEqual(["localhost", "127.0.0.1", "[::1]", "192.168.1.*", "not a host"]);
  });
});

describe("subnetFromIp", () => {
  it("derives IPv4 and IPv6 subnet patterns", () => {
    expect(subnetFromIp("192.168.1.5")).toBe("192.168.1.*");
    expect(subnetFromIp("fd00:1234:5678:9abc::1")).toBe("fd00:1234:5678:9abc::*");
    expect(subnetFromIp("not-an-ip")).toBeNull();
  });
});

describe("saveStConfig", () => {
  it("preserves comments, writes nested hostWhitelist, and leaves no temp file", () => {
    const dir = tempStDir();
    const configPath = path.join(dir, "config.yaml");
    fs.writeFileSync(
      configPath,
      "# leading comment\nport: 8000\nhostWhitelist:\n  enabled: false\n  hosts:\n    - localhost\n",
    );
    const next: StConfigState = {
      ...BASE_STATE,
      port: 8123,
      hostWhitelistEnabled: true,
      hostWhitelistScan: false,
      hostWhitelistHosts: ["localhost", "192.168.1.*"],
      whitelistIps: ["127.0.0.1"],
    };

    const result = saveStConfig(dir, next);

    expect(result).toEqual({ ok: true, error: null });
    const text = fs.readFileSync(configPath, "utf-8");
    expect(text).toContain("# leading comment");
    expect(text).toContain("hostWhitelist:\n  enabled: true");
    expect(fs.existsSync(`${configPath}.tmp`)).toBe(false);
    expect(readStConfig(dir).state).toEqual(next);
  });
});

describe("migrateLegacyWhitelist", () => {
  it("merges whitelist.txt and deletes it only after a successful save", () => {
    const dir = tempStDir();
    const whitelistTxtPath = path.join(dir, "whitelist.txt");
    fs.writeFileSync(path.join(dir, "config.yaml"), "# head\nport: 8000\nwhitelist:\n  - 127.0.0.1\n");
    fs.writeFileSync(whitelistTxtPath, "10.0.0.5\n\n 192.168.1.9 \n10.0.0.5\n");

    const result = migrateLegacyWhitelist(dir);

    expect(result).toEqual({ changed: true, migrated: 2, error: null });
    expect(fs.existsSync(whitelistTxtPath)).toBe(false);
    expect(readStConfig(dir).state.whitelistIps).toEqual(["10.0.0.5", "192.168.1.9", "127.0.0.1"]);
  });

  it("deletes whitelist.txt when every IP already exists", () => {
    const dir = tempStDir();
    const whitelistTxtPath = path.join(dir, "whitelist.txt");
    fs.writeFileSync(path.join(dir, "config.yaml"), "whitelist:\n  - 127.0.0.1\n  - 10.0.0.5\n");
    fs.writeFileSync(whitelistTxtPath, "10.0.0.5\n127.0.0.1\n");

    const result = migrateLegacyWhitelist(dir);

    expect(result).toEqual({ changed: false, migrated: 0, error: null });
    expect(fs.existsSync(whitelistTxtPath)).toBe(false);
    expect(readStConfig(dir).state.whitelistIps).toEqual(["127.0.0.1", "10.0.0.5"]);
  });

  it("keeps whitelist.txt when the config save fails", () => {
    const dir = tempStDir();
    const configPath = path.join(dir, "config.yaml");
    const whitelistTxtPath = path.join(dir, "whitelist.txt");
    fs.writeFileSync(configPath, "whitelist:\n  - 127.0.0.1\n");
    fs.writeFileSync(whitelistTxtPath, "10.0.0.5\n");
    fs.mkdirSync(`${configPath}.tmp`);

    const result = migrateLegacyWhitelist(dir);

    expect(result.changed).toBe(false);
    expect(result.migrated).toBe(0);
    expect(result.error).not.toBeNull();
    expect(fs.existsSync(whitelistTxtPath)).toBe(true);
    expect(readStConfig(dir).state.whitelistIps).toEqual(["127.0.0.1"]);
  });
});
