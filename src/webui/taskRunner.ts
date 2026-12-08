/**
 * Structured background task runner — records, SSE events, waiters and a bounded store.
 */
import type { TaskEvent, TaskKind, TaskRecord } from "./contract.ts";
import { logError } from "../services/errorLog.ts";

export interface TaskRunResult {
  ok: boolean;
  message: string;
}

export interface TaskRunnerOptions {
  now: () => Date;
  idFactory: () => string;
}

export interface TaskRunner {
  start(
    kind: TaskKind,
    run: (progress: (line: string) => void) => Promise<TaskRunResult>,
  ): { taskId: string } | null;
  get(taskId: string): TaskRecord | null;
  busy(): TaskKind[];
  subscribe(listener: (event: TaskEvent) => void): () => void;
  wait(taskId: string): Promise<TaskRecord>;
}

const MAX_STORED_RECORDS = 200;

function copyRecord(record: TaskRecord): TaskRecord {
  return { ...record };
}

export function createTaskRunner(options: TaskRunnerOptions): TaskRunner {
  const records = new Map<string, TaskRecord>();
  const listeners = new Set<(event: TaskEvent) => void>();
  const waiters = new Map<string, Array<(record: TaskRecord) => void>>();

  function emit(record: TaskRecord): void {
    const event = copyRecord(record);
    for (const listener of listeners) {
      try {
        listener(event);
      } catch {
        /* Listener failures must not stop the task runner. */
      }
    }
  }

  /** Keep the newest records; running tasks are never evicted. */
  function prune(): void {
    while (records.size > MAX_STORED_RECORDS) {
      let oldestDoneId: string | null = null;
      for (const [taskId, record] of records) {
        if (record.state === "done") {
          oldestDoneId = taskId;
          break;
        }
      }
      if (oldestDoneId === null) return;
      records.delete(oldestDoneId);
    }
  }

  function finish(taskId: string, ok: boolean, message: string): void {
    const record = records.get(taskId);
    if (record === undefined) return;
    record.state = "done";
    record.ok = ok;
    record.message = message;
    record.finishedAt = options.now().toISOString();
    emit(record);

    const pending = waiters.get(taskId);
    if (pending === undefined) return;
    waiters.delete(taskId);
    const finished = copyRecord(record);
    for (const resolve of pending) resolve(finished);
  }

  return {
    start(kind, run) {
      for (const record of records.values()) {
        if (record.kind === kind && record.state === "running") return null;
      }

      const taskId = options.idFactory();
      const record: TaskRecord = {
        taskId,
        kind,
        state: "running",
        ok: null,
        message: "",
        startedAt: options.now().toISOString(),
        finishedAt: null,
      };
      records.set(taskId, record);
      prune();
      emit(record);

      const progress = (line: string): void => {
        const current = records.get(taskId);
        if (current === undefined || current.state !== "running") return;
        current.message = line;
        emit(current);
      };

      void Promise.resolve()
        .then(() => run(progress))
        .then(
          (result) => finish(taskId, result.ok, result.message),
          (error: unknown) => {
            logError(`webui:${kind}`, error);
            finish(taskId, false, String(error));
          },
        );

      return { taskId };
    },

    get(taskId) {
      const record = records.get(taskId);
      return record === undefined ? null : copyRecord(record);
    },

    busy() {
      const kinds: TaskKind[] = [];
      const seen = new Set<TaskKind>();
      for (const record of records.values()) {
        if (record.state !== "running" || seen.has(record.kind)) continue;
        seen.add(record.kind);
        kinds.push(record.kind);
      }
      return kinds;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    wait(taskId) {
      const record = records.get(taskId);
      if (record === undefined) return Promise.reject(new Error("任务不存在"));
      if (record.state === "done") return Promise.resolve(copyRecord(record));
      return new Promise<TaskRecord>((resolve) => {
        const pending = waiters.get(taskId);
        if (pending === undefined) waiters.set(taskId, [resolve]);
        else pending.push(resolve);
      });
    },
  };
}
