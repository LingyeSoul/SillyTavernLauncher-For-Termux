/** SillyTavern launch argv: the V8 heap flag must reach Node, not server.js. */
import { afterAll, describe, expect, it } from "vitest";
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { buildStServerCommand } from "../src/services/stLifecycle.ts";
import { cleanupDataDirs, makeDataDir } from "./helpers.ts";

const execFileAsync = promisify(execFile);

/** Stand-in for server.js: reports how Node classified the options it received. */
const PROBE_SOURCE = `
process.stdout.write(JSON.stringify({
  execArgv: process.execArgv,
  scriptArgs: process.argv.slice(2),
}));
`;

describe("SillyTavern launch command", () => {
  afterAll(cleanupDataDirs);

  it("hands the heap flag to Node as an option, never to server.js as an argument", async () => {
    const command = buildStServerCommand();
    expect(command).toEqual(["node", "--max-old-space-size=4096", "server.js"]);

    const [nodeExe, ...nodeArgs] = command;
    const probe = path.join(makeDataDir(), "server.js");
    fs.writeFileSync(probe, PROBE_SOURCE);
    // Swap only the entry point; every option keeps its shipped position, so a
    // flag moved behind the script shows up in scriptArgs instead of execArgv.
    const { stdout } = await execFileAsync(nodeExe, nodeArgs.map((arg) => (arg === "server.js" ? probe : arg)));

    const observed = JSON.parse(stdout) as { execArgv: string[]; scriptArgs: string[] };
    expect(observed.execArgv).toContain("--max-old-space-size=4096");
    expect(observed.scriptArgs).toEqual([]);
  });
});
