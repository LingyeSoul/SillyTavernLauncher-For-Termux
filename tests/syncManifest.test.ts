/** 清单生成与远端清单规范化测试 — 只使用临时目录，不触网。 */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { SyncNetworkError, SyncSecurityError } from "../src/services/sync/common.ts";
import { iterDataFiles, normalizeRemoteManifest } from "../src/services/sync/manifest.ts";
import { cleanupDataDirs, makeDataDir } from "./helpers.ts";

afterAll(() => {
  cleanupDataDirs();
});

describe("normalizeRemoteManifest 规范化", () => {
  it("归一化重复分隔符与 . 段，缺失 sha256/mtime 时补 null/0", () => {
    const base = makeDataDir();

    const [slashed] = normalizeRemoteManifest(
      [
        {
          path: "a//b.txt",
          size: 2,
          mtime: 5,
          modified: 1_700_000_000,
          sha256: "A".repeat(64),
        },
      ],
      base,
    );
    expect(slashed).toEqual({
      path: "a/b.txt",
      size: 2,
      mtime: 5,
      modified: "1700000000",
      is_dir: false,
      sha256: "a".repeat(64),
    });

    const [dotted] = normalizeRemoteManifest([{ path: "a/./b.txt", size: 2 }], base);
    expect(dotted).toEqual({
      path: "a/b.txt",
      size: 2,
      mtime: 0,
      modified: "",
      is_dir: false,
      sha256: null,
    });
  });

  it("保持条目原始顺序", () => {
    const base = makeDataDir();
    const normalized = normalizeRemoteManifest(
      [
        { path: "z.txt", size: 1 },
        { path: "a//b.txt", size: 2 },
      ],
      base,
    );
    expect(normalized.map((entry) => entry.path)).toEqual(["z.txt", "a/b.txt"]);
  });
});

describe("normalizeRemoteManifest 拒绝非法清单", () => {
  it("非数组清单", () => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest({ manifest: [] }, base)).toThrow(SyncNetworkError);
    expect(() => normalizeRemoteManifest({ manifest: [] }, base)).toThrow("同步服务器返回了无效文件清单");
  });

  it.each([
    { name: "null", entry: null },
    { name: "字符串", entry: "file.txt" },
    { name: "数字", entry: 42 },
  ])("条目不是对象：$name", ({ entry }) => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([entry], base)).toThrow("文件清单条目格式无效");
  });

  it("归一化后重复路径", () => {
    const base = makeDataDir();
    expect(() =>
      normalizeRemoteManifest(
        [
          { path: "a//b.txt", size: 2 },
          { path: "a/./b.txt", size: 2 },
        ],
        base,
      ),
    ).toThrow("文件清单包含重复路径");
  });

  it.each([
    { name: "穿越", path: "../outside.txt", message: "同步文件路径越过数据目录" },
    { name: "多级穿越", path: "a/../../outside.txt", message: "同步文件路径越过数据目录" },
    { name: "绝对路径", path: "/etc/passwd", message: "同步文件路径越过数据目录" },
    { name: "反斜杠", path: "a\\b.txt", message: "无效的同步文件路径" },
  ])("路径 $name 被拒绝", ({ path: relativePath, message }) => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([{ path: relativePath, size: 1 }], base)).toThrow(message);
  });

  it("路径穿越抛安全异常", () => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([{ path: "../outside.txt", size: 1 }], base)).toThrow(
      SyncSecurityError,
    );
  });

  it.each([
    { name: "负数", size: -1 },
    { name: "小数", size: 1.5 },
    { name: "字符串", size: "2" },
  ])("大小非法：$name", ({ size }) => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([{ path: "a.txt", size }], base)).toThrow("文件清单元数据无效");
  });

  it.each([
    { name: "非十六进制", sha256: "not-hex" },
    { name: "长度不足", sha256: "a".repeat(63) },
    { name: "非字符串", sha256: 123 },
  ])("sha256 非法：$name", ({ sha256 }) => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([{ path: "a.txt", size: 1, sha256 }], base)).toThrow(
      "文件清单元数据无效",
    );
  });

  it.each([
    { name: "字符串", mtime: "now" },
    { name: "NaN", mtime: Number.NaN },
    { name: "Infinity", mtime: Number.POSITIVE_INFINITY },
  ])("mtime 非法：$name", ({ mtime }) => {
    const base = makeDataDir();
    expect(() => normalizeRemoteManifest([{ path: "a.txt", size: 1, mtime }], base)).toThrow(
      "文件清单时间戳无效",
    );
  });

  it("文件与目录路径冲突", () => {
    const base = makeDataDir();
    expect(() =>
      normalizeRemoteManifest(
        [
          { path: "a", size: 1 },
          { path: "a//b.txt", size: 2 },
        ],
        base,
      ),
    ).toThrow("文件清单包含文件与目录路径冲突");
  });
});

describe("iterDataFiles 过滤规则", () => {
  it("跳过隐藏目录、隐藏文件与 .tmp 文件", async () => {
    const dir = makeDataDir();
    fs.writeFileSync(path.join(dir, "keep.txt"), "keep");
    fs.writeFileSync(path.join(dir, ".hidden.json"), "hidden");
    fs.writeFileSync(path.join(dir, "temp.tmp"), "temp");
    fs.mkdirSync(path.join(dir, ".hiddendir"));
    fs.writeFileSync(path.join(dir, ".hiddendir", "inner.txt"), "inner");
    fs.mkdirSync(path.join(dir, "sub"));
    fs.writeFileSync(path.join(dir, "sub", "normal.txt"), "normal");
    fs.writeFileSync(path.join(dir, "sub", ".hidden-too"), "x");

    const paths: string[] = [];
    for await (const entry of iterDataFiles(dir)) paths.push(entry.relPath);

    expect(paths.sort()).toEqual(["keep.txt", "sub/normal.txt"]);
  });
});
