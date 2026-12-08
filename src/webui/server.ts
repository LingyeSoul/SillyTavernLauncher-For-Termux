/**
 * WEBUI 服务器 — node:http 单文件路由：静态资源 + REST API + SSE 日志流。
 * ← webui 分支 webui_server.py 的重写（Flask+SocketIO → node:http+SSE，零依赖）。
 *
 * 安全边界：
 *   - 默认只绑 127.0.0.1（手机本机浏览器访问）
 *   - 配置为非回环地址时强制启用 Bearer/Query Token（webui.token，缺失自动生成）
 *   - EULA 未同意前，除只读接口与 /api/agreement/accept 外全部 403
 *   - 长任务互斥：install/update/syncFrom 运行中返回 409
 */
import * as fs from "node:fs";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { extname, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { LAUNCHER_VERSION } from "../version.ts";
import { getConfigStore, generateToken } from "../services/configStore.ts";
import { getLogBus } from "../services/logBus.ts";
import { logError } from "../services/errorLog.ts";
import { checkAgreementState } from "../services/agreement.ts";
import { recordAcceptance, recordFirstStart } from "../services/consent.ts";
import { logBusReporter } from "../services/reporter.ts";
import { getLocalIp } from "../services/network.ts";
import type { Outcome } from "../shared/outcome.ts";
import { readMirrorSummary, type MirrorSummary } from "../services/mirrorService.ts";
import {
  applyStConfigOperation,
  createMirrorOperations,
  installSt,
  isMigrateMode,
  migrateSt,
  readStConfigOperation,
  repairSt,
  switchStVersion,
  updateLauncher,
  updateSt,
} from "../app/operations.ts";
import {
  checkSystemEnv,
  getStProcessManager,
  isStInstalled,
} from "../services/stLifecycle.ts";
import { migrateLegacyWhitelist, type StConfigAction } from "../services/stConfig.ts";
import { checkForUpdates } from "../services/updater.ts";
import { getBaseDir, stDir } from "../services/paths.ts";
import { getVersionInfo, listVersions, updateRemoteTags } from "../services/versionManager.ts";
import { getSyncManager } from "../services/sync/manager.ts";
import { scanForInstallations } from "../services/migrator.ts";
import type {
  AgreementInfo,
  ApiSuccess,
  MigrationInstallation,
  MirrorsResponse,
  SavedServersResponse,
  StatusPayload,
  SyncStatusResponse,
  TaskKind,
  UpdateInfo,
  VersionsResponse,
} from "./contract.ts";
import { createTaskRunner, type TaskRunResult, type TaskRunner } from "./taskRunner.ts";

const PUBLIC_DIR = resolve(fileURLToPath(import.meta.url), "..", "public");

/** 进程自重启：分离新进程接替 WEBUI。execArgv 必须保留（Node 22 跑 .ts 依赖 --experimental-strip-types）。 */
function respawn(delayMs: number): void {
  setTimeout(() => {
    const args = [...process.execArgv, ...process.argv.slice(1)];
    spawn(process.execPath, args, { detached: true, stdio: "ignore", cwd: getBaseDir() }).unref();
    process.exit(0);
  }, delayMs);
}

interface JsonBody {
  [key: string]: unknown;
}

function send<T>(res: ServerResponse, status: number, payload: T): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

async function readJson(req: IncomingMessage, limit = 1024 * 1024): Promise<JsonBody> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("请求体过大");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf-8")) as JsonBody;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json; charset=utf-8",
};

/** 静态资源：只放行 PUBLIC_DIR 内的文件（resolve 前缀守卫防路径穿越）。
 *  /static/ 下的内容带内容哈希，允许长缓存；入口与其余文件始终 no-cache。 */
function serveStatic(res: ServerResponse, pathname: string): boolean {
  const relative = normalize(pathname === "/" ? "index.html" : pathname.replace(/^\/+/, ""));
  const target = resolve(PUBLIC_DIR, relative);
  if (!target.startsWith(PUBLIC_DIR + sep)) return false;
  try {
    const content = fs.readFileSync(target);
    const hashed = relative.replaceAll("\\", "/").startsWith("static/");
    res.writeHead(200, {
      "Content-Type": MIME[extname(target)] ?? "application/octet-stream",
      "Cache-Control": hashed ? "public, max-age=31536000, immutable" : "no-cache",
    });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

/** EULA 状态（60 秒内存缓存，避免每次轮询都打远端）。 */
let agreementCache: { at: number; required: boolean; date: string; content: string; source: "online" | "local" | "" } | null = null;

async function agreementState(): Promise<AgreementInfo> {
  if (agreementCache && Date.now() - agreementCache.at < 60_000) return agreementCache;
  const store = getConfigStore();
  const state = await checkAgreementState(
    store.get<boolean>("agreement_accepted", false),
    store.get<string>("agreement_version", ""),
    logBusReporter("task"),
    { persistCache: false },
  );
  agreementCache = state
    ? { at: Date.now(), required: true, date: state.date, content: state.content, source: state.source }
    : { at: Date.now(), required: false, date: "", content: "", source: "" };
  return agreementCache;
}

export function resetAgreementCache(): void {
  agreementCache = null;
}

/** Log each distinct SillyTavern config warning once; /api/status is polled frequently. */
let lastStConfigWarning = "";

function logStConfigWarningsOnce(warnings: string[]): void {
  const distinct = [...new Set(warnings)];
  if (distinct.length === 0) return;
  const signature = distinct.join("\n");
  if (signature === lastStConfigWarning) return;
  const bus = getLogBus();
  for (const warning of distinct) bus.push("task", warning);
  lastStConfigWarning = signature;
}

/** 更新检查结果（5 分钟缓存，避免轮询打远端）。 */
let updateCheckCache: { at: number; result: UpdateInfo | null } | null = null;

async function cachedUpdateCheck(): Promise<UpdateInfo | null> {
  if (updateCheckCache && Date.now() - updateCheckCache.at < 300_000) return updateCheckCache.result;
  const summary = readMirrorSummary(getConfigStore());
  const result = await checkForUpdates(summary.activeHost).catch(() => null);
  updateCheckCache = { at: Date.now(), result };
  return result;
}

async function fullStatus(runner: TaskRunner): Promise<ApiSuccess<StatusPayload>> {
  const store = getConfigStore();
  const st = getStProcessManager();
  const agreement = await agreementState();
  const env = checkSystemEnv();
  const versionInfo = isStInstalled() ? await getVersionInfo() : null;
  const stConfig = isStInstalled() ? readStConfigOperation(stDir()) : null;
  if (stConfig !== null) logStConfigWarningsOnce(stConfig.warnings);
  const mirror = readMirrorSummary(store);
  return {
    success: true,
    launcher_version: LAUNCHER_VERSION,
    installed: isStInstalled(),
    running: st.state(),
    st: versionInfo,
    st_config: stConfig?.state ?? null,
    env,
    local_ip: await getLocalIp(),
    startup: store.get<string>("startup", "menu"),
    mirror: mirror.activeHost,
    mirror_display: mirror.display,
    mirror_enabled: mirror.enabled,
    mirror_auto: mirror.auto,
    busy: runner.busy(),
    agreement_required: agreement.required,
    update: await cachedUpdateCheck(),
  };
}

export interface WebuiOptions {
  host?: string;
  port?: number;
}

export function createWebuiHandler(options: WebuiOptions = {}) {
  const store = getConfigStore();
  const host = options.host ?? store.get<string>("webui.host", "127.0.0.1");
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  let token = "";
  if (!isLoopback) {
    token = store.get<string>("webui.token", "");
    if (!token) {
      token = generateToken();
      store.set("webui.token", token);
      store.save();
    }
  }

  function authorized(req: IncomingMessage, url: URL): boolean {
    if (!token) return true;
    const header = req.headers.authorization ?? "";
    if (header.startsWith("Bearer ") && header.slice(7) === token) return true;
    return url.searchParams.get("token") === token;
  }

  const runner = createTaskRunner({ now: () => new Date(), idFactory: () => randomUUID() });

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://webui.local");
    const pathname = url.pathname;

    try {
      if (!authorized(req, url)) {
        send(res, 401, { success: false, error: "需要 WEBUI 访问令牌" });
        return;
      }

      // ---- SSE 日志流 ----
      if (pathname === "/api/events" && req.method === "GET") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-store",
          Connection: "keep-alive",
          "X-Accel-Buffering": "no",
        });
        res.write(`event: hello\ndata: ${JSON.stringify({ version: LAUNCHER_VERSION })}\n\n`);
        const bus = getLogBus();
        const unsubscribe = bus.subscribe((line) => {
          res.write(`event: log\ndata: ${JSON.stringify(line)}\n\n`);
        });
        const unsubscribeTasks = runner.subscribe((task) => {
          res.write(`event: task\ndata: ${JSON.stringify(task)}\n\n`);
        });
        const lastSeq = Number(url.searchParams.get("since") ?? 0);
        for (const line of bus.since(lastSeq)) {
          res.write(`event: log\ndata: ${JSON.stringify(line)}\n\n`);
        }
        const statusTimer = setInterval(() => {
          res.write(`event: busy\ndata: ${JSON.stringify({ busy: runner.busy() })}\n\n`);
          res.write(": ping\n\n");
        }, 10_000);
        req.on("close", () => {
          clearInterval(statusTimer);
          unsubscribe();
          unsubscribeTasks();
        });
        return;
      }

      // ---- 静态资源 ----
      if (req.method === "GET" || req.method === "HEAD") {
        if (serveStatic(res, pathname)) return;
      }

      if (!pathname.startsWith("/api/")) {
        send(res, 404, { success: false, error: "未找到" });
        return;
      }

      const agreement = await agreementState();

      // ---- 只读接口（EULA 门控前可用） ----
      if (req.method === "GET" && pathname === "/api/ping") {
        send(res, 200, { success: true, pong: true });
        return;
      }
      if (req.method === "GET" && pathname === "/api/agreement") {
        send<ApiSuccess<AgreementInfo>>(res, 200, {
          success: true,
          required: agreement.required,
          date: agreement.date,
          content: agreement.content,
          source: agreement.source,
        });
        return;
      }
      if (req.method === "POST" && pathname === "/api/agreement/accept") {
        const body = await readJson(req);
        if (body.accepted !== true) {
          send(res, 400, { success: false, error: "需要 accepted=true" });
          return;
        }
        if (!agreement.required) {
          send(res, 200, { success: true, already_accepted: true });
          return;
        }
        const acceptedVersion = agreement.date || store.get<string>("agreement_version", "");
        recordAcceptance(store, { version: acceptedVersion, source: agreement.source === "local" ? "local" : "online" });
        resetAgreementCache();
        send(res, 200, { success: true });
        return;
      }

      if (agreement.required) {
        send(res, 403, { success: false, error: "请先阅读并同意用户协议" });
        return;
      }

      // ---- Task lookup ----
      if (req.method === "GET" && pathname.startsWith("/api/tasks/")) {
        const taskId = pathname.slice("/api/tasks/".length);
        const task = runner.get(taskId);
        if (task === null) {
          send(res, 404, { success: false, error: "任务不存在" });
          return;
        }
        send(res, 200, { success: true, task });
        return;
      }

      // ---- 只读数据 ----
      if (req.method === "GET" && pathname === "/api/status") {
        send(res, 200, await fullStatus(runner));
        return;
      }
      if (req.method === "GET" && pathname === "/api/logs") {
        const since = Number(url.searchParams.get("since") ?? 0);
        send(res, 200, { success: true, lines: getLogBus().since(since) });
        return;
      }
      if (req.method === "GET" && pathname === "/api/config") {
        send(res, 200, { success: true, config: store.publicSnapshot() });
        return;
      }
      if (req.method === "GET" && pathname === "/api/mirrors") {
        const summary = readMirrorSummary(store);
        send<ApiSuccess<MirrorsResponse>>(res, 200, {
          success: true,
          official: "github",
          current: summary.activeHost,
          display: summary.display,
          enabled: summary.enabled,
          auto: summary.auto,
          speedtest: {
            tested_at: summary.testedAt,
            ok: summary.ok,
            failed: summary.failed,
          },
          mirrors: summary.mirrors.map((mirror) => ({
            host: mirror.host,
            tier: mirror.tier,
            reported_ms: mirror.reportedMs,
            latency_ms: mirror.latencyMs,
            failed: mirror.failed,
          })),
        });
        return;
      }
      if (req.method === "GET" && pathname === "/api/versions") {
        const [current, versions] = await Promise.all([getVersionInfo(), listVersions(30)]);
        send<ApiSuccess<VersionsResponse>>(res, 200, { success: true, current, versions: versions.versions, latest: versions.latest, items: versions.items });
        return;
      }
      if (req.method === "GET" && pathname === "/api/migrate/scan") {
        send<ApiSuccess<{ installations: MigrationInstallation[] }>>(res, 200, {
          success: true,
          installations: await scanForInstallations(),
        });
        return;
      }
      if (req.method === "GET" && pathname === "/api/sync/status") {
        const manager = getSyncManager();
        const saved = manager.savedServers();
        send<ApiSuccess<SyncStatusResponse>>(res, 200, { success: true, status: await manager.status(), saved_servers: saved.redacted });
        return;
      }

      if (req.method !== "POST") {
        send(res, 404, { success: false, error: "未知接口" });
        return;
      }

      // ---- 写操作 ----
      const body = await readJson(req);
      const startTask = (
        kind: TaskKind,
        work: (progress: (line: string) => void) => Promise<TaskRunResult>,
      ): void => {
        const started = runner.start(kind, work);
        if (started === null) {
          send(res, 409, { success: false, error: "任务正在进行中" });
          return;
        }
        send(res, 202, { success: true, started: true, task: kind, taskId: started.taskId });
      };

      switch (pathname) {
        case "/api/st/install": {
          if (body.confirm18 !== true) {
            send(res, 400, { success: false, error: "需要 confirm18=true（合规确认）" });
            return;
          }
          startTask("install", async () => {
            const outcome = await installSt(
              {
                confirm18: true,
                reinstall: body.reinstall === true,
                mirror: typeof body.mirror === "string" ? body.mirror : undefined,
              },
              logBusReporter("task"),
            );
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/st/start": {
          if (getStProcessManager().isRunning()) {
            send(res, 200, { success: true, message: "SillyTavern 已在运行" });
            return;
          }
          if (!isStInstalled()) {
            send(res, 400, { success: false, error: "SillyTavern 未安装" });
            return;
          }
          const store2 = getConfigStore();
          recordFirstStart(store2);
          const result = await getStProcessManager().start();
          send(res, result.ok ? 200 : 500, { success: result.ok, message: result.message });
          return;
        }
        case "/api/st/stop": {
          const result = await getStProcessManager().stop();
          send(res, result.ok ? 200 : 400, { success: result.ok, message: result.message });
          return;
        }
        case "/api/st/restart": {
          const manager = getStProcessManager();
          await manager.stop();
          const result = await manager.start();
          send(res, result.ok ? 200 : 500, { success: result.ok, message: result.message });
          return;
        }
        case "/api/st/update": {
          startTask("stUpdate", async () => {
            const outcome = await updateSt(logBusReporter("task"));
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/st/repair": {
          startTask("repair", async () => {
            const outcome = await repairSt(logBusReporter("task"));
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/config/startup": {
          const behavior = String(body.behavior ?? "");
          if (behavior !== "menu" && behavior !== "st" && behavior !== "webui") {
            send(res, 400, { success: false, error: "behavior 必须是 menu / st / webui" });
            return;
          }
          store.set("startup", behavior);
          store.save();
          send(res, 200, { success: true, startup: behavior });
          return;
        }
        case "/api/config/mirror": {
          // mirror: 'github'（官方源）| 镜像域名（手动模式）；enabled=true 单独传 = 开启智能模式
          const mirror = typeof body.mirror === "string" ? body.mirror : "";
          const enabled = body.enabled === undefined ? undefined : body.enabled === true;
          const auto = body.auto === undefined ? undefined : body.auto === true;
          if (mirror === "" && enabled === undefined && auto === undefined) {
            send(res, 400, { success: false, error: "需要 mirror / enabled / auto 之一" });
            return;
          }
          const ops = createMirrorOperations(logBusReporter("task"), {});
          let outcome: Outcome<MirrorSummary> | null = null;
          if (mirror !== "") outcome = await ops.setMirror(mirror);
          if (outcome !== null && !outcome.ok) {
            send(res, 400, { success: false, error: outcome.message });
            return;
          }
          if (enabled === true) {
            outcome = await ops.enableSmart();
            if (outcome.ok && auto === false) outcome = await ops.setAuto(false);
          } else if (enabled === false) {
            outcome = await ops.disable();
          } else if (auto !== undefined) {
            outcome = await ops.setAuto(auto);
          }
          if (outcome === null || !outcome.ok) {
            const message = outcome === null ? "需要 mirror / enabled / auto 之一" : outcome.message;
            send(res, 400, { success: false, error: message });
            return;
          }
          const summary = outcome.data;
          send(res, 200, {
            success: true,
            mirror: summary.activeHost,
            enabled: summary.enabled,
            auto: summary.auto,
          });
          return;
        }
        case "/api/mirrors/speedtest": {
          startTask("mirror", async () => {
            const outcome = await createMirrorOperations(logBusReporter("task"), {}).speedtest();
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/mirrors/auto-select": {
          startTask("mirror", async () => {
            const outcome = await createMirrorOperations(logBusReporter("task"), {}).autoSelect();
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/st-config": {
          const current = readStConfigOperation(stDir()).state;
          const action = String(body.action ?? "");
          let edit: StConfigAction;
          if (action === "port" && typeof body.port === "number") {
            edit = { action: "port", port: body.port };
          } else if (action === "listen") {
            edit = { action: "listen", enabled: body.enabled === true };
          } else if (action === "whitelist") {
            edit = {
              action: "whitelist",
              ips: Array.isArray(body.ips) ? body.ips.map(String) : current.whitelistIps,
              ...(body.mode !== undefined ? { mode: Boolean(body.mode) } : {}),
              ...(body.forwarded !== undefined ? { forwarded: Boolean(body.forwarded) } : {}),
            };
          } else if (action === "host_whitelist") {
            edit = {
              action: "host_whitelist",
              hosts: Array.isArray(body.hosts) ? body.hosts.map(String) : current.hostWhitelistHosts,
              ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
              ...(body.scan !== undefined ? { scan: Boolean(body.scan) } : {}),
            };
          } else if (action === "unified") {
            edit = { action: "unified", enabled: body.enabled === true };
          } else if (action === "auto_subnet") {
            edit = { action: "auto_subnet", localIp: await getLocalIp() };
          } else {
            send(res, 400, { success: false, error: "未知 action" });
            return;
          }
          const outcome = await applyStConfigOperation(stDir(), edit, logBusReporter("task"));
          if (!outcome.ok) {
            send(res, 400, { success: false, error: outcome.message, message: outcome.message });
            return;
          }
          send(res, 200, { success: true, state: outcome.data, message: outcome.message });
          return;
        }
        case "/api/versions/fetch-tags": {
          startTask("fetchTags", async () => {
            const result = await updateRemoteTags(logBusReporter("task"), stDir());
            return { ok: result.success, message: result.message };
          });
          return;
        }
        case "/api/versions/switch": {
          const commit = typeof body.commit === "string" ? body.commit : undefined;
          const version = typeof body.version === "string" ? body.version : undefined;
          if (!commit && !version) {
            send(res, 400, { success: false, error: "需要 commit 或 version" });
            return;
          }
          startTask("versionSwitch", async () => {
            const outcome = await switchStVersion(
              { commit, version, installDeps: body.installDeps === true, force: body.force === true },
              logBusReporter("task"),
            );
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/sync/server/start": {
          const manager = getSyncManager();
          const port = typeof body.port === "number" ? body.port : undefined;
          const host = typeof body.host === "string" ? body.host : "0.0.0.0";
          const result = await manager.start(port, host, logBusReporter("sync"));
          send(res, result.ok ? 200 : 400, { success: result.ok, message: result.message, share_url: result.shareUrl });
          return;
        }
        case "/api/sync/server/stop": {
          const result = await getSyncManager().stop();
          send(res, 200, { success: true, message: result.message });
          return;
        }
        case "/api/sync/rotate-token": {
          const result = await getSyncManager().rotateToken();
          send(res, 200, { success: true, share_url: result.shareUrl });
          return;
        }
        case "/api/sync/from": {
          const serverUrl = typeof body.serverUrl === "string" ? body.serverUrl : "";
          if (!serverUrl) {
            send(res, 400, { success: false, error: "需要 serverUrl" });
            return;
          }
          const method = body.method === "zip" || body.method === "incremental" ? body.method : "auto";
          startTask("syncFrom", () =>
            getSyncManager().syncFrom(serverUrl, method, body.backup !== false, false, logBusReporter("sync")),
          );
          return;
        }
        case "/api/sync/test": {
          const serverUrl = typeof body.serverUrl === "string" ? body.serverUrl : "";
          const result = await getSyncManager().testConnection(serverUrl);
          send(res, result.ok ? 200 : 400, { success: result.ok, message: result.message });
          return;
        }
        case "/api/sync/servers": {
          const manager = getSyncManager();
          if (body.action === "add" && typeof body.serverUrl === "string") {
            manager.addSavedServer(body.serverUrl);
          } else if (body.action === "remove" && typeof body.index === "number") {
            manager.removeSavedServerAt(body.index);
          } else if (body.action === "clear") {
            manager.clearSavedServers();
          } else {
            send(res, 400, { success: false, error: "未知 action" });
            return;
          }
          send<SavedServersResponse>(res, 200, { success: true, saved_servers: manager.savedServers().redacted });
          return;
        }
        case "/api/migrate": {
          const sourcePath = typeof body.sourcePath === "string" ? body.sourcePath : "";
          const mode = body.mode;
          if (!sourcePath || !isMigrateMode(mode)) {
            send(res, 400, { success: false, error: "需要 sourcePath 与 mode" });
            return;
          }
          startTask("migrate", async () => {
            const outcome = await migrateSt(
              { sourcePath, mode, backup: body.backup !== false },
              logBusReporter("task"),
            );
            return { ok: outcome.ok, message: outcome.message };
          });
          return;
        }
        case "/api/launcher/update": {
          startTask("launcherUpdate", async () => {
            const outcome = await updateLauncher({ rebuildFrontend: true }, logBusReporter("task"));
            if (!outcome.ok) return { ok: false, message: outcome.message };
            // The delay gives the client time to read the done task before the process restarts.
            respawn(3000);
            return { ok: true, message: "启动器更新完成，正在重启 WEBUI" };
          });
          return;
        }
        case "/api/launcher/check-update": {
          // 关于页「检查更新」：绕过 5 分钟缓存强制刷新，结果回写缓存供 status 轮询复用
          const summary = readMirrorSummary(store);
          const result = await checkForUpdates(summary.activeHost).catch(() => null);
          updateCheckCache = { at: Date.now(), result };
          send<UpdateInfo>(res, 200, result ?? {
            has_error: true,
            error_message: "检查失败",
            current_version: LAUNCHER_VERSION,
            latest_version: null,
            has_update: false,
            is_dev_version: false,
          });
          return;
        }
        case "/api/launcher/restart": {
          send(res, 202, { success: true, started: true });
          respawn(300);
          return;
        }
        default:
          send(res, 404, { success: false, error: "未知接口" });
          return;
      }
    } catch (error) {
      logError("webui", error, req.url);
      send(res, 500, { success: false, error: error instanceof Error ? error.message : String(error) });
    }
  };
}

export async function startWebui(options: WebuiOptions = {}): Promise<{ url: string; close: () => Promise<void> }> {
  const store = getConfigStore();
  if (!fs.existsSync(resolve(PUBLIC_DIR, "index.html"))) {
    throw new Error("WEBUI 前端未构建 — 请先运行: npm install && npm run build:webui");
  }
  const host = options.host ?? store.get<string>("webui.host", "127.0.0.1");
  const port = options.port ?? store.get<number>("webui.port", 8300);
  const migration = migrateLegacyWhitelist(stDir());
  const report = logBusReporter("task");
  if (migration.error) report(`警告: 迁移旧白名单失败: ${migration.error}`);
  if (migration.migrated > 0) report(`已从 whitelist.txt 迁移 ${migration.migrated} 个 IP 到 config.yaml`);
  const handler = createWebuiHandler({ host, port });

  const server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolveListen());
  });

  const ip = host === "0.0.0.0" ? await getLocalIp() : host;
  const webuiToken = store.get<string>("webui.token", "");
  const url = `http://${ip}:${port}${webuiToken ? `/?token=${webuiToken}` : ""}`;
  return {
    url,
    close: () =>
      new Promise<void>((resolveClose) => {
        server.close(() => resolveClose());
        setTimeout(resolveClose, 5000);
      }),
  };
}
