/** Task runner tests — deterministic clock/ids, cancellation-free lifecycle, waiters and cap. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { createTaskRunner, type TaskRunner } from "../src/webui/taskRunner.ts";
import type { TaskEvent } from "../src/webui/contract.ts";
import { useTempBaseDir } from "./helpers.ts";

const dirs: string[] = [];

beforeEach(() => {
  dirs.push(useTempBaseDir());
});

afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function makeRunner(): TaskRunner {
  let tick = 0;
  let nextId = 0;
  return createTaskRunner({
    now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
    idFactory: () => `task-${++nextId}`,
  });
}

describe("createTaskRunner", () => {
  it("start 返回 id、运行态可查，同 kind 互斥而不同 kind 可并行", async () => {
    const runner = makeRunner();
    let releaseInstall: () => void = () => {};
    let releaseUpdate: () => void = () => {};
    const installGate = new Promise<void>((resolve) => {
      releaseInstall = resolve;
    });
    const updateGate = new Promise<void>((resolve) => {
      releaseUpdate = resolve;
    });

    const install = runner.start("install", async () => {
      await installGate;
      return { ok: true, message: "安装完成" };
    });
    expect(install).not.toBeNull();
    const installId = install!.taskId;

    expect(runner.get(installId)).toEqual({
      taskId: installId,
      kind: "install",
      state: "running",
      ok: null,
      message: "",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: null,
    });
    expect(runner.busy()).toEqual(["install"]);
    expect(runner.start("install", async () => ({ ok: true, message: "重复" }))).toBeNull();

    const update = runner.start("stUpdate", async () => {
      await updateGate;
      return { ok: true, message: "更新完成" };
    });
    expect(update).not.toBeNull();
    expect(runner.busy()).toEqual(["install", "stUpdate"]);

    releaseInstall();
    releaseUpdate();
    await runner.wait(installId);
    await runner.wait(update!.taskId);
    expect(runner.busy()).toEqual([]);
  });

  it("run 成功 → wait/get 返回 done，订阅者看到 started 与 done", async () => {
    const runner = makeRunner();
    const events: TaskEvent[] = [];
    const unsubscribe = runner.subscribe((event) => events.push(event));

    const started = runner.start("repair", async () => ({ ok: true, message: "修复完成" }));
    expect(started).not.toBeNull();
    const taskId = started!.taskId;

    const record = await runner.wait(taskId);
    expect(record).toEqual({
      taskId,
      kind: "repair",
      state: "done",
      ok: true,
      message: "修复完成",
      startedAt: "2026-01-01T00:00:00.000Z",
      finishedAt: "2026-01-01T00:00:01.000Z",
    });
    expect(runner.get(taskId)).toEqual(record);
    expect(events.map((event) => event.state)).toEqual(["running", "done"]);
    expect(events[1]).toMatchObject({ ok: true, message: "修复完成" });

    const copy = runner.get(taskId)!;
    copy.message = "被外部修改";
    expect(runner.get(taskId)!.message).toBe("修复完成");
    unsubscribe();
  });

  it("run 抛错 → done 且 ok=false，message 为错误字符串", async () => {
    const runner = makeRunner();
    const started = runner.start("install", async () => {
      throw new Error("boom");
    });
    expect(started).not.toBeNull();

    const record = await runner.wait(started!.taskId);
    expect(record).toMatchObject({
      state: "done",
      ok: false,
      message: "Error: boom",
    });
    expect(record.finishedAt).not.toBeNull();
  });

  it("progress 在运行中更新 message 并推送运行事件", async () => {
    const runner = makeRunner();
    const events: TaskEvent[] = [];
    runner.subscribe((event) => events.push(event));

    let signalProgress: () => void = () => {};
    const progressSeen = new Promise<void>((resolve) => {
      signalProgress = resolve;
    });
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = runner.start("migrate", async (progress) => {
      progress("复制文件");
      signalProgress();
      await gate;
      return { ok: true, message: "迁移完成" };
    });
    expect(started).not.toBeNull();
    await progressSeen;

    expect(runner.get(started!.taskId)).toMatchObject({ state: "running", message: "复制文件" });
    expect(runner.busy()).toEqual(["migrate"]);

    release();
    const record = await runner.wait(started!.taskId);
    expect(record.message).toBe("迁移完成");
    expect(events.map((event) => event.state)).toEqual(["running", "running", "done"]);
  });

  it("未知 id 的 wait 拒绝；已完成 id 的 wait 立即返回", async () => {
    const runner = makeRunner();
    await expect(runner.wait("missing")).rejects.toThrow("任务不存在");

    const started = runner.start("mirror", async () => ({ ok: true, message: "测速完成" }));
    expect(started).not.toBeNull();
    const first = await runner.wait(started!.taskId);
    const second = await runner.wait(started!.taskId);
    expect(first).toEqual(second);
    expect(second).toMatchObject({ state: "done", ok: true });
  });

  it("最多保留 200 条记录，超限淘汰最旧的已完成任务", async () => {
    const runner = makeRunner();
    for (let index = 0; index < 201; index += 1) {
      const started = runner.start("mirror", async () => ({ ok: true, message: `第 ${index} 次` }));
      expect(started).not.toBeNull();
      await runner.wait(started!.taskId);
    }
    expect(runner.get("task-1")).toBeNull();
    expect(runner.get("task-2")).not.toBeNull();
  });
});
