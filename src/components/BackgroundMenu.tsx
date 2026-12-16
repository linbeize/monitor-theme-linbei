import { useCallback, useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { Check, ImagePlus, Palette, RotateCcw } from "lucide-react"

import { Button } from "@/components/ui/button"
import { t as tr } from "@/lib/i18n"
import { safeBgUrl, type BgPreset, type ThemeConfig } from "@/lib/site-settings"

type PresetMeta = {
  id: BgPreset
  label: () => string
  swatch: React.CSSProperties
}

const PRESETS: PresetMeta[] = [
  {
    id: "aurora",
    label: () => tr("北境轻风景", "Nordic Sky"),
    swatch: { background: 'url("/bg-light.webp") center bottom / cover no-repeat' },
  },
  {
    id: "none",
    label: () => tr("纯色极简", "Solid Minimal"),
    swatch: { background: "var(--background)" },
  },
  {
    id: "mesh",
    label: () => tr("柔光弥散", "Soft Mesh"),
    swatch: {
      background:
        "radial-gradient(circle at 20% 25%, oklch(0.88 0.08 45), transparent 65%), radial-gradient(circle at 82% 28%, oklch(0.86 0.08 205), transparent 65%), radial-gradient(circle at 50% 90%, oklch(0.88 0.07 150), oklch(0.97 0.01 100))",
    },
  },
  {
    id: "ocean",
    label: () => tr("静谧海雾", "Ocean Mist"),
    swatch: {
      background: "linear-gradient(150deg, oklch(0.93 0.04 215) 0%, oklch(0.84 0.07 205) 100%)",
    },
  },
  {
    id: "sunset",
    label: () => tr("暮色晚霞", "Warm Dusk"),
    swatch: {
      background:
        "radial-gradient(circle at 25% 25%, oklch(0.87 0.10 42), transparent 70%), linear-gradient(155deg, oklch(0.95 0.03 55), oklch(0.87 0.06 340))",
    },
  },
  {
    id: "grid",
    label: () => tr("极简点阵", "Dot Grid"),
    swatch: {
      backgroundColor: "var(--background)",
      backgroundImage: "radial-gradient(circle, oklch(0.55 0.01 60 / 0.35) 1px, transparent 1px)",
      backgroundSize: "6px 6px",
    },
  },
]

const POPOVER_W = 310

export function BackgroundMenu({
  config,
  hasOverride,
  onChange,
  onReset,
}: {
  config: ThemeConfig
  hasOverride: boolean
  onChange: (next: ThemeConfig) => void
  onReset: () => void
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<{ top: number; right: number }>({ top: 56, right: 16 })
  const [draftUrl, setDraftUrl] = useState(config.bgCustomUrl)
  const [draftDarkUrl, setDraftDarkUrl] = useState(config.bgCustomDarkUrl)
  const [urlErr, setUrlErr] = useState("")
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)

  const calcPos = useCallback(() => {
    const rect = btnRef.current?.getBoundingClientRect()
    if (!rect) return
    const vw = window.innerWidth
    const pad = 12
    const right = Math.min(Math.max(pad, vw - rect.right), Math.max(pad, vw - POPOVER_W - pad))
    setPos({ top: Math.round(rect.bottom + 8), right: Math.round(right) })
  }, [])

  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    calcPos()
    setDraftUrl(config.bgCustomUrl)
    setDraftDarkUrl(config.bgCustomDarkUrl)
    setUrlErr("")
    setOpen(true)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target
      if (!(target instanceof globalThis.Node)) return
      if (btnRef.current?.contains(target) || popRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false)
    }
    const onReposition = () => calcPos()
    document.addEventListener("pointerdown", onPointerDown)
    document.addEventListener("keydown", onKeyDown)
    window.addEventListener("resize", onReposition)
    window.addEventListener("scroll", onReposition, true)
    return () => {
      document.removeEventListener("pointerdown", onPointerDown)
      document.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("resize", onReposition)
      window.removeEventListener("scroll", onReposition, true)
    }
  }, [open, calcPos])

  const applyCustomUrls = (lightRaw: string, darkRaw: string) => {
    const cleanLight = lightRaw.trim()
    const cleanDark = darkRaw.trim()
    const safeLight = safeBgUrl(cleanLight)
    const safeDark = safeBgUrl(cleanDark)
    if ((cleanLight && !safeLight) || (cleanDark && !safeDark)) {
      setUrlErr(tr("仅支持 https://、http:// 或本站 / 路径", "Only https://, http://, or / paths are supported"))
      return
    }
    setUrlErr("")
    onChange({
      ...config,
      bgPreset: "custom",
      bgCustomUrl: safeLight,
      bgCustomDarkUrl: safeDark,
    })
  }

  return (
    <>
      <Button
        ref={btnRef}
        variant="ghost"
        size="icon"
        onClick={toggle}
        data-bg-toggle=""
        aria-haspopup="dialog"
        aria-expanded={open}
        title={tr("背景设置", "Background settings")}
        aria-label={tr("背景设置", "Background settings")}
        className="relative"
      >
        <Palette />
        {hasOverride && (
          <span
            className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-ok"
            aria-hidden
          />
        )}
      </Button>

      {open &&
        createPortal(
          <div
            ref={popRef}
            role="dialog"
            aria-label={tr("背景设置", "Background settings")}
            style={{ top: pos.top, right: pos.right, width: `min(${POPOVER_W}px, calc(100vw - 1.5rem))` }}
            className="fixed z-50 rounded-2xl border bg-popover/95 p-3.5 text-popover-foreground shadow-xl backdrop-blur-md"
          >
            <div className="mb-2.5 flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">{tr("背景外观", "Background")}</span>
              {hasOverride && (
                <button
                  type="button"
                  onClick={() => {
                    onReset()
                    setDraftUrl("")
                    setDraftDarkUrl("")
                    setUrlErr("")
                  }}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <RotateCcw className="size-3" aria-hidden />
                  {tr("恢复默认", "Reset")}
                </button>
              )}
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              {PRESETS.map((item) => {
                const active = config.bgPreset === item.id
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onChange({ ...config, bgPreset: item.id })}
                    className={`flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left text-xs transition-colors ${
                      active
                        ? "border-foreground/30 bg-card font-medium text-foreground shadow-xs ring-1 ring-foreground/20"
                        : "border-border/60 bg-background/50 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                    }`}
                  >
                    <span
                      className="size-5 shrink-0 rounded-md border border-border/70"
                      style={item.swatch}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">{item.label()}</span>
                    {active && <Check className="size-3 shrink-0" aria-hidden />}
                  </button>
                )
              })}

              <button
                type="button"
                aria-pressed={config.bgPreset === "custom"}
                onClick={() => onChange({ ...config, bgPreset: "custom" })}
                className={`col-span-2 flex items-center gap-2 rounded-xl border px-2 py-1.5 text-left text-xs transition-colors ${
                  config.bgPreset === "custom"
                    ? "border-foreground/30 bg-card font-medium text-foreground shadow-xs ring-1 ring-foreground/20"
                    : "border-border/60 bg-background/50 text-muted-foreground hover:bg-muted/50 hover:text-foreground"
                }`}
              >
                <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-dashed border-border bg-muted/40">
                  <ImagePlus className="size-3 text-muted-foreground" aria-hidden />
                </span>
                <span className="min-w-0 flex-1 truncate">{tr("自定义背景图", "Custom image URL")}</span>
                {config.bgPreset === "custom" && <Check className="size-3 shrink-0" aria-hidden />}
              </button>
            </div>

            {config.bgPreset === "custom" && (
              <form
                className="mt-2.5 space-y-2 border-t border-border/70 pt-2.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  applyCustomUrls(draftUrl, draftDarkUrl)
                }}
              >
                <div className="space-y-1">
                  <label className="block text-[11px] text-muted-foreground">
                    {tr("亮色 / 通用图片链接", "Light / shared image URL")}
                  </label>
                  <input
                    type="text"
                    value={draftUrl}
                    onChange={(e) => setDraftUrl(e.target.value)}
                    onBlur={() => applyCustomUrls(draftUrl, draftDarkUrl)}
                    placeholder={tr("https://... 或 /bg.webp", "https://... or /bg.webp")}
                    className="h-7 w-full rounded-lg border bg-background px-2 text-xs outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/40"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-muted-foreground">
                    {tr("暗色图片链接（可选）", "Dark mode image URL (optional)")}
                  </label>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={draftDarkUrl}
                      onChange={(e) => setDraftDarkUrl(e.target.value)}
                      onBlur={() => applyCustomUrls(draftUrl, draftDarkUrl)}
                      placeholder={tr("留空则复用上方图片", "Defaults to image above")}
                      className="h-7 min-w-0 flex-1 rounded-lg border bg-background px-2 text-xs outline-none placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/40"
                    />
                    <Button type="submit" variant="outline" size="xs" className="h-7 px-2.5 text-xs">
                      {tr("应用", "Apply")}
                    </Button>
                  </div>
                </div>
                {urlErr && <p className="text-[11px] text-destructive" role="alert">{urlErr}</p>}
              </form>
            )}

            <div className="mt-2.5 flex items-center justify-between border-t border-border/70 pt-2.5">
              <span className={`text-xs ${config.bgPreset === "none" ? "text-muted-foreground/60" : "text-muted-foreground"}`}>
                {tr("卡片轻磨砂透明", "Frosted-glass cards")}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={config.bgPreset !== "none" && config.cardGlass}
                disabled={config.bgPreset === "none"}
                onClick={() => onChange({ ...config, cardGlass: !config.cardGlass })}
                aria-label={tr("卡片轻磨砂透明", "Frosted-glass cards")}
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                  config.bgPreset !== "none" && config.cardGlass
                    ? "border-foreground/20 bg-foreground"
                    : "border-border bg-muted"
                }`}
              >
                <span
                  className={`inline-block size-3.5 rounded-full bg-background shadow-xs transition-transform ${
                    config.bgPreset !== "none" && config.cardGlass ? "translate-x-4" : "translate-x-0.5"
                  }`}
                />
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
