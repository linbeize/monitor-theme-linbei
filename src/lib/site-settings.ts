/**
 * 站点级与访客级背景外观设置：类型、默认值、URL 安全过滤、收窄规则与本地覆盖读写。
 *
 * 单独一个纯 TypeScript 文件（不引 React 与 `@/` 别名），以便 Node 直接跑单测，
 * 并由 `scripts/check-config.mjs` 与 `theme.json` 做默认值一致性校验。
 */

export type BgPreset = "aurora" | "none" | "mesh" | "ocean" | "sunset" | "grid" | "custom"

export type ThemeConfig = {
  bgPreset: BgPreset
  bgCustomUrl: string
  bgCustomDarkUrl: string
  cardGlass: boolean
}

export const BG_PRESETS: readonly BgPreset[] = [
  "aurora",
  "none",
  "mesh",
  "ocean",
  "sunset",
  "grid",
  "custom",
]

export const DEFAULTS: ThemeConfig = {
  bgPreset: "aurora",
  bgCustomUrl: "",
  bgCustomDarkUrl: "",
  cardGlass: true,
}

export const LOCAL_BG_KEY = "linbei:bg"

/**
 * 过滤自定义背景图地址：仅允许 `https://`、`http://` 或同源单斜杠路径（如 `/bg.webp`），
 * 拒绝 `//`、`javascript:`、`data:` 及引号/括号/反斜杠/换行等可能破坏 CSS `url(...)` 的字符。
 */
export function safeBgUrl(raw: unknown): string {
  if (typeof raw !== "string") return ""
  const s = raw.trim()
  if (!s || s.length > 2048 || /["'()\\\r\n\0]/.test(s)) return ""
  if (s.startsWith("/")) return s.startsWith("//") ? "" : s
  try {
    const u = new URL(s)
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : ""
  } catch {
    return ""
  }
}

/**
 * 收窄 Hub 或本地存储读回来的自由 JSON：缺键补默认值、无效取值回落默认、未知旧键丢弃。
 */
export function normalizeConfig(saved: unknown): ThemeConfig {
  const s = (saved && typeof saved === "object" ? saved : {}) as Record<string, unknown>
  return {
    bgPreset: BG_PRESETS.includes(s.bgPreset as BgPreset) ? (s.bgPreset as BgPreset) : DEFAULTS.bgPreset,
    bgCustomUrl: safeBgUrl(s.bgCustomUrl),
    bgCustomDarkUrl: safeBgUrl(s.bgCustomDarkUrl),
    cardGlass: typeof s.cardGlass === "boolean" ? s.cardGlass : DEFAULTS.cardGlass,
  }
}

export type ResolvedBackground = {
  preset: BgPreset
  customUrl: string
  glass: boolean
}

/**
 * 按当前明暗模式结算最终生效的背景：
 *   - `custom` 暗色优先用 `bgCustomDarkUrl`，未填则回落 `bgCustomUrl`；两处都空/不合法时回落 `aurora`；
 *   - `none` 纯色极简下关闭磨砂，呈现实色卡片；
 *   - 其余预设保持 `cardGlass` 设置。
 */
export function resolveBackground(config: ThemeConfig, dark: boolean): ResolvedBackground {
  if (config.bgPreset === "custom") {
    const darkUrl = dark ? safeBgUrl(config.bgCustomDarkUrl) : ""
    const customUrl = darkUrl || safeBgUrl(config.bgCustomUrl)
    if (customUrl) return { preset: "custom", customUrl, glass: config.cardGlass }
    return { preset: "aurora", customUrl: "", glass: config.cardGlass }
  }
  if (config.bgPreset === "none") {
    return { preset: "none", customUrl: "", glass: false }
  }
  return { preset: config.bgPreset, customUrl: "", glass: config.cardGlass }
}

export function readLocalBg(): Partial<ThemeConfig> | null {
  try {
    const raw = localStorage.getItem(LOCAL_BG_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null
    return normalizeConfig(parsed)
  } catch {
    return null
  }
}

export function writeLocalBg(v: ThemeConfig): void {
  try {
    localStorage.setItem(LOCAL_BG_KEY, JSON.stringify(normalizeConfig(v)))
  } catch {
    // 隐私模式或禁用存储时仅当前会话生效
  }
}

export function clearLocalBg(): void {
  try {
    localStorage.removeItem(LOCAL_BG_KEY)
  } catch {
    // 隐私模式忽略
  }
}

/** 访客本地覆盖优先于站点配置。 */
export function mergeConfig(site: ThemeConfig, local: Partial<ThemeConfig> | null): ThemeConfig {
  if (!local) return site
  return normalizeConfig({ ...site, ...local })
}
