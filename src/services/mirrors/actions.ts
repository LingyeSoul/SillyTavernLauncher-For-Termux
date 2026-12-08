/**
 * Mirror input validation and user choice persistence.
 */
import { getConfigStore } from "../configStore.ts";
import { OFFICIAL_MIRROR, isUsableMirrorValue, normalizeMirrorValue } from "./registry.ts";
import { persistMirrorState, type MirrorStoreLike } from "./state.ts";

/** 校验并设置镜像（写配置 + gitconfig）；返回结果对象，展示交给调用方。 */
export function validateMirrorInput(mirror: string): { ok: true; key: string } | { ok: false; message: string } {
  const trimmed = mirror.trim();
  if (!trimmed) return { ok: false, message: "镜像源不能为空" };
  const key = normalizeMirrorValue(trimmed);
  // 官方源哨兵单独放行：isUsableMirrorValue 判的是「镜像前缀主机」（'github'
  // 不含点号、也不在注册表，必为 false）——但它是 CLI 用法与 WebUI 文档承诺的合法值
  if (key === OFFICIAL_MIRROR) return { ok: true, key };
  if (!isUsableMirrorValue(key)) {
    return { ok: false, message: `无效的镜像源: ${trimmed}（应为镜像域名或 github）` };
  }
  return { ok: true, key };
}

/**
 * 写入用户选择：'github' → 官方源（enabled=false，host 保留）；
 * 其他 host → 启用 + 手动模式（auto=false，自动切换让位于用户意志）。
 */
export function setMirrorChoice(host: string, store: MirrorStoreLike = getConfigStore()): string {
  const key = normalizeMirrorValue(host);
  if (key === OFFICIAL_MIRROR) persistMirrorState({ enabled: false, host: OFFICIAL_MIRROR }, store);
  else persistMirrorState({ enabled: true, host: key, auto: false }, store);
  return key;
}
