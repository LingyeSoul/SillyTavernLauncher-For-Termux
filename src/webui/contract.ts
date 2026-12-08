/**
 * Shared WEBUI wire contract — the exact JSON shapes produced by server.ts and
 * consumed by the Vue frontend. Type-only module: no runtime imports, no values.
 * Domain DTOs live in src/contract/ so services and the wire layer share one source.
 */
import type { LogLine } from "../contract/log.ts";
import type { STInstallation } from "../contract/migration.ts";
import type { StConfigState } from "../contract/stConfig.ts";
import type { SyncStatus } from "../contract/sync.ts";
import type { UpdateInfo } from "../contract/update.ts";
import type { VersionItem, VersionTagRecord } from "../contract/version.ts";

export type {
  LogLine,
  STInstallation,
  StConfigState,
  SyncStatus,
  UpdateInfo,
  VersionItem,
  VersionTagRecord,
};

export interface StRunning {
  running: boolean;
  pid: number | null;
  startedAt: string | null;
  exitCode: number | null;
}

export interface StVersionInfo {
  version: string | null;
  versionError: string | null;
  commit: string | null;
  branch: string;
  gitClean: boolean;
  gitStatusMessage: string;
}

export interface EnvCheck {
  ok: boolean;
  missing: string[];
}

export interface StatusPayload {
  launcher_version: string;
  installed: boolean;
  running: StRunning;
  st: StVersionInfo | null;
  st_config: StConfigState | null;
  env: EnvCheck;
  local_ip: string;
  startup: string;
  mirror: string;
  mirror_display: string;
  mirror_enabled: boolean;
  mirror_auto: boolean;
  busy: string[];
  agreement_required: boolean;
  update: UpdateInfo | null;
}

export interface AgreementInfo {
  required: boolean;
  date: string;
  content: string;
  source: "online" | "local" | "";
}

export type SyncStatusPayload = SyncStatus;

export interface SyncStatusResponse {
  status: SyncStatusPayload;
  saved_servers: string[];
}

export interface SavedServersResponse {
  success: boolean;
  saved_servers: string[];
}

export interface VersionsResponse {
  current: StVersionInfo | null;
  items: VersionItem[];
  versions?: Record<string, VersionTagRecord>;
  latest?: string;
}

export interface MirrorEntry {
  host: string;
  tier: "fast" | "medium" | "legacy";
  reported_ms: number | null;
  latency_ms: number | null;
  failed: boolean;
}

export interface MirrorsResponse {
  official: string;
  current: string;
  display: string;
  enabled: boolean;
  auto: boolean;
  speedtest: { tested_at: string; ok: number; failed: number };
  mirrors: MirrorEntry[];
}

export type MigrationInstallation = STInstallation;

export type TaskKind =
  | "install"
  | "stUpdate"
  | "launcherUpdate"
  | "syncFrom"
  | "repair"
  | "mirror"
  | "fetchTags"
  | "versionSwitch"
  | "migrate";

export interface TaskRecord {
  taskId: string;
  kind: TaskKind;
  state: "running" | "done";
  ok: boolean | null;
  message: string;
  startedAt: string;
  finishedAt: string | null;
}

/** SSE `task` event payload. */
export type TaskEvent = TaskRecord;

export interface ApiError {
  success: false;
  error: string;
}

export type ApiSuccess<T> = T & { success: true };
