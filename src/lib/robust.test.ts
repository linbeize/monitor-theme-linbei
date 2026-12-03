/// <reference types="node" />
import assert from "node:assert/strict"
import { robustExtent, robustMax, windowStats, windowTotal } from "./robust.ts"

// 样本少：取最大值
assert.equal(robustMax([1, 5, 3]), 5)
assert.equal(robustMax([]), 0)
assert.equal(robustMax([null, undefined, NaN]), 0)

// 样本多：一个尖峰不再决定轴顶
{
  const xs = Array.from({ length: 200 }, (_, i) => 10 + (i % 10))
  xs[57] = 2000
  const top = robustMax(xs)
  assert.ok(top < 30, `尖峰被排除，实际 ${top}`)
  const ext = robustExtent(xs)!
  assert.equal(ext[0], 10)
  assert.ok(ext[1] < 30)
}
assert.equal(robustExtent([]), null)

// 窗口统计
assert.deepEqual(windowStats([1, null, 3, 2]), { avg: 2, peak: 3, last: 2 })
assert.deepEqual(windowStats([]), { avg: null, peak: null, last: null })

// 窗口累计：60s 一桶、100 B/s → 每桶 6000 B；中间 1 小时空档不计
{
  const rows = [0, 60, 120, 180].map((s) => ({ ts: s * 1000, v: 100 }))
  assert.equal(windowTotal(rows, (r: { v: number }) => r.v), 4 * 6000)
  const gap = [...rows, { ts: (180 + 3600) * 1000, v: 100 }, { ts: (180 + 3660) * 1000, v: 100 }]
  // 空档前最后一桶不计（dt 过大），其余 5 桶各 6000
  assert.equal(windowTotal(gap, (r: { v: number }) => r.v), 5 * 6000)
  assert.equal(windowTotal([{ ts: 0, v: 5 }], (r: { v: number }) => r.v), 0)
}

console.log("稳健量程：全部通过")
