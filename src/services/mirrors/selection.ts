/**
 * Mirror selection and failover: candidate probing, auto-selection and health verification.
 */
import { getConfigStore } from "../configStore.ts";
import { logError } from "../errorLog.ts";
import { MIRROR_SOURCES, OFFICIAL_MIRROR, isValidMirrorHost, type MirrorSource } from "./registry.ts";
import {
  activeMirrorHost,
  readMirrorState,
  persistMirrorState,
  type MirrorSpeedTest,
  type MirrorStoreLike,
} from "./state.ts";
import type { MirrorProbe } from "./probe.ts";

/** 自动选优/切换的候选批次大小（并行探测数；一批全灭才试下一批） */
export const MIRROR_CANDIDATE_BATCH = 6;

/** 自动选优最多试几批（6×3=18 站；全灭则判定无可用镜像，避免无谓打满 54 站） */
export const MIRROR_AUTO_BATCH_LIMIT = 3;

/** 从测速结果挑最快（跳过 exclude；并列时按注册表次序，保证结果稳定可测） */
export function pickFastestMirror(
  results: Record<string, number>,
  exclude: Iterable<string> = [],
): { host: string; latencyMs: number } | null {
  const excluded = new Set(exclude);
  let best: { host: string; latencyMs: number } | null = null;
  for (const source of MIRROR_SOURCES) {
    const latencyMs: number | undefined = results[source.host];
    if (latencyMs === undefined || excluded.has(source.host)) continue;
    if (best === null || latencyMs < best.latencyMs) best = { host: source.host, latencyMs };
  }
  return best;
}

/** 候选镜像（注册表顺序 = fast → medium → legacy；failed 跳过） */
export function orderedCandidates(speedtest: MirrorSpeedTest): MirrorSource[] {
  const failed = new Set(speedtest.failed);
  return MIRROR_SOURCES.filter((source) => !failed.has(source.host));
}

export interface MirrorSelectionOptions {
  /** 候选/批量探针（ping：零服务端应用层负载） */
  probe: MirrorProbe;
  /** 当前镜像的健康取证探针（默认同 probe；生产注入真实请求——ping 通不代表
   *  反代活着，取证必须打一次真实链路，仅单站单次，不构成批量负载） */
  verify?: MirrorProbe;
  store?: MirrorStoreLike;
  now?: () => Date;
  /** 候选批次大小（默认 6） */
  batchSize?: number;
  /** 最多试几批（默认 3） */
  batchLimit?: number;
}

export interface MirrorSelectionOutcome {
  /** 本次选定/维持的镜像 host（'' = 无可用镜像，调用方保持原状） */
  host: string;
  latencyMs: number | null;
  /** 选中项是否与切换前不同 */
  changed: boolean;
  /** 是否因无可用镜像而放弃（host 为空） */
  exhausted: boolean;
  message: string;
  speedtest: MirrorSpeedTest;
}

/** 逐批并行探测候选，返回首个（也是最快的一批内最快）可用镜像 */
async function probeCandidates(
  candidates: readonly MirrorSource[],
  options: MirrorSelectionOptions,
  accumulate: { results: Record<string, number>; failed: string[] },
): Promise<{ host: string; latencyMs: number } | null> {
  const batchSize = Math.max(1, options.batchSize ?? MIRROR_CANDIDATE_BATCH);
  const batchLimit = Math.max(1, options.batchLimit ?? MIRROR_AUTO_BATCH_LIMIT);
  for (let batch = 0; batch < batchLimit; batch += 1) {
    const slice = candidates.slice(batch * batchSize, (batch + 1) * batchSize);
    if (slice.length === 0) break;
    const probed = await Promise.all(
      slice.map(async (source) => {
        let latencyMs: number | null = null;
        try {
          latencyMs = await options.probe(source.host);
        } catch (error) {
          logError("mirrors.probeCandidates", error, source.host);
          latencyMs = null;
        }
        if (latencyMs === null) accumulate.failed.push(source.host);
        else accumulate.results[source.host] = latencyMs;
        return { host: source.host, latencyMs };
      }),
    );
    const fastest = pickFastestMirror(
      Object.fromEntries(
        probed
          .filter((item): item is { host: string; latencyMs: number } => item.latencyMs !== null)
          .map((item) => [item.host, item.latencyMs]),
      ),
    );
    if (fastest !== null) return fastest;
  }
  return null;
}

/**
 * 自动测速选优（"未手动选择时由启动器自动测速选一个"）：
 * 按注册表顺序逐批并行探测，取最快可用站写回配置。
 * 不可用时保持原状（exhausted=true），绝不把用户指到测不通的站。
 */
export async function autoSelectMirror(
  options: MirrorSelectionOptions,
): Promise<MirrorSelectionOutcome> {
  const store = options.store ?? getConfigStore();
  const state = readMirrorState(store);
  const now = options.now ?? (() => new Date());
  const accumulate = { results: { ...state.speedtest.results }, failed: [...state.speedtest.failed] };

  if (!state.enabled) {
    return {
      host: state.host,
      latencyMs: null,
      changed: false,
      exhausted: false,
      message: "当前使用官方源，无需自动选优",
      speedtest: state.speedtest,
    };
  }
  if (!state.auto) {
    return {
      host: state.host,
      latencyMs: null,
      changed: false,
      exhausted: false,
      message: "已手动指定镜像源，跳过自动选优",
      speedtest: state.speedtest,
    };
  }

  const candidates = orderedCandidates(state.speedtest);
  const fastest = await probeCandidates(candidates, options, accumulate);
  const speedtest: MirrorSpeedTest = {
    results: accumulate.results,
    failed: accumulate.failed,
    tested_at: now().toISOString(),
  };
  if (fastest === null) {
    // 候选全灭（多为整体断网）：清空 failed，不把镜像池锁死（与 failover 全灭路径同一原则）
    persistMirrorState({ speedtest: { results: accumulate.results, failed: [], tested_at: speedtest.tested_at } }, store);
    return {
      host: "",
      latencyMs: null,
      changed: false,
      exhausted: true,
      message: `自动测速未找到可用镜像（已试 ${accumulate.failed.length} 个），改用官方源`,
      speedtest,
    };
  }
  const changed = fastest.host !== state.host;
  persistMirrorState({ host: fastest.host, speedtest }, store);
  return {
    host: fastest.host,
    latencyMs: fastest.latencyMs,
    changed,
    exhausted: false,
    message: `自动测速选定镜像 ${fastest.host}（${fastest.latencyMs} ms）`,
    speedtest,
  };
}

/**
 * git 网络类失败的 stderr/消息特征（有文本可判的链路用它过滤，避免把
 * "目录已存在/路径非法"之类的本地失败也送进探针流程）。
 * 覆盖 git 自身的连接类报错、平台 fetch 的直连异常（ENOTFOUND/ECONNREFUSED/
 * ETIMEDOUT 等）与证书链失败。
 */
const NETWORK_FAILURE_RE =
  /could not resolve host|failed to connect|unable to access|connection (?:timed out|refused|reset)|operation timed out|timed out|network is unreachable|no route to host|early eof|rpc failed|the remote end hung up|ssl certificate problem|certificate verify|empty server response|httperror|fetch failed|socket hang up|econnrefused|econnreset|enotfound|etimedout|eproto|einval.*tls/i;

export function isNetworkFailureText(text: string): boolean {
  return NETWORK_FAILURE_RE.test(text);
}

export interface MirrorFailoverOutcome {
  switched: boolean;
  from: string;
  to: string;
  latencyMs: number | null;
  message: string;
  /** 是否遍历完候选仍无可用镜像（此时保持原镜像不动） */
  exhausted: boolean;
}

/**
 * 镜像故障切换：当前镜像导致 git 网络错误时调用。
 * 先取证再归因（红线：未验证的归因是甩锅）——探活当前镜像，仍可达说明本次失败
 * 与镜像无关（磁盘/路径/仓库自身问题），配置一律不动；
 * 确不可达才把当前镜像记入 failed、逐批探测候选并切到最快可用站。
 * 手动模式（auto=false）不自动切换，只回报原因。
 */
export async function failoverMirror(
  reason: string,
  options: MirrorSelectionOptions,
): Promise<MirrorFailoverOutcome> {
  const store = options.store ?? getConfigStore();
  const state = readMirrorState(store);
  const now = options.now ?? (() => new Date());
  const current = activeMirrorHost(store);

  if (!state.enabled || !state.auto || !isValidMirrorHost(state.host)) {
    return {
      switched: false,
      from: current,
      to: current,
      latencyMs: null,
      exhausted: false,
      message: `手动模式：${current} 失败后不自动切换（原因：${reason}）`,
    };
  }

  // 取证：当前镜像仍可达 → 本次失败不是镜像的锅，保持用户设置不动
  // （ping 只证明主机活着，代理链路是否通必须打一次真实请求——故用 verify）
  const verifyProbe = options.verify ?? options.probe;
  let currentLatency: number | null = null;
  try {
    currentLatency = await verifyProbe(state.host);
  } catch (error) {
    logError("mirrors.failoverVerify", error, state.host);
    currentLatency = null;
  }
  if (currentLatency !== null) {
    return {
      switched: false,
      from: state.host,
      to: state.host,
      latencyMs: currentLatency,
      exhausted: false,
      message: `镜像 ${state.host} 探活正常（${currentLatency} ms），本次失败与镜像无关，保持当前设置（${reason}）`,
    };
  }

  const failed = [...new Set([...state.speedtest.failed, state.host])];
  const results = { ...state.speedtest.results };
  delete results[state.host];
  const accumulate = { results, failed };
  const candidates = orderedCandidates({ results, failed, tested_at: state.speedtest.tested_at });
  const fastest = await probeCandidates(candidates, options, accumulate);
  const speedtest: MirrorSpeedTest = {
    results: accumulate.results,
    failed: accumulate.failed,
    tested_at: now().toISOString(),
  };

  if (fastest === null) {
    // 全灭：清空 failed（网络整体异常时不该把镜像池锁死），保持当前选定值
    persistMirrorState(
      { speedtest: { results: accumulate.results, failed: [], tested_at: speedtest.tested_at } },
      store,
    );
    return {
      switched: false,
      from: state.host,
      to: state.host,
      latencyMs: null,
      exhausted: true,
      message: `镜像 ${state.host} 不可用且无备用镜像可达，保持原设置（原因：${reason}）`,
    };
  }

  persistMirrorState({ host: fastest.host, speedtest }, store);
  return {
    switched: true,
    from: state.host,
    to: fastest.host,
    latencyMs: fastest.latencyMs,
    exhausted: false,
    message: `镜像 ${state.host} 不可用（${reason}），已自动切换至 ${fastest.host}（${fastest.latencyMs} ms）`,
  };
}

/**
 * 启动自愈：自动模式下若尚未选定镜像（host 为空/官方哨兵），跑一次自动选优。
 * 已选定（含自定义域名）→ 直接沿用，不因测速结果过期而换源——自动切换只发生在
 * 镜像失效时（failoverMirror 取证判死），不为边际速度收益牺牲稳定性。
 * 手动模式 / 官方源直接返回 null（无需动作）。
 */
export async function ensureMirrorSelection(
  options: MirrorSelectionOptions,
): Promise<MirrorSelectionOutcome | null> {
  const store = options.store ?? getConfigStore();
  const state = readMirrorState(store);
  if (!state.enabled || !state.auto) return null;
  if (state.host !== "" && state.host !== OFFICIAL_MIRROR) return null;
  return autoSelectMirror(options);
}
