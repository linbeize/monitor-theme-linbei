import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react"

import { api } from "@/lib/api"
import {
  clearLocalBg,
  DEFAULTS,
  mergeConfig,
  normalizeConfig,
  readLocalBg,
  resolveBackground,
  type ThemeConfig,
  writeLocalBg,
} from "@/lib/site-settings"

const SHORT = "linbei"

/**
 * 读取 Hub 后台保存的主题设置（`/api/themes/linbei/config`）。
 * 任何失败（旧版 Hub、未保存、反代拦截）均维持 DEFAULTS，不阻塞公开页渲染。
 */
export function useThemeConfig(): ThemeConfig {
  const [config, setConfig] = useState<ThemeConfig>(DEFAULTS)
  useEffect(() => {
    let active = true
    api<Partial<ThemeConfig>>(`/themes/${SHORT}/config`)
      .then((saved) => {
        if (!active) return
        setConfig(normalizeConfig(saved))
      })
      .catch(() => {
        // 保持默认值
      })
    return () => { active = false }
  }, [])
  return config
}

/**
 * 合并站点设置与访客本地临时偏好，并同步到 `<html data-bg data-glass>` 与 `--bg-custom-image`。
 */
export function useBackground(siteConfig: ThemeConfig, dark: boolean) {
  const [local, setLocal] = useState<Partial<ThemeConfig> | null>(() => readLocalBg())
  const config = useMemo(() => mergeConfig(siteConfig, local), [siteConfig, local])
  const resolved = useMemo(() => resolveBackground(config, dark), [config, dark])

  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.bg = resolved.preset
    root.dataset.glass = resolved.glass ? "on" : "off"
    if (resolved.preset === "custom" && resolved.customUrl) {
      root.style.setProperty("--bg-custom-image", `url("${resolved.customUrl}")`)
    } else {
      root.style.removeProperty("--bg-custom-image")
    }
  }, [resolved])

  const update = useCallback((next: ThemeConfig) => {
    const clean = normalizeConfig(next)
    writeLocalBg(clean)
    setLocal(clean)
  }, [])

  const reset = useCallback(() => {
    clearLocalBg()
    setLocal(null)
  }, [])

  return { config, hasOverride: local !== null, update, reset }
}
