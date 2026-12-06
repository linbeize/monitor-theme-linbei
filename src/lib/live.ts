import { useSyncExternalStore } from "react"

import type { Node } from "./api.ts"

/**
 * 实时读数的短期缓存（1.17.0，详情页「实时」那一档用）。
 *
 * hub 每两秒经 WS 推一帧**所有节点**的实时读数（useNodes）。这里在收帧时顺手给每台机器记下最近
 * LIVE_WINDOW 的读数（1.18.1 起 90 秒，「实时」只画最近 60 秒）—— 所以从首页点进任何一台，
 * 「实时」图表马上就有一段线，不必从零开始等。
 * 只在访客的这个标签页里、只在内存里；刷新页面就从头记。
 */
export const LIVE_WINDOW = 90_000
/** 两次记录之间至少隔这么久（WS 偶尔会连发两帧，HTTP 兜底轮询也会塞一帧进来）。 */
const MIN_GAP = 1000

export type LiveRow = {
  ts: number
  cpu: number
  mem_used: number
  disk_used: number
  net_rx: number
  net_tx: number
  tcp: number | null
  udp: number | null
  procs: number | null
  swap_used: number | null
}

const buffers = new Map<number, LiveRow[]>()
const listeners = new Set<() => void>()
let version = 0

/** 收到一帧节点列表时调用（useNodes 里）。没有实时读数（离线 / 未接入）的节点跳过。 */
export function recordLive(nodes: Node[], now = Date.now()) {
  let changed = false
  for (const n of nodes) {
    const m = n.metrics
    if (!n.online || !m) continue
    const buf = buffers.get(n.id) ?? []
    if (buf.length && now - buf[buf.length - 1].ts < MIN_GAP) continue
    buf.push({
      ts: now,
      cpu: m.cpu,
      mem_used: m.mem_used,
      disk_used: m.disk_used,
      net_rx: m.net_rx,
      net_tx: m.net_tx,
      tcp: m.tcp,
      udp: m.udp,
      procs: m.procs,
      swap_used: m.swap_used,
    })
    // 只留最近 LIVE_WINDOW（数组头部是最旧的）。
    let drop = 0
    while (drop < buf.length && now - buf[drop].ts > LIVE_WINDOW) drop++
    if (drop) buf.splice(0, drop)
    buffers.set(n.id, buf)
    changed = true
  }
  if (changed) {
    version += 1
    for (const f of listeners) f()
  }
}

/** 某台机器当前缓存的实时读数（新数组，按时间升序）。 */
export function liveRows(id: number): LiveRow[] {
  return [...(buffers.get(id) ?? [])]
}

const subscribe = (f: () => void) => {
  listeners.add(f)
  return () => { listeners.delete(f) }
}
const getVersion = () => version

/** 订阅缓存的变化：返回一个版本号，变了就说明有新读数（调用方据此重取 liveRows）。 */
export function useLiveVersion(): number {
  return useSyncExternalStore(subscribe, getVersion, getVersion)
}
