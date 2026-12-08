/**
 * Use-case layer shared by the CLI and WebUI adapters.
 * Adapters own presentation and input parsing; this module owns policy and sequencing.
 */
import type { Outcome } from "../shared/outcome.ts";
import { failure, success } from "../shared/outcome.ts";
import type { Reporter } from "../services/reporter.ts";
import { createMirrorService, type MirrorService, type MirrorSummary } from "../services/mirrorService.ts";
import { applyGitMirrorConfig } from "../services/mirrors/git.ts";
import { createMirrorPingProbe, createMirrorProbe, type MirrorProbe } from "../services/mirrors/probe.ts";
import type { MirrorStoreLike } from "../services/mirrors/state.ts";
import { getConfigStore } from "../services/configStore.ts";
import { getBaseDir } from "../services/paths.ts";
import { runWithEcho } from "../services/runtime.ts";
import { switchVersion } from "../services/versionManager.ts";
import { migrateInstallation, type MigrateMode } from "../services/migrator.ts";
import type { StConfigAction, StConfigState } from "../services/stConfig.ts";
import { applyStConfigAction, readStConfig, saveStConfig } from "../services/stConfig.ts";
import { fixNodeModules, installSillytavern, updateSillytavern } from "../services/stLifecycle.ts";

export interface MirrorOperationsOptions {
  store?: MirrorStoreLike;
  probe?: MirrorProbe;
  verify?: MirrorProbe;
  applyGit?: (host: string, report: Reporter) => Promise<boolean>;
}

export interface MirrorOperations {
  summary(): MirrorSummary;
  setMirror(mirror: string): Promise<Outcome<MirrorSummary>>;
  setAuto(auto: boolean): Promise<Outcome<MirrorSummary>>;
  enableSmart(): Promise<Outcome<MirrorSummary>>;
  disable(): Promise<Outcome<MirrorSummary>>;
  speedtest(): Promise<Outcome<MirrorSummary>>;
  autoSelect(): Promise<Outcome<MirrorSummary>>;
}

/** Build the mirror use-case facade once; every method delegates to the shared service. */
export function createMirrorOperations(report: Reporter, options: MirrorOperationsOptions): MirrorOperations {
  const store = options.store ?? getConfigStore();
  const probe = options.probe ?? createMirrorPingProbe();
  const verify = options.verify ?? createMirrorProbe();
  const applyGit = options.applyGit ?? applyGitMirrorConfig;
  const service: MirrorService = createMirrorService({ store, probe, verify, applyGit, report });

  return {
    summary: () => service.summary(),
    setMirror: (mirror: string) => service.setChoice(mirror),
    setAuto: (auto: boolean) => service.setAuto(auto),
    enableSmart: () => service.enableSmart(),
    disable: () => service.disable(),
    speedtest: () => service.speedtest(),
    autoSelect: () => service.autoSelect(),
  };
}

/** Switch the installed SillyTavern checkout; callers choose dependency reinstall and force. */
export async function switchStVersion(
  input: { commit?: string; version?: string; installDeps: boolean; force: boolean },
  report: Reporter,
): Promise<Outcome<null>> {
  const result = await switchVersion(
    { commit: input.commit, version: input.version },
    { installDeps: input.installDeps, force: input.force, report },
  );
  return result.ok ? success(null, result.message) : failure(result.message);
}

/** Pull launcher code, refresh dependencies and optionally rebuild the bundled frontend. */
export async function updateLauncher(
  input: { rebuildFrontend: boolean },
  report: Reporter,
): Promise<Outcome<null>> {
  const cwd = getBaseDir();
  const pulled = await runWithEcho(["git", "pull"], { cwd, report });
  if (!pulled) return failure("git pull 失败，请检查网络连接后重试");

  const installed = await runWithEcho(["npm", "install", "--no-audit", "--no-fund"], { cwd, report });
  if (!installed) return failure("npm install 失败，请检查 Node.js 与网络连接后重试");

  if (input.rebuildFrontend) {
    const built = await runWithEcho(["npm", "run", "build:webui"], { cwd, report });
    if (!built) return failure("WEBUI 前端构建失败，请运行 npm run build:webui 查看详情");
  }
  return success(null, "启动器更新完成");
}

export const MIGRATE_MODES: readonly MigrateMode[] = ["move", "copy_data", "copy_config", "copy_all"];

export function isMigrateMode(value: unknown): value is MigrateMode {
  return typeof value === "string" && (MIGRATE_MODES as readonly string[]).includes(value);
}

/** Migrate an external SillyTavern installation into the launcher-managed directory. */
export async function migrateSt(
  input: { sourcePath: string; mode: MigrateMode; backup: boolean },
  report: Reporter,
): Promise<Outcome<null>> {
  const result = await migrateInstallation({
    sourcePath: input.sourcePath,
    mode: input.mode,
    backup: input.backup,
    report,
  });
  return result.ok ? success(null, result.message) : failure(result.message);
}

export interface StConfigReadOutcome {
  state: StConfigState;
  warnings: string[];
}

/** Read config.yaml without writing; warnings are surfaced to the adapter. */
export function readStConfigOperation(baseDir: string): StConfigReadOutcome {
  return readStConfig(baseDir);
}

/** Apply one config edit, persist it, and return the applied state. */
export async function applyStConfigOperation(
  baseDir: string,
  action: StConfigAction,
  report: Reporter,
): Promise<Outcome<StConfigState>> {
  const config = readStConfig(baseDir);
  for (const warning of config.warnings) report(warning);

  const applied = applyStConfigAction(config.state, action);
  if (!applied.ok) return failure(applied.message);

  const saved = saveStConfig(baseDir, applied.next);
  if (!saved.ok) return failure(saved.error ?? "保存 SillyTavern 配置失败");

  return success(applied.next, applied.message);
}

/** Install SillyTavern through the shared lifecycle service. */
export async function installSt(
  input: { confirm18: boolean; reinstall: boolean; mirror?: string },
  report: Reporter,
): Promise<Outcome<null>> {
  const result = await installSillytavern({
    confirm18: input.confirm18,
    reinstall: input.reinstall,
    mirror: input.mirror,
    report,
  });
  return result.ok ? success(null, result.message) : failure(result.message);
}

/** Update the installed SillyTavern checkout. */
export async function updateSt(report: Reporter): Promise<Outcome<null>> {
  const result = await updateSillytavern(report);
  return result.ok ? success(null, result.message) : failure(result.message);
}

/** Repair node_modules for the installed SillyTavern checkout. */
export async function repairSt(report: Reporter): Promise<Outcome<null>> {
  const result = await fixNodeModules(report);
  return result.ok ? success(null, result.message) : failure(result.message);
}
