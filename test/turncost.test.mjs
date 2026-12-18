/**
 * dsh-better-session —— lib/turncost.js 纯函数层测试
 *
 * 运行：node --test test/turncost.test.mjs
 * 覆盖：峰谷判定（含节假日/调休周末）、与 Host 半 isPeakTime 的逐点对照、
 * 官方价目三桶计费、路由选择、格式化、轮末刷新判定、快照查找。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  isPeakTime, PRICING, OFFICIAL_PROVIDERS, pricingFor, routeIsOfficial,
  chooseRoute, displayRoute, computeTurnCost, turnPeak,
  formatDuration, formatCost, formatCredits, formatAbsoluteClock, formatClockTime,
  shouldRefreshOnTurnEnd, findTurnForMessage, findTurnTail, HOLIDAYS,
} from '../lib/turncost.js'
import { isPeakTime as hostIsPeakTime } from '../lib/index.js'

const at = (iso) => Date.parse(iso)

// ---------------------------------------------------------------------------
// 峰谷判定
// ---------------------------------------------------------------------------

test('工作日上午/下午为峰', () => {
  assert.equal(isPeakTime(at('2026-06-01T10:00:00+08:00')), true) // 周一
  assert.equal(isPeakTime(at('2026-06-01T15:00:00+08:00')), true)
  assert.equal(isPeakTime(at('2026-06-01T08:59:59+08:00')), false)
  assert.equal(isPeakTime(at('2026-06-01T18:00:00+08:00')), false) // 右开区间
})

test('午休与夜间为谷', () => {
  assert.equal(isPeakTime(at('2026-06-01T12:30:00+08:00')), false)
  assert.equal(isPeakTime(at('2026-06-01T22:00:00+08:00')), false)
})

test('周末与法定节假日全天为谷', () => {
  assert.equal(isPeakTime(at('2026-06-06T10:00:00+08:00')), false) // 周六
  assert.equal(isPeakTime(at('2026-06-07T15:00:00+08:00')), false) // 周日
  assert.equal(isPeakTime(at('2026-02-16T10:00:00+08:00')), false) // 春节周一
  assert.equal(isPeakTime(at('2026-10-01T10:00:00+08:00')), false) // 国庆
  assert.equal(isPeakTime(at('2027-05-01T10:00:00+08:00')), false) // 劳动节
})

test('节假日表覆盖 2026/2027 且展开为北京日历日', () => {
  assert.ok(HOLIDAYS.has('2026-01-01'))
  assert.ok(HOLIDAYS.has('2027-10-07'))
  assert.ok(!HOLIDAYS.has('2025-10-01')) // 旧年份不在表内
})

test('非有限输入返回谷', () => {
  assert.equal(isPeakTime(Number.NaN), false)
  assert.equal(isPeakTime(undefined), false)
})

// ---------------------------------------------------------------------------
// 与 Host 半（lib/index.js）峰谷口径逐点对照：单一口径的回归防线
// ---------------------------------------------------------------------------

test('Client 与 Host 的 isPeakTime 在两年内逐小时一致', () => {
  // 2026-01-01 .. 2027-12-31，每天 0/3/9/10/12/14/16/18/23 点（北京时间）
  let checked = 0
  for (let day = at('2026-01-01T00:00:00+08:00'); day <= at('2027-12-31T00:00:00+08:00'); day += 86_400_000) {
    for (const hour of [0, 3, 9, 10, 12, 14, 16, 18, 23]) {
      const ms = day + hour * 3_600_000
      assert.equal(isPeakTime(ms), hostIsPeakTime(ms), `mismatch at ${new Date(ms).toISOString()}`)
      checked += 1
    }
  }
  assert.ok(checked >= 2 * 365 * 9)
})

// ---------------------------------------------------------------------------
// 价目与计费
// ---------------------------------------------------------------------------

test('价目表覆盖 flash 与 pro 两族', () => {
  assert.ok(PRICING['deepseek-flash'])
  assert.ok(PRICING['deepseek-v4.1-flash'])
  assert.ok(PRICING['deepseek-v4-pro'])
  assert.equal(PRICING['deepseek-flash'].offPeak.hit, PRICING['deepseek-flash'].peak.hit / 2)
  assert.equal(PRICING['deepseek-v4-pro'].offPeak.output, PRICING['deepseek-v4-pro'].peak.output / 2)
  assert.equal(pricingFor('DeepSeek-Flash'), PRICING['deepseek-flash']) // 大小写不敏感
  assert.equal(pricingFor('unknown-model'), null)
})

test('官方 provider 集合与路由判定', () => {
  assert.deepEqual([...OFFICIAL_PROVIDERS].sort(), ['deepseek-account', 'deepseek-official'])
  assert.equal(routeIsOfficial({ provider: 'deepseek-official', model: 'deepseek-flash' }), true)
  assert.equal(routeIsOfficial({ provider: 'trae', model: 'deepseek-flash' }), false)
  assert.equal(routeIsOfficial(null), false)
})

test('flash 峰/谷三桶计价（三桶合计示例）', () => {
  const usage = {
    cacheReadTokens: 1_000_000,
    uncachedInputTokens: 500_000,
    outputTokens: 250_000,
    totalTokens: 1_750_000,
  }
  const peak = computeTurnCost(usage, { provider: 'deepseek-official', model: 'deepseek-flash' }, true)
  assert.ok(Math.abs(peak.amount - 3.04) < 1e-9) // 0.04 + 1 + 2
  const valley = computeTurnCost(usage, { provider: 'deepseek-official', model: 'deepseek-flash' }, false)
  assert.ok(Math.abs(valley.amount - 1.52) < 1e-9)
})

test('用量缺桶、不自洽、负数或含未定价缓存写入时不估算', () => {
  const route = { provider: 'deepseek-official', model: 'deepseek-v4-pro' }
  const complete = {
    cacheReadTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 1_000_000,
    totalTokens: 1_000_000,
  }
  assert.ok(Math.abs(computeTurnCost(complete, route, true).amount - 27) < 1e-9)
  // 当前 DSH 的 cacheReadTokens 仅在每次尝试都上报时出现；缺失不能当 0。
  const { cacheReadTokens: _missing, ...noCacheRead } = complete
  assert.equal(computeTurnCost(noCacheRead, route, true), null)
  assert.equal(computeTurnCost({ ...complete, uncachedInputTokens: -5 }, route, true), null)
  assert.equal(computeTurnCost({ ...complete, totalTokens: 1_000_001 }, route, true), null)
  assert.equal(computeTurnCost({ ...complete, totalTokens: undefined }, route, true), null)
  assert.equal(computeTurnCost({ ...complete, cacheWriteTokens: 100 }, route, true), null)
  assert.equal(computeTurnCost({ ...complete, cacheWriteTokens: 0 }, route, true).amount, 27)
  assert.equal(computeTurnCost({ ...complete, cacheReadTokens: 0.5 }, route, true), null)
})

test('非官方路由 / 未知模型不计费', () => {
  assert.equal(computeTurnCost({ outputTokens: 1 }, { provider: 'trae', model: 'x' }, true), null)
  assert.equal(computeTurnCost({ outputTokens: 1 }, { provider: 'deepseek-official', model: 'x' }, true), null)
  assert.equal(computeTurnCost(undefined, { provider: 'deepseek-official', model: 'deepseek-flash' }, true), null)
})

// ---------------------------------------------------------------------------
// 路由选择
// ---------------------------------------------------------------------------

test('chooseRoute：最后一条官方路由生效，跨路由标记近似', () => {
  const usage = {
    uncachedInputTokens: 10, outputTokens: 10,
    routes: [
      { provider: 'trae', model: 'glm-5.3' },
      { provider: 'deepseek-official', model: 'deepseek-flash' },
    ],
  }
  const chosen = chooseRoute(usage, { provider: 'deepseek-official', model: 'deepseek-v4-pro' })
  assert.equal(chosen.route.model, 'deepseek-flash')
  assert.equal(chosen.approximate, true)
})

test('chooseRoute：无官方路由时回退官方元数据；全无则 null', () => {
  const usage = { uncachedInputTokens: 1, outputTokens: 1, routes: [{ provider: 'trae', model: 'x' }] }
  const fallback = { provider: 'deepseek-account', model: 'deepseek-v4-pro' }
  assert.equal(chooseRoute(usage, fallback).route.model, 'deepseek-v4-pro')
  assert.equal(chooseRoute(usage, { provider: 'trae', model: 'x' }), null)
  assert.equal(chooseRoute(undefined, undefined), null)
})

test('displayRoute：最后一条路由落款（不限官方），无路由回退元数据', () => {
  const usage = {
    routes: [
      { provider: 'deepseek-official', model: 'deepseek-flash' },
      { provider: 'trae', model: 'glm-5.3' },
    ],
  }
  assert.equal(displayRoute(usage, null).model, 'glm-5.3')
  assert.equal(displayRoute(undefined, { provider: 'deepseek-official', model: 'deepseek-v4-pro' }).model, 'deepseek-v4-pro')
  assert.equal(displayRoute(undefined, undefined), null)
})

test('turnPeak：按轮次起止均值判定', () => {
  // 起于峰、止于谷：均值落在 11:05 → 峰
  const turn = { start: { time: at('2026-06-01T09:10:00+08:00') }, end: { time: at('2026-06-01T13:00:00+08:00') } }
  assert.equal(turnPeak(turn), true)
  assert.equal(turnPeak({ start: { time: at('2026-06-06T09:00:00+08:00') }, end: { time: at('2026-06-06T10:00:00+08:00') } }), false)
  assert.equal(turnPeak({ start: { time: Number.NaN }, end: { time: Number.NaN } }), isPeakTime(Date.now()) || true)
})

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

test('formatDuration：ms / s / 分 / 时', () => {
  assert.equal(formatDuration(400), '400ms')
  assert.equal(formatDuration(12_300), '12.3s')
  assert.equal(formatDuration(125_000), '2m05s')
  assert.equal(formatDuration(120_000), '2m')
  assert.equal(formatDuration(3_720_000), '1h02m')
  assert.equal(formatDuration(Number.NaN), '0ms')
})

test('formatCost：分档精度', () => {
  assert.equal(formatCost(0), '¥0.00')
  assert.equal(formatCost(0.00005), '<¥0.0001')
  assert.equal(formatCost(0.006), '¥0.0060')
  assert.equal(formatCost(0.5), '¥0.500')
  assert.equal(formatCost(42.16), '¥42.16')
  assert.equal(formatCost(Number.NaN), '—')
  assert.equal(formatCost(-1), '—')
})

test('formatCredits 保留两位小数', () => {
  assert.equal(formatCredits(0.2), '0.20')
  assert.equal(formatCredits(Number.NaN), '—')
})

test('formatAbsoluteClock：本地毫秒格式', () => {
  assert.equal(formatAbsoluteClock(at('2026-01-01T00:00:00.000')), '2026-01-01 00:00:00.000')
  assert.equal(formatAbsoluteClock(at('2026-06-01T09:07:08.512')), '2026-06-01 09:07:08.512')
  assert.equal(formatAbsoluteClock(Number.NaN), '')
})

test('formatClockTime：HH:mm:ss', () => {
  assert.equal(formatClockTime(at('2026-06-01T09:07:08')), '09:07:08')
  assert.equal(formatClockTime(Number.NaN), '')
})

// ---------------------------------------------------------------------------
// 轮末刷新判定
// ---------------------------------------------------------------------------

test('shouldRefreshOnTurnEnd：只对挂载之后、时间窗内的轮次刷新', () => {
  const mountAt = 1_000_000
  assert.equal(shouldRefreshOnTurnEnd(1_000_500, mountAt, 1_000_600), true)
  assert.equal(shouldRefreshOnTurnEnd(900_000, mountAt, 1_000_600), false) // 挂载前的历史轮
  assert.equal(shouldRefreshOnTurnEnd(1_000_500, mountAt, 1_000_500 + 15_001), false) // 超窗
  assert.equal(shouldRefreshOnTurnEnd(1_000_500, mountAt, 1_000_500 + 15_000), true) // 恰好窗沿
  assert.equal(shouldRefreshOnTurnEnd(Number.NaN, mountAt, Date.now()), false)
})

// ---------------------------------------------------------------------------
// 快照查找（fixture 对齐 DSH 0.3 ChatSnapshot：nodes 是 ChatNodeStore，不是 Map）
// ---------------------------------------------------------------------------

function fixtureSnapshot() {
  // assistant-step 的 location.turn 是 TurnLocation 对象
  // （{ turn: number, start: SessionEvent, end: SessionEvent, ... }）
  const turnLocation = {
    turn: 3, status: 'closed', steps: [], data: {},
    start: { type: 'turn/start', seq: 30, time: 500, data: { turn: 3 } },
    end: { type: 'turn/end', seq: 41, time: 1000, data: { turn: 3 } },
  }
  const tail = {
    key: 'k-tail', kind: 'turn-tail', id: 't1', target: 'chat',
    location: { kind: 'turn', turn: turnLocation },
    data: {
      turn: 3, seq: 42, time: 1_000,
      closing: { time: 990, finalNode: { messageId: 'msg-1', seq: 40, providerMetadata: { provider: 'deepseek-official', model: 'deepseek-flash' } } },
      tokenUsage: { uncachedInputTokens: 1_000_000, outputTokens: 250_000, totalTokens: 2_250_000, cacheReadTokens: 1_000_000, routes: [{ provider: 'deepseek-official', model: 'deepseek-flash' }] },
    },
  }
  const step = {
    key: 'k-step', kind: 'assistant-step', id: 's1', target: 'chat',
    location: { kind: 'step', turn: turnLocation, step: { turn: 3, step: 1 } },
    data: { finalNode: { messageId: 'msg-1', seq: 40 } },
  }
  const nodes = new Map([['k-tail', tail], ['k-step', step]])
  return {
    // 当前 ChatNodeStore 的 values() 返回可迭代数组、get() 按键取值。
    nodes: {
      values: () => [...nodes.values()],
      get: (key) => nodes.get(key),
    },
    locations: { getTurn: (turn) => (turn === 3 ? ['k-step', 'k-tail'] : []) },
  }
}

test('findTurnForMessage：按最终消息 id 找到 TurnLocation', () => {
  const snapshot = fixtureSnapshot()
  const turn = findTurnForMessage(snapshot, 'msg-1')
  assert.equal(turn.turn, 3)
  assert.equal(turn.start.time, 500)
  assert.equal(turn.end.time, 1000)
  assert.equal(findTurnForMessage(snapshot, 'msg-x'), null)
  assert.equal(findTurnForMessage(null, 'msg-1'), null)
})

test('findTurnTail：按轮号取 turn-tail 节点', () => {
  const snapshot = fixtureSnapshot()
  const tail = findTurnTail(snapshot, 3)
  assert.equal(tail.data.tokenUsage.routes[0].model, 'deepseek-flash')
  assert.equal(findTurnTail(snapshot, 9), null)
})

test('端到端：fixture 快照一轮费用估算', () => {
  const snapshot = fixtureSnapshot()
  const turn = findTurnForMessage(snapshot, 'msg-1')
  const tail = findTurnTail(snapshot, turn.turn)
  assert.ok(tail !== null)
  const usage = tail.data.tokenUsage
  const route = chooseRoute(usage, tail.data.closing.finalNode.providerMetadata)
  const cost = computeTurnCost(usage, route.route, false)
  // 谷价：1M×0.02（命中）+ 1M×1（未命中）+ 250k×4（输出）= 2.02
  assert.ok(Math.abs(cost.amount - 2.02) < 1e-9)
  assert.equal(displayRoute(usage, null).provider, 'deepseek-official')
})
