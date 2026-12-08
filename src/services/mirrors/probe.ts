/**
 * Mirror probes: ping (default), TCP fallback and a real HTTP request for failure evidence.
 */
import { connect as netConnect } from "node:net";
import { run } from "../runtime.ts";
import { logError } from "../errorLog.ts";
import { isValidMirrorHost, isUsableMirrorValue, mirrorPrefixUrl } from "./registry.ts";
import type { MirrorSpeedTest } from "./state.ts";

/**
 * 探针目标：SillyTavern 仓库的 git 智能 HTTP 握手端点（`info/refs`）。
 * 与真实 clone/fetch/pull 的首个请求同路径同形状——仅用于**故障取证**
 * （failoverMirror 里对当前镜像发一次），批量测速一律走 ping（见下）。
 */
export const MIRROR_PROBE_TARGET =
  "https://github.com/SillyTavern/SillyTavern/info/refs?service=git-upload-pack";

export function mirrorProbeUrl(host: string): string {
  return `${mirrorPrefixUrl(host)}${MIRROR_PROBE_TARGET}`;
}

/** 单站测速超时（用户实测延迟集中在 0.5–1.1s，3s 足够容纳慢站） */
export const MIRROR_PROBE_TIMEOUT_MS = 3000;

/** 全量测速并发（54 站：并发 8 时最坏十几秒，通常数秒内出全部结果） */
export const MIRROR_TEST_CONCURRENCY = 8;

/** ping 发包数（两包取最小值，兼顾抖动与耗时） */
export const MIRROR_PING_PACKETS = 2;

/** ping 单包等待上限 */
export const MIRROR_PING_TIMEOUT_MS = 1000;

/** 批量测速用的探针：host → 延迟 ms；不可达（超时/DNS 失败/进程失败）→ null */
export type MirrorProbe = (host: string) => Promise<number | null>;

function errText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 真实请求探针（故障取证）配置 */
export interface MirrorProbeOptions {
  /** fetch 实现（默认平台 fetch；测试注入） */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** 计时器（测试注入假时钟） */
  now?: () => number;
}

/**
 * 真实现（故障取证专用）：GitHub 家族 URL 经镜像前缀后 GET，只认 200。
 * 只在 git 网络操作已经失败后对当前镜像发一次——不用于批量测速（批量走 ping，
 * 避免为每个镜像站拉起真实代理请求浪费服务器资源）。
 */
export function createMirrorProbe(options: MirrorProbeOptions = {}): MirrorProbe {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? MIRROR_PROBE_TIMEOUT_MS;
  const now = options.now ?? (() => Date.now());
  return async (host: string): Promise<number | null> => {
    if (!isUsableMirrorValue(host)) return null;
    if (process.env.STL_NO_NETWORK === "1") return null;
    const startedAt = now();
    try {
      const response = await fetchImpl(mirrorProbeUrl(host), {
        method: "GET",
        headers: { "User-Agent": "SillyTavernLauncher/1.0" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const elapsed = now() - startedAt;
      if (response.status !== 200) return null;
      // 读取并丢弃响应体：确保计时覆盖到真实数据传输（部分代理先回头后拉源站）
      try {
        await response.arrayBuffer();
      } catch {
        // 体读取失败不改变已达成的 HTTP 200 结论（延迟仍有效）
      }
      return elapsed;
    } catch (error) {
      logError("mirrors.probe", error, host);
      return null;
    }
  };
}

/**
 * ping 输出 → 延迟 ms（取最小值，抗单包抖动；无匹配 = 不可达）。
 * 只匹配「数值 + ms」这一跨语言稳定的片段（zh "时间=23ms" / en "time=23ms" /
 * fr "temps=23 ms" 均命中），不依赖任何 UI 语言文案；`,` 小数分隔符归一为 `.`。
 */
export function parsePingLatency(output: string): number | null {
  const times: number[] = [];
  const re = /[=<>]\s*(\d+(?:[.,]\d+)?)\s*ms/gi;
  for (const match of output.matchAll(re)) {
    const value = Number((match[1] ?? "").replace(",", "."));
    if (Number.isFinite(value)) times.push(value);
  }
  if (times.length === 0) return null;
  return Math.min(...times);
}

/** 非 ASCII 主机名（IDN，如 ghf.无名氏.top）→ punycode：ping/DNS 层不接受原字面量 */
export function toAsciiHost(host: string): string {
  try {
    return new URL(`https://${host}/`).hostname;
  } catch {
    return host;
  }
}

/**
 * 默认 ping 执行：系统 ping 二包（Windows -n/-w，POSIX -c/-W；Termux 的
 * toybox ping 走 POSIX 分支）。run() 的超时硬杀兜底进程挂死的情况。
 */
async function defaultRunPing(host: string, packets: number, timeoutMs: number): Promise<string> {
  const target = toAsciiHost(host);
  const cmd =
    process.platform === "win32"
      ? ["ping", "-n", String(packets), "-w", String(timeoutMs), target]
      : ["ping", "-c", String(packets), "-W", String(Math.ceil(timeoutMs / 1000)), target];
  const result = await run(cmd, { timeoutMs: packets * (timeoutMs + 1500) + 2000 });
  // Windows 部分错误统计走 stderr；一起交给解析器
  return `${result.stdout}\n${result.stderr}`;
}

/** 默认 TCP 443 握手计时（ICMP 被屏蔽的站用它区分「主机活着」与「真不可达」） */
function defaultTcpProbe(host: string, timeoutMs: number): Promise<number | null> {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    let settled = false;
    const socket = netConnect({ host: toAsciiHost(host), port: 443 });
    const finish = (value: number | null): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(Date.now() - startedAt));
    socket.once("timeout", () => finish(null));
    socket.once("error", () => finish(null));
  });
}

/** ping 探针配置 */
export interface MirrorPingOptions {
  /** 单包等待上限（默认 1000ms） */
  timeoutMs?: number;
  /** 发包数（默认 2） */
  packets?: number;
  /** 计时器（测试注入假时钟） */
  now?: () => number;
  /** ping 输出读取（默认 runtime.run 起系统 ping；测试注入假输出） */
  runPing?: (host: string, packets: number, timeoutMs: number) => Promise<string>;
  /** TCP 443 握手计时（默认 node:net；测试注入） */
  tcpProbe?: (host: string, timeoutMs: number) => Promise<number | null>;
}

/**
 * ping 探针（批量测速/选优的默认实现）：
 * ① ICMP（系统 ping，零服务端应用层负载，不消耗镜像站带宽）；
 * ② ICMP 无回复但 TCP 443 可握手 → 用 TCP 握手耗时（部分 CDN/防火墙屏蔽 ICMP，
 *    直接判死会把可用镜像误杀；TCP 通至少证明主机与端口活着）；
 * ③ 两者皆无 → 不可达。
 */
export function createMirrorPingProbe(options: MirrorPingOptions = {}): MirrorProbe {
  const timeoutMs = options.timeoutMs ?? MIRROR_PING_TIMEOUT_MS;
  const packets = options.packets ?? MIRROR_PING_PACKETS;
  const runPing = options.runPing ?? defaultRunPing;
  const tcpProbe = options.tcpProbe ?? defaultTcpProbe;
  return async (host: string): Promise<number | null> => {
    if (!isValidMirrorHost(host)) return null;
    if (process.env.STL_NO_NETWORK === "1") return null;
    try {
      const output = await runPing(host, packets, timeoutMs);
      const icmp = parsePingLatency(output);
      if (icmp !== null) return Math.round(icmp);
    } catch (error) {
      // ping 不可用（无该命令/被策略拦截）→ 落到 TCP 兜底，不因环境缺 ping 判死
      logError("mirrors.ping", error, host);
    }
    try {
      return await tcpProbe(host, timeoutMs + 1000);
    } catch (error) {
      logError("mirrors.tcpProbe", error, host);
      return null;
    }
  };
}

export interface SpeedTestOptions {
  probe: MirrorProbe;
  concurrency?: number;
  /** 每完成一站回调一次（UI 渐进展示；results/failed 为当前累计快照） */
  onResult?: (host: string, latencyMs: number | null) => void;
  now?: () => Date;
}

/** 全量测速（默认 ping 探针）：并发受限，成功项进 results、失败项进 failed；不改变选中项 */
export async function speedTestMirrors(
  hosts: readonly string[],
  options: SpeedTestOptions,
): Promise<MirrorSpeedTest> {
  const concurrency = Math.max(1, options.concurrency ?? MIRROR_TEST_CONCURRENCY);
  const results: Record<string, number> = {};
  const failed: string[] = [];
  const queue = hosts.filter((host) => isValidMirrorHost(host));
  let cursor = 0;

  const worker = async (): Promise<void> => {
    // 显式游标取号：多 worker 共享队列（JS 单线程，取号与自增之间无 await）
    while (cursor < queue.length) {
      const host = queue[cursor];
      cursor += 1;
      let latency: number | null = null;
      try {
        latency = await options.probe(host);
      } catch (error) {
        logError("mirrors.speedTest", error, host);
        latency = null;
      }
      if (latency === null) failed.push(host);
      else results[host] = latency;
      options.onResult?.(host, latency);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  return {
    results,
    failed,
    tested_at: (options.now?.() ?? new Date()).toISOString(),
  };
}
