/**
 * Mirror registry: built-in sources, legacy aliases and URL prefix rewriting.
 */

/** 官方源哨兵：沿用旧配置语义（'github' = 不使用加速镜像） */
export const OFFICIAL_MIRROR = "github";

export type MirrorTier = "fast" | "medium" | "legacy";

export interface MirrorSource {
  /** 唯一标识（同时也是前缀主机名，如 gh.dpik.top） */
  host: string;
  /** 用户实测报告延迟（ms，仅作首屏排序参考，实测结果优先） */
  reportedMs?: number;
  tier: MirrorTier;
}

/**
 * 内置镜像站名单（2026-09-21 用户实测报告；host 唯一，顺序即推荐顺序）。
 * fast：报告延迟 < 600ms；medium：600–1100ms；legacy：旧版启动器内置镜像
 * （gh-proxy.org / gh.llkk.cc，老配置兼容，报告名单未覆盖故不给报告值）。
 */
export const MIRROR_SOURCES: readonly MirrorSource[] = [
  { host: "github.dpik.top", reportedMs: 497, tier: "fast" },
  { host: "gh.ddlc.top", reportedMs: 500, tier: "fast" },
  { host: "github-proxy.lixxing.top", reportedMs: 508, tier: "fast" },
  { host: "ghp.keleyaa.com", reportedMs: 509, tier: "fast" },
  { host: "github.boringhex.top", reportedMs: 513, tier: "fast" },
  { host: "gh.1k.ink", reportedMs: 514, tier: "fast" },
  { host: "git.669966.xyz", reportedMs: 519, tier: "fast" },
  { host: "jiashu.1win.eu.org", reportedMs: 521, tier: "fast" },
  { host: "ghfile.geekertao.top", reportedMs: 522, tier: "fast" },
  { host: "gp.871201.xyz", reportedMs: 523, tier: "fast" },
  { host: "ghproxy.xzhouqd.com", reportedMs: 530, tier: "fast" },
  { host: "github.1ms.xx.kg", reportedMs: 598, tier: "fast" },
  { host: "gh.chalin.tk", reportedMs: 613, tier: "medium" },
  { host: "ggg.clwap.dpdns.org", reportedMs: 617, tier: "medium" },
  { host: "github.zzrbk.xyz", reportedMs: 619, tier: "medium" },
  { host: "gh.shiina-rimo.cafe", reportedMs: 619, tier: "medium" },
  { host: "ghm.078465.xyz", reportedMs: 620, tier: "medium" },
  { host: "github.ihnic.com", reportedMs: 620, tier: "medium" },
  { host: "github.880824.xyz", reportedMs: 621, tier: "medium" },
  { host: "gh.jasonzeng.dev", reportedMs: 622, tier: "medium" },
  { host: "gh.xxooo.cf", reportedMs: 623, tier: "medium" },
  { host: "kenyu.ggff.net", reportedMs: 623, tier: "medium" },
  { host: "github.crdz.eu.org", reportedMs: 624, tier: "medium" },
  { host: "gh.996986.xyz", reportedMs: 625, tier: "medium" },
  { host: "tvv.tw", reportedMs: 626, tier: "medium" },
  { host: "proxy.baguoyuyan.com", reportedMs: 626, tier: "medium" },
  { host: "gh.monlor.com", reportedMs: 628, tier: "medium" },
  { host: "ghproxy.imciel.com", reportedMs: 628, tier: "medium" },
  { host: "git.951959483.xyz", reportedMs: 629, tier: "medium" },
  { host: "git.820828.xyz", reportedMs: 629, tier: "medium" },
  { host: "ghpxy.hwinzniej.top", reportedMs: 631, tier: "medium" },
  { host: "ghf.无名氏.top", reportedMs: 635, tier: "medium" },
  { host: "hub.ddayh.com", reportedMs: 636, tier: "medium" },
  { host: "gh.aaa.team", reportedMs: 643, tier: "medium" },
  { host: "getgit.love8yun.eu.org", reportedMs: 644, tier: "medium" },
  { host: "github.lsdfxdk.nyc.mn", reportedMs: 644, tier: "medium" },
  { host: "gh.198962.xyz", reportedMs: 645, tier: "medium" },
  { host: "github.788787.xyz", reportedMs: 645, tier: "medium" },
  { host: "git.yylx.win", reportedMs: 652, tier: "medium" },
  { host: "fastgit.cc", reportedMs: 653, tier: "medium" },
  { host: "gh.chjina.com", reportedMs: 654, tier: "medium" },
  { host: "ghproxy.cxkpro.top", reportedMs: 658, tier: "medium" },
  { host: "github.ednovas.xyz", reportedMs: 912, tier: "medium" },
  { host: "gh-proxy.com", reportedMs: 920, tier: "medium" },
  { host: "gh.noki.icu", reportedMs: 1064, tier: "medium" },
  { host: "gh.llkk.cc", reportedMs: 1064, tier: "medium" },
  { host: "gh.dpik.top", reportedMs: 1065, tier: "medium" },
  { host: "gh.con.sh", reportedMs: 1073, tier: "medium" },
  { host: "gh.b52m.cn", reportedMs: 1082, tier: "medium" },
  { host: "github.mlmle.cn", reportedMs: 1085, tier: "medium" },
  { host: "gitproxy.mrhjx.cn", reportedMs: 1086, tier: "medium" },
  { host: "down.npee.cn", reportedMs: 1090, tier: "medium" },
  { host: "free.cn.eu.org", reportedMs: 1103, tier: "medium" },
  // 旧版启动器内置镜像（老配置兼容；不在用户实测名单内，无报告值）
  { host: "gh-proxy.org", tier: "legacy" },
];

/** host → 注册表项（O(1) 判定） */
const MIRROR_HOST_INDEX = new Map<string, MirrorSource>(MIRROR_SOURCES.map((m) => [m.host, m]));

/**
 * 旧版短键别名（ghproxy/ghllkk 是旧 config.json 里的合法值，升级映射到注册表 host）。
 * github.com 及 www 形态语义上就是官方源，一并归一到哨兵——否则会被当成自定义
 * 镜像域名，生成 `https://github.com/https://github.com/` 自嵌套的 insteadOf 重写。
 */
const LEGACY_MIRROR_KEYS: Record<string, string> = {
  ghproxy: "gh-proxy.org",
  "gh-proxy": "gh-proxy.org",
  ghllkk: "gh.llkk.cc",
  "github.com": OFFICIAL_MIRROR,
  "www.github.com": OFFICIAL_MIRROR,
};

/**
 * 配置值归一：去空白 / 去协议前缀 / 旧短键映射 / 小写。
 * 不做合法性裁决（注册表外的自定义域名是合法手动选择）。
 */
export function normalizeMirrorValue(raw: string): string {
  const trimmed = raw.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "").toLowerCase();
  if (trimmed === "") return OFFICIAL_MIRROR;
  return LEGACY_MIRROR_KEYS[trimmed] ?? trimmed;
}

/** 是否为注册表内镜像源（智能选优/测速的候选范围；空串与 'github' 均否） */
export function isValidMirrorHost(host: string): boolean {
  return MIRROR_HOST_INDEX.has(host);
}

/** 形如主机名（含 IDN 字面量；不含协议/路径/端口/空白）——自定义镜像的门禁 */
function isHostnameLike(value: string): boolean {
  return /^[^\s/:?#[\]@]+$/u.test(value) && value.includes(".");
}

/** 注册表内或形状合法的自定义主机——可作为生效镜像（activeMirrorHost/前缀改写的门禁） */
export function isUsableMirrorValue(host: string): boolean {
  return isValidMirrorHost(host) || isHostnameLike(host);
}

/** 镜像展示名（日志/提示文案） */
export function mirrorDisplayName(host: string): string {
  return host === "" || host === OFFICIAL_MIRROR ? "GitHub官方源" : `${host}镜像`;
}

/** 前缀根 URL：`https://<host>/`（IDN 主机名由 URL/fetch 层做 punycode） */
export function mirrorPrefixUrl(host: string): string {
  return `https://${host}/`;
}

/** 镜像改写适用范围：GitHub 家族域名（github.com 及其子域、*.githubusercontent.com） */
export function isGithubUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  const host = parsed.hostname.toLowerCase();
  return (
    host === "github.com" ||
    host.endsWith(".github.com") ||
    host === "githubusercontent.com" ||
    host.endsWith(".githubusercontent.com")
  );
}

/**
 * GitHub 官方 URL → 镜像前缀 URL（全应用唯一实现）。
 * mirror 为空 / 'github' / 既非注册表也非合法主机名 → 原样返回（fail-safe，
 * 手改配置的乱码不会把请求指到不存在的域名）；非 GitHub URL → 原样返回。
 */
export function applyMirrorPrefix(url: string, mirror: string): string {
  if (mirror === "" || mirror === OFFICIAL_MIRROR) return url;
  if (!isUsableMirrorValue(mirror)) return url;
  if (!isGithubUrl(url)) return url;
  return `${mirrorPrefixUrl(mirror)}${url}`;
}
