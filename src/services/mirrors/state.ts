/**
 * Mirror state persisted in config.json under github.*.
 */
import { getConfigStore } from "../configStore.ts";
import { logError } from "../errorLog.ts";
import { OFFICIAL_MIRROR, isUsableMirrorValue, normalizeMirrorValue } from "./registry.ts";

/** 测速结果快照（results 只含成功项；failed 为实测不可用主机，选优时跳过） */
export interface MirrorSpeedTest {
  results: Record<string, number>;
  failed: string[];
  /** 最近一次测速时间（ISO）；'' = 从未测速 */
  tested_at: string;
}

export interface MirrorState {
  /** 是否启用加速镜像（false = 官方源；host 保留作为下次开启的初始值） */
  enabled: boolean;
  /** 选中镜像 host；'' = 尚未选定（自动选优未完成）；'github' = 官方源语义 */
  host: string;
  /** true = 自动测速选优 + 故障自动切换；用户手动选定后置 false */
  auto: boolean;
  speedtest: MirrorSpeedTest;
}

/** configStore 读写面（测试可注入替身，避免触碰真实 config.json） */
export interface MirrorStoreLike {
  get: <T = unknown>(key: string, defaultValue?: T) => T;
  set: (key: string, value: unknown) => void;
  save: () => void;
}

export const EMPTY_SPEED_TEST: MirrorSpeedTest = { results: {}, failed: [], tested_at: "" };

/** 脏配置归一：results 只保留有限正数，failed 只保留字符串 */
export function normalizeSpeedTest(raw: unknown): MirrorSpeedTest {
  if (raw === null || typeof raw !== "object") return { ...EMPTY_SPEED_TEST };
  const source = raw as { results?: unknown; failed?: unknown; tested_at?: unknown };
  const results: Record<string, number> = {};
  if (source.results !== null && typeof source.results === "object") {
    for (const [host, value] of Object.entries(source.results as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value) && value >= 0) results[host] = value;
    }
  }
  const failed = Array.isArray(source.failed)
    ? source.failed.filter((item): item is string => typeof item === "string")
    : [];
  return {
    results,
    failed,
    tested_at: typeof source.tested_at === "string" ? source.tested_at : "",
  };
}

export function readMirrorState(store: MirrorStoreLike = getConfigStore()): MirrorState {
  const rawMirror = normalizeMirrorValue(String(store.get<string>("github.mirror", OFFICIAL_MIRROR) ?? OFFICIAL_MIRROR));
  // enabled 缺省时按旧配置语义推导：旧版选择了镜像（非 'github'）= 当时在加速
  const explicitEnabled = store.get<boolean | undefined>("github.enabled", undefined);
  return {
    enabled: typeof explicitEnabled === "boolean" ? explicitEnabled : rawMirror !== OFFICIAL_MIRROR,
    host: rawMirror,
    auto: store.get<boolean>("github.auto", true),
    speedtest: normalizeSpeedTest(store.get("github.speedtest")),
  };
}

/** 写回状态（失败只记日志；返回是否落盘成功） */
export function writeMirrorState(
  patch: Partial<MirrorState>,
  store: MirrorStoreLike = getConfigStore(),
): boolean {
  try {
    if (patch.enabled !== undefined) store.set("github.enabled", patch.enabled);
    if (patch.host !== undefined) store.set("github.mirror", patch.host);
    if (patch.auto !== undefined) store.set("github.auto", patch.auto);
    if (patch.speedtest !== undefined) store.set("github.speedtest", patch.speedtest);
    store.save();
    return true;
  } catch (error) {
    logError("mirrors.writeMirrorState", error);
    return false;
  }
}

/** Persist a mirror state patch or throw; callers must not report success after a failed write. */
export function persistMirrorState(
  patch: Partial<MirrorState>,
  store: MirrorStoreLike = getConfigStore(),
): void {
  if (!writeMirrorState(patch, store)) throw new Error("保存镜像配置失败");
}

/**
 * 当前生效的镜像 host（全应用唯一读取口）：
 * 未启用 / 未选定 / 主机名不合法 → 官方源（fail-safe，绝不把请求指到乱码域名）。
 */
export function activeMirrorHost(store: MirrorStoreLike = getConfigStore()): string {
  const state = readMirrorState(store);
  if (!state.enabled) return OFFICIAL_MIRROR;
  if (state.host === "" || state.host === OFFICIAL_MIRROR) return OFFICIAL_MIRROR;
  if (!isUsableMirrorValue(state.host)) return OFFICIAL_MIRROR;
  return state.host;
}
