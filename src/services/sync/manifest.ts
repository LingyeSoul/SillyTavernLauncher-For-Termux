/**
 * Sync manifest — local filesystem scanning and remote manifest normalization.
 * Moved out of server.ts so HTTP routing and manifest concerns stay separate.
 * Security semantics are unchanged.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { SyncNetworkError, SyncSecurityError, safeRelativePath } from "./common.ts";

export interface ManifestItem {
  path: string;
  size: number;
  mtime: number;
  modified: string;
  is_dir: boolean;
  /** 本端清单始终提供；对端清单（如旧版 Windows 桌面端）可能缺失，客户端按 null 降级比较。 */
  sha256: string | null;
}

/**
 * 遍历数据目录内可同步的普通文件，不跟随任何符号链接。
 * 与 Windows 桌面端过滤规则逐条对齐：隐藏目录不递归，隐藏文件与 .tmp 临时文件不参与同步，
 * 保证两端 manifest/ZIP 内容一致（避免增量同步反复重下或误删对端独有的文件）。
 */
export async function* iterDataFiles(baseDir: string): AsyncGenerator<{ absPath: string; relPath: string }> {
  const base = fs.realpathSync(baseDir);
  if (!fs.statSync(base).isDirectory()) return;

  async function* walk(dir: string): AsyncGenerator<{ absPath: string; relPath: string }> {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const abs = resolve(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith(".")) continue;
        yield* walk(abs);
      } else if (entry.isFile()) {
        if (entry.name.startsWith(".") || entry.name.endsWith(".tmp")) continue;
        const target = fs.realpathSync(abs);
        if (target.startsWith(base + sep)) {
          yield { absPath: target, relPath: relative(base, target).split(sep).join("/") };
        }
      }
    }
  }

  yield* walk(base);
}

async function sha256File(path: string): Promise<string> {
  const hash = crypto.createHash("sha256");
  const stream = fs.createReadStream(path, { highWaterMark: 1 << 20 });
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** 生成带 SHA-256 的稳定文件清单。 */
export async function buildManifest(baseDir: string): Promise<ManifestItem[]> {
  const manifest: ManifestItem[] = [];
  for await (const { absPath, relPath } of iterDataFiles(baseDir)) {
    const stat = await fsp.stat(absPath);
    manifest.push({
      path: relPath,
      size: stat.size,
      mtime: stat.mtimeMs / 1000,
      modified: new Date(stat.mtimeMs).toISOString(),
      is_dir: false,
      sha256: await sha256File(absPath),
    });
  }
  return manifest.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Validate and normalize a remote manifest payload.
 * Path safety, duplicate, size, sha256 and mtime rules are the ones previously
 * enforced inside SyncClient.remoteManifest(); entries keep their original order.
 */
export function normalizeRemoteManifest(raw: unknown, basePath: string): ManifestItem[] {
  if (!Array.isArray(raw)) throw new SyncNetworkError("同步服务器返回了无效文件清单");

  // The data directory may itself be a symlink; validate against its real path and
  // derive canonical relative paths from that same base.
  const base = fs.existsSync(basePath) ? fs.realpathSync(basePath) : resolve(basePath);
  const normalized: ManifestItem[] = [];
  const seen = new Set<string>();
  const hex = /^[0-9a-fA-F]{64}$/;
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) throw new SyncNetworkError("文件清单条目格式无效");
    const item = entry as Record<string, unknown>;
    const relativePath = item.path;
    const canonical = safeRelativePath(basePath, relativePath);
    // a//b, a/./b and a/b/ collapse to the same canonical path, so duplicate and
    // path-conflict checks cannot be bypassed before reaching the same target.
    const pathStr = relative(base, canonical).split(sep).join("/");
    if (!pathStr || pathStr === ".." || pathStr.startsWith("../")) {
      throw new SyncSecurityError("同步文件路径越过数据目录");
    }
    if (seen.has(pathStr)) throw new SyncSecurityError("文件清单包含重复路径");
    seen.add(pathStr);

    const size = item.size;
    const digest = item.sha256;
    if (
      typeof size !== "number" ||
      !Number.isInteger(size) ||
      size < 0 ||
      (digest !== undefined && digest !== null && (typeof digest !== "string" || !hex.test(digest)))
    ) {
      throw new SyncNetworkError("文件清单元数据无效");
    }
    const mtime = item.mtime;
    if (mtime !== undefined && mtime !== null && (typeof mtime !== "number" || !Number.isFinite(mtime))) {
      throw new SyncNetworkError("文件清单时间戳无效");
    }
    normalized.push({
      path: pathStr,
      size,
      mtime: (mtime as number) ?? 0,
      modified: String(item.modified ?? ""),
      is_dir: false,
      sha256: typeof digest === "string" && digest ? digest.toLowerCase() : null,
    });
  }
  for (const path of seen) {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      if (seen.has(parts.slice(0, i).join("/"))) {
        throw new SyncSecurityError("文件清单包含文件与目录路径冲突");
      }
    }
  }
  return normalized;
}
