/**
 * Launcher config schema — defaults, legacy migrations, and token-free public snapshots.
 * Pure functions: no filesystem access and no token generation.
 */
import { ALL_INTERFACES } from "./constants.ts";
import { redactShareUrl } from "./shareUrl.ts";

export interface LauncherConfig {
  first_run: boolean;
  github: { mirror: string; custom_mirror_url: string };
  /** Behavior of bare `st`: menu | st | webui (formerly the autostart boolean). */
  startup: "menu" | "st" | "webui";
  sync: {
    enabled: boolean;
    port: number;
    host: string;
    token: string;
    saved_servers: string[];
  };
  webui: { enabled: boolean; port: number; host: string };
  migration: {
    last_migration_time: string | null;
    last_source_path: string | null;
    backup_enabled: boolean;
    preferred_mode: string;
  };
  agreement_accepted: boolean;
  agreement_version: string;
  downloads: unknown[];
  has_started_st: boolean;
  agreement_history: unknown[];
  [key: string]: unknown;
}

export function defaultConfig(): LauncherConfig {
  return {
    first_run: true,
    github: { mirror: "github", custom_mirror_url: "" },
    startup: "menu",
    sync: { enabled: false, port: 9999, host: ALL_INTERFACES, token: "", saved_servers: [] },
    webui: { enabled: false, port: 8300, host: "127.0.0.1" },
    migration: {
      last_migration_time: null,
      last_source_path: null,
      backup_enabled: true,
      preferred_mode: "move",
    },
    agreement_accepted: false,
    agreement_version: "",
    downloads: [],
    has_started_st: false,
    agreement_history: [],
  };
}

export type PublicConfig = Omit<LauncherConfig, "sync"> & {
  sync: Omit<LauncherConfig["sync"], "token">;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fill missing defaults recursively while preserving existing user values; returns whether anything changed. */
function mergeDefaults(current: Record<string, unknown>, defaults: Record<string, unknown>): boolean {
  let changed = false;
  for (const [key, value] of Object.entries(defaults)) {
    if (!(key in current) || current[key] === undefined) {
      current[key] = structuredClone(value);
      changed = true;
    } else if (isRecord(value) && isRecord(current[key])) {
      changed = mergeDefaults(current[key] as Record<string, unknown>, value) || changed;
    }
  }
  return changed;
}

export interface NormalizedConfig {
  config: LauncherConfig;
  changed: boolean;
  migrations: string[];
}

const STARTUP_VALUES: readonly string[] = ["menu", "st", "webui"];

/** Keep only string entries; returns the filtered list and whether anything was dropped. */
function normalizeStringList(value: unknown): { list: string[]; changed: boolean } {
  if (!Array.isArray(value)) return { list: [], changed: true };
  const list = value.filter((item): item is string => typeof item === "string");
  return { list, changed: list.length !== value.length };
}

function normalizeArray(value: unknown): { list: unknown[]; changed: boolean } {
  return Array.isArray(value) ? { list: value, changed: false } : { list: [], changed: true };
}

/** Validate known fields against the schema so a hand-edited config cannot crash callers. */
function normalizeKnownFields(config: Record<string, unknown>, defaults: LauncherConfig): boolean {
  let changed = false;

  for (const key of ["github", "sync", "webui", "migration"] as const) {
    if (!isRecord(config[key])) {
      config[key] = structuredClone(defaults[key]);
      changed = true;
    }
  }

  const github = config.github as Record<string, unknown>;
  const sync = config.sync as Record<string, unknown>;
  const webui = config.webui as Record<string, unknown>;
  const migration = config.migration as Record<string, unknown>;

  if (typeof config.startup !== "string" || !STARTUP_VALUES.includes(config.startup)) {
    config.startup = defaults.startup;
    changed = true;
  }
  if (typeof config.first_run !== "boolean") {
    config.first_run = defaults.first_run;
    changed = true;
  }
  if (typeof config.agreement_accepted !== "boolean") {
    config.agreement_accepted = defaults.agreement_accepted;
    changed = true;
  }
  if (typeof config.agreement_version !== "string") {
    config.agreement_version = defaults.agreement_version;
    changed = true;
  }
  if (typeof config.has_started_st !== "boolean") {
    config.has_started_st = defaults.has_started_st;
    changed = true;
  }

  const downloads = normalizeArray(config.downloads);
  if (downloads.changed) {
    config.downloads = downloads.list;
    changed = true;
  }
  const history = normalizeArray(config.agreement_history);
  if (history.changed) {
    config.agreement_history = history.list;
    changed = true;
  }

  if (typeof github.mirror !== "string") {
    github.mirror = defaults.github.mirror;
    changed = true;
  }
  if (typeof github.custom_mirror_url !== "string") {
    github.custom_mirror_url = defaults.github.custom_mirror_url;
    changed = true;
  }

  if (typeof sync.enabled !== "boolean") {
    sync.enabled = defaults.sync.enabled;
    changed = true;
  }
  if (!Number.isInteger(sync.port) || (sync.port as number) < 1 || (sync.port as number) > 65535) {
    sync.port = defaults.sync.port;
    changed = true;
  }
  if (typeof sync.host !== "string" || sync.host === "") {
    sync.host = defaults.sync.host;
    changed = true;
  }
  if (typeof sync.token !== "string") {
    sync.token = defaults.sync.token;
    changed = true;
  }
  const saved = normalizeStringList(sync.saved_servers);
  if (saved.changed) {
    sync.saved_servers = saved.list;
    changed = true;
  }

  if (typeof webui.enabled !== "boolean") {
    webui.enabled = defaults.webui.enabled;
    changed = true;
  }
  if (!Number.isInteger(webui.port) || (webui.port as number) < 1 || (webui.port as number) > 65535) {
    webui.port = defaults.webui.port;
    changed = true;
  }
  if (typeof webui.host !== "string" || webui.host === "") {
    webui.host = defaults.webui.host;
    changed = true;
  }

  if (typeof migration.backup_enabled !== "boolean") {
    migration.backup_enabled = defaults.migration.backup_enabled;
    changed = true;
  }
  if (typeof migration.preferred_mode !== "string") {
    migration.preferred_mode = defaults.migration.preferred_mode;
    changed = true;
  }
  if (migration.last_migration_time !== null && typeof migration.last_migration_time !== "string") {
    migration.last_migration_time = null;
    changed = true;
  }
  if (migration.last_source_path !== null && typeof migration.last_source_path !== "string") {
    migration.last_source_path = null;
    changed = true;
  }

  return changed;
}

export function normalizeLauncherConfig(raw: unknown): NormalizedConfig {
  const migrations: string[] = [];
  let changed = false;
  let config: Record<string, unknown>;
  if (isRecord(raw)) {
    config = structuredClone(raw);
  } else {
    config = {};
    changed = true;
  }

  if ("autostart" in config) {
    if (config.startup === undefined) {
      config.startup = config.autostart === true ? "st" : "menu";
    }
    delete config.autostart;
    migrations.push("autostart-to-startup");
    changed = true;
  }

  const defaults = defaultConfig();
  if (mergeDefaults(config, defaults as unknown as Record<string, unknown>)) {
    changed = true;
  }
  if (normalizeKnownFields(config, defaults)) {
    changed = true;
  }

  return { config: config as unknown as LauncherConfig, changed, migrations };
}

/** Recursively drop any key named "token" so a new nesting level cannot leak one. */
function stripTokens(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) stripTokens(item);
    return;
  }
  if (!isRecord(value)) return;
  delete value.token;
  for (const child of Object.values(value)) stripTokens(child);
}

/** Deep clone with runtime tokens removed and saved server URLs redacted. */
export function publicSnapshot(config: LauncherConfig): PublicConfig {
  const snapshot = structuredClone(config) as unknown as Record<string, unknown>;
  stripTokens(snapshot);
  const sync = isRecord(snapshot.sync) ? snapshot.sync : {};
  sync.saved_servers = Array.isArray(sync.saved_servers)
    ? sync.saved_servers.map((url) => redactShareUrl(String(url)))
    : [];
  snapshot.sync = sync;
  return snapshot as unknown as PublicConfig;
}
