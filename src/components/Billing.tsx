import { ArrowDownUp, CalendarClock, Tag } from "lucide-react"

import { usageColor } from "@/components/Meter"
import type { Node } from "@/lib/api"
import { CYCLE_MONTHS } from "@/lib/cost"
import { bytes, cycleShort, money, pair, percent } from "@/lib/format"
import { useRates } from "@/lib/fx"
import { t as tr } from "@/lib/i18n"
import { daysLeft, EXPIRING_DAYS, URGENT_DAYS } from "@/lib/overview"
import { monthUsage } from "@/components/NodeCard"

/**
 * 详情页的账单行（1.16.0）：价格 / 到期 / 剩余价值 / 本月流量。原来这些只在首页卡片的底注里，
 * 点进详情反而看不到。一项都没有（免费、没填到期、不限流量）时整行不画。
 *
 * 剩余价值 = 价格 × 剩余天数 / 一个周期的天数（按每月 30.44 天折），封顶一个周期；
 * 已过期是 0；一次性付款没有周期，不算。非人民币时按实时汇率附一个「≈ ¥x」（@/lib/fx）。
 */
export function Billing({ node }: { node: Node }) {
  const price = typeof node.price === "number" && Number.isFinite(node.price) && node.price > 0 ? node.price : 0
  const cycle = cycleShort(node.billing_cycle)
  const months = Object.hasOwn(CYCLE_MONTHS, node.billing_cycle) ? CYCLE_MONTHS[node.billing_cycle] : 0
  const days = daysLeft(node)
  const cur = typeof node.currency === "string" ? node.currency.trim().toUpperCase() : ""
  const remain = price && months && days !== null ? price * Math.min(Math.max(days, 0), months * 30.44) / (months * 30.44) : null
  const rates = useRates("CNY", remain !== null && remain > 0 && cur !== "CNY" && cur !== "")
  const remainCny = remain !== null && rates && cur && cur !== "CNY" && rates.rates[cur] ? remain / rates.rates[cur] : null
  const limit = node.traffic_limit > 0 ? node.traffic_limit : 0
  const used = monthUsage(node)
  const resetDay = node.traffic_reset_day > 0 ? node.traffic_reset_day : 0

  const tone = days === null ? "" : days <= URGENT_DAYS ? "text-destructive font-medium" : days <= EXPIRING_DAYS ? "font-medium text-[oklch(0.62_0.16_60)]" : ""
  const items: React.ReactNode[] = []
  // 1.18.1：收成三项，次要的放进悬停提示（重置日、计费方式、剩余价值的原币种）。
  if (limit || used > 0) {
    const pct = limit ? percent(used, limit) : 0
    items.push(
      <Item key="t" icon={ArrowDownUp} label={tr("本月流量", "Traffic this cycle")} title={resetDay > 0 ? tr(`每月 ${resetDay} 日重置`, `resets on day ${resetDay}`) : undefined}>
        {limit ? pair(used, limit) : bytes(used)}
        {limit > 0 && (
          <span className="mt-1 block h-[3px] w-full max-w-28 overflow-hidden rounded-full bg-muted">
            <span className="block h-full rounded-full" style={{ width: `${pct}%`, background: usageColor(pct) }} />
          </span>
        )}
      </Item>,
    )
  }
  if (price) {
    const remainText = remain === null ? "" : remainCny !== null ? `≈ ¥${remainCny.toFixed(0)}` : money(remain, node.currency)
    items.push(
      <Item
        key="p"
        icon={Tag}
        label={tr("价格", "Price")}
        title={remain !== null ? tr(`剩余价值 ${money(remain, node.currency)}${remainCny !== null ? ` ≈ ¥${remainCny.toFixed(2)}` : ""}`, `remaining value ${money(remain, node.currency)}${remainCny !== null ? ` ≈ ¥${remainCny.toFixed(2)}` : ""}`) : undefined}
      >
        {money(price, node.currency)}{cycle ? `/${cycle}` : ""}
        {remainText && <span className="mt-0.5 block text-muted-foreground">{tr("剩余价值", "left")} {remainText}</span>}
      </Item>,
    )
  }
  if (days !== null) {
    const date = node.expires_at ? String(node.expires_at).slice(0, 10) : ""
    items.push(
      <Item key="e" icon={CalendarClock} label={tr("到期", "Expires")} title={date || undefined}>
        <span className={tone}>
          {days < 0 ? tr(`已过期 ${-days} 天`, `expired ${-days}d ago`) : days === 0 ? tr("今天到期", "today") : tr(`剩余 ${days} 天`, `${days} days left`)}
        </span>
        {date && <span className="mt-0.5 block text-muted-foreground">{date}</span>}
      </Item>,
    )
  }
  if (!items.length) return null
  // 1.18.0：只给出这几项，由详情页并进概览那一整段（不再自己占一行）。
  return <>{items}</>
}

/** 概览信息组的一行：一串「标签 / 值」，放不下自动换行。 */
export function InfoRow({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap gap-x-6 gap-y-2">{children}</div>
}

/** 概览信息组的一项：标签是小号灰字，值在下面。 */
export function Item({ label, children, title, icon: Icon }: {
  label: string
  children: React.ReactNode
  title?: string
  /** 标签前面的小图标（1.18.3）。 */
  icon?: React.ComponentType<{ className?: string }>
}) {
  return (
    <div className="min-w-0" title={title}>
      <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
        {Icon && <Icon className="size-3.5 shrink-0 opacity-70" />}
        {label}
      </div>
      <div className="tnum mt-1 truncate text-sm font-medium">{children}</div>
    </div>
  )
}
