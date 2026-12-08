/**
 * 启动器配置存储 — config.json 原子写入 + 0600 + 递归默认值合并 + 点路径读写。
 * ← src/config.py ConfigManager，行为逐条对齐：
 *   - 原子写：tmp → fsync → chmod 600 → rename
 *   - 默认值合并保留用户设置
 *   - sync.token 自动生成（token_urlsafe(24) ≈ base64url 32 字符）
 */
import * as fs from "node:fs";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { launcherConfigPath } from "./paths.ts";
import {
  defaultConfig,
  normalizeLauncherConfig,
  publicSnapshot as buildPublicSnapshot,
  type LauncherConfig,
  type PublicConfig,
} from "./configSchema.ts";

export type { LauncherConfig, PublicConfig } from "./configSchema.ts";

export function generateToken(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export class ConfigStore {
  private configPath: string;
  private config: LauncherConfig;

  constructor(configPath?: string) {
    this.configPath = configPath ?? launcherConfigPath();
    const existed = fs.existsSync(this.configPath);
    this.config = this.load();
    const normalized = normalizeLauncherConfig(this.config);
    this.config = normalized.config;
    let dirty = normalized.changed || !existed;
    if (!this.get<string>("sync.token")) {
      this.set("sync.token", generateToken());
      dirty = true;
    }
    if (dirty) {
      this.save();
    }
  }

  private load(): LauncherConfig {
    try {
      if (!fs.existsSync(this.configPath)) {
        return defaultConfig();
      }
      return JSON.parse(fs.readFileSync(this.configPath, "utf-8")) as LauncherConfig;
    } catch (error) {
      process.stderr.write(`警告: 读取配置文件失败，使用默认配置: ${String(error)}\n`);
      return defaultConfig();
    }
  }

  private saveData(data: LauncherConfig): void {
    const tempPath = `${this.configPath}.tmp`;
    try {
      mkdirSync(dirname(this.configPath), { recursive: true });
      const fd = fs.openSync(tempPath, "w");
      try {
        fs.writeSync(fd, JSON.stringify(data, null, 4) + "\n");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch {
        /* Windows 无 POSIX 权限 */
      }
      fs.renameSync(tempPath, this.configPath);
      try {
        fs.chmodSync(this.configPath, 0o600);
      } catch {
        /* 同上 */
      }
    } catch (error) {
      try {
        fs.rmSync(tempPath, { force: true });
      } catch {
        /* 清理失败不影响主流程 */
      }
      throw new Error(`保存配置文件失败: ${String(error)}`);
    }
  }

  save(): void {
    this.saveData(this.config);
  }

  get<T>(key: string, defaultValue?: T): T {
    let value: unknown = this.config;
    for (const part of key.split(".")) {
      if (value === null || typeof value !== "object") return defaultValue as T;
      value = (value as Record<string, unknown>)[part];
    }
    return (value === undefined ? defaultValue : value) as T;
  }

  set(key: string, value: unknown): void {
    const parts = key.split(".");
    let cursor = this.config as unknown as Record<string, unknown>;
    for (const part of parts.slice(0, -1)) {
      if (cursor[part] === null || typeof cursor[part] !== "object" || Array.isArray(cursor[part])) {
        cursor[part] = {};
      }
      cursor = cursor[part] as Record<string, unknown>;
    }
    cursor[parts[parts.length - 1]] = value;
  }

  reload(): void {
    this.config = this.load();
    const normalized = normalizeLauncherConfig(this.config);
    this.config = normalized.config;
    if (normalized.changed) {
      this.save();
    }
  }

  /** 当前同步令牌；每次读取重载配置，运行中的服务器可即时响应轮换。 */
  currentSyncToken(): string {
    this.reload();
    let token = this.get<string>("sync.token", "");
    if (typeof token !== "string" || !token) token = this.rotateSyncToken();
    return token;
  }

  rotateSyncToken(): string {
    const token = generateToken();
    this.set("sync.token", token);
    this.save();
    return token;
  }

  /** Token-free view for API responses and CLI display. */
  publicSnapshot(): PublicConfig {
    return buildPublicSnapshot(this.config);
  }
}

let store: ConfigStore | null = null;

export function getConfigStore(): ConfigStore {
  if (!store) store = new ConfigStore();
  return store;
}

/** 测试用：重置全局单例。 */
export function resetConfigStore(): void {
  store = null;
}
