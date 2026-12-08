/** UI-only types. Wire shapes are re-exported from the shared WEBUI contract. */

export type {
  AgreementInfo,
  ApiError,
  ApiSuccess,
  EnvCheck,
  LogLine,
  MigrationInstallation,
  MirrorEntry,
  MirrorsResponse,
  SavedServersResponse,
  StatusPayload,
  StConfigState,
  StRunning,
  StVersionInfo,
  SyncStatusPayload,
  SyncStatusResponse,
  TaskEvent,
  TaskKind,
  TaskRecord,
  UpdateInfo,
  VersionItem,
  VersionsResponse,
} from "../../contract";

export type ViewKey = "home" | "logs" | "sync" | "config" | "more" | "about";

export type NotifyKind = "info" | "success" | "error" | "warning";

export interface NotificationItem {
  id: number;
  text: string;
  kind: NotifyKind;
}
