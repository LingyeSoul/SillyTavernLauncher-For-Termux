/**
 * Progress reporter seam — domain modules receive a line sink instead of writing stdout directly.
 */
import { getLogBus } from "./logBus.ts";

export type Reporter = (line: string) => void;

/** CLI reporter: echo to stdout and mirror into the task log stream. */
export function cliReporter(): Reporter {
  return (line: string) => {
    process.stdout.write(line + "\n");
    getLogBus().push("task", line);
  };
}

/** LogBus-only reporter for background/webui tasks. */
export function logBusReporter(source: string): Reporter {
  return (line: string) => {
    getLogBus().push(source, line);
  };
}

/** No-op reporter for callers that do not surface progress. */
export function silentReporter(): Reporter {
  return () => {};
}
