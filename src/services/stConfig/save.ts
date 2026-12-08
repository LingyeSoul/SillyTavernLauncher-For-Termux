/**
 * Atomic SillyTavern config.yaml writes and legacy whitelist migration.
 * Comment preservation relies on the yaml Document model and setIn.
 */
import * as fs from "node:fs";
import { dirname } from "node:path";
import { parseDocument, YAMLMap } from "yaml";
import { readStConfig, type StConfigState } from "./read.ts";

export interface StConfigSaveResult {
  ok: boolean;
  error: string | null;
}

export interface StConfigMigrationResult {
  changed: boolean;
  migrated: number;
  error: string | null;
}

export function saveStConfig(baseStDir: string, state: StConfigState): StConfigSaveResult {
  const configPath = `${baseStDir}/config.yaml`;
  const tempPath = `${configPath}.tmp`;
  try {
    const content = fs.existsSync(configPath) ? fs.readFileSync(configPath, "utf-8") : "";
    const doc = parseDocument(content);
    const hostWhitelist = doc.get("hostWhitelist");
    if (hostWhitelist !== undefined && !(hostWhitelist instanceof YAMLMap)) {
      doc.delete("hostWhitelist");
    }
    doc.setIn(["listen"], state.listen);
    doc.setIn(["port"], state.port);
    doc.setIn(["hostWhitelist", "enabled"], state.hostWhitelistEnabled);
    doc.setIn(["hostWhitelist", "scan"], state.hostWhitelistScan);
    doc.setIn(["hostWhitelist", "hosts"], state.hostWhitelistHosts);
    doc.setIn(["whitelistMode"], state.whitelistMode);
    doc.setIn(["enableForwardedWhitelist"], state.enableForwardedWhitelist);
    doc.setIn(["whitelist"], state.whitelistIps);
    doc.setIn(["unifiedWhitelist"], state.unifiedWhitelist);

    fs.mkdirSync(dirname(configPath), { recursive: true });
    const fd = fs.openSync(tempPath, "w");
    try {
      fs.writeSync(fd, String(doc));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tempPath, configPath);
    return { ok: true, error: null };
  } catch (error) {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      /* Keep the original write error. */
    }
    return { ok: false, error: String(error) };
  }
}

export function migrateLegacyWhitelist(baseStDir: string): StConfigMigrationResult {
  const whitelistTxtPath = `${baseStDir}/whitelist.txt`;
  if (!fs.existsSync(whitelistTxtPath)) {
    return { changed: false, migrated: 0, error: null };
  }
  try {
    const content = fs.readFileSync(whitelistTxtPath, "utf-8");
    const migrated: string[] = [];
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (trimmed && !migrated.includes(trimmed)) migrated.push(trimmed);
    }
    const state = readStConfig(baseStDir).state;
    const known = new Set(state.whitelistIps);
    const newIps = migrated.filter((ip) => !known.has(ip));
    if (newIps.length === 0) {
      try {
        fs.rmSync(whitelistTxtPath);
      } catch (error) {
        return { changed: false, migrated: 0, error: String(error) };
      }
      return { changed: false, migrated: 0, error: null };
    }

    const next: StConfigState = {
      ...state,
      whitelistIps: [...migrated, ...state.whitelistIps.filter((ip) => !migrated.includes(ip))],
    };
    const saved = saveStConfig(baseStDir, next);
    if (!saved.ok) {
      return { changed: false, migrated: 0, error: saved.error };
    }

    try {
      fs.rmSync(whitelistTxtPath);
    } catch (error) {
      return { changed: true, migrated: newIps.length, error: String(error) };
    }
    return { changed: true, migrated: newIps.length, error: null };
  } catch (error) {
    return { changed: false, migrated: 0, error: String(error) };
  }
}
