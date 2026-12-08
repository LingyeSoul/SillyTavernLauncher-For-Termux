/**
 * Read-only access to SillyTavern config.yaml.
 * This module never writes files and never consumes whitelist.txt.
 */
import * as fs from "node:fs";
import { parseDocument } from "yaml";
import type { StConfigState } from "../../contract/stConfig.ts";

export type { StConfigState };

export const DEFAULT_STATE: Readonly<StConfigState> = {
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

export interface StConfigReadResult {
  state: StConfigState;
  warnings: string[];
}

function defaultState(): StConfigState {
  return {
    ...DEFAULT_STATE,
    hostWhitelistHosts: [...DEFAULT_STATE.hostWhitelistHosts],
    whitelistIps: [...DEFAULT_STATE.whitelistIps],
  };
}

function cloneArray(value: unknown, fallback: readonly string[]): string[] {
  return Array.isArray(value) ? [...(value as string[])] : [...fallback];
}

export function readStConfig(baseStDir: string): StConfigReadResult {
  const configPath = `${baseStDir}/config.yaml`;
  try {
    const content = fs.readFileSync(configPath, "utf-8");
    const doc = parseDocument(content);
    if (doc.errors.length > 0) throw doc.errors[0];
    const raw = doc.toJS();
    const data = raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};

    const get = (key: string, fallback: unknown): unknown => {
      const value = data[key];
      return value === undefined || value === null ? fallback : value;
    };
    const getIn = (path: string[], fallback: unknown): unknown => {
      let current: unknown = data;
      for (const key of path) {
        if (current === null || typeof current !== "object" || Array.isArray(current)) return fallback;
        current = (current as Record<string, unknown>)[key];
      }
      return current === undefined || current === null ? fallback : current;
    };

    return {
      state: {
        listen: Boolean(get("listen", false)),
        port: Number(get("port", 8000)) || 8000,
        hostWhitelistEnabled: Boolean(getIn(["hostWhitelist", "enabled"], false)),
        hostWhitelistScan: Boolean(getIn(["hostWhitelist", "scan"], true)),
        hostWhitelistHosts: cloneArray(
          getIn(["hostWhitelist", "hosts"], DEFAULT_STATE.hostWhitelistHosts),
          DEFAULT_STATE.hostWhitelistHosts,
        ),
        whitelistMode: Boolean(get("whitelistMode", true)),
        enableForwardedWhitelist: Boolean(get("enableForwardedWhitelist", true)),
        whitelistIps: cloneArray(get("whitelist", DEFAULT_STATE.whitelistIps), DEFAULT_STATE.whitelistIps),
        unifiedWhitelist: Boolean(get("unifiedWhitelist", false)),
      },
      warnings: [],
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { state: defaultState(), warnings: [] };
    }
    return {
      state: defaultState(),
      warnings: [`加载配置文件时出错: ${String(error)}`],
    };
  }
}
