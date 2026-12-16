/// <reference types="node" />
import assert from "node:assert/strict"
import { DEFAULTS, mergeConfig, normalizeConfig, resolveBackground, safeBgUrl } from "./site-settings.ts"

// 1. safeBgUrl 安全过滤
{
  assert.equal(safeBgUrl("https://example.com/bg.webp"), "https://example.com/bg.webp")
  assert.equal(safeBgUrl("  http://cdn.example.com/a.jpg  "), "http://cdn.example.com/a.jpg")
  assert.equal(safeBgUrl("/bg-light.webp"), "/bg-light.webp")

  assert.equal(safeBgUrl("//evil.com/bg.webp"), "")
  assert.equal(safeBgUrl("javascript:alert(1)"), "")
  assert.equal(safeBgUrl("data:image/svg+xml,<svg/>"), "")
  assert.equal(safeBgUrl('https://a.com/x.png");body{'), "")
  assert.equal(safeBgUrl("https://a.com/x.png\nfoo"), "")
  assert.equal(safeBgUrl(123), "")
  assert.equal(safeBgUrl(""), "")
}

// 2. normalizeConfig 类型收窄与旧键丢弃
{
  assert.deepEqual(normalizeConfig(null), DEFAULTS)
  assert.deepEqual(normalizeConfig({}), DEFAULTS)

  const norm = normalizeConfig({
    bgPreset: "ocean",
    bgCustomUrl: "https://img.example.com/day.webp",
    bgCustomDarkUrl: "javascript:bad",
    cardGlass: false,
    unknownOldKey: "should-drop",
  })
  assert.deepEqual(norm, {
    bgPreset: "ocean",
    bgCustomUrl: "https://img.example.com/day.webp",
    bgCustomDarkUrl: "",
    cardGlass: false,
  })
  assert.equal("unknownOldKey" in norm, false)

  assert.equal(normalizeConfig({ bgPreset: "nonexistent", cardGlass: "false" }).bgPreset, DEFAULTS.bgPreset)
  assert.equal(normalizeConfig({ bgPreset: "nonexistent", cardGlass: "false" }).cardGlass, DEFAULTS.cardGlass)
}

// 3. resolveBackground 明暗回落与纯色模式
{
  const customCfg = normalizeConfig({
    bgPreset: "custom",
    bgCustomUrl: "https://img.example.com/light.webp",
    bgCustomDarkUrl: "https://img.example.com/dark.webp",
    cardGlass: true,
  })
  assert.deepEqual(resolveBackground(customCfg, false), {
    preset: "custom",
    customUrl: "https://img.example.com/light.webp",
    glass: true,
  })
  assert.deepEqual(resolveBackground(customCfg, true), {
    preset: "custom",
    customUrl: "https://img.example.com/dark.webp",
    glass: true,
  })

  // 未填暗色自定义图时复用通用图
  const sharedCustom = normalizeConfig({
    bgPreset: "custom",
    bgCustomUrl: "/custom.webp",
    bgCustomDarkUrl: "",
    cardGlass: false,
  })
  assert.deepEqual(resolveBackground(sharedCustom, true), {
    preset: "custom",
    customUrl: "/custom.webp",
    glass: false,
  })

  // 自定义图为空时安全回落 aurora
  assert.deepEqual(resolveBackground({ ...DEFAULTS, bgPreset: "custom" }, false), {
    preset: "aurora",
    customUrl: "",
    glass: true,
  })

  // none 模式强制关闭磨砂
  assert.deepEqual(resolveBackground({ ...DEFAULTS, bgPreset: "none", cardGlass: true }, false), {
    preset: "none",
    customUrl: "",
    glass: false,
  })

  // 预设保留 cardGlass
  assert.deepEqual(resolveBackground({ ...DEFAULTS, bgPreset: "mesh", cardGlass: false }, true), {
    preset: "mesh",
    customUrl: "",
    glass: false,
  })
}

// 4. mergeConfig 覆盖合并
{
  const site = normalizeConfig({ bgPreset: "sunset", cardGlass: true })
  assert.equal(mergeConfig(site, null), site)
  assert.deepEqual(mergeConfig(site, { bgPreset: "grid", cardGlass: false }), {
    bgPreset: "grid",
    bgCustomUrl: "",
    bgCustomDarkUrl: "",
    cardGlass: false,
  })
}

console.log("主题设置：全部通过")
