/** Consent persistence tests — real ConfigStore in a temp directory, no mocks. */
import { afterAll, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import { ConfigStore } from "../src/services/configStore.ts";
import { recordAcceptance, recordFirstStart } from "../src/services/consent.ts";
import { useTempBaseDir } from "./helpers.ts";

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
});

function newStore(): { store: ConfigStore; configPath: string } {
  const dir = useTempBaseDir();
  dirs.push(dir);
  const configPath = `${dir}/config.json`;
  return { store: new ConfigStore(configPath), configPath };
}

interface HistoryEntry {
  action?: string;
  version?: string;
  source?: string;
}

describe("consent", () => {
  it("记录一次协议接受并持久化", () => {
    const { store, configPath } = newStore();
    recordAcceptance(store, { version: "2026-04-23", source: "online" });

    const reloaded = new ConfigStore(configPath);
    expect(reloaded.get<boolean>("agreement_accepted")).toBe(true);
    expect(reloaded.get<string>("agreement_version")).toBe("2026-04-23");
    const history = reloaded.get<HistoryEntry[]>("agreement_history", []);
    const accepted = history.filter((entry) => entry.action === "agreement_accepted");
    expect(accepted).toHaveLength(1);
    expect(accepted[0]).toMatchObject({ version: "2026-04-23", source: "online" });
  });

  it("拒绝空协议版本，避免覆盖已存版本", () => {
    const { store } = newStore();
    expect(() => recordAcceptance(store, { version: "  ", source: "online" })).toThrow("协议版本不能为空");
  });

  it("首次启动确认幂等", () => {
    const { store, configPath } = newStore();
    recordFirstStart(store);
    recordFirstStart(store);

    const reloaded = new ConfigStore(configPath);
    expect(reloaded.get<boolean>("has_started_st")).toBe(true);
    const history = reloaded.get<HistoryEntry[]>("agreement_history", []);
    expect(history.filter((entry) => entry.action === "first_start_confirmed")).toHaveLength(1);
  });
});
