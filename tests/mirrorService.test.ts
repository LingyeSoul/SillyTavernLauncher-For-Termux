import { describe, expect, it } from "vitest";
import {
  createMirrorService,
  type MirrorService,
  type MirrorServiceDeps,
} from "../src/services/mirrorService.ts";
import { MIRROR_SOURCES, OFFICIAL_MIRROR } from "../src/services/mirrors/registry.ts";
import { readMirrorState, type MirrorStoreLike } from "../src/services/mirrors/state.ts";
import type { MirrorProbe } from "../src/services/mirrors/probe.ts";
import { silentReporter, type Reporter } from "../src/services/reporter.ts";

/** Fake configStore: only the get/set/save surface with dotted-key semantics. */
function makeStore(initial: Record<string, unknown>): MirrorStoreLike & {
  data: Record<string, unknown>;
  saves: number;
} {
  const store = {
    data: initial as Record<string, unknown>,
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
      cursor[parts[parts.length - 1] ?? ""] = value;
    },
    save(): void {
      store.saves += 1;
    },
  };
  return store;
}

function enabledState(host: string, extra: Record<string, unknown>): Record<string, unknown> {
  return {
    github: {
      enabled: true,
      mirror: host,
      auto: true,
      speedtest: { results: {}, failed: [], tested_at: "" },
      ...extra,
    },
  };
}

function tableProbe(table: Record<string, number | null>): { probe: MirrorProbe; calls: string[] } {
  const calls: string[] = [];
  return {
    calls,
    probe: async (host: string) => {
      calls.push(host);
      return table[host] ?? null;
    },
  };
}

function applyRecorder(ok: boolean): {
  calls: string[];
  applyGit: (host: string, report: Reporter) => Promise<boolean>;
} {
  const calls: string[] = [];
  return {
    calls,
    applyGit: async (host: string) => {
      calls.push(host);
      return ok;
    },
  };
}

function collectReporter(): { report: Reporter; lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    report: (line: string) => {
      lines.push(line);
    },
  };
}

function buildService(
  store: MirrorStoreLike,
  probe: MirrorProbe,
  verify: MirrorProbe,
  applyGit: (host: string, report: Reporter) => Promise<boolean>,
  report: Reporter,
): MirrorService {
  const deps: MirrorServiceDeps = { store, probe, verify, applyGit, report };
  return createMirrorService(deps);
}

const FAST_A = "github.dpik.top";
const FAST_B = "gh.ddlc.top";

describe("mirrorService summary", () => {
  it("reports the initial official state in registry order", () => {
    const store = makeStore({});
    const service = buildService(store, async () => null, async () => null, async () => true, silentReporter());
    const summary = service.summary();

    expect(summary.activeHost).toBe(OFFICIAL_MIRROR);
    expect(summary.display).toBe("GitHub官方源");
    expect(summary.enabled).toBe(false);
    expect(summary.auto).toBe(true);
    expect(summary.testedAt).toBe("");
    expect(summary.ok).toBe(0);
    expect(summary.failed).toBe(0);
    expect(summary.mirrors).toHaveLength(MIRROR_SOURCES.length);
    expect(summary.mirrors[0]).toEqual({
      host: FAST_A,
      tier: "fast",
      reportedMs: 497,
      latencyMs: null,
      failed: false,
    });
  });
});

describe("mirrorService setChoice", () => {
  it("rejects invalid input without touching git or state", async () => {
    const store = makeStore({});
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.setChoice("!!bad!!");

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.message).toContain("无效的镜像源");
    expect(apply.calls).toEqual([]);
    expect(readMirrorState(store).host).toBe(OFFICIAL_MIRROR);
  });

  it("persists a manual choice and applies the active host", async () => {
    const store = makeStore({});
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.setChoice(FAST_A);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toBe(`${FAST_A}镜像 已生效`);
    expect(result.data.activeHost).toBe(FAST_A);
    expect(apply.calls).toEqual([FAST_A]);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: false });
  });

  it("reports a git apply failure while keeping the saved state", async () => {
    const store = makeStore({});
    const apply = applyRecorder(false);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.setChoice(FAST_A);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.message).toBe("镜像已保存，但写入 git 全局配置失败");
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: false });
  });
});

describe("mirrorService setAuto / enableSmart", () => {
  it("setAuto only writes state and never applies git", async () => {
    const store = makeStore(enabledState(FAST_A, {}));
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.setAuto(false);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toBe("已切换为手动指定模式");
    expect(apply.calls).toEqual([]);
    expect(readMirrorState(store).auto).toBe(false);
  });

  it("enableSmart enables auto mode and applies the current active host", async () => {
    const store = makeStore({ github: { enabled: false, mirror: FAST_A, auto: true } });
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.enableSmart();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toBe("智能镜像已开启");
    expect(apply.calls).toEqual([FAST_A]);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_A, auto: true });
  });
});

describe("mirrorService disable", () => {
  it("disables acceleration but keeps the remembered host", async () => {
    const store = makeStore(enabledState(FAST_A, {}));
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.disable();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(readMirrorState(store)).toMatchObject({ enabled: false, host: FAST_A, auto: true });
    expect(apply.calls).toEqual([OFFICIAL_MIRROR]);
  });

  it("reports a config save failure instead of success", async () => {
    const store = makeStore({});
    store.save = () => {
      throw new Error("disk full");
    };
    const service = buildService(store, async () => null, async () => null, async () => true, silentReporter());

    const result = await service.setAuto(false);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.message).toBe("保存镜像配置失败");
  });
});

describe("mirrorService speedtest", () => {
  it("writes the speedtest snapshot and reports progress lines", async () => {
    const store = makeStore({});
    const table = tableProbe({ [FAST_A]: 111, [FAST_B]: 222 });
    const collected = collectReporter();
    const service = buildService(store, table.probe, async () => null, async () => true, collected.report);

    const result = await service.speedtest();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    const state = readMirrorState(store);
    expect(state.speedtest.results).toEqual({ [FAST_A]: 111, [FAST_B]: 222 });
    expect(state.speedtest.failed).toHaveLength(MIRROR_SOURCES.length - 2);
    expect(state.speedtest.tested_at).not.toBe("");
    expect(result.data.ok).toBe(2);
    expect(result.data.failed).toBe(MIRROR_SOURCES.length - 2);
    expect(result.message).toBe(`测速完成：2 个可用 / ${MIRROR_SOURCES.length - 2} 个不可达`);
    expect(collected.lines[0]).toBe(`镜像全量测速开始（${MIRROR_SOURCES.length} 站，ping 探测）`);
    expect(collected.lines).toContain(`测速 ${FAST_A}: 111ms`);
    expect(collected.lines).toContain(`测速 ${FAST_B}: 222ms`);
    expect(result.data.mirrors.find((mirror) => mirror.host === FAST_A)).toMatchObject({
      latencyMs: 111,
      failed: false,
    });
    expect(result.data.mirrors.find((mirror) => mirror.host === MIRROR_SOURCES[2].host)?.failed).toBe(true);
  });
});

describe("mirrorService autoSelect", () => {
  it("selects the fastest first-batch mirror and applies it", async () => {
    const store = makeStore(enabledState("", {}));
    const table = tableProbe({ [FAST_A]: 320, [FAST_B]: 120 });
    const apply = applyRecorder(true);
    const service = buildService(store, table.probe, async () => null, apply.applyGit, silentReporter());

    const result = await service.autoSelect();

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toContain(FAST_B);
    expect(result.data.activeHost).toBe(FAST_B);
    expect(apply.calls).toEqual([FAST_B]);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, host: FAST_B, auto: true });
  });

  it("fails with the selection message when no mirror is reachable", async () => {
    const store = makeStore(enabledState("", {}));
    const apply = applyRecorder(true);
    const service = buildService(store, async () => null, async () => null, apply.applyGit, silentReporter());

    const result = await service.autoSelect();

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected failure");
    expect(result.message).toContain("自动测速未找到可用镜像");
    expect(apply.calls).toEqual([]);
    expect(readMirrorState(store)).toMatchObject({ enabled: true, auto: true });
  });
});

describe("mirrorService failover", () => {
  it("keeps the current mirror when verification still succeeds", async () => {
    const store = makeStore(enabledState(FAST_A, {}));
    const candidate = tableProbe({ [FAST_B]: 70 });
    const apply = applyRecorder(true);
    const service = buildService(store, candidate.probe, async () => 90, apply.applyGit, silentReporter());

    const result = await service.failover("git clone 失败");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toContain("与镜像无关");
    expect(result.data.activeHost).toBe(FAST_A);
    expect(apply.calls).toEqual([]);
    expect(candidate.calls).toEqual([]);
    expect(store.saves).toBe(0);
  });

  it("switches and applies git when verification fails and a candidate is reachable", async () => {
    const store = makeStore(enabledState(FAST_A, {}));
    const candidate = tableProbe({ [FAST_B]: 70 });
    const apply = applyRecorder(true);
    const service = buildService(store, candidate.probe, async () => null, apply.applyGit, silentReporter());

    const result = await service.failover("git pull 失败");

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("expected success");
    expect(result.message).toContain("已自动切换至");
    expect(result.data.activeHost).toBe(FAST_B);
    expect(apply.calls).toEqual([FAST_B]);
    expect(candidate.calls.length).toBeGreaterThan(0);
    expect(readMirrorState(store).host).toBe(FAST_B);
  });
});
