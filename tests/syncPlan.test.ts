/** 增量同步决策纯函数测试 — 不触网、不落盘，仅比较清单。 */
import { describe, expect, it } from "vitest";
import type { ManifestItem } from "../src/services/sync/manifest.ts";
import { planIncremental } from "../src/services/sync/plan.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

function item(path: string, size: number, mtime: number, sha256: string | null): ManifestItem {
  return {
    path,
    size,
    mtime,
    modified: new Date(mtime * 1000).toISOString(),
    is_dir: false,
    sha256,
  };
}

describe("远端空清单保护", () => {
  it("默认拒绝并给出既有中文提示", () => {
    const local = [item("a.txt", 1, 1, SHA_A)];
    expect(planIncremental([], local, { allowEmptyRemote: false })).toEqual({
      kind: "refused",
      reason: "empty-remote",
      message:
        "远端文件清单为空（0 个文件），本地存在 1 个文件；" +
        "已拒绝清空本地数据（如确需清空，请使用 ZIP 全量同步）",
    });
  });

  it("allowEmptyRemote 时放行，提示删除数量并删除全部本地路径", () => {
    const local = [item("a.txt", 1, 1, SHA_A), item("chats/b.jsonl", 2, 2, SHA_B)];
    const plan = planIncremental([], local, { allowEmptyRemote: true });
    expect(plan.kind).toBe("apply");
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.notice).toBe(
      "远端文件清单为空（0 个文件），已允许清空本地数据（allowEmptyRemote），将删除 2 个文件",
    );
    expect(plan.downloads).toEqual([]);
    expect(plan.deletes).toEqual(["a.txt", "chats/b.jsonl"]);
    expect(plan.needsBackup).toBe(true);
  });

  it("两端都为空时正常放行，不产生提示", () => {
    expect(planIncremental([], [], { allowEmptyRemote: false })).toEqual({
      kind: "apply",
      downloads: [],
      deletes: [],
      needsBackup: false,
      notice: null,
    });
  });
});

describe("下载判定", () => {
  it("sha256 一致时不下载（sha256 优先于大小/时间）", () => {
    const remote = [item("a.txt", 10, 1_000, SHA_A)];
    const local = [item("a.txt", 999, 2_000, SHA_A)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual([]);
    expect(plan.needsBackup).toBe(false);
  });

  it("sha256 不一致时下载", () => {
    const remote = [item("a.txt", 10, 1_000, SHA_A)];
    const local = [item("a.txt", 10, 1_000, SHA_B)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual(remote);
    expect(plan.needsBackup).toBe(true);
  });

  it("本地缺失远端文件时下载", () => {
    const remote = [item("new.txt", 3, 1_000, SHA_A)];
    const plan = planIncremental(remote, [], { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual(remote);
  });

  it("远端无 sha256：同大小且 mtime 容差内不下载", () => {
    const remote = [item("a.txt", 10, 1_000.5, null)];
    const local = [item("a.txt", 10, 1_001.5, SHA_A)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual([]);
  });

  it("远端无 sha256：mtime 相差超过 1 秒时下载", () => {
    const remote = [item("a.txt", 10, 1_000, null)];
    const local = [item("a.txt", 10, 1_002, SHA_A)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual(remote);
  });

  it("远端无 sha256：大小不同时下载", () => {
    const remote = [item("a.txt", 11, 1_000, null)];
    const local = [item("a.txt", 10, 1_000, SHA_A)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual(remote);
  });
});

describe("删除与备份判定", () => {
  it("本地独有路径进入删除列表", () => {
    const remote = [item("keep.txt", 1, 1, SHA_A)];
    const local = [item("keep.txt", 1, 1, SHA_A), item("gone.txt", 1, 1, SHA_B)];
    const plan = planIncremental(remote, local, { allowEmptyRemote: false });
    if (plan.kind !== "apply") throw new Error("expected apply plan");
    expect(plan.downloads).toEqual([]);
    expect(plan.deletes).toEqual(["gone.txt"]);
    expect(plan.needsBackup).toBe(true);
    expect(plan.notice).toBeNull();
  });

  it("完全一致时无需备份且无提示", () => {
    const manifest = [item("a.txt", 1, 1, SHA_A), item("b.txt", 2, 2, SHA_B)];
    expect(planIncremental(manifest, manifest, { allowEmptyRemote: false })).toEqual({
      kind: "apply",
      downloads: [],
      deletes: [],
      needsBackup: false,
      notice: null,
    });
  });
});
