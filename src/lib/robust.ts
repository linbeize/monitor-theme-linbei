/**
 * 图表的「稳健」量程与窗口统计（1.16.0）。
 *
 * 一次 2 MB/s 的尖峰会把平时几十 KB/s 的网速图压成贴地的一条线；一条在 250~600ms 之间乱跳的
 * 线路会把其余几条 90ms 的线挤在一起。所以轴顶不再取最大值，而取 98% 分位 —— 超出的那几点
 * 在图顶标一枚小三角（见 Chart），悬停照样给真值。样本太少（< MIN_SAMPLES）时分位数不可靠，
 * 退回最大值。
 */
export const ROBUST_Q = 0.98
export const MIN_SAMPLES = 50

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/** 线性插值分位数；sorted 升序、非空。 */
export function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/** 稳健最大值：样本够多取 98% 分位，否则取最大值；没有样本是 0。 */
export function robustMax(values: Iterable<number | null | undefined>): number {
  const xs: number[] = []
  for (const v of values) if (finite(v)) xs.push(v)
  if (!xs.length) return 0
  xs.sort((a, b) => a - b)
  return xs.length < MIN_SAMPLES ? xs[xs.length - 1] : quantile(xs, ROBUST_Q)
}

/** 稳健区间 [最小值, 稳健最大值]（延迟那种自动量程用）；没有样本是 null。 */
export function robustExtent(values: Iterable<number | null | undefined>): [number, number] | null {
  const xs: number[] = []
  for (const v of values) if (finite(v)) xs.push(v)
  if (!xs.length) return null
  xs.sort((a, b) => a - b)
  const hi = xs.length < MIN_SAMPLES ? xs[xs.length - 1] : quantile(xs, ROBUST_Q)
  return [xs[0], hi]
}

export type WindowStats = { avg: number | null; peak: number | null; last: number | null }

/** 一列读数在窗口里的平均 / 峰值 / 最后一个值（标题行那串数）。 */
export function windowStats(values: (number | null | undefined)[]): WindowStats {
  let sum = 0
  let n = 0
  let peak = -Infinity
  let last: number | null = null
  for (const v of values) {
    if (!finite(v)) continue
    sum += v
    n += 1
    if (v > peak) peak = v
    last = v
  }
  return n ? { avg: sum / n, peak, last } : { avg: null, peak: null, last: null }
}

/**
 * 速率（B/s）在窗口里累计的字节数：每个桶的速率 × 到下一个桶的时长。最后一个桶按中位步长算；
 * 相邻两桶隔得太远（> 4 倍中位步长，离线那段）不算，免得把一条直线连过去的空档也计成流量。
 * `ts` 是毫秒。
 */
export function windowTotal<T extends { ts: number }>(rows: T[], pick: (row: T) => number | null | undefined): number {
  const pts: { ts: number; v: number }[] = []
  for (const r of rows) {
    const v = pick(r)
    if (finite(v) && v >= 0) pts.push({ ts: r.ts, v })
  }
  if (pts.length < 2) return 0
  const steps = pts.slice(1).map((p, i) => p.ts - pts[i].ts).filter((d) => d > 0).sort((a, b) => a - b)
  if (!steps.length) return 0
  const step = steps[steps.length >> 1]
  let total = 0
  for (let i = 0; i < pts.length; i++) {
    const dt = i < pts.length - 1 ? pts[i + 1].ts - pts[i].ts : step
    if (dt <= 0 || dt > step * 4) continue
    total += pts[i].v * (dt / 1000)
  }
  return total
}
