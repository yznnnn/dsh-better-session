/**
 * dsh-better-session —— 轮次计费与格式化的纯函数层（Node 可测，浏览器内联）
 *
 * scripts/build.mjs 会把本文件与 lib/pricing-data.js、lib/meta.js 一起内联进
 * client bundle（剥掉 export / import 行），因此这里只允许纯 JS 依赖与这两份数据。
 *
 * 峰谷判定与 Host 半（lib/index.js 的 isPeakTime）共用 lib/meta.js 的
 * PEAK_HOURS / HOLIDAY_RANGES，保持单一口径；test/turncost.test.mjs 内置
 * 两者逐点对照。
 *
 * 价目数据在 lib/pricing-data.js；本文件只负责解析别名、校验、估算和复核状态。
 */
import { PEAK_HOURS, HOLIDAY_RANGES } from './meta.js'
import { PRICING_DATA } from './pricing-data.js'

const BJ_OFFSET_MS = 8 * 3_600_000

/** 法定节假日（北京日历日）集合；展开口径与 Host 半一致。 */
export const HOLIDAYS = (() => {
  const set = new Set()
  for (const [start, end] of HOLIDAY_RANGES) {
    let cur = Date.parse(start + 'T00:00:00+08:00')
    const last = Date.parse(end + 'T00:00:00+08:00')
    if (!Number.isFinite(cur) || !Number.isFinite(last) || cur > last) {
      throw new Error(`better-session: invalid holiday range ${start}..${end}`)
    }
    while (cur <= last) {
      set.add(new Date(cur + BJ_OFFSET_MS).toISOString().slice(0, 10))
      cur += 86_400_000
    }
  }
  return set
})()

/** 某一时刻是否处于 DeepSeek 高峰时段（口径与 Host isPeakTime 相同）。 */
export function isPeakTime(ms) {
  if (!Number.isFinite(ms)) return false
  const d = new Date(ms + BJ_OFFSET_MS)
  const dow = d.getUTCDay()
  if (dow === 0 || dow === 6) return false // 周末全天谷价（含调休上班的周末）
  if (HOLIDAYS.has(d.toISOString().slice(0, 10))) return false // 法定节假日全天谷价
  const hour = d.getUTCHours()
  for (const [start, end] of PEAK_HOURS) {
    if (hour >= start && hour < end) return true
  }
  return false
}

// ---------------------------------------------------------------------------
// 官方价目与路由选择
// ---------------------------------------------------------------------------

/**
 * 将独立数据文件展开为 model -> 价目 的查询表。别名与模型族共享同一对象，
 * 价格只维护一份；在模块加载时校验形状，坏数据直接报错而不是悄悄算错。
 */
export const PRICING = (() => {
  const table = {}
  const periods = ['peak', 'offPeak']
  const buckets = ['hit', 'miss', 'output']
  for (const [model, prices] of Object.entries(PRICING_DATA.families)) {
    for (const period of periods) {
      for (const bucket of buckets) {
        const value = prices && prices[period] ? prices[period][bucket] : undefined
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
          throw new Error(`better-session: invalid price ${model}.${period}.${bucket}`)
        }
      }
    }
    table[model] = prices
  }
  for (const [alias, family] of Object.entries(PRICING_DATA.aliases)) {
    if (!table[family]) throw new Error(`better-session: price alias ${alias} -> ${family} has no family`)
    if (table[alias] && table[alias] !== table[family]) throw new Error(`better-session: price alias ${alias} conflicts with a family`)
    table[alias] = table[family]
  }
  return table
})()

/**
 * 价目表的复核状态。capturedAt 按北京时间当天零点起算，满 reviewAfterDays
 * 天后视为过期；无效时间输入按未知处理，不误报过期。
 * @param {number} [nowMs]
 * @returns {{capturedAt: string, source: string, reviewAfterDays: number, stale: boolean, elapsedDays: number | null, staleAt: number | null}}
 */
export function pricingReviewStatus(nowMs = Date.now()) {
  const capturedAt = PRICING_DATA.capturedAt
  const reviewAfterDays = PRICING_DATA.reviewAfterDays
  const capturedMs = Date.parse(String(capturedAt) + 'T00:00:00+08:00')
  const source = PRICING_DATA.source
  if (!Number.isFinite(capturedMs) || !Number.isFinite(nowMs) || !Number.isInteger(reviewAfterDays) || reviewAfterDays < 0) {
    return { capturedAt, source, reviewAfterDays, stale: false, elapsedDays: null, staleAt: null }
  }
  const staleAt = capturedMs + reviewAfterDays * 86_400_000
  const elapsedDays = Math.max(0, Math.floor((nowMs - capturedMs) / 86_400_000))
  return { capturedAt, source, reviewAfterDays, stale: nowMs >= staleAt, elapsedDays, staleAt }
}

/** 只对官方两个 provider 出人民币估算；第三方（含 trae 网关）不显示费用。 */
export const OFFICIAL_PROVIDERS = new Set(['deepseek-account', 'deepseek-official'])

export function pricingFor(model) {
  if (typeof model !== 'string') return null
  return PRICING[model.toLowerCase()] || null
}

export function routeIsOfficial(route) {
  return route !== null && typeof route === 'object' && OFFICIAL_PROVIDERS.has(route.provider)
}

/**
 * 挑出轮次用量对应的计费路由：最后一条官方路由生效；跨路由重试按近似计。
 * @param {object | undefined} usage TurnTokenUsage。
 * @param {{provider?: string, model?: string} | undefined} fallback 助手 provider 元数据。
 * @returns {{route: object, approximate: boolean} | null}
 */
export function chooseRoute(usage, fallback) {
  const routes = usage && Array.isArray(usage.routes) ? usage.routes : null
  if (routes !== null) {
    let chosen = null
    for (const route of routes) {
      if (routeIsOfficial(route)) chosen = route
    }
    if (chosen !== null) return { route: chosen, approximate: routes.length > 1 }
  }
  if (routeIsOfficial(fallback)) return { route: fallback, approximate: routes !== null && routes.length > 1 }
  return null
}

/**
 * 挑出落款展示的路由：最后一条路由生效；没有路由表时回退助手 provider 元数据。
 * @returns {{provider: string, model: string} | null}
 */
export function displayRoute(usage, fallback) {
  const routes = usage && Array.isArray(usage.routes) ? usage.routes : null
  if (routes !== null) {
    for (let index = routes.length - 1; index >= 0; index -= 1) {
      const route = routes[index]
      if (route && typeof route.provider === 'string' && typeof route.model === 'string') return route
    }
  }
  if (fallback && typeof fallback.provider === 'string' && typeof fallback.model === 'string') return fallback
  return null
}

/**
 * 按官方价目估算一轮的人民币费用（缓存命中/未命中/输出三桶）。
 * 只有用量完整且自洽时才估算：缓存命中桶、未命中桶、输出与精确总量
 * 必须都是非负安全整数；有无法计价的缓存写入量或总量对不上时返回 null，
 * 不用 0 代替缺失读数。
 * @returns {{amount: number, table: object, model: string, approximate: boolean, pricingCapturedAt: string} | null}
 */
export function computeTurnCost(usage, route, peak) {
  if (!usage || !routeIsOfficial(route)) return null
  const pricing = pricingFor(route.model)
  if (pricing === null) return null
  const count = (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
  const hit = usage.cacheReadTokens
  const miss = usage.uncachedInputTokens
  const output = usage.outputTokens
  const total = usage.totalTokens
  if (!count(hit) || !count(miss) || !count(output) || !count(total)) return null
  // 当前价目表没有单独的缓存写入档位；只要确实发生了写入就不报价。
  if (usage.cacheWriteTokens !== undefined && (!count(usage.cacheWriteTokens) || usage.cacheWriteTokens !== 0)) return null
  if (hit + miss + output !== total) return null
  const table = peak ? pricing.peak : pricing.offPeak
  const amount = (hit * table.hit + miss * table.miss + output * table.output) / 1000000
  return { amount, table, model: route.model, approximate: false, pricingCapturedAt: PRICING_DATA.capturedAt }
}

/** 一轮的峰谷按轮次发生时间判断（起止均值），而不是按当前时间。 */
export function turnPeak(turn) {
  const start = turn && turn.start ? turn.start.time : undefined
  const end = turn && turn.end ? turn.end.time : undefined
  if (Number.isFinite(start) && Number.isFinite(end)) return isPeakTime((start + end) / 2)
  if (Number.isFinite(start)) return isPeakTime(start)
  if (Number.isFinite(end)) return isPeakTime(end)
  return isPeakTime(Date.now())
}

// ---------------------------------------------------------------------------
// 格式化
// ---------------------------------------------------------------------------

export function pad(value) {
  return String(value).padStart(2, '0')
}

export function pad3(value) {
  return String(value).padStart(3, '0')
}

/** 紧凑耗时：12.3s / 2m05s / 1h02m。 */
export function formatDuration(ms) {
  const value = Math.max(0, Number(ms) || 0)
  if (value < 1000) return `${Math.round(value)}ms`
  const seconds = value / 1000
  const rounded = Math.round(seconds)
  if (rounded < 60) return `${(Math.round(seconds * 10) / 10).toFixed(1)}s`
  const total = rounded
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  if (minutes < 60) return rest === 0 ? `${minutes}m` : `${minutes}m${pad(rest)}s`
  const hours = Math.floor(minutes / 60)
  const minuteRest = minutes % 60
  return minuteRest === 0 ? `${hours}h` : `${hours}h${pad(minuteRest)}m`
}

/** 人民币文本，亚分精度。 */
export function formatCost(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '¥0.00'
  if (value < 0.0001) return '<¥0.0001'
  if (value < 0.01) return `¥${value.toFixed(4)}`
  if (value < 1) return `¥${value.toFixed(3)}`
  return `¥${value.toFixed(2)}`
}

/** Trae 积分两位小数（本 profile 暂无按轮数据源，函数保留备用）。 */
export function formatCredits(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value) || value < 0) return '—'
  return value.toFixed(2)
}

/** 本地绝对时钟 `YYYY-MM-DD HH:mm:ss.SSS`。 */
export function formatAbsoluteClock(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad3(date.getMilliseconds())}`
}

/** 本地墙钟秒 `HH:mm:ss`（余额 tooltip 用）。 */
export function formatClockTime(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// ---------------------------------------------------------------------------
// 轮末刷新判定与快照查找
// ---------------------------------------------------------------------------

/** 刚结束的轮次才触发余额刷新；页面加载前或很久以前结束的是历史轮。 */
export function shouldRefreshOnTurnEnd(turnEnd, startedAt, now, windowMs = 15_000) {
  return Number.isFinite(turnEnd)
    && turnEnd >= startedAt
    && now - turnEnd <= windowMs
}

/**
 * 在快照里找最终消息所属的 TurnLocation（含 start/end 事件时间）。
 * @param {object} snapshot ChatSnapshot。
 * @param {string} messageId 最终助手消息 id。
 * @returns {object | null} TurnLocation。
 */
export function findTurnForMessage(snapshot, messageId) {
  if (!snapshot || !snapshot.nodes || typeof snapshot.nodes.values !== 'function') return null
  for (const node of snapshot.nodes.values()) {
    if (node.kind !== 'assistant-step' || !node.data) continue
    const finalNode = node.data.finalNode
    if (!finalNode || finalNode.messageId !== messageId) continue
    const location = node.location
    if (location && (location.kind === 'turn' || location.kind === 'step')) return location.turn
  }
  return null
}

/**
 * 在快照里找某一轮的 turn-tail 节点（tokenUsage / closing 所在）。
 * @returns {object | null}
 */
export function findTurnTail(snapshot, turnNumber) {
  if (!snapshot || !snapshot.locations || typeof snapshot.locations.getTurn !== 'function') return null
  const keys = snapshot.locations.getTurn(turnNumber)
  if (!keys) return null
  for (const key of keys) {
    const node = snapshot.nodes.get(key)
    if (node && node.kind === 'turn-tail' && node.data && node.data.turn === turnNumber) return node
  }
  return null
}
