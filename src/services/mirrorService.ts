/**
 * Deep facade over mirror registry, state, probes, selection and gitconfig effects.
 * Callers get one small interface instead of the whole mirrors module surface.
 */
import type { Outcome } from "../shared/outcome.ts";
import { failure, success } from "../shared/outcome.ts";
import type { Reporter } from "./reporter.ts";
import { MIRROR_SOURCES, mirrorDisplayName } from "./mirrors/registry.ts";
import { activeMirrorHost, persistMirrorState, readMirrorState, type MirrorStoreLike } from "./mirrors/state.ts";
import { speedTestMirrors, type MirrorProbe } from "./mirrors/probe.ts";
import { autoSelectMirror, failoverMirror } from "./mirrors/selection.ts";
import { setMirrorChoice, validateMirrorInput } from "./mirrors/actions.ts";

export interface MirrorView {
  host: string;
  tier: "fast" | "medium" | "legacy";
  reportedMs: number | null;
  latencyMs: number | null;
  failed: boolean;
}

export interface MirrorSummary {
  activeHost: string;
  display: string;
  enabled: boolean;
  auto: boolean;
  testedAt: string;
  ok: number;
  failed: number;
  mirrors: MirrorView[];
}

export interface MirrorServiceDeps {
  store: MirrorStoreLike;
  probe: MirrorProbe;
  verify: MirrorProbe;
  applyGit: (host: string, report: Reporter) => Promise<boolean>;
  report: Reporter;
}

export interface MirrorService {
  summary(): MirrorSummary;
  setChoice(mirror: string): Promise<Outcome<MirrorSummary>>;
  setAuto(auto: boolean): Promise<Outcome<MirrorSummary>>;
  enableSmart(): Promise<Outcome<MirrorSummary>>;
  disable(): Promise<Outcome<MirrorSummary>>;
  speedtest(): Promise<Outcome<MirrorSummary>>;
  autoSelect(): Promise<Outcome<MirrorSummary>>;
  failover(reason: string): Promise<Outcome<MirrorSummary>>;
}

const GIT_APPLY_FAILED_MESSAGE = "镜像已保存，但写入 git 全局配置失败";

/** Dependency-free view of persisted mirror state; shared by GET handlers and the service. */
export function readMirrorSummary(store: MirrorStoreLike): MirrorSummary {
  const state = readMirrorState(store);
  const activeHost = activeMirrorHost(store);
  const failedHosts = new Set(state.speedtest.failed);
  return {
    activeHost,
    display: mirrorDisplayName(activeHost),
    enabled: state.enabled,
    auto: state.auto,
    testedAt: state.speedtest.tested_at,
    ok: Object.keys(state.speedtest.results).length,
    failed: state.speedtest.failed.length,
    mirrors: MIRROR_SOURCES.map((source) => ({
      host: source.host,
      tier: source.tier,
      reportedMs: source.reportedMs ?? null,
      latencyMs: state.speedtest.results[source.host] ?? null,
      failed: failedHosts.has(source.host),
    })),
  };
}

function buildSummary(deps: MirrorServiceDeps): MirrorSummary {
  return readMirrorSummary(deps.store);
}

async function applyGitOrFailure(
  deps: MirrorServiceDeps,
  host: string,
): Promise<Outcome<MirrorSummary> | null> {
  const applied = await deps.applyGit(host, deps.report);
  return applied ? null : failure<MirrorSummary>(GIT_APPLY_FAILED_MESSAGE);
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function createMirrorService(deps: MirrorServiceDeps): MirrorService {
  const summary = (): MirrorSummary => buildSummary(deps);

  return {
    summary,

    async setChoice(mirror: string): Promise<Outcome<MirrorSummary>> {
      try {
        const validated = validateMirrorInput(mirror);
        if (!validated.ok) return failure<MirrorSummary>(validated.message);
        setMirrorChoice(validated.key, deps.store);
        const applyFailure = await applyGitOrFailure(deps, activeMirrorHost(deps.store));
        if (applyFailure !== null) return applyFailure;
        const current = summary();
        return success(current, `${current.display} 已生效`);
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async setAuto(auto: boolean): Promise<Outcome<MirrorSummary>> {
      try {
        persistMirrorState({ auto }, deps.store);
        return success(summary(), `已切换为${auto ? "智能自动" : "手动指定"}模式`);
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async enableSmart(): Promise<Outcome<MirrorSummary>> {
      try {
        persistMirrorState({ enabled: true, auto: true }, deps.store);
        const applyFailure = await applyGitOrFailure(deps, activeMirrorHost(deps.store));
        if (applyFailure !== null) return applyFailure;
        return success(summary(), "智能镜像已开启");
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async disable(): Promise<Outcome<MirrorSummary>> {
      try {
        persistMirrorState({ enabled: false }, deps.store);
        const applyFailure = await applyGitOrFailure(deps, activeMirrorHost(deps.store));
        if (applyFailure !== null) return applyFailure;
        return success(summary(), "已切换为 GitHub 官方源");
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async speedtest(): Promise<Outcome<MirrorSummary>> {
      try {
        const hosts = MIRROR_SOURCES.map((source) => source.host);
        deps.report(`镜像全量测速开始（${hosts.length} 站，ping 探测）`);
        const speedtest = await speedTestMirrors(hosts, {
          probe: deps.probe,
          onResult: (host, latencyMs) => {
            deps.report(`测速 ${host}: ${latencyMs === null ? "不可达" : `${latencyMs}ms`}`);
          },
        });
        persistMirrorState({ speedtest }, deps.store);
        const ok = Object.keys(speedtest.results).length;
        return success(summary(), `测速完成：${ok} 个可用 / ${speedtest.failed.length} 个不可达`);
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async autoSelect(): Promise<Outcome<MirrorSummary>> {
      try {
        persistMirrorState({ enabled: true, auto: true }, deps.store);
        const outcome = await autoSelectMirror({ probe: deps.probe, store: deps.store });
        if (outcome.exhausted || outcome.host === "") return failure<MirrorSummary>(outcome.message);
        const applyFailure = await applyGitOrFailure(deps, outcome.host);
        if (applyFailure !== null) return applyFailure;
        return success(summary(), outcome.message);
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },

    async failover(reason: string): Promise<Outcome<MirrorSummary>> {
      try {
        const outcome = await failoverMirror(reason, {
          probe: deps.probe,
          verify: deps.verify,
          store: deps.store,
        });
        if (outcome.switched) {
          const applyFailure = await applyGitOrFailure(deps, outcome.to);
          if (applyFailure !== null) return applyFailure;
        }
        return success(summary(), outcome.message);
      } catch (error) {
        return failure<MirrorSummary>(messageOf(error));
      }
    },
  };
}
