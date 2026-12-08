/**
 * Git global config effects for the active mirror and network-failure failover entry points.
 */
import { run } from "../runtime.ts";
import type { Reporter } from "../reporter.ts";
import { OFFICIAL_MIRROR, normalizeMirrorValue } from "./registry.ts";
import { activeMirrorHost } from "./state.ts";
import {
  ensureMirrorSelection,
  failoverMirror,
  isNetworkFailureText,
  type MirrorSelectionOptions,
} from "./selection.ts";
import { createMirrorPingProbe, createMirrorProbe } from "./probe.ts";

/**
 * 配置 Git 全局 insteadOf 重写（本仓库 git clone/pull/fetch 加速的唯一开关）；
 * 返回是否成功。
 */
export async function applyGitMirrorConfig(host: string, report: Reporter): Promise<boolean> {
  const key = normalizeMirrorValue(host);
  await run(["git", "config", "--global", "--unset-all", "url.https://github.com/.insteadof"]);
  if (key === OFFICIAL_MIRROR) {
    report("已恢复 GitHub 官方源（移除 git 全局镜像重写）");
    return true;
  }
  const mirrorUrl = `https://${key}/https://github.com/`;
  const result = await run([
    "git", "config", "--global",
    `url.${mirrorUrl}.insteadof`, "https://github.com/",
  ]);
  if (!result.ok) {
    report(`配置Git全局镜像时出错: ${result.stderr.trim()}`);
    return false;
  }
  report(`Git全局镜像已配置: ${mirrorUrl} -> https://github.com/`);
  return true;
}

/** 把当前生效镜像写入 gitconfig（ensure/failover 之后由调用方触发） */
export async function applyActiveMirrorToGit(report: Reporter): Promise<boolean> {
  return applyGitMirrorConfig(activeMirrorHost(), report);
}

/**
 * 启动自愈 + 应用（安装/更新/取 tag 前的统一入口）：
 * 自动模式下未选定镜像时测速选优并同步 gitconfig；已选定不动——只在镜像失效时
 * 由故障切换换源。返回是否发生了选优动作。
 */
export async function ensureSmartMirrorAndApply(
  report: Reporter,
  options: Partial<MirrorSelectionOptions>,
): Promise<boolean> {
  const outcome = await ensureMirrorSelection({
    probe: createMirrorPingProbe(),
    ...options,
  });
  if (!outcome) return false;
  report(`镜像: ${outcome.message}`);
  if (outcome.host) {
    const ok = await applyActiveMirrorToGit(report);
    if (!ok) report("警告: 写入 git 全局镜像配置失败");
  }
  return true;
}

/**
 * git 网络失败后的故障切换 + 应用：reasonText 非网络特征时不动配置（本地错误
 * 不是镜像的锅）；取证确不可达才切换并同步 gitconfig。返回是否切换成功。
 */
export async function failoverOnNetworkError(
  reasonText: string,
  report: Reporter,
): Promise<boolean> {
  if (!isNetworkFailureText(reasonText)) return false;
  const outcome = await failoverMirror(reasonText.slice(0, 150), {
    probe: createMirrorPingProbe(),
    verify: createMirrorProbe(),
  });
  report(`镜像: ${outcome.message}`);
  if (outcome.switched) {
    const ok = await applyActiveMirrorToGit(report);
    if (!ok) report("警告: 写入 git 全局镜像配置失败");
    return true;
  }
  return false;
}
