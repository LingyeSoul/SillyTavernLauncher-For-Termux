/** CLI dispatch tests — the entry point is importable and returns exit codes instead of exiting. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import { dispatch } from "../src/cli.ts";
import { getConfigStore } from "../src/services/configStore.ts";
import { LOCAL_EULA_VERSION } from "../src/services/agreement.ts";
import { recordAcceptance } from "../src/services/consent.ts";
import { cleanupDataDirs, useTempBaseDir } from "./helpers.ts";

const dirs: string[] = [];

beforeEach(() => {
  dirs.push(useTempBaseDir());
});

afterAll(() => {
  for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
  cleanupDataDirs();
});

/** Accept the bundled EULA locally so dispatch never prompts on stdin. */
function acceptLocalEula(): void {
  recordAcceptance(getConfigStore(), { version: LOCAL_EULA_VERSION, source: "local" });
}

describe("dispatch", () => {
  it("persists the startup behavior and returns 0", async () => {
    acceptLocalEula();

    const code = await dispatch(["startup", "webui"]);

    expect(code).toBe(0);
    expect(getConfigStore().get<string>("startup", "menu")).toBe("webui");
  });

  it("returns 0 for help", async () => {
    acceptLocalEula();

    await expect(dispatch(["help"])).resolves.toBe(0);
  });

  it("returns 1 for an unknown migrate mode without filesystem work", async () => {
    acceptLocalEula();

    const code = await dispatch(["migrate", "from", "--mode", "bogus"]);

    const baseDir = dirs[dirs.length - 1];
    expect(code).toBe(1);
    expect(fs.existsSync(path.join(baseDir, "SillyTavern"))).toBe(false);
  });
});
