/**
 * Pure SillyTavern config edits.
 * Every exported function returns a new state and never writes files.
 */
import type { StConfigState } from "./read.ts";

export type StConfigAction =
  | { action: "port"; port: number }
  | { action: "listen"; enabled: boolean }
  | { action: "whitelist"; ips: string[]; mode?: boolean; forwarded?: boolean }
  | { action: "host_whitelist"; hosts: string[]; enabled?: boolean; scan?: boolean }
  | { action: "unified"; enabled: boolean }
  | { action: "auto_subnet"; localIp: string | null };

export interface StConfigEditResult {
  next: StConfigState;
  ok: boolean;
  message: string;
}

function cloneState(state: StConfigState): StConfigState {
  return {
    ...state,
    hostWhitelistHosts: [...state.hostWhitelistHosts],
    whitelistIps: [...state.whitelistIps],
  };
}

/** Expand an IPv6 address into eight groups; null when the form is unsupported. */
function expandIpv6(ip: string): string[] | null {
  const clean = ip.split("%")[0];
  if (clean.includes(".")) return null;
  if (!clean.includes("::")) {
    const groups = clean.split(":");
    return groups.length === 8 && groups.every((group) => group.length > 0) ? groups : null;
  }
  const [head, tail] = clean.split("::");
  const headGroups = head ? head.split(":").filter(Boolean) : [];
  const tailGroups = tail ? tail.split(":").filter(Boolean) : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  if (missing < 1) return null;
  return [...headGroups, ...Array<string>(missing).fill("0"), ...tailGroups];
}

/** Extract a whitelist subnet pattern from an IP (IPv4 → x.y.z.*; IPv6 → first four groups + ::*). */
export function subnetFromIp(ip: string): string | null {
  try {
    if (ip.includes(":")) {
      const groups = expandIpv6(ip);
      if (!groups) return ip;
      return `${groups.slice(0, 4).join(":")}::*`;
    }
    const parts = ip.split(".");
    if (parts.length === 4) return `${parts[0]}.${parts[1]}.${parts[2]}.*`;
    return null;
  } catch {
    return null;
  }
}

function isValidIpOrPattern(entry: string): boolean {
  if (!entry || entry === "localhost") return false;
  const ipv4 = /^(\d{1,3}\.){3}\d{1,3}(\.\*)?$/;
  const ipv6 = /^[0-9a-fA-F:]+::?[0-9a-fA-F:]*$|^\[[0-9a-fA-F:]+\]$|^[0-9a-fA-F:]+::\*$/;
  const cidr4 = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;
  const cidr6 = /^[0-9a-fA-F:]+\/\d{1,3}$/;
  const wildcard = /^(\d{1,3}\.){0,3}\*$|^(\d{1,3}\.){0,2}\*\.\*$/;
  return ipv4.test(entry) || ipv6.test(entry) || cidr4.test(entry) || cidr6.test(entry) || wildcard.test(entry);
}

/** Copy one whitelist into the other. Returns a new state; never saves or prints. */
export function syncWhitelists(state: StConfigState, source: "ip" | "host"): StConfigState {
  const next = cloneState(state);
  if (source === "ip") {
    const hosts: string[] = [];
    if (next.hostWhitelistHosts.includes("localhost")) hosts.push("localhost");
    for (const ip of next.whitelistIps) {
      hosts.push(ip.includes(":") && !ip.startsWith("[") ? `[${ip}]` : ip);
    }
    next.hostWhitelistHosts = hosts;
  } else {
    const ips: string[] = [];
    for (const host of next.hostWhitelistHosts) {
      if (host === "localhost") continue;
      if (host.startsWith("[") && host.endsWith("]")) {
        const inner = host.slice(1, -1);
        if (isValidIpOrPattern(inner)) ips.push(inner);
      } else if (isValidIpOrPattern(host)) {
        ips.push(host);
      }
    }
    next.whitelistIps = ips;
  }
  return next;
}

export function applyStConfigAction(state: StConfigState, action: StConfigAction): StConfigEditResult {
  switch (action.action) {
    case "port": {
      if (!Number.isInteger(action.port) || action.port < 1 || action.port > 65535) {
        return { next: cloneState(state), ok: false, message: "端口号必须在 1-65535 范围内" };
      }
      const next = cloneState(state);
      next.port = action.port;
      return { next, ok: true, message: `端口已设置为 ${action.port}（重启 ST 后生效）` };
    }
    case "listen": {
      const next = cloneState(state);
      next.listen = action.enabled;
      return {
        next,
        ok: true,
        message: `局域网监听已${action.enabled ? "启用" : "禁用"}（重启 ST 后生效）`,
      };
    }
    case "whitelist": {
      const next = cloneState(state);
      next.whitelistIps = [...action.ips];
      if (action.mode !== undefined) next.whitelistMode = action.mode;
      if (action.forwarded !== undefined) next.enableForwardedWhitelist = action.forwarded;
      const synced = next.unifiedWhitelist ? syncWhitelists(next, "ip") : next;
      return { next: synced, ok: true, message: `IP 白名单已更新，共 ${action.ips.length} 条` };
    }
    case "host_whitelist": {
      const next = cloneState(state);
      next.hostWhitelistHosts = [...action.hosts];
      if (action.enabled !== undefined) next.hostWhitelistEnabled = action.enabled;
      if (action.scan !== undefined) next.hostWhitelistScan = action.scan;
      return { next, ok: true, message: `主机白名单已更新，共 ${action.hosts.length} 条` };
    }
    case "unified": {
      const next = cloneState(state);
      next.unifiedWhitelist = action.enabled;
      const synced = action.enabled ? syncWhitelists(next, "ip") : next;
      return {
        next: synced,
        ok: true,
        message: `统一白名单同步已${action.enabled ? "启用" : "禁用"}`,
      };
    }
    case "auto_subnet": {
      if (action.localIp === null || action.localIp === "127.0.0.1" || action.localIp === "::1") {
        return { next: cloneState(state), ok: false, message: "无法获取本地IP，白名单未更新" };
      }
      const subnet = subnetFromIp(action.localIp);
      const next = cloneState(state);
      const added = subnet !== null && !next.whitelistIps.includes(subnet);
      if (added) next.whitelistIps.unshift(subnet);
      if (!next.whitelistIps.includes("127.0.0.1")) next.whitelistIps.push("127.0.0.1");
      if (!next.whitelistIps.includes("::1")) next.whitelistIps.push("::1");
      const synced = next.unifiedWhitelist ? syncWhitelists(next, "ip") : next;
      return {
        next: synced,
        ok: true,
        message: added ? `白名单已更新，添加网段: ${subnet}` : "白名单未变化",
      };
    }
  }
}
