/// <reference types="node" />
import assert from "node:assert/strict"
import type { Node } from "./api.ts"
import { LIVE_WINDOW, liveRows, recordLive } from "./live.ts"

const node = (id: number, cpu: number, online = true) => ({
  id, online,
  metrics: online ? { cpu, mem_used: 1, disk_used: 2, net_rx: 3, net_tx: 4, tcp: 5, udp: 6, procs: 7, swap_used: 0 } : null,
} as unknown as Node)

const t0 = 1_000_000
recordLive([node(1, 10), node(2, 0, false)], t0)
assert.equal(liveRows(1).length, 1)
assert.equal(liveRows(2).length, 0, "离线的不记")

// 1 秒内的第二帧不记
recordLive([node(1, 11)], t0 + 500)
assert.equal(liveRows(1).length, 1)
recordLive([node(1, 12)], t0 + 2000)
assert.deepEqual(liveRows(1).map((r) => r.cpu), [10, 12])

// 超过窗口的旧读数被丢掉
recordLive([node(1, 13)], t0 + LIVE_WINDOW + 1500)
assert.deepEqual(liveRows(1).map((r) => r.cpu), [12, 13])

// 返回的是副本
liveRows(1).push({} as never)
assert.equal(liveRows(1).length, 2)

console.log("实时缓存：全部通过")
