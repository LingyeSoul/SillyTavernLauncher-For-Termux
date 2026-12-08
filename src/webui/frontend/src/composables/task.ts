/** Background task client: start a task, then wait for its structured record. */
import { api, post } from "./api";
import { store } from "./launcher";
import type { TaskRecord } from "../types";

const TASK_POLL_INTERVAL_MS = 1000;

/** Resolve with the done record; null on timeout. Unknown ids keep polling until the deadline. */
export async function waitTask(taskId: string, timeoutMs: number): Promise<TaskRecord | null> {
  const cached = store.tasks[taskId];
  if (cached !== undefined && cached.state === "done") return cached;

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise<void>((resolve) => setTimeout(resolve, TASK_POLL_INTERVAL_MS));

    const local = store.tasks[taskId];
    if (local !== undefined && local.state === "done") return local;

    try {
      const data = await api<{ task?: TaskRecord }>(`/api/tasks/${encodeURIComponent(taskId)}`);
      const task = data.task;
      if (task === undefined) continue;
      store.tasks[taskId] = task;
      if (task.state === "done") return task;
    } catch {
      /* Server restart or transient failure: keep polling until the timeout. */
    }
  }
  return null;
}

/** POST a task route and wait for its record; null when the response has no taskId or the wait times out. */
export async function postTask(
  path: string,
  body: Record<string, unknown> | undefined,
  timeoutMs: number,
): Promise<TaskRecord | null> {
  const started = await post<{ taskId?: string }>(path, body);
  if (started.taskId === undefined) return null;
  return waitTask(started.taskId, timeoutMs);
}
