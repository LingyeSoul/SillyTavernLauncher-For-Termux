/** WEBUI API 测试 — 静态资源 / EULA 门控 / 状态聚合 / 配置写操作。 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { createWebuiHandler, resetAgreementCache } from "../src/webui/server.ts";
import type { TaskRecord } from "../src/webui/contract.ts";
import { get, makeDataDir, cleanupDataDirs, useTempBaseDir, withServer } from "./helpers.ts";

const dirs: string[] = [];

beforeEach(() => {
  dirs.push(useTempBaseDir());
  resetAgreementCache();
});

afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  cleanupDataDirs();
});

async function post(port: number, pathName: string, body: unknown, token?: string): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`http://127.0.0.1:${port}${pathName}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
}

describe("WEBUI API", () => {
  it("静态首页可访问", async () => {
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      const response = await get(port, "/");
      expect(response.status).toBe(200);
      expect(response.text).toContain("SillyTavern Launcher");
    } finally {
      await close();
    }
  });

  it("静态资源拒绝路径穿越", async () => {
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      expect((await get(port, "/static/../../package.json")).status).toBe(404);
    } finally {
      await close();
    }
  });

  it("EULA 未同意时：只读可用，写操作被 403 拦截，accept 后放行", async () => {
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      expect((await get(port, "/api/ping")).status).toBe(200);

      const blocked = await post(port, "/api/config/startup", { behavior: "menu" });
      expect(blocked.status).toBe(403);

      const agreement = await get(port, "/api/agreement");
      expect(agreement.status).toBe(200);
      expect(JSON.parse(agreement.text).required).toBe(true);

      const badAccept = await post(port, "/api/agreement/accept", { accepted: false });
      expect(badAccept.status).toBe(400);

      const accept = await post(port, "/api/agreement/accept", { accepted: true });
      expect(accept.status).toBe(200);

      const acceptAgain = await post(port, "/api/agreement/accept", { accepted: true });
      expect(acceptAgain.status).toBe(200);
      expect(JSON.parse(acceptAgain.text).already_accepted).toBe(true);
      const { getConfigStore } = await import("../src/services/configStore.ts");
      const history = getConfigStore().get<unknown[]>("agreement_history", []);
      expect(
        history.filter((entry) => (entry as { action?: string }).action === "agreement_accepted"),
      ).toHaveLength(1);

      const allowed = await post(port, "/api/config/startup", { behavior: "menu" });
      expect(allowed.status).toBe(200);

      const status = await get(port, "/api/status");
      expect(status.status).toBe(200);
      expect(JSON.parse(status.text).agreement_required).toBe(false);
      expect(JSON.parse(status.text).installed).toBe(false);
    } finally {
      await close();
    }
  });

  it("非回环监听时强制 Token 认证", async () => {
    const handler = createWebuiHandler({ host: "0.0.0.0" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      expect((await get(port, "/api/ping")).status).toBe(401);
      const { getConfigStore } = await import("../src/services/configStore.ts");
      const token = getConfigStore().get<string>("webui.token", "");
      expect(token.length).toBeGreaterThanOrEqual(32);
      expect((await get(port, `/api/ping?token=${token}`)).status).toBe(200);
      expect((await get(port, "/api/ping", { Authorization: `Bearer ${token}` })).status).toBe(200);
    } finally {
      await close();
    }
  });

  it("镜像设置校验非法输入", async () => {
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      await post(port, "/api/agreement/accept", { accepted: true });
      const bad = await post(port, "/api/config/mirror", { mirror: "!!bad!!" });
      expect(bad.status).toBe(400);
    } finally {
      await close();
    }
  });

  it("关于页检查更新：绕过缓存强制检查，返回结构化结果", async () => {
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      const blocked = await post(port, "/api/launcher/check-update", {});
      expect(blocked.status).toBe(403); // EULA 门控同样覆盖

      await post(port, "/api/agreement/accept", { accepted: true });
      const res = await post(port, "/api/launcher/check-update", {});
      expect(res.status).toBe(200);
      const payload = JSON.parse(res.text) as { has_update?: boolean; has_error?: boolean };
      expect(typeof payload.has_update).toBe("boolean");
      expect(typeof payload.has_error).toBe("boolean");
    } finally {
      await close();
    }
  });

  it("智能镜像：注册表读取 / 智能模式开关 / 手动选择 / 测速任务受理", async () => {
    // 隔离全局 gitconfig（applyGitMirrorConfig 会写 --global 配置）
    const gitConfig = path.join(makeDataDir(), "gitconfig");
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      await post(port, "/api/agreement/accept", { accepted: true });

      const list = await get(port, "/api/mirrors");
      expect(list.status).toBe(200);
      const payload = JSON.parse(list.text);
      expect(payload.current).toBe("github");
      expect(payload.enabled).toBe(false);
      expect(payload.mirrors.length).toBeGreaterThan(10);
      expect(payload.mirrors[0]).toMatchObject({ host: "github.dpik.top", tier: "fast" });

      const smart = await post(port, "/api/config/mirror", { enabled: true });
      expect(smart.status).toBe(200);
      expect(JSON.parse(smart.text)).toMatchObject({ enabled: true, auto: true });

      const manual = await post(port, "/api/config/mirror", { mirror: "gh.llkk.cc" });
      expect(manual.status).toBe(200);
      expect(JSON.parse(manual.text)).toMatchObject({ mirror: "gh.llkk.cc", enabled: true, auto: false });

      // Disabling acceleration must keep the remembered host for the next enable.
      const disabled = await post(port, "/api/config/mirror", { enabled: false });
      expect(disabled.status).toBe(200);
      expect(JSON.parse(disabled.text)).toMatchObject({ mirror: "github", enabled: false });
      const { getConfigStore } = await import("../src/services/configStore.ts");
      expect(getConfigStore().get<string>("github.mirror")).toBe("gh.llkk.cc");

      // Combined flags keep the old sequential semantics: enable smart, then switch to manual.
      const combined = await post(port, "/api/config/mirror", { enabled: true, auto: false });
      expect(combined.status).toBe(200);
      expect(JSON.parse(combined.text)).toMatchObject({ enabled: true, auto: false });

      const legacy = await post(port, "/api/config/mirror", { mirror: "ghproxy" });
      expect(legacy.status).toBe(200);
      expect(JSON.parse(legacy.text).mirror).toBe("gh-proxy.org");

      // 回归：官方源哨兵 'github' 是前端「官方源」按钮下发的合法值，曾被误判无效
      const official = await post(port, "/api/config/mirror", { mirror: "github" });
      expect(official.status).toBe(200);
      expect(JSON.parse(official.text)).toMatchObject({ mirror: "github", enabled: false });

      const empty = await post(port, "/api/config/mirror", {});
      expect(empty.status).toBe(400);

      const speedtest = await post(port, "/api/mirrors/speedtest", {});
      expect(speedtest.status).toBe(202);

      const autoSelect = await post(port, "/api/mirrors/auto-select", {});
      expect(autoSelect.status).toBe(202);
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL;
      await close();
    }
  });

  it("fetch-tags 任务：离线无 ST 时受理并结束为 ok:false", async () => {
    const previousNetwork = process.env.STL_NO_NETWORK;
    process.env.STL_NO_NETWORK = "1";
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      await post(port, "/api/agreement/accept", { accepted: true });

      const started = await post(port, "/api/versions/fetch-tags", {});
      expect(started.status).toBe(202);
      const payload = JSON.parse(started.text) as { task?: string; taskId?: string };
      expect(payload.task).toBe("fetchTags");
      expect(typeof payload.taskId).toBe("string");
      const taskId = payload.taskId!;

      let task: TaskRecord | null = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        const response = await get(port, `/api/tasks/${encodeURIComponent(taskId)}`);
        expect(response.status).toBe(200);
        const body = JSON.parse(response.text) as { task?: TaskRecord };
        task = body.task ?? null;
        if (task?.state === "done") break;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      expect(task).toMatchObject({ taskId, kind: "fetchTags", state: "done", ok: false });
    } finally {
      if (previousNetwork === undefined) delete process.env.STL_NO_NETWORK;
      else process.env.STL_NO_NETWORK = previousNetwork;
      await close();
    }
  });

  it("任务接口：测速返回 taskId，可按 id 查询，未知 id 返回 404", async () => {
    // Isolate global gitconfig writes triggered by mirror operations.
    const gitConfig = path.join(makeDataDir(), "gitconfig");
    process.env.GIT_CONFIG_GLOBAL = gitConfig;
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      expect((await get(port, "/api/tasks/anything")).status).toBe(403);
      await post(port, "/api/agreement/accept", { accepted: true });

      const started = await post(port, "/api/mirrors/speedtest", {});
      expect(started.status).toBe(202);
      const payload = JSON.parse(started.text) as { task?: string; taskId?: string };
      expect(payload.task).toBe("mirror");
      expect(typeof payload.taskId).toBe("string");
      const taskId = payload.taskId!;

      let task: TaskRecord | null = null;
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const response = await get(port, `/api/tasks/${encodeURIComponent(taskId)}`);
        expect(response.status).toBe(200);
        const body = JSON.parse(response.text) as { task?: TaskRecord };
        task = body.task ?? null;
        if (task?.state === "done") break;
        await new Promise<void>((resolve) => setTimeout(resolve, 50));
      }
      expect(task).toMatchObject({ taskId, kind: "mirror", state: "done" });

      const missing = await get(port, "/api/tasks/definitely-missing");
      expect(missing.status).toBe(404);
      expect(JSON.parse(missing.text)).toMatchObject({ success: false, error: "任务不存在" });
    } finally {
      delete process.env.GIT_CONFIG_GLOBAL;
      await close();
    }
  });

  it("ST 配置写操作：POST /api/st-config 落盘到 SillyTavern/config.yaml", async () => {
    const baseDir = dirs[dirs.length - 1];
    const stDirPath = path.join(baseDir, "SillyTavern");
    fs.mkdirSync(stDirPath, { recursive: true });
    const handler = createWebuiHandler({ host: "127.0.0.1" });
    const { port, close } = await withServer((req, res) => void handler(req, res));
    try {
      await post(port, "/api/agreement/accept", { accepted: true });

      const response = await post(port, "/api/st-config", { action: "port", port: 8123 });

      expect(response.status).toBe(200);
      const payload = JSON.parse(response.text) as { success: boolean; state: { port: number } };
      expect(payload.success).toBe(true);
      expect(payload.state.port).toBe(8123);
      const text = fs.readFileSync(path.join(stDirPath, "config.yaml"), "utf-8");
      expect(text).toContain("port: 8123");
    } finally {
      await close();
    }
  });
});
