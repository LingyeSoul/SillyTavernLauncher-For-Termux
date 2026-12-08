/** Launcher self-update — the full flow shared by the status banner and the maintenance button:
 *  confirm → POST /api/launcher/update (202) → wait for the structured task record →
 *  judge the outcome → the backend restarts on success and the page reloads after a delay. */
import { computed, ref } from "vue";
import { confirmDialog } from "./confirm";
import { notify, store } from "./launcher";
import { postTask } from "./task";
import type { UpdateInfo } from "../types";

export const updateInfo = computed<UpdateInfo | null>(() => store.status?.update ?? null);

/** 更新横幅文案：检测到新版本时 "vX → vY [开发版]"，否则 null。 */
export const updateBanner = computed(() => {
  const info = updateInfo.value;
  if (!info || info.has_error || !info.has_update || !info.latest_version) return null;
  return `v${info.current_version} → v${info.latest_version}${info.is_dev_version ? " [开发版]" : ""}`;
});

/** 有新版本时的目标版本号（无更新 / 检查失败为 null）。 */
export const updateTarget = computed(() => {
  const info = updateInfo.value;
  return info?.has_update && info.latest_version ? info.latest_version : null;
});

export const launcherUpdating = ref(false);

/** Update the launcher (with confirmation); reload after the backend restart to load the new frontend. */
export async function runLauncherUpdate(): Promise<void> {
  if (launcherUpdating.value) return;
  const ok = await confirmDialog({
    title: "更新启动器",
    text: "将执行 git pull 并在完成后自动重启 WEBUI，确认继续？",
    confirmText: "更新并重启",
  });
  if (!ok) return;
  launcherUpdating.value = true;
  try {
    notify("更新已开始，请在日志页查看进度", "info");
    const record = await postTask("/api/launcher/update", undefined, 10 * 60 * 1000);
    if (record === null) {
      notify("更新仍在进行，请在日志页查看进度", "warning");
      return;
    }
    if (!record.ok) {
      notify(record.message, "error");
      return;
    }
    notify("更新完成，正在重启 WEBUI…", "success");
    setTimeout(() => location.reload(), 8000);
  } catch (error) {
    notify(`更新启动失败: ${error instanceof Error ? error.message : String(error)}`, "error");
  } finally {
    launcherUpdating.value = false;
  }
}
