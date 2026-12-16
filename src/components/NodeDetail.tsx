import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"


import { LOSS_SCALE, lossColor, TimeChart, type ChartSeries } from "@/components/Chart"
import { PingTooltip } from "@/components/ChartTooltip"
import { LatencyHeatmap } from "@/components/LatencyHeatmap"
import { Activity, ArrowDownUp, ArrowLeft, Clock, Cpu, Gauge, HardDrive, MemoryStick, Network, Server } from "lucide-react"

import { Billing, Item } from "@/components/Billing"
import { usageColor } from "@/components/Meter"
import { robustMax, windowStats, windowTotal } from "@/lib/robust"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Country, deployed, offlineSeconds } from "@/components/NodeCard"
import { api, type Node } from "@/lib/api"
import {
  axisBytes, axisTop, bytes, despike, cpuName, osName, percent, rate, uptime,
} from "@/lib/format"
import { ms, pingStats } from "@/lib/pingstats"
import { rangesFor } from "@/lib/ranges"
import { t as tr, useLang } from "@/lib/i18n"

type Point = {
  ts: number
  cpu: number
  mem_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  /** 连接条数（hub 的历史桶里带着 `tcp / udp`；老 hub 的桶可能没有这个键——图会自行留白）。 */
  tcp?: number | null
  udp?: number | null
  /** 进程总数（同一个历史桶的 `procs`；老 hub 的桶同样可能没有这个键）。 */
  procs?: number | null
  /** 交换分区已用（hub 的历史桶带着 `swap_used`；老 hub 没有这个键）。 */
  swap_used?: number | null
}
// `latency` is the bucket's median round trip, null when every probe in it timed
// out. `band` is the range its answers spanned, absent when they spanned nothing.
// `loss` is the percentage that timed out, absent when none did.
type PingPoint = {
  task_id: number
  ts: number
  latency: number | null
  band?: [number, number]
  loss?: number
}
/** Probe names by id, sent alongside the samples they label. */
type Probes = Record<string, string>
/**
 * Proportion of the whole window each probe lost, by id, absent for probes that
 * lost nothing. Sent because it cannot be derived here: every bucket's `loss` is
 * already a percentage of that bucket, so the sample counts it was divided by are
 * unavailable. Averaging them would weight a bucket holding one sample equally
 * with one holding twelve, and the window's first and last buckets are partial
 * regardless of what the probe does.
 */
type Loss = Record<string, number>

// 时间范围那排按钮由 hub 的保留天数生成（见 @/lib/ranges）：hub 1.3.2 起 `hours` 的上限就是
// 保留天数本身（登录与匿名相同），1.15.x 那排写死的 1/6/24 小时 + 7 天只对老 hub 成立。
// 两个页签共用同一组窗口——延迟页签原先停在上面的 24 小时，理由是「一周宽的桶会把抖动与丢包
// 摊平」；但那是替访客做判断：想看一周走势的人只能在资源页签里看，而延迟恰恰是资源页签给不了的
// 那条。窗口拉长不会让点数变多，hub 只会把桶放得更宽（168 小时 ≈ 9 分钟一桶，30 天以上走
// 小时汇总），所以更长的探测史仍画得下、也仍看得见趋势。
// 延迟图最多同时画四条线路，所以这里备九个色相、每个再配一版短虚线：前九条走实线，
// 第十条起色相重复、换线型。色相表是 index.css 里的 --chart-1..9，深浅两套只差亮度，
// 同一台机器在两种主题下是同一种颜色。
const COLORS = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `var(--chart-${n})`)
const PALETTE = [
  ...COLORS.map((stroke) => ({ stroke, dash: undefined })),
  ...COLORS.map((stroke) => ({ stroke, dash: "6 3" })),
]

/**
 * 探测 → 调色板里的一档。按 `pingSeries`（全量列表）的顺序取色，这样隐藏别的线路时这条线的
 * 颜色不变；`findIndex` 落空时退回第一档（原来 `PALETTE[-1].stroke` 会抛 TypeError）。
 */
const shadeOf = (probes: { id: number }[], id: number) => {
  const index = probes.findIndex((p) => p.id === id)
  return PALETTE[(index < 0 ? 0 : index) % PALETTE.length]
}

// ★资源图那几组 series 提到模块作用域（2026-11-09）：它们原来是每次渲染新建的数组字面量，
//   而 TimeChart 内部的路径缓存以 series 的**身份**为依赖 —— 字面量每帧都变，缓存等于没有。
//   这几组是常量（键、名字、颜色都不随节点变），提出来才有稳定的身份。
//   ★1.14.0：名字要跟着语言走，所以改成按语言建一次（组件里 `useMemo(resourceSeries, [lang])`），
//   身份仍然只在换语言时变。
function resourceSeries(): Record<"rate" | "conn" | "procs" | "cpu" | "mem" | "disk", ChartSeries[]> {
  return {
    rate: [
      { key: "net_rx", name: tr("下行", "Download"), color: "var(--ok)" },
      { key: "net_tx", name: tr("上行", "Upload"), color: "var(--chart-2)" },
    ],
    conn: [
      { key: "tcp", name: "TCP", color: "var(--chart-1)" },
      { key: "udp", name: "UDP", color: "var(--chart-9)" },
    ],
    procs: [{ key: "procs", name: tr("进程", "Processes"), color: "var(--chart-8)" }],
    cpu: [{ key: "cpu", name: "CPU", color: "var(--chart-1)", area: true }],
    mem: [{ key: "mem_used", name: tr("内存", "Memory"), color: "var(--chart-4)", area: true }],
    disk: [{ key: "disk_used", name: tr("硬盘", "Disk"), color: "var(--chart-3)", area: true }],
  }
}

const TABS = [
  { key: "resources", label: () => tr("资源", "Resources") },
  { key: "latency", label: () => tr("网络延迟", "Latency") },
] as const

/**
 * 一块面板：小标题在上、图表在下 —— 详情页里每一块都用它。
 *
 * ★ 2026-10-15 起它是**一张白卡**（`rounded-2xl border bg-card` ＋ 柔光阴影），与列表页的卡片同一副壳。
 *   从前详情页是「整页平铺、块与块靠一条硬边线分隔」—— 那是旧身份（硬描边 = 格子、白卡 = 卡片）；
 *   而参考站的详情页也正是这套白卡（它的图表块就是白卡）。列表与详情从此共用同一种面。
 *   ★上了卡壳之后每块多 26px（上下 padding 12×2 + 描边 2），**骨架屏必须同源**：
 *   `App.tsx` 的 `DetailSkeleton` 按同样的壳摆，否则点开时「先塌再撑」（verify_detail_preload 会照出来）。
 *
 * `fill`：图那一层改成「吃掉卡里剩下的高度」（网络延迟那一块：整卡被钉在一屏以内，图 `flex-1`），
 * 默认那档仍是写死的 `h-40`（Recharts 的 ResponsiveContainer 需要一个有尺寸的父亲，别让它自己去猜）。
 */
function Panel({ title, children, fill = false, fit = false, extra, legend }: {
  title: string
  children: React.ReactNode
  fill?: boolean
  /** 1.18.0：资源图那六张 —— lg 起跟着格子的高度伸缩（整页一屏放下），更窄时仍是固定 h-40。 */
  fit?: boolean
  extra?: string
  legend?: ChartSeries[]
}) {
  return (
    <section
      className={
        "min-w-0 rounded-2xl border bg-card px-4 py-3 text-card-foreground shadow-lg shadow-border/60 dark:shadow-none" +
        // `h-full` 不能少：外层那层钉的是像素高度，卡不吃满它，里面的 `flex-1` 就没有可分配的高度
        // ——Recharts 量到 0 会干脆不画（2026-10-15 踩过：延迟图整个不出现，护栏三连红）。
        (fill ? " flex h-full min-h-0 flex-col" : "") +
        (fit ? " lg:flex lg:h-full lg:min-h-0 lg:flex-col" : "")
      }
    >
      {/* 标题与图例在左、这段时间的统计在右；窄卡放不下时自动换行，避免相互遮挡。 */}
      <div className="mb-2 flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <h3 className="shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground">{title}</h3>
          {legend && (
            <span className="flex shrink-0 items-center gap-2 text-[11px] text-muted-foreground/90">
              {legend.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1 whitespace-nowrap">
                  {s.dash ? (
                    <span className="inline-block h-0 w-2.5 border-t-2 border-dashed" style={{ borderColor: s.color }} aria-hidden />
                  ) : (
                    <span className="inline-block size-1.5 rounded-full" style={{ background: s.color }} aria-hidden />
                  )}
                  {s.name}
                </span>
              ))}
            </span>
          )}
        </div>
        {extra && <span className="tnum min-w-0 truncate text-[11px] text-muted-foreground/80" title={extra}>{extra}</span>}
      </div>
      <div className={fill ? "min-h-0 w-full flex-1 text-muted-foreground" : fit ? "h-40 w-full text-muted-foreground lg:h-auto lg:min-h-0 lg:flex-1" : "h-40 w-full text-muted-foreground"}>
        {children}
      </div>
    </section>
  )
}

/**
 * 空 / 错状态：**同一副白卡壳**，里面一行居中的话。
 *
 * 从前这几处是光秃秃一行字落在页面上（py-8 的 `<p>`）—— 与图表块的白卡面不统一，页面显得"未完成"。
 * 卡壳与 Panel 一致（2026-10-15 起），`tone` 用来把"读失败了"那一句换成 destructive。
 */
function EmptyPanel({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "error" }) {
  return (
    <div className="rounded-2xl border bg-card px-4 py-3 text-card-foreground shadow-lg shadow-border/60 dark:shadow-none">
      <p
        className={`py-8 text-center text-sm ${tone === "error" ? "text-destructive" : "text-muted-foreground"}`}
        role={tone === "error" ? "alert" : undefined}
      >
        {children}
      </p>
    </div>
  )
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      // 选中态原来只有视觉（白胶囊）：读屏听不出哪一档／哪个页签是当前选中的（2026-10-18 审出）。
      aria-pressed={active}
      className={`tap tap-y-6 whitespace-nowrap rounded-full px-2.5 py-1 text-xs transition-colors ${
        // 选中态＝**白胶囊 + 轻阴影 + 加粗深字**（参考站的页签就是这样），不靠填深色或描边 ——
        // 深色实心块在暖白底上是一块黑补丁，是旧身份里最重的那个东西（2026-10-15 换掉）。
        active
          ? "bg-card font-medium text-foreground shadow-sm ring-1 ring-border"
          : "text-muted-foreground hover:bg-muted"
      }`}
    >
      {children}
    </button>
  )
}

/**
 * How many samples of a probe's own series make up seven minutes of neighbours.
 *
 * The window the filter judges against has to be a duration, not a count: the
 * hub buckets a window to the `points` asked for below, so the same day arrives
 * as one-minute buckets on a desktop and two-minute ones on a phone, and a fixed
 * count would clip a five-minute stall on the first while keeping it on the
 * second. The smallest gap is the bucket interval; a longer one is the node
 * being offline. Odd, so the window has a middle, and bounded so a sparse probe
 * still has neighbours and a dense one does not pay for a wide sort.
 */
function despikeWindow(points: { ts: number }[]): number {
  let step = Infinity
  for (let i = 1; i < points.length; i++) step = Math.min(step, points[i].ts - points[i - 1].ts)
  return Math.min(15, Math.max(3, Math.round(420 / step) | 1))
}


/**
 * CPU 那格：`型号 × 核数`。型号或核数缺一个时只写有的那截，两个都缺就整格隐身
 * —— 旧版在这种形状下会印出「AMD EPYC × undefined」（2026-10-18 审出）。
 */
function cpuLine(node: Node): string {
  const cores = node.cpu_cores || 0
  const name = cpuName(node.cpu_name || "")
  if (name && cores > 0) return `${name} × ${cores}`
  return name || (cores > 0 ? tr(`${cores} 核`, `${cores} cores`) : "")
}

/** 本地时间 `YYYY-MM-DD HH:MM:SS`（启动时间 / 最后上报用）。 */
function stamp(ms: number): string {
  const d = new Date(ms)
  const p2 = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`
}

/**
 * 详情页的概览（1.18.1 整理）：一张整齐的网格（lg 五列、sm 三列、手机两列），只留最常看的几项 ——
 * 状态与在线时长、系统、CPU、内存（含交换分区）、硬盘、负载、今日流量，后面接账单那三项
 * （本月流量、价格、到期）。原来 17 项自由换行、参差不齐；次要的（内核、架构、启动时间、最后上报、
 * 累计流量、1/5/15 分钟负载的含义）挪进各项的悬停提示里。
 */
/** 实时读数里的一项：图标 + 标签、大号数字、可选的小进度条、一行小字（1.18.3）。 */
function Metric({ icon: Icon, label, value, pct, sub, title }: {
  icon: React.ComponentType<{ className?: string }>
  label: string
  value: React.ReactNode
  /** 0~100；不传就没有条（网速、连接、负载这几项没有「满」可言）。 */
  pct?: number
  sub?: React.ReactNode
  title?: string
}) {
  return (
    <div className="min-w-0" title={title}>
      <div className="flex items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0 opacity-70" />
        {label}
      </div>
      <div className="tnum mt-1 truncate text-[17px] font-semibold leading-6" style={pct !== undefined && pct >= 75 ? { color: usageColor(pct) } : undefined}>
        {value}
      </div>
      {pct !== undefined && (
        <div className="mt-1 h-[3px] w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${Math.min(100, Math.max(0, pct))}%`, background: usageColor(pct) }} />
        </div>
      )}
      {sub && <div className="tnum mt-1 truncate text-[11px] leading-4 text-muted-foreground [&>span]:truncate">{sub}</div>}
    </div>
  )
}

/** 上排：实时读数（离线没有读数时整排不画）。 */
function LiveFacts({ node, memTotal, diskTotal, swapTotal }: {
  node: Node
  memTotal: number
  diskTotal: number
  swapTotal: number | null
}) {
  const m = node.metrics
  if (!m) return null
  const memPct = memTotal > 0 ? percent(m.mem_used, memTotal) : 0
  const diskPct = diskTotal > 0 ? percent(m.disk_used, diskTotal) : 0
  const swapPct = swapTotal ? percent(m.swap_used ?? 0, swapTotal) : 0
  const cores = node.cpu_cores > 0 ? tr(`${node.cpu_cores} 核`, `${node.cpu_cores} cores`) : ""
  const cpuSub = [cores, cpuName(node.cpu_name || "")].filter(Boolean).join(" · ")
  return (
    <div className="grid grid-cols-2 gap-x-6 gap-y-3.5 sm:grid-cols-3 lg:grid-cols-6">
      <Metric
        icon={Gauge}
        label={tr("网速", "Speed")}
        value={<span className="whitespace-nowrap"><span className="text-ok">↓</span> {rate(m.net_rx)}</span>}
        sub={<span className="whitespace-nowrap"><span className="text-[var(--chart-2)]">↑</span> {rate(m.net_tx)}</span>}
      />
      {m.tcp !== null && m.udp !== null && (
        <Metric
          icon={Network}
          label="TCP / UDP"
          value={<span className="whitespace-nowrap"><span className="text-[var(--chart-1)]">{m.tcp}</span> <span className="font-normal text-muted-foreground">/</span> <span className="text-[var(--chart-9)]">{m.udp}</span></span>}
          sub={typeof m.procs === "number" && m.procs > 0 ? tr(`${m.procs} 进程`, `${m.procs} processes`) : undefined}
        />
      )}
      <Metric icon={Cpu} label="CPU" value={`${m.cpu.toFixed(1)}%`} pct={m.cpu} sub={cpuSub || undefined} title={cpuLine(node)} />
      {memTotal > 0 && (
        <Metric
          icon={MemoryStick}
          label={tr("内存", "Memory")}
          value={`${memPct.toFixed(0)}%`}
          pct={memPct}
          sub={<>{bytes(m.mem_used)} / {bytes(memTotal)}{swapTotal ? <span className="block">{tr("交换", "Swap")} <span style={{ color: swapPct >= 75 ? usageColor(swapPct) : undefined }}>{swapPct.toFixed(0)}%</span> · {bytes(swapTotal)}</span> : null}</>}
          title={swapTotal ? tr(`交换分区 ${bytes(m.swap_used ?? 0)} / ${bytes(swapTotal)}`, `swap ${bytes(m.swap_used ?? 0)} / ${bytes(swapTotal)}`) : undefined}
        />
      )}
      {diskTotal > 0 && (
        <Metric icon={HardDrive} label={tr("硬盘", "Disk")} value={`${diskPct.toFixed(0)}%`} pct={diskPct} sub={`${bytes(m.disk_used)} / ${bytes(diskTotal)}`} />
      )}
      <Metric
        icon={Activity}
        label={tr("负载", "Load")}
        value={m.load[0].toFixed(2)}
        sub={`5m ${m.load[1].toFixed(2)} · 15m ${m.load[2].toFixed(2)}`}
        title={tr("1 / 5 / 15 分钟平均负载", "1 / 5 / 15 minute load average")}
      />
    </div>
  )
}

/** 下排：基本信息（在线时长、系统、今日流量），后面接账单三项（由调用方放进同一个网格）。 */
function StaticFacts({ node }: { node: Node }) {
  const m = node.metrics
  const on = node.online
  const totalTx = m?.total_tx ?? node.total_tx ?? 0
  const totalRx = m?.total_rx ?? node.total_rx ?? 0
  const sys = [osName(node.os), node.arch].filter(Boolean).join(" · ")
  const sysTitle = [osName(node.os), node.kernel, node.arch, node.virt && node.virt !== "none" ? node.virt : ""].filter(Boolean).join(" · ")
  const statusText = on
    ? (m ? uptime(m.uptime) : tr("在线", "Online"))
    : deployed(node) ? (offlineSeconds(node) >= 60 ? tr(`离线 ${uptime(offlineSeconds(node))}`, `offline ${uptime(offlineSeconds(node))}`) : tr("离线", "Offline")) : tr("未接入", "Not connected")
  const statusTitle = [
    on && m ? tr(`启动于 ${stamp(Date.now() - m.uptime * 1000)}`, `booted ${stamp(Date.now() - m.uptime * 1000)}`) : "",
    node.last_seen > 0 ? tr(`最后上报 ${stamp(node.last_seen * 1000)}`, `last seen ${stamp(node.last_seen * 1000)}`) : "",
  ].filter(Boolean).join("\n")
  return (
    <>
      <Item icon={Clock} label={on ? tr("在线时长", "Uptime") : tr("状态", "Status")} title={statusTitle}>
        <span className="inline-flex items-center gap-1.5">
          <span className={`size-1.5 shrink-0 rounded-full ${on ? "bg-ok" : "bg-muted-foreground/50"}`} aria-hidden />
          {statusText}
        </span>
      </Item>
      {sys && <Item icon={Server} label={tr("系统", "System")} title={sysTitle}>{sys}</Item>}
      <Item icon={ArrowDownUp} label={tr("今日流量", "Traffic today")} title={tr(`累计 ↓ ${bytes(totalRx)} · ↑ ${bytes(totalTx)}`, `all-time ↓ ${bytes(totalRx)} · ↑ ${bytes(totalTx)}`)}>
        <span className="whitespace-nowrap"><span className="text-ok">↓</span> {bytes(node.day_rx)}</span>
        <span className="mt-0.5 block whitespace-nowrap text-xs font-normal text-muted-foreground"><span className="text-[var(--chart-2)]">↑</span> {bytes(node.day_tx)}</span>
      </Item>
    </>
  )
}

export function NodeDetail({ node, historyDays, onBack }: {
  node: Node
  /** hub 的历史保留天数（`/api/me` 的 `history_days`）；老 hub 不给，按 7 天算（见 @/lib/ranges）。 */
  historyDays?: number
  /** 返回列表页。 */
  onBack?: () => void
}) {
  // 语言（1.14.0）：资源图那几组 series 的名字跟着它重建。
  const lang = useLang()
  // oxlint-disable-next-line react-hooks/exhaustive-deps
  const S = useMemo(resourceSeries, [lang])
  // 页签听地址栏的：`?tab=latency` 时直接落在「网络延迟」；其余一概落「资源」，与从前一致。
  // 刷新同理：URL 里带着哪个页签，落哪个。
  const [tab, setTab] = useState<(typeof TABS)[number]["key"]>(
    new URLSearchParams(location.search).get("tab") === "latency" ? "latency" : "resources",
  )
  /**
   * 切页签：顺手把 `?tab=` 同步进地址栏（replace，不往历史里塞条目）——
   * 刷一下还落在同一个页签，分享出去的链接也指得准。
   */
  const chooseTab = (key: (typeof TABS)[number]["key"]) => {
    setTab(key)
    const url = new URL(location.href)
    if (key === "latency") url.searchParams.set("tab", "latency")
    else url.searchParams.delete("tab")
    history.replaceState({}, "", url)
  }
  // Each tab keeps its own range: a 7-day trend and a 1-hour trace answer
  // different questions.
  // 资源页默认「实时」（hours = 0，1.17.0）：画的是这个标签页收到的实时读数（@/lib/live），不请求历史。
  const [ranges, setRanges] = useState({ resources: 1, latency: 6 })
  // 可选窗口按保留天数生成（老 hub 按 7 天，结果与 1.15.x 那排逐字相同）。
  const RANGES = rangesFor(historyDays)
  const RANGES_FOR = { resources: RANGES, latency: RANGES }
  const hours = ranges[tab]
  const [smooth, setSmooth] = useState(false)
  // Probes switched off. Hiding a slow one is what makes the fast ones readable,
  // as the axis rescales to what remains.
  const [hiddenProbes, setHiddenProbes] = useState<number[]>([])
  // ★1.16.0：整段一个包都没回的线路（例如没配好的 IPv6 探测）默认不画 —— 点它那一行才显示。
  //   `revealed` 记访客主动点开过的。
  const [revealed, setRevealed] = useState<number[]>([])
  const [data, setData] = useState<{ metrics: Point[]; ping: PingPoint[]; probes: Probes; loss?: Loss } | null>(null)
  // Retained rather than folded into an empty result: a refused request and an
  // empty window are different answers, and the hub has reason to refuse this one
  // -- it caps how many history windows it builds concurrently, since each holds
  // the connection the agents report through. Rendered as an empty window, a 503
  // would misdirect the reader.
  const [failed, setFailed] = useState("")
    // Where the chart begins on screen, so its height can occupy the remainder.
  const [chartTop, setChartTop] = useState(0)
  // 延迟图那块容器：量它的文档偏移，换算成一屏剩给图表的高度（见下面 `.h-full min-h-72` 那层）。
  const chartBox = useRef<HTMLDivElement | null>(null)
  const hasMetrics = Boolean(node.metrics)
  const hasData = data !== null
  // 只在概览区增减、数据就绪、页签/语言切换、或窗口尺寸变化时重算图表顶部偏移，避免每 2 秒实时帧触发同步回流。
  useLayoutEffect(() => {
    const measure = () => {
      const el = chartBox.current
      if (!el) return
      // `+ scrollY`：getBoundingClientRect 是视口坐标，这里要的是文档坐标，否则页面一滚动、
      // 高度就会跟着滚动距离重算。函数式更新让「值没变」直接 bail out。
      const top = Math.round(el.getBoundingClientRect().top + scrollY)
      setChartTop((prev) => (prev === top ? prev : top))
    }
    measure()
    addEventListener("resize", measure)
    const ro = typeof ResizeObserver === "function" && chartBox.current?.parentElement
      ? new ResizeObserver(measure)
      : null
    if (ro && chartBox.current?.parentElement) ro.observe(chartBox.current.parentElement)
    return () => {
      removeEventListener("resize", measure)
      ro?.disconnect()
    }
  }, [hasMetrics, tab, lang, hasData])
  // ★「重试」（2026-10-18）：失败后点一下就是一次真重发 —— 计数进 effect 依赖。换页签也能
  //   重发，但那是碰巧；而 503 是 hub 并发上限的**预期**失败（见下面 fetch 的注释），得有一枚
  //   明说的按钮。
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    // ★请求要真的能取消（2026-11-09 补）：原来只靠 `active` 挡住 setState，请求本身还会跑满
    //   30 秒 —— 快速切机器 / 切页签 / 连点「重试」时，旧窗口继续在 hub 那边建，而 hub 的
    //   并发建窗口有上限（满了正是 503），等于自己挤自己。api() 早就支持外部 signal。
    const control = new AbortController()
    // 历史**只取一次**：换机器 / 量程 / 页签 / 点「重试」才重发；实时读数走 node prop。
    // hub 对并发建窗口有上限（满了给 503），别拿定时轮询去打它。
    // The charts must not continue drawing the old range while the new one is in
    // flight.
    // oxlint-disable-next-line react/set-state-in-effect
    setData(null)
    // oxlint-disable-next-line react/set-state-in-effect
    setFailed("")
    // What this screen can resolve, in device pixels, which is the unit the line
    // is drawn in: a 1280-wide retina panel has 2560 of them for a day of minutes.
    // Read here rather than from a ref, since the hub only thins further, an
    // approximate figure suffices, and the viewport is known before layout. A
    // rotation keeps whatever it fetched with.
    //
    // The tab determines which half is requested; the other accounted for a third
    // to two thirds of every response and was never drawn.
    const points = Math.min(3000, Math.round(globalThis.innerWidth * (globalThis.devicePixelRatio || 1)))
    const series = tab === "latency" ? "ping" : "metrics"
    // 历史是 hub 最贵的一条（并发建窗口有上限、满了会给 503）：超时放宽到 30 秒，
    // 别套轻请求那条 12 秒（2026-10-20 审出）。
    api<{ metrics: Point[]; ping: PingPoint[]; probes: Probes; loss?: Loss }>(
      `/nodes/${node.id}/metrics?hours=${hours}&points=${points}&series=${series}`,
      { signal: control.signal },
      30_000,
    )
      .then((next) => { if (active) setData(next) })
      .catch((e: Error) => {
        // 同 App.tsx：空消息会让错误面板看起来「没有错误」，给一句兜底。
        if (active) { setFailed(e.message || tr("网络错误", "Network error")); setData({ metrics: [], ping: [], probes: {} }) }
      })
    return () => { active = false; control.abort() }
  }, [node.id, hours, tab, attempt])

  const m = node.metrics
  // ★2026-10-18：容量一律**实时读数优先**。顶层 mem_total / disk_total 缺失或滞后时，原来
  //   标题写「内存 · 0 B」、Y 轴只剩 0~1 B，把 600MB 的线整条裁到框外 —— 而 metrics 里同一份
  //   值就在那儿（卡片侧的口径本来就是读 metrics 的）。
  const memTotal = m?.mem_total ?? node.mem_total ?? 0
  const diskTotal = m?.disk_total ?? node.disk_total ?? 0
  // ★2026-10-20 站长要求信息格拆出「内存 / 交换分区」：交换分区总量与内存同一口径（实时读数
  //   优先，其次顶层）。metrics 里没有 swap_total（老 hub 缺键 → safeNodes 归一成 null）时记 null，
  //   由那一格写成「—」——0 B 是「没有交换分区」，与「不知道」不是一回事。
  const swapTotal = m?.swap_total ?? (typeof node.swap_total === "number" ? node.swap_total : null)
  // One series per probe that reported, labelled from the names the samples
  // arrived with. Memoised, as are the two below: the node prop changes every few
  // seconds as live metrics arrive, and rebuilding the chart's data array on those
  // renders would reset the brush.
  const pingSeries = useMemo(
    () =>
      [...new Set((data?.ping ?? []).map((p) => p.task_id))]
        .map((id) => {
          // Timeouts are retained: dropping them would draw a probe losing half
          // its packets as an unbroken line, and one that never answered not at
          // all.
          const points = (data?.ping ?? []).filter((p) => p.task_id === id)
          // Taken from the hub rather than summed from the buckets above, each of
          // which is already a percentage of its own bucket, so averaging them
          // would report one lost round in thirteen as 50%. Left unrounded, since
          // `Math.round` would render 0.28% and 0.00% as the same badge, and the
          // absence of a badge denotes no loss.
          const loss = data?.loss?.[id] ?? 0
          return { id, name: data?.probes?.[id] ?? tr(`探测 ${id}`, `Probe ${id}`), points, loss }
        })
        .filter((s) => s.points.length > 0),
    [data],
  )

  // 延迟统计表的数：按时间排好再算（「当前」与抖动都依赖先后顺序），只随数据变，不随隐藏/削峰变。
  const pingStatsById = useMemo(
    () => new Map(pingSeries.map((s) => [
      s.id,
      pingStats([...s.points].sort((a, b) => a.ts - b.ts).map((p) => p.latency)),
    ])),
    [pingSeries],
  )

  // The hub answers in seconds; the time axis requires milliseconds.
  const metricRows = useMemo(
    () => (data?.metrics ?? []).map((m) => ({ ...m, ts: m.ts * 1_000 })),
    [data],
  )

  // Axis tops for the two panels with no capacity to measure against. CPU and a
  // transfer rate do not express fullness: against a fixed 0-100, a machine
  // sitting at 0.4% draws as a line along the panel's floor. Memory and disk keep
  // their totals as tops, where fullness is the entire question.
  const tops = useMemo(() => {
    const max = (pick: (m: Point) => number) =>
      metricRows.reduce((hi, m) => Math.max(hi, pick(m)), 0)
    const connTop = axisTop(max((m) => Math.max(m.tcp ?? 0, m.udp ?? 0)), 4, 10)
    // 进程数也是计数：与连接数同一条口径（下限 4、补到 4 的倍数，四分刻度不出 x.5）。
    const procTop = axisTop(max((m) => m.procs ?? 0), 4, 10)
    return {
      // A floor of 4%, or a machine that never exceeds 0.4% would get an axis of
      // 0-0.4 and render every scheduler blip as a peak. Capped at 100.
      cpu: axisTop(max((m) => m.cpu), 4, 10, 100),
      // Base 1024, so the steps are round in the unit `axisBytes` prints.
      // ★1.16.0：取 98% 分位而不是最大值 —— 一次尖峰不再把整段压成贴地的线；被裁掉的点在图顶标三角。
      rate: axisTop(robustMax(metricRows.flatMap((m) => [m.net_rx, m.net_tx])), 1024, 1024),
      // ★2026-10-16（TCP / UDP 面板）：连接条数没有容量可比 —— 取窗口里两条线的最大值为准；
      //   下限 4（空窗 / 老 hub 缺键时轴也站得住），不封顶（流量大的机器 tcp 上千是常态）。
      // ★（同轮审出）连接数是计数，四分刻度不能带 x.5：axisTop 的阶梯含 1.5 / 2.5 / 7.5，
      //   峰值落在 (4,6] / (8,10] / (20,30] 时轴顶会是 6 / 10 / 30。把轴顶补到 4 的倍数
      //   （6→8、10→12、30→32），任何峰值下四分刻度都是整数。
      conn: connTop + ((4 - (connTop % 4)) % 4),
      procs: procTop + ((4 - (procTop % 4)) % 4),
    }
  }, [metricRows])

  const deadProbes = useMemo(
    () => new Set(pingSeries.filter((s) => s.points.length > 0 && s.points.every((p) => p.latency === null)).map((s) => s.id)),
    [pingSeries],
  )
  const isHidden = (id: number) => hiddenProbes.includes(id) || (deadProbes.has(id) && !revealed.includes(id))
  // 内存图的 series（1.17.0）：有交换分区就多一条虚线；身份随语言与「有没有交换分区」变。
  const hasSwap = !!swapTotal && metricRows.some((r) => typeof r.swap_used === "number")
  const memSeries = useMemo<ChartSeries[]>(
    () => hasSwap ? [...S.mem, { key: "swap_used", name: tr("交换分区", "Swap"), color: "var(--chart-9)", dash: "4 3" }] : S.mem,
    [S, hasSwap],
  )

  // 资源面板标题右边那串（1.16.0）：这段时间的平均 / 峰值；网速给累计流量。随语言重算。
  const stats = useMemo(() => {
    const avgPeak = (vals: (number | null | undefined)[], fmt: (v: number) => string) => {
      const w = windowStats(vals)
      return w.avg === null || w.peak === null ? "" : tr(`平均 ${fmt(w.avg)} · 峰值 ${fmt(w.peak)}`, `avg ${fmt(w.avg)} · peak ${fmt(w.peak)}`)
    }
    const down = windowTotal(metricRows, (r) => r.net_rx)
    const up = windowTotal(metricRows, (r) => r.net_tx)
    const disk = windowStats(metricRows.map((r) => r.disk_used))
    return {
      rate: down || up ? tr(`这段时间 ↓ ${bytes(down)} · ↑ ${bytes(up)}`, `this range ↓ ${bytes(down)} · ↑ ${bytes(up)}`) : "",
      conn: ((x) => (x ? `TCP ${x}` : ""))(avgPeak(metricRows.map((r) => r.tcp), (v) => String(Math.round(v)))),
      procs: avgPeak(metricRows.map((r) => r.procs), (v) => String(Math.round(v))),
      cpu: avgPeak(metricRows.map((r) => r.cpu), (v) => `${v.toFixed(1)}%`),
      mem: [
        avgPeak(metricRows.map((r) => r.mem_used), (v) => bytes(v)),
        // 交换分区峰值（1.17.0）：只在用过时才写。
        ((pk) => (pk ? tr(`交换峰值 ${bytes(pk)}`, `swap peak ${bytes(pk)}`) : ""))(windowStats(metricRows.map((r) => r.swap_used)).peak),
      ].filter(Boolean).join(" · "),
      disk: disk.last === null ? "" : tr(`已用 ${bytes(disk.last)}`, `used ${bytes(disk.last)}`),
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [metricRows, lang])

  const shownProbes = useMemo(
    () => pingSeries.filter((s) => !(hiddenProbes.includes(s.id) || (deadProbes.has(s.id) && !revealed.includes(s.id)))),
    [pingSeries, hiddenProbes, deadProbes, revealed],
  )
  // 热力图的输入：可见线路各自的逐桶数据（身份随 shownProbes 变，避免每帧重算网格）。
  const heatSeries = useMemo(
    () => shownProbes.map((s) => ({ id: s.id, name: s.name, color: shadeOf(pingSeries, s.id).stroke, points: s.points })),
    [shownProbes, pingSeries],
  )

  // Keyed on the full list, so a line keeps its shade when others are hidden.
  // ★`findIndex` 为 -1 时 `PALETTE[-1]` 是 undefined，`.stroke` 会当场抛（2026-11-09 补：
  //   目前 id 都来自 pingSeries，理论不可达，但这条兜底是零成本的 —— 越界就退回第一档）。
  const style = (id: number) => shadeOf(pingSeries, id)

  // ★延迟图的 series 数组也要稳定（2026-11-09）：TimeChart 的路径缓存以 series 的**身份**为
  //   依赖，这个数组原来在 JSX 里现建 —— 悬停一次鼠标就换一次身份，缓存等于没有（而延迟图
  //   恰恰是唯一支持滚轮缩放、hover 最频繁的那张）。输入只有「可见探测 / 削峰 / 调色板」。
  /**
   * 屏上只剩一条线路时走 **Smokeping 画法**：灰色的「烟」是这一桶延迟的区间，中位线按丢包率分段
   * 换色（绿＝不丢 → 青 → 蓝 → 紫 → 红），全丢的桶是一整列淡红竖条。几条线路叠在一起时颜色
   * 得留给「哪条线路」，所以多线路时不画丢包（图例上那枚「丢 N%」与悬停提示照旧）。
   */
  const smokeping = shownProbes.length === 1
  const latencySeries = useMemo<ChartSeries[]>(() => {
    const band: ChartSeries[] = shownProbes.length === 1
      ? shownProbes.map((s) => ({
          key: `${smooth ? "c" : "b"}${s.id}`,
          name: s.name,
          // 烟是中性灰（Smokeping 原样）：颜色留给中位线上的丢包档。
          color: "var(--muted-foreground)",
          band: true,
          bridge: 2,
        }))
      : []
    return [
      // 区间只在屏上只有一个探测时画：四个叠在一起会糊成一片，还会把轴拉宽。
      ...band,
      ...shownProbes.map((s) => ({
        key: `${smooth ? "s" : "t"}${s.id}`,
        name: s.name,
        color: shadeOf(pingSeries, s.id).stroke,
        dash: shadeOf(pingSeries, s.id).dash,
        // 一两个包没回来不断线（单看时丢包另有颜色标出来）；连着 3 个以上才断开，那是真断了一阵。
        bridge: 2,
        lossKey: shownProbes.length === 1 ? `l${s.id}` : undefined,
      })),
    ]
  }, [shownProbes, smooth, pingSeries])

  // The hub stamps every sample with its bucket rather than the second the probe
  // finished, so probes reporting at the bucket's rate share rows instead of each
  // contributing its own: a day of four probes is 717 rows rather than 2,868. A
  // slower probe leaves gaps in its own column, which is what `connectNulls`
  // addresses.
  //
  // Every probe and both versions of every sample are held here whether or not
  // they are on screen: recharts resets the brush when the data array changes
  // identity, and re-reads a controlled selection only when the index props
  // change, which they do not. Hiding a probe or enabling despiking therefore
  // selects a `dataKey` rather than rebuilding the array.
  const pingRows = useMemo(() => {
    const rows = new Map<
      number,
      { ts: number } & Record<string, number | [number, number] | null>
    >()
    for (const s of pingSeries) {
      const windowSize = despikeWindow(s.points)
      const smoothed = despike(s.points.map((p) => p.latency), windowSize)
      // The band spans the same outliers as the line, and with one probe on
      // screen it is what the axis is fitted to, so it is clipped alongside it
      // rather than left to pull the axis back open. The latency fills the
      // buckets that carry no band, keeping each filter's window dense.
      const lo = despike(s.points.map((p) => p.band?.[0] ?? p.latency), windowSize)
      const hi = despike(s.points.map((p) => p.band?.[1] ?? p.latency), windowSize)
      s.points.forEach((p, i) => {
        const row = rows.get(p.ts) ?? { ts: p.ts * 1_000 }
        row[`t${s.id}`] = p.latency
        row[`s${s.id}`] = smoothed[i]
        row[`l${s.id}`] = p.loss ?? 0
        // A bucket with a single answer carries no band and spans only that
        // answer. Left null, `connectNulls` would bridge the hours between the
        // few buckets that have one: 2 to 10 of 1,440 in a day, the widest gap
        // 803 minutes, drawn as one large wedge.
        row[`b${s.id}`] = p.band ?? (p.latency === null ? null : [p.latency, p.latency])
        // Taken as the span of three filtered series rather than a pair: the two
        // edges are filtered independently, so a bucket that answered slightly
        // faster than usual can trip the low edge alone and come back above the
        // high one -- [180, 178] against a line of 176, drawn backwards with the
        // line outside it.
        const [low, high] = [lo[i], hi[i]]
        row[`c${s.id}`] =
          low === null || high === null
            ? null
            : [Math.min(low, high, smoothed[i] ?? low), Math.max(low, high, smoothed[i] ?? high)]
        rows.set(p.ts, row)
      })
    }
    return [...rows.values()].sort((a, b) => a.ts - b.ts)
  }, [pingSeries])

  // 延迟 tooltip 要按时间戳回查整行：recharts 只把光标下那几条曲线交给它，而丢包率
  // 挂在同一行的另一列上（`l<id>`），得连行一起拿到。
  const rowByTs = useMemo(() => new Map(pingRows.map((row) => [row.ts, row])), [pingRows])

  return (
    <div className="space-y-3">
      {/* ★1.17.0 概览照哪吒（nezha-dash）那种排法：名字一行，下面几行「小标签 / 值」——
          状态、在线时长、架构、内存、交换分区、硬盘、地区；系统、CPU；负载、总上传 / 下载、今日流量；
          启动时间、最后上报；账单（价格 / 到期 / 剩余价值 / 本月流量）。
          原来那排实时读数格撤掉了：当前值挪到下面每张图卡的右上角，「实时」那一档画的就是它们的走势。 */}
      <div className="space-y-3">
        <div className="flex min-w-0 items-center gap-2">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              title={tr("返回列表", "Back to list")}
              aria-label={tr("返回列表", "Back to list")}
              className="tap tap-8 -ml-1 inline-flex shrink-0 items-center justify-center rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ArrowLeft className="size-4" aria-hidden />
            </button>
          )}
          <Country node={node} />
          <h2 className="truncate text-lg font-semibold tracking-tight">{node.name}</h2>
          {deployed(node) && !node.online && (
            <Badge className="shrink-0 bg-down/12 font-normal text-down">{tr("已离线", "Offline")}</Badge>
          )}
        </div>
        {/* 1.18.3：概览放进一张卡片，上排实时读数（图标 + 大号数字 + 小进度条），下排基本信息，
            中间一条细线；离线没有读数时上排与那条线都不画。 */}
        <div className="rounded-2xl border bg-card px-4 py-3 shadow-lg shadow-border/60 dark:shadow-none">
          <LiveFacts node={node} memTotal={memTotal} diskTotal={diskTotal} swapTotal={swapTotal} />
          <div className={`grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3 lg:grid-cols-6 ${node.metrics ? "mt-3 border-t border-border/70 pt-3" : ""}`}>
            <StaticFacts node={node} />
            <Billing node={node} />
          </div>
        </div>
      </div>

      {/* 1.18.0：页签在左、时间范围在右，并成一行（省一行高度，图表才放得进一屏）。 */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border/70 pt-3">
        <div className="flex gap-1">
          {TABS.map((tb) => (
            <Tab key={tb.key} active={tab === tb.key} onClick={() => chooseTab(tb.key)}>
              {tb.label()}
            </Tab>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex flex-wrap gap-1">
            {RANGES_FOR[tab].map((r) => (
              <Tab
                key={r.hours}
                active={hours === r.hours}
                onClick={() => setRanges((all) => ({ ...all, [tab]: r.hours }))}
              >
                {r.label}
              </Tab>
            ))}
          </div>
          {tab === "latency" && (
            <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={smooth}
                onChange={(e) => setSmooth(e.target.checked)}
                className="accent-foreground"
              />
              {tr("削峰", "Despike")}
            </label>
          )}
        </div>
      </div>

      {/* 读 `metricRows.length` 而不是 `data.metrics.length`：真 hub 五个键每次都带齐
          （没要的那半是空数组），但响应一旦少 `metrics` 这个键（老 hub / 形状漂移 / 桩），
          **切回本页签的那一帧** —— effect 把 data 清空之前 —— 就会抛 TypeError、整棵树被
          React 卸载，整页空白。2026-10-09 在演示站实测到；metricRows 已经兜过底
          （`data?.metrics ?? []`），长度口径一致。回归哨兵见 tools/verify_detail_charts.mjs 的「三」。 */}
      {!data ? (
        <div className="rounded-2xl border bg-card px-4 py-3 shadow-lg shadow-border/60 dark:shadow-none">
          <Skeleton className="h-40 w-full" />
        </div>
      ) : failed ? (
        <EmptyPanel tone="error">
          {tr("读取历史数据失败：", "Failed to load history: ")}{failed}
          <span className="mt-3 block">
            <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>{tr("重试", "Retry")}</Button>
          </span>
        </EmptyPanel>
      ) : tab === "latency" ? (
        pingSeries.length === 0 ? (
          <EmptyPanel>{tr("这段时间没有延迟数据", "No latency data in this range")}</EmptyPanel>
        ) : (
          // An explicit pixel height on the column, so the chart can be `flex-1`
          // within it while the legend takes what it needs: four probes are one row
          // of chips on a desktop and two on a phone, so any fixed reservation is
          // wrong on one of them.
          // 高度仍钉在**这一层**（`100svh - 顶 - 1rem`），白卡 `h-full` 填进来 —— 卡壳的 26px 在
          // 这一层之内，所以「一屏放得下、不滚动」的性质与从前完全一样（verify_detail_charts 断它）。
          <>
          <div
            // 高度按这个盒子的**文档偏移**算（见下）。★量法从内联 ref 回调换成 useLayoutEffect
            //   （2026-11-09）：内联 ref 每次渲染都是新身份，React 每帧都要 detach/attach 一遍；
            //   而 setChartTop 用函数式更新，值没变就原地 bail out，不会多渲染一轮。
            //   `+ scrollY` 仍不可省：getBoundingClientRect 是视口坐标，而这里要的是文档坐标，
            //   不然页面一滚动、实时读数每两秒一帧，高度就会跟着滚动的距离重新算。
            ref={chartBox}
            style={chartTop ? { height: `calc(100svh - ${Math.round(chartTop)}px - 3.75rem)` } : undefined}
            // 最小高度 27rem：统计表（表头 + 每条线路一行）摆在面板里，手机上 calc 出来的高度很小，
            // 原来的 min-h-72 会把图挤到不足 100px。
            className="h-full min-h-[27rem]">
            <Panel fill title={tr("网络延迟", "Latency")}>
            <div className="flex h-full min-h-0 flex-col gap-3">
            {/* `min-h-0` is what makes `flex-1` a real number rather than the
                content's own height: ResponsiveContainer reads its parent, and
                a flex child not told it may shrink reports whatever the SVG
                last was. The column above has a height in pixels, so this
                resolves at layout instead of coming back 0. */}
            <div className="min-h-0 w-full flex-1 text-muted-foreground">
              {shownProbes.length === 0 ? (
                <div className="flex flex-col items-center gap-2 py-8 text-center text-sm">
                  <p>{tr("没有选中任何探测", "No probe selected")}</p>
                  {hiddenProbes.length > 0 && (
                    <Button variant="outline" size="sm" onClick={() => setHiddenProbes([])}>
                      {tr("显示全部线路", "Show all probes")}
                    </Button>
                  )}
                </div>
              ) : (
                <TimeChart
                  wheelZoom
                  robust
                  rows={pingRows}
                  series={latencySeries}
                  hours={hours}
                  // 延迟轴不从 0 起：这些线路活在一条窄带里，锚到 0 会把起伏压平。
                  domain="auto"
                  unit="ms"
                  left={52}
                  // 缩放与对位都归图表自己管（滚轮纵向缩放 + 左键拖着线平移，见 Chart 的
                  // `wheelZoom`）：原来那套「横向拖选一段放大」2026-10-15 按站长的要求去掉了。
                  label={tr("节点延迟走势", "Latency over time")}
                  renderTooltip={(row) => (
                    <PingTooltip active label={row.ts} rowByTs={rowByTs} probes={shownProbes} smooth={smooth} style={style} />
                  )}
                />
              )}
            </div>

            {/* Under the chart: what it covers is picked at the top, what is
                drawn in it is picked here. Recharts paints the brush into the
                same SVG as the axis, so this is as close beneath as HTML
                sits. */}
            {/* 延迟统计表（兼图例）：一条线路一行，数字跟着上面选的时间范围走。
                单击一行显示/隐藏这条线，双击只看这一条（进 Smokeping 画法）——
                双击前面那两次单击一显一隐正好抵消。窄屏只留「当前 / 平均 / 丢包」三列。 */}
            <div className="-mx-1 overflow-x-auto">
              <table className="w-full min-w-0 text-xs tabular-nums">
                <thead className="text-muted-foreground">
                  <tr className="[&>th]:px-1.5 [&>th]:pb-1 [&>th]:text-right [&>th]:font-normal">
                    <th className="sticky left-0 z-10 border-r border-border/50 bg-card !text-left">
                      {tr("线路", "Probe")} <span className="opacity-70">· ms</span>
                      {pingSeries.length > 1 && !smokeping && <span className="ml-1.5 hidden opacity-70 sm:inline">{tr("（双击单看）", "(double-click to isolate)")}</span>}
                      {hiddenProbes.length > 0 && pingSeries.length > 1 && (
                        <button
                          type="button"
                          onClick={() => setHiddenProbes([])}
                          className="ml-2 rounded border px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                        >
                          {tr("显示全部", "Show all")}
                        </button>
                      )}
                    </th>
                    <th>{tr("当前", "Now")}</th>
                    <th>{tr("平均", "Avg")}</th>
                    <th className="hidden sm:table-cell">{tr("中位", "Median")}</th>
                    <th className="hidden sm:table-cell" title={tr("95% 的时间延迟不超过这个数", "Latency stays below this 95% of the time")}>P95</th>
                    <th className="hidden sm:table-cell">{tr("最低", "Min")}</th>
                    <th className="hidden sm:table-cell">{tr("最高", "Max")}</th>
                    <th className="hidden sm:table-cell" title={tr("相邻两次延迟之差的平均值，越小越稳", "Mean change between consecutive samples — lower is steadier")}>{tr("抖动", "Jitter")}</th>
                    <th>{tr("丢包", "Loss")}</th>
                  </tr>
                </thead>
                <tbody>
                  {pingSeries.map((s) => {
                    const shown = !isHidden(s.id)
                    const st = pingStatsById.get(s.id)
                    const toggle = () =>
                      shown
                        ? (setHiddenProbes((h) => [...h, s.id]), setRevealed((r) => r.filter((id) => id !== s.id)))
                        : (setHiddenProbes((h) => h.filter((id) => id !== s.id)), setRevealed((r) => [...r, s.id]))
                    return (
                      <tr
                        key={s.id}
                        onClick={toggle}
                        onDoubleClick={() => { setHiddenProbes(pingSeries.filter((p) => p.id !== s.id).map((p) => p.id)); setRevealed([s.id]) }}
                        title={tr("单击显示/隐藏，双击只看这一条", "Click to show/hide, double-click to isolate")}
                        className={`group cursor-pointer select-none border-t transition-opacity hover:bg-card-hover [&>td]:px-1.5 [&>td]:py-1 [&>td]:text-right ${
                          shown ? "" : "opacity-40"
                        }`}
                      >
                        <td className="sticky left-0 z-10 border-r border-border/50 bg-card !text-left transition-colors group-hover:bg-card-hover">
                          <div className="flex items-center gap-1.5">
                            {/* 键盘可达：行本身不可聚焦，焦点落在这枚按钮上；回车/空格触发的 click
                                冒泡给行去切换，按钮自己不再处理（否则一按切两次）。 */}
                            <button
                              type="button"
                              aria-pressed={shown}
                              className="inline-flex items-center gap-1.5 whitespace-nowrap"
                            >
                              {/* 色块与线同色同线型。 */}
                              <svg width="14" height="6" className="shrink-0" aria-hidden>
                                <line x1="0" y1="3" x2="14" y2="3" stroke={style(s.id).stroke} strokeDasharray={style(s.id).dash} strokeWidth="2" />
                              </svg>
                              {s.name}
                            </button>
                            {pingSeries.length > 1 && !smokeping && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setHiddenProbes(pingSeries.filter((p) => p.id !== s.id).map((p) => p.id))
                                  setRevealed([s.id])
                                }}
                                title={tr("只看这一条（Smokeping 模式）", "Isolate this probe")}
                                className="rounded border px-1 py-0 text-[10px] leading-4 text-muted-foreground opacity-70 transition-opacity hover:bg-muted hover:text-foreground hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                              >
                                {tr("单看", "Solo")}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="font-medium text-foreground">{ms(st?.now ?? null)}</td>
                        <td>{ms(st?.avg ?? null)}</td>
                        <td className="hidden sm:table-cell">{ms(st?.median ?? null)}</td>
                        <td className="hidden sm:table-cell">{ms(st?.p95 ?? null)}</td>
                        <td className="hidden sm:table-cell">{ms(st?.min ?? null)}</td>
                        <td className="hidden sm:table-cell">{ms(st?.max ?? null)}</td>
                        <td className="hidden sm:table-cell">{ms(st?.jitter ?? null)}</td>
                        {/* 丢包率取 hub 给的按样本加权值；有丢包就用 Smokeping 那档颜色。 */}
                        <td
                          className={s.loss > 0 ? "font-medium" : "text-muted-foreground"}
                          style={s.loss > 0 ? { color: lossColor(s.loss) } : undefined}
                        >
                          {s.loss <= 0 ? "0%" : s.loss < 1 ? "<1%" : `${s.loss < 10 ? s.loss.toFixed(1) : Math.round(s.loss)}%`}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {/* Smokeping 视图的丢包图例：中位线的颜色就是这一段的丢包档。 */}
            {smokeping && (
              <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span>{tr("丢包", "Loss")}</span>
                {LOSS_SCALE.map((b) => (
                  <span key={b.color} className="inline-flex items-center gap-1">
                    <span className="inline-block h-1 w-3 rounded-sm" style={{ background: b.color }} aria-hidden />
                    {b.label()}
                  </span>
                ))}
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-2 rounded-sm bg-destructive/20" aria-hidden />
                  {tr("全丢的时段", "Fully lost periods")}
                </span>
              </div>
            )}
            </div>
            </Panel>
          </div>
          {/* 热力图（1.13.0）：2~31 天的范围才有意义——1 天看不出「每天同一时段」，一年 365 行太长。
              延迟面板本身仍钉满一屏，热力图在它下面，往下滚才看到。 */}
          {hours >= 48 && hours <= 31 * 24 && heatSeries.length > 0 && <LatencyHeatmap series={heatSeries} />}
          </>
        )
      ) : metricRows.length === 0 ? (
        <EmptyPanel>{tr("这段时间没有历史数据", "No history in this range")}</EmptyPanel>
      ) : (
        // ★1.18.0：图表样式回到 1.16（标题小字、统计在右、内存 / 硬盘按容量画）；布局三列两行，
        //   lg 起整块高度 = 一屏剩下的高度（与延迟页同一个量法），不用往下翻。更窄的屏照旧往下排。
        <div
          ref={chartBox}
          style={chartTop ? ({ "--fit-h": `calc(100svh - ${Math.round(chartTop)}px - 3.75rem)` } as React.CSSProperties) : undefined}
          className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:h-[var(--fit-h)] lg:min-h-[26rem] lg:grid-cols-3 lg:grid-rows-2"
        >
          <Panel fit title={tr("网络速率", "Network speed")} legend={S.rate} extra={stats.rate}>
            <TimeChart
              rows={metricRows}
              series={S.rate}
              hours={hours}
              top={tops.rate}
              unit="/s"
              yFormat={axisBytes}
              format={(v) => rate(v)}
              label={tr("网络速率走势", "Network speed over time")}
            />
          </Panel>

          <Panel fit title={tr("TCP / UDP 连接", "TCP / UDP connections")} legend={S.conn} extra={stats.conn}>
            <TimeChart
              rows={metricRows}
              series={S.conn}
              hours={hours}
              top={tops.conn}
              label={tr("TCP / UDP 连接数走势", "TCP / UDP connections over time")}
            />
          </Panel>

          <Panel fit title={m && typeof m.procs === "number" ? `${tr("进程", "Processes")} · ${m.procs}` : tr("进程", "Processes")} extra={stats.procs}>
            <TimeChart
              rows={metricRows}
              series={S.procs}
              hours={hours}
              top={tops.procs}
              label={tr("进程数走势", "Processes over time")}
            />
          </Panel>

          <Panel fit title="CPU" extra={stats.cpu}>
            <TimeChart
              rows={metricRows}
              series={S.cpu}
              hours={hours}
              top={tops.cpu}
              unit="%"
              format={(v) => `${v.toFixed(1)}%`}
              label={tr("CPU 使用率走势", "CPU usage over time")}
            />
          </Panel>

          <Panel
            fit
            title={memTotal > 0 ? `${tr("内存", "Memory")} · ${bytes(memTotal)}` : tr("内存", "Memory")}
            legend={hasSwap ? memSeries : undefined}
            extra={stats.mem}
          >
            {memTotal > 0 ? (
              <TimeChart
                rows={metricRows}
                series={memSeries}
                hours={hours}
                  top={Math.max(memTotal, swapTotal ?? 0)}
                yFormat={axisBytes}
                format={(v) => bytes(v)}
                label={tr("内存使用量走势", "Memory usage over time")}
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">{tr("未上报内存总量", "Total memory not reported")}</p>
            )}
          </Panel>

          <Panel
            fit
            title={diskTotal > 0 ? `${tr("硬盘", "Disk")} · ${bytes(diskTotal)}` : tr("硬盘", "Disk")}
            extra={stats.disk}
          >
            {diskTotal > 0 ? (
              <TimeChart
                rows={metricRows}
                series={S.disk}
                hours={hours}
                  top={diskTotal}
                yFormat={axisBytes}
                format={(v) => bytes(v)}
                label={tr("硬盘使用量走势", "Disk usage over time")}
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">{tr("未上报硬盘总量", "Total disk not reported")}</p>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
