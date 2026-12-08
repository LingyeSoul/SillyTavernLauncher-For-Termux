/** Use-case layer tests — mirror delegation and migration mode validation. */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import {
  MIGRATE_MODES,
  applyStConfigOperation,
  createMirrorOperations,
  isMigrateMode,
  migrateSt,
  readStConfigOperation,
} from "../src/app/operations.ts";
import { readMirrorState, type MirrorStoreLike } from "../src/services/mirrors/state.ts";
import { silentReporter } from "../src/services/reporter.ts";
import { readStConfig } from "../src/services/stConfig.ts";
import { cleanupDataDirs, makeDataDir } from "./helpers.ts";

/** Fake configStore: only the get/set/save surface with dotted-key semantics. */
function makeStore(initial: Record<string, unknown>): MirrorStoreLike & { saves: number } {
  const store = {
    data: initial,
    saves: 0,
    get<T = unknown>(key: string, defaultValue?: T): T {
      let value: unknown = store.data;
      for (const part of key.split(".")) {
        if (value === null || typeof value !== "object") return defaultValue as T;
        value = (value as Record<string, unknown>)[part];
      }
      return (value === undefined ? defaultValue : value) as T;
    },
    set(key: string, value: unknown): void {
      const parts = key.split(".");
      let cursor = store.data;
      for (const part of parts.slice(0, -1)) {
        const next = cursor[part];
        if (next === null || typeof next !== "object") cursor[part] = {};
        cursor = cursor[part] as Record<string, unknown>;
      }
      cursor[parts[parts.length - 1]] = value;
    },
    save(): void {
      store.saves += 1;
    },
  };
  return store;
}

const FAST_A = "github.dpik.top";

afterAll(() => {
  cleanupDataDirs();
});

describe("createMirrorOperations", () => {
  it("reads the summary through the injected store", () => {
    const store = makeStore({
      github: {
        enabled: true,
        mirror: FAST_A,
        auto: false,
        speedtest: { results: { [FAST_A]: 88 }, failed: [], tested_at: "2026-01-02T03:04:05.000Z" },
      },
    });
    const ops = createMirrorOperations(silentReporter(), { store });

    const summary = ops.summary();

    expect(summary.activeHost).toBe(FAST_A);
    expect(summary.display).toBe(`${FAST_A}镜像`);
    expect(summary.enabled).toBe(true);
    expect(summary.auto).toBe(false);
    expect(summary.testedAt).toBe("2026-01-02T03:04:05.000Z");
    expect(summary.ok).toBe(1);
  });

  it("delegates setMirror to the persisted choice and git apply", async () => {
    const store = makeStore({});
    const applied: string[] = [];
    const ops = createMirrorOperations(silentReporter(), {
      store,
      probe: async () => null,
      verify: async () => null,
      applyGit: async (host) => {
        applied.push(host);
        return true;
      },
    });

    const outcome = await ops.setMirror(FAST_A);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected success");
    expect(outcome.data.activeHost).toBe(FAST_A);
    expect(applied).toEqual([FAST_A]);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: false });
  });

  it("reports a git apply failure as ok:false", async () => {
    const store = makeStore({});
    const ops = createMirrorOperations(silentReporter(), {
      store,
      probe: async () => null,
      verify: async () => null,
      applyGit: async () => false,
    });

    const outcome = await ops.setMirror(FAST_A);

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected failure");
    expect(outcome.message).toBe("镜像已保存，但写入 git 全局配置失败");
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: false });
  });

  it("delegates setAuto without applying git", async () => {
    const store = makeStore({
      github: { enabled: true, mirror: FAST_A, auto: true, speedtest: { results: {}, failed: [], tested_at: "" } },
    });
    let applied = 0;
    const ops = createMirrorOperations(silentReporter(), {
      store,
      probe: async () => null,
      verify: async () => null,
      applyGit: async () => {
        applied += 1;
        return true;
      },
    });

    const outcome = await ops.setAuto(false);

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected success");
    expect(outcome.data.auto).toBe(false);
    expect(applied).toBe(0);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: false });
  });
});

describe("isMigrateMode", () => {
  it("accepts exactly the four migrate modes", () => {
    expect(MIGRATE_MODES).toEqual(["move", "copy_data", "copy_config", "copy_all"]);
    for (const mode of MIGRATE_MODES) expect(isMigrateMode(mode)).toBe(true);
    for (const value of ["", "MOVE", "copy", undefined, null, 1]) expect(isMigrateMode(value)).toBe(false);
  });
});

describe("migrateSt", () => {
  it("fails without touching the filesystem for an invalid source path", async () => {
    const missing = path.join(makeDataDir(), "missing-install");

    const outcome = await migrateSt({ sourcePath: missing, mode: "move", backup: true }, silentReporter());

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected failure");
    expect(outcome.message).toContain("无效的 SillyTavern 安装");
  });
});

function tempStDir(): string {
  const dir = path.join(makeDataDir(), "SillyTavern");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

describe("applyStConfigOperation", () => {
  it("writes a valid port and returns the applied state", async () => {
    const dir = tempStDir();

    const outcome = await applyStConfigOperation(dir, { action: "port", port: 8123 }, silentReporter());

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error("expected success");
    expect(outcome.data.port).toBe(8123);
    expect(outcome.message).toContain("8123");
    expect(readStConfig(dir).state.port).toBe(8123);
  });

  it("rejects an invalid port without writing config.yaml", async () => {
    const dir = tempStDir();
    const configPath = path.join(dir, "config.yaml");
    fs.writeFileSync(configPath, "port: 8000\n");
    const before = fs.readFileSync(configPath);

    const outcome = await applyStConfigOperation(dir, { action: "port", port: 0 }, silentReporter());

    expect(outcome.ok).toBe(false);
    if (outcome.ok) throw new Error("expected failure");
    expect(outcome.message).toContain("1-65535");
    expect(fs.readFileSync(configPath)).toEqual(before);
  });

  it("reads without creating or modifying config.yaml", () => {
    const dir = tempStDir();
    const configPath = path.join(dir, "config.yaml");

    const missing = readStConfigOperation(dir);
    expect(missing.state.port).toBe(8000);
    expect(fs.existsSync(configPath)).toBe(false);

    fs.writeFileSync(configPath, "port: 8123\n# keep\n");
    const before = fs.readFileSync(configPath);
    const existing = readStConfigOperation(dir);
    expect(existing.state.port).toBe(8123);
    expect(existing.warnings).toEqual([]);
    expect(fs.readFileSync(configPath)).toEqual(before);
  });
});
