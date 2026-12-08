/**
 * Incremental sync planning — pure comparison of remote and local manifests.
 * Extracted from SyncClient.syncIncremental() so the decision can be tested
 * without filesystem or network access.
 */
import type { ManifestItem } from "./manifest.ts";

export type SyncPlan =
  | { kind: "refused"; reason: "empty-remote"; message: string }
  | {
      kind: "apply";
      downloads: ManifestItem[];
      deletes: string[];
      needsBackup: boolean;
      notice: string | null;
    };

export function planIncremental(
  remote: ManifestItem[],
  local: ManifestItem[],
  options: { allowEmptyRemote: boolean },
): SyncPlan {
  if (remote.length === 0 && local.length > 0 && !options.allowEmptyRemote) {
    return {
      kind: "refused",
      reason: "empty-remote",
      message:
        `远端文件清单为空（0 个文件），本地存在 ${local.length} 个文件；` +
        "已拒绝清空本地数据（如确需清空，请使用 ZIP 全量同步）",
    };
  }
  const notice =
    remote.length === 0 && local.length > 0 && options.allowEmptyRemote
      ? `远端文件清单为空（0 个文件），已允许清空本地数据（allowEmptyRemote），将删除 ${local.length} 个文件`
      : null;

  const remoteByPath = new Map(remote.map((item) => [item.path, item]));
  const localByPath = new Map(local.map((item) => [item.path, item]));

  const downloads = remote.filter((item) => {
    const localItem = localByPath.get(item.path);
    if (!localItem) return true;
    if (item.sha256 !== null) return item.sha256 !== localItem.sha256;
    // Remote manifest has no sha256 (old Windows desktop builds): fall back to size + mtime,
    // with a one-second tolerance for filesystem timestamp precision differences.
    return item.size !== localItem.size || Math.abs(item.mtime - localItem.mtime) > 1;
  });
  const deletes = [...localByPath.keys()].filter((path) => !remoteByPath.has(path));
  return {
    kind: "apply",
    downloads,
    deletes,
    needsBackup: downloads.length > 0 || deletes.length > 0,
    notice,
  };
}
