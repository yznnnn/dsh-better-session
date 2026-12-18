window.__ModuleLoader__.load({id:"dsh-better-session",factory:(require)=>{
var module={exports:{}};var exports=module.exports;
/**
 * dsh-better-session —— Host 与 Client 共享的常量
 * 单独成文件：Client 构建脚本会从这里抽取峰谷口径注释所引用的常量，保持两半一致。
 */

/** Client 半拉取聚合状态的插件自有路由（挂在插件自己的命名空间下，不与 bundle 路由冲突）。 */
const AGENT_STATE_ROUTE = '/plugins/better-session/state'

/**
 * 按轮积分查询的插件自有代理路由：Host 转发到 TraeProvider 网关的
 * `/api/usage/turn`（时间窗归集口径，见网关 src/gateway/usage-ledger.ts）。
 */
const TRAE_USAGE_ROUTE = '/plugins/better-session/trae-usage'

/** 网关模型显示名代理（轮末落款把 model id 显示成目录里的名字）。 */
const TRAE_CATALOG_ROUTE = '/plugins/better-session/trae-catalog'

/** 官方 API 余额查询端点。 */
const BALANCE_URL = 'https://api.deepseek.com/user/balance'

/** API key 的凭据引用名（与 llm-deepseek-api-key 默认值一致）。 */
const CREDIT_REF = 'DEEPSEEK_API_KEY'

/**
 * 高峰时段（北京时间小时区间，左闭右开）。
 * 依据官方定价页脚注 2：周一至周五（不含中国法定节假日）9:00–12:00、14:00–18:00；
 * 其余时段（周末、法定节假日全天）均为空闲（谷）时段，谷价 = 峰价一半。
 */
const PEAK_HOURS = [
  [9, 12],
  [14, 18],
]

/**
 * 法定节假日全天谷价 —— 只需列"放假"的日期区间（含周末日，无害）。
 * 数据来源：
 *   2026：《国务院办公厅关于2026年部分节假日安排的通知》国办发明电〔2025〕7号（2025-11-04）
 *   2027：《国务院办公厅关于2027年部分节假日安排的通知》国办发明电〔2026〕10号（2026-11-05）
 * 两年通知中的调休上班日（2026：1/4、2/14、2/28、5/9、9/20、10/10；2027：1/31、2/14、5/8、9/26、10/9）
 * 全部落在周末，按"周末全天谷价"规则本来就是谷价，无需单列。
 * ⚠️ 每年 11 月国务院发布次年安排后，在此追加次年区间。
 */
const HOLIDAY_RANGES = [
  // 2026
  ['2026-01-01', '2026-01-03'], // 元旦
  ['2026-02-15', '2026-02-23'], // 春节
  ['2026-04-04', '2026-04-06'], // 清明节
  ['2026-05-01', '2026-05-05'], // 劳动节
  ['2026-06-19', '2026-06-21'], // 端午节
  ['2026-09-25', '2026-09-27'], // 中秋节
  ['2026-10-01', '2026-10-07'], // 国庆节
  // 2027
  ['2027-01-01', '2027-01-03'], // 元旦
  ['2027-02-05', '2027-02-13'], // 春节
  ['2027-04-03', '2027-04-05'], // 清明节
  ['2027-05-01', '2027-05-05'], // 劳动节
  ['2027-06-09', '2027-06-09'], // 端午节
  ['2027-09-15', '2027-09-15'], // 中秋节
  ['2027-10-01', '2027-10-07'], // 国庆节
]

/** 节假日表覆盖的年份；超出范围的年份回退为"仅周末+已知节假日"规则。 */
const HOLIDAY_YEARS = [2026, 2027]

/**
 * dsh-better-session —— 轮次计费与格式化的纯函数层（Node 可测，浏览器内联）
 *
 * scripts/build.mjs 会把本文件与 lib/meta.js 一起内联进 client bundle
 * （剥掉 export / import 行），因此这里只允许纯 JS 依赖与 lib/meta.js 常量。
 *
 * 峰谷判定与 Host 半（lib/index.js 的 isPeakTime）共用 lib/meta.js 的
 * PEAK_HOURS / HOLIDAY_RANGES，保持单一口径；test/turncost.test.mjs 内置
 * 两者逐点对照。
 *
 * 以下价目与轮次费用逻辑自 MyDsh 版 dsh-plugin-better-session 移植
 * （2026-10 抓取的官方价目）。
 */


const BJ_OFFSET_MS = 8 * 3_600_000

/** 法定节假日（北京日历日）集合；展开口径与 Host 半一致。 */
const HOLIDAYS = (() => {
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
function isPeakTime(ms) {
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
// 官方价目与路由选择（自 MyDsh 版移植）
// ---------------------------------------------------------------------------

/** DeepSeek 官方价目（CNY / 百万 tokens）：缓存命中 / 缓存未命中 / 输出。 */
const PRICING = {
  'deepseek-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-flash-vision-exp': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4.1-flash': {
    peak: { hit: 0.04, miss: 2, output: 8 },
    offPeak: { hit: 0.02, miss: 1, output: 4 },
  },
  'deepseek-v4-pro': {
    peak: { hit: 0.3, miss: 9, output: 27 },
    offPeak: { hit: 0.15, miss: 4.5, output: 13.5 },
  },
}

/** 只对官方两个 provider 出人民币估算；第三方（含 trae 网关）不显示费用。 */
const OFFICIAL_PROVIDERS = new Set(['deepseek-account', 'deepseek-official'])

function pricingFor(model) {
  if (typeof model !== 'string') return null
  return PRICING[model.toLowerCase()] || null
}

function routeIsOfficial(route) {
  return route !== null && typeof route === 'object' && OFFICIAL_PROVIDERS.has(route.provider)
}

/**
 * 挑出轮次用量对应的计费路由：最后一条官方路由生效；跨路由重试按近似计。
 * @param {object | undefined} usage TurnTokenUsage。
 * @param {{provider?: string, model?: string} | undefined} fallback 助手 provider 元数据。
 * @returns {{route: object, approximate: boolean} | null}
 */
function chooseRoute(usage, fallback) {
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
function displayRoute(usage, fallback) {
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
 * @returns {{amount: number, table: object, model: string, approximate: boolean} | null}
 */
function computeTurnCost(usage, route, peak) {
  if (!usage || !routeIsOfficial(route)) return null
  const pricing = pricingFor(route.model)
  if (pricing === null) return null
  const table = peak ? pricing.peak : pricing.offPeak
  const hit = Math.max(0, Number(usage.cacheReadTokens) || 0)
  const miss = Math.max(0, Number(usage.uncachedInputTokens) || 0)
  const output = Math.max(0, Number(usage.outputTokens) || 0)
  const amount = (hit * table.hit + miss * table.miss + output * table.output) / 1000000
  return { amount, table, model: route.model, approximate: false }
}

/** 一轮的峰谷按轮次发生时间判断（起止均值），而不是按当前时间。 */
function turnPeak(turn) {
  const start = turn && turn.start ? turn.start.time : undefined
  const end = turn && turn.end ? turn.end.time : undefined
  if (Number.isFinite(start) && Number.isFinite(end)) return isPeakTime((start + end) / 2)
  if (Number.isFinite(start)) return isPeakTime(start)
  if (Number.isFinite(end)) return isPeakTime(end)
  return isPeakTime(Date.now())
}

// ---------------------------------------------------------------------------
// 格式化（自 MyDsh 版移植）
// ---------------------------------------------------------------------------

function pad(value) {
  return String(value).padStart(2, '0')
}

function pad3(value) {
  return String(value).padStart(3, '0')
}

/** 紧凑耗时：12.3s / 2m05s / 1h02m。 */
function formatDuration(ms) {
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
function formatCost(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value === 0) return '¥0.00'
  if (value < 0.0001) return '<¥0.0001'
  if (value < 0.01) return `¥${value.toFixed(4)}`
  if (value < 1) return `¥${value.toFixed(3)}`
  return `¥${value.toFixed(2)}`
}

/** Trae 积分两位小数（本 profile 暂无按轮数据源，函数保留备用）。 */
function formatCredits(amount) {
  const value = Number(amount)
  if (!Number.isFinite(value) || value < 0) return '—'
  return value.toFixed(2)
}

/** 本地绝对时钟 `YYYY-MM-DD HH:mm:ss.SSS`。 */
function formatAbsoluteClock(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad3(date.getMilliseconds())}`
}

/** 本地墙钟秒 `HH:mm:ss`（余额 tooltip 用）。 */
function formatClockTime(ms) {
  const value = Number(ms)
  if (!Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// ---------------------------------------------------------------------------
// 轮末刷新判定与快照查找（自 MyDsh 版移植）
// ---------------------------------------------------------------------------

/** 刚结束的轮次才触发余额刷新；页面加载前或很久以前结束的是历史轮。 */
function shouldRefreshOnTurnEnd(turnEnd, startedAt, now, windowMs = 15_000) {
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
function findTurnForMessage(snapshot, messageId) {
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
function findTurnTail(snapshot, turnNumber) {
  if (!snapshot || !snapshot.locations || typeof snapshot.locations.getTurn !== 'function') return null
  const keys = snapshot.locations.getTurn(turnNumber)
  if (!keys) return null
  for (const key of keys) {
    const node = snapshot.nodes.get(key)
    if (node && node.kind === 'turn-tail' && node.data && node.data.turn === turnNumber) return node
  }
  return null
}

/**
 * dsh-better-session —— Client 半（源码）
 *
 * 本文件是 client bundle 的"内体"：scripts/build.mjs 会把它包进
 * `window.__ModuleLoader__.load({ id, factory: (require) => { ... }})` 闭包外壳，
 * 生成 lib/client.js。模块格式为 CJS（factory 收到 require），外部化模块仅限：
 *   react / react/jsx-runtime / @deepseek-ai/dsh-client-ui-primitives
 * （浏览器端 require 解析自 __ModuleLoader__ 冻结模块表，与 node_modules 布局无关。）
 *
 * 注册三个官方槽位（前两个为 ui-model-selection 声明的增量面）：
 *   - conversation.input.model.options（list）：模型菜单根页追加"余额 + 峰谷"信息行；
 *   - conversation.composer.dock（list）：常驻计费 pill（官方 StatsPills 同排），
 *     点击可立即强制刷新余额；
 *   - conversation.chat.assistant-actions（list，ui-chat 声明）：轮末元信息
 *     （耗时 · 费用估算 + 提供方/模型落款 + 绝对时间），自 MyDsh 版移植。
 * 另有全局 DOM 增强层（MyDsh 版移植）：对话时间毫秒化 + 时钟/操作常驻、
 * 轮次分隔线、移除"已完成"标题下划线。
 * conversation.input.model.label（inline single）已由 @local/dsh-trae-companion
 * 注册，本插件不抢注；ModelLabel 组件保留备用（见 apply 内注释）。
 */
const j = require('react/jsx-runtime')
const react = require('react')
const primitives = require('@deepseek-ai/dsh-client-ui-primitives')

const { Tag } = primitives
const { useSyncExternalStore, useEffect } = react

const PLUGIN_ID = 'dsh-better-session'
const NS = 'better-session'
// 与 lib/meta.js 的 AGENT_STATE_ROUTE 一致；build.mjs 会校验两者一致。
const STATE_URL = '/plugins/better-session/state'
// 按轮积分：Host 代理 TraeProvider 网关的 /api/usage/turn（窗口口径）。
const TRAE_USAGE_URL = '/plugins/better-session/trae-usage'
// 网关模型显示名代理（轮末落款用目录名代替 model id）。
const TRAE_CATALOG_URL = '/plugins/better-session/trae-catalog'

const REFRESH_MS = 60_000
const MIN_FETCH_GAP_MS = 20_000
// 峰谷判定 / 价目 / 计费 / 格式化等纯函数由 build.mjs 从 lib/meta.js +
// lib/turncost.js 内联进本 bundle（isPeakTime、PRICING、formatAbsoluteClock、
// findTurnForMessage 等），客户端源码不得重复定义这些名字。

// ---------------------------------------------------------------------------
// 样式（跟随 --dsw-alias-* 主题 token，不写裸色值）
// ---------------------------------------------------------------------------
const CSS_TEXT = `
.btrs-inline{display:inline-flex;align-items:center;gap:3px;min-width:0;max-width:100%}
.btrs-inline-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.btrs-badge-tag,.btrs-balance-tag,.btrs-tag{flex:none;font-size:11px;line-height:14px}
.btrs-balance-tag{font-variant-numeric:tabular-nums}
.btrs-row{display:flex;flex-direction:column;gap:4px;padding:6px 12px 8px;margin-top:4px;border-top:1px solid var(--dsw-alias-border-l1);font-size:12px;color:var(--dsw-alias-label-secondary)}
.btrs-line{display:flex;align-items:center;gap:6px;min-width:0}
.btrs-label{flex:none}
.btrs-value{flex:none;color:var(--dsw-alias-label-primary);font-weight:500;font-variant-numeric:tabular-nums}
.btrs-muted{flex:none}
.btrs-status{display:block;padding:2px 0}
/* composer.dock 计费 pill：对齐官方 StatsPills 的读数形态（字号/行高/色阶同源） */
.btrs-dock-anchor{display:inline-flex;min-width:0;font-size:calc(var(--dsh-content-font-size-secondary, 13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary, 0px))}
.btrs-dock-pill{display:inline-flex;align-items:center;gap:6px;box-sizing:border-box;max-width:100%;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm, 4px);color:var(--dsw-alias-label-tertiary, #888);font:inherit;font-variant-numeric:tabular-nums;line-height:inherit;white-space:nowrap}
.btrs-dock-value{min-width:0;overflow:hidden;text-overflow:ellipsis}
/* 峰谷单字徽标：当 icon 用（dock pill 与菜单信息行共用） */
.btrs-phase{display:inline-flex;align-items:center;justify-content:center;box-sizing:border-box;width:16px;height:16px;flex:none;border-radius:4px;font-size:11px;font-weight:500;line-height:1}
.btrs-phase-peak{color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb, var(--dsw-alias-state-warn-primary) 14%, transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-warn-primary) 38%, transparent)}
.btrs-phase-valley{color:var(--dsw-alias-state-success-primary);background:color-mix(in srgb, var(--dsw-alias-state-success-primary) 14%, transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-success-primary) 38%, transparent)}
/* —— 以下自 MyDsh 版 better-session 移植 —— */
/* 轮末元信息（耗时 · 费用 + 落款），渲染在官方操作行 copy 与 branch 之间 */
.btrs-turn-meta{display:flex;align-items:flex-start;gap:10px;flex:1 1 auto;min-width:0;margin-left:8px;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.btrs-turn-meta-line{display:inline-flex;align-items:center;gap:6px;flex:none;line-height:calc(28px + var(--dsh-content-font-delta,0px))}
.btrs-turn-signature{display:flex;flex-direction:column;align-items:flex-end;min-width:0;margin-left:auto;text-align:right}
.btrs-turn-route{line-height:calc(28px + var(--dsh-content-font-delta,0px));max-width:28em;overflow:hidden;text-overflow:ellipsis}
.btrs-turn-time{line-height:calc(24px + var(--dsh-content-font-delta,0px));font-variant-numeric:tabular-nums}
/* 带轮末元信息的行：抬高行高并隐藏核心紧凑时钟（绝对时间由元信息自行渲染） */
[data-clock="end"][data-btrs-signed]{height:auto!important;min-height:calc(28px + var(--dsh-content-font-delta,0px));align-items:flex-start!important}
[data-clock="end"][data-btrs-signed]>span:last-child>span:last-child{display:none!important}
.btrs-turn-meta-sep{opacity:.55}
.btrs-turn-session{font-variant-numeric:tabular-nums}
.btrs-turn-meta-cost{font-variant-numeric:tabular-nums}
/* 时钟与操作按钮常驻（覆盖核心按新旧程度的 hover 显隐；MyDsh 版行为） */
[data-turn-tail] [data-clock="end"]{opacity:1!important;transition:none!important}
[data-turn-tail] [data-clock="end"]>*{opacity:1!important;transition:none!important}
[data-chat-flow-kind="user"] [data-clock="start"],
[data-chat-flow-kind="steering"] [data-clock="start"]{opacity:1!important;transition:none!important}
/* 轮次分隔线：每轮之间一条细线；仅当轮尾是流程末行（其后无任何流程内容：
 * 下一轮行 / RunningStatus / 排队气泡）时才不出线，避免会话末尾多一条尾线，
 * 同时保证进行中的新轮次与上一轮之间也有分割线 */
[data-chat-flow-kind="turn-tail"]{border-bottom:1px solid var(--dsw-alias-border-l2);padding-bottom:18px;margin-bottom:10px}
[data-chat-flow-kind="turn-tail"]:not(:has(~ [data-chat-flow-kind])):not(:has(~ [data-chat-running])):not(:has(~ [data-pending-steering])):not(:has(~ [data-submission-echo])){border-bottom:none;padding-bottom:0;margin-bottom:0}
/* 轮次过程标题（已完成 / Completed）下方不再画线 */
button[data-turn-process]{border-bottom:none!important}
/* pill 可点击强制刷新：焦点环与加载环（对齐 MyDsh 版余额位的交互） */
.btrs-dock-pill[data-clickable]{cursor:pointer}
.btrs-dock-pill[data-clickable]:hover{color:var(--dsw-alias-label-secondary, #555)}
.btrs-dock-pill[data-clickable]:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.btrs-dock-pill[data-refreshing="true"] .btrs-dock-value{color:var(--dsw-alias-label-tertiary, #888)}
.btrs-spinner{width:10px;height:10px;flex:none;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l4);border-top-color:var(--dsw-alias-label-secondary);animation:btrs-spin .8s linear infinite}
@keyframes btrs-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.btrs-spinner{animation:btrs-fade 1.2s ease-in-out infinite}}
@keyframes btrs-fade{50%{opacity:.35}}
`

function injectStyles() {
  if (typeof document === 'undefined') return
  const tagId = PLUGIN_ID + '/session.css'
  if (document.querySelector('style[data-plugin-css="' + tagId + '"]') !== null) return
  const tag = document.createElement('style')
  tag.dataset.plugin = PLUGIN_ID
  tag.dataset.pluginCss = tagId
  tag.textContent = CSS_TEXT
  document.head.appendChild(tag)
}

// ---------------------------------------------------------------------------
// 词典（zh / en；{param} 占位符由 locale 服务填充）
// ---------------------------------------------------------------------------
const zh = {
  'status.loading': '余额读取中…',
  'status.failed': '余额获取失败',
  'channel.api': 'API',
  'channel.account': '账户',
  'peak.tag': '峰',
  'valley.tag': '谷',
  'peak.title': '峰时',
  'valley.title': '谷时（空闲时段）',
  'balance.granted': '含赠金 {amount}',
  'row.tooltip': '高峰：北京时间周一至周五（法定节假日除外）9:00–12:00、14:00–18:00；其余时段（含周末与节假日）为谷时，谷价约为峰价一半。',
  'tooltip.channels': 'API 余额 {api} · 账户余额 {account}',
  'trigger.balancePeak': '{balance} 峰',
  'trigger.balanceValley': '{balance} 谷',
  // —— 以下自 MyDsh 版移植 ——
  'balance.updated': '更新于 {time}',
  'refresh': '点击刷新余额',
  'turn.duration': '耗时 {duration}',
  'turn.cost': '费用 {cost}',
  'turn.costUnavailable': '费用 —',
  'turn.costTip': 'DeepSeek 官方价估算：缓存命中 ¥{hit}/M，未命中 ¥{miss}/M，输出 ¥{output}/M（{period}）',
  'turn.costApprox': '本轮含多次模型请求，按最后一条路由单价估算。',
  'turn.usageUnavailable': '本轮用量不完整，无法估算费用',
  'turn.credits': '消耗 {credits}',
  'turn.creditsPending': '消耗 …',
  'turn.creditsUnavailable': '消耗 —',
  'turn.creditsTip': 'Trae 本轮积分用量（网关结算口径，结算延迟通常 1–8 秒）',
  'turn.creditsPendingTip': '正在读取本轮 Trae 积分…',
  'turn.creditsUnavailableTip': '本轮 Trae 积分暂不可用',
  'turn.sessionTotal': '本会话 {credits}',
  'turn.sessionTotalTip': '该会话全部轮次的网关结算积分（含标题生成等辅助调用）',
  'trae.remaining': '积分 {credits}',
  'trae.tooltip': 'Trae CN 剩余积分 {remaining}，已用 {used}',
  'trae.sessionUsed': '本会话已用 {credits} 积分（含辅助调用）',
  'trae.unavailable': 'Trae 积分暂不可用',
  'turn.routeTip': '提供方 / 模型',
  'turn.routeUnknown': '未知提供方 / 未知模型',
}
const en = {
  'status.loading': 'Loading balance…',
  'status.failed': 'Balance unavailable',
  'channel.api': 'API',
  'channel.account': 'Account',
  'peak.tag': 'P',
  'valley.tag': 'V',
  'peak.title': 'Peak hours',
  'valley.title': 'Off-peak hours',
  'balance.granted': 'incl. grant {amount}',
  'row.tooltip': 'Peak hours are 09:00–12:00 and 14:00–18:00 Beijing time, Monday to Friday except Chinese public holidays; all other hours are off-peak at about half price.',
  'tooltip.channels': 'API {api} · Account {account}',
  'trigger.balancePeak': '{balance} peak',
  'trigger.balanceValley': '{balance} off-peak',
  'balance.updated': 'Updated {time}',
  'refresh': 'Click to refresh balance',
  'turn.duration': 'Took {duration}',
  'turn.cost': 'Cost {cost}',
  'turn.costUnavailable': 'Cost —',
  'turn.costTip': 'Estimated from DeepSeek list prices: cache hit ¥{hit}/M, miss ¥{miss}/M, output ¥{output}/M ({period})',
  'turn.costApprox': 'This turn used multiple model requests; priced with the last route.',
  'turn.usageUnavailable': 'Turn usage is incomplete; cost cannot be estimated',
  'turn.credits': 'Used {credits}',
  'turn.creditsPending': 'Used …',
  'turn.creditsUnavailable': 'Used —',
  'turn.creditsTip': 'Trae credits for this turn (gateway settlement; typically 1–8s behind)',
  'turn.creditsPendingTip': 'Reading this turn’s Trae credits…',
  'turn.creditsUnavailableTip': 'Trae credits are unavailable for this turn',
  'turn.sessionTotal': 'Session {credits}',
  'turn.sessionTotalTip': 'Gateway-settled credits for the whole session (including auxiliary calls such as title generation)',
  'trae.remaining': '{credits} credits',
  'trae.tooltip': 'Trae CN remaining {remaining}, used {used}',
  'trae.sessionUsed': 'This session used {credits} credits (auxiliary calls included)',
  'trae.unavailable': 'Trae credits unavailable',
  'turn.routeTip': 'Provider / model',
  'turn.routeUnknown': 'Unknown provider / unknown model',
}

// ---------------------------------------------------------------------------
// 共享数据 store：模块级单例，多个挂载点（触发器徽标 / 菜单信息行）共用一份轮询。
// useSyncExternalStore 要求快照引用稳定：只在 publish 时整体替换。
// ---------------------------------------------------------------------------
let snapshot = null
const listeners = new Set()
let pollTimer = null
let boundaryTimer = null
let inFlight = false
let lastFetchAt = 0
// 轮末刷新（自 MyDsh 版移植）：刚结束的轮次在 500ms 防抖后强制拉一次余额。
const TURN_END_REFRESH_WINDOW_MS = 15_000
const TURN_END_DEBOUNCE_MS = 500
let turnEndTimer = null
let lastTurnEndKey = null
// 插件挂载时刻：之前的轮末是历史轮，不触发刷新。
const startedAt = Date.now()

function getSnapshot() { return snapshot }

function subscribe(fn) {
  listeners.add(fn)
  startPolling()
  void refresh(false)
  return () => {
    listeners.delete(fn)
    if (listeners.size === 0) stopPolling()
  }
}

function publish(next) {
  snapshot = next
  scheduleBoundary(next && next.peak ? next.peak.nextChangeAt : null)
  for (const fn of Array.from(listeners)) fn()
}

function startPolling() {
  if (pollTimer !== null) return
  pollTimer = setInterval(() => { void refresh(false) }, REFRESH_MS)
}

function stopPolling() {
  if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null }
  if (boundaryTimer !== null) { clearTimeout(boundaryTimer); boundaryTimer = null }
  if (turnEndTimer !== null) { clearTimeout(turnEndTimer); turnEndTimer = null }
}

/**
 * 轮末元信息观测到新结束的轮次时调用：去重 + 时间窗判定后，防抖强制刷新。
 * @param {number} turnNumber 轮号。
 * @param {number} endTime 轮结束时间（epoch ms）。
 */
function notifyTurnEnd(turnNumber, endTime) {
  if (!Number.isFinite(turnNumber) || !Number.isFinite(endTime)) return
  if (!shouldRefreshOnTurnEnd(endTime, startedAt, Date.now(), TURN_END_REFRESH_WINDOW_MS)) return
  const key = `${turnNumber}:${endTime}`
  if (lastTurnEndKey === key) return
  lastTurnEndKey = key
  if (turnEndTimer !== null) clearTimeout(turnEndTimer)
  turnEndTimer = setTimeout(() => { turnEndTimer = null; void refresh(true) }, TURN_END_DEBOUNCE_MS)
}

/** 峰谷切换时刻到点自动翻面：比轮询更准，切换后 1.5s 内拉新状态。 */
function scheduleBoundary(nextChangeAt) {
  if (boundaryTimer !== null) { clearTimeout(boundaryTimer); boundaryTimer = null }
  if (typeof nextChangeAt !== 'number' || !Number.isFinite(nextChangeAt)) return
  const delay = nextChangeAt - Date.now() + 1500
  if (delay <= 0 || delay > 2 ** 31 - 1) return
  boundaryTimer = setTimeout(() => { boundaryTimer = null; void refresh(true) }, delay)
}

async function refresh(force) {
  if (inFlight) {
    if (force) refresh.queuedForce = true // 进行中被强制请求：完成后补一次
    return
  }
  const now = Date.now()
  if (!force && now - lastFetchAt < MIN_FETCH_GAP_MS) return
  inFlight = true
  try {
    const res = await fetch(STATE_URL, { headers: { accept: 'application/json' } })
    if (!res.ok) throw new Error('HTTP ' + res.status)
    const data = await res.json()
    lastFetchAt = Date.now()
    publish(data && typeof data === 'object'
      ? { ...data, fetchedAt: Date.now() }
      : { ok: false, error: 'bad payload', fetchedAt: Date.now() })
  } catch (err) {
    lastFetchAt = Date.now()
    publish({ ok: false, error: String((err && err.message) || err).slice(0, 200), fetchedAt: Date.now() })
  } finally {
    inFlight = false
    if (refresh.queuedForce) { refresh.queuedForce = false; void refresh(true) }
  }
}

// ---------------------------------------------------------------------------
// 展示工具
// ---------------------------------------------------------------------------
const CURRENCY_SYMBOL = { CNY: '¥', USD: '$' }

function formatMoney(amount, currency) {
  const symbol = CURRENCY_SYMBOL[currency] || (currency + ' ')
  return symbol + Number(amount).toFixed(2)
}

/** 账号钱包：合并充值与赠金钱包，按主力币种（优先 CNY）合计。 */
function accountChannel(account) {
  const normal = Array.isArray(account.wallets) ? account.wallets : []
  const bonus = Array.isArray(account.bonusWallets) ? account.bonusWallets : []
  const all = normal.concat(bonus)
  if (all.length === 0) return null
  const currency = all.some((w) => w.currency === 'CNY') ? 'CNY' : all[0].currency
  const amount = all.filter((w) => w.currency === currency).reduce((sum, w) => sum + Number(w.balance || 0), 0)
  const granted = bonus.filter((w) => w.currency === currency).reduce((sum, w) => sum + Number(w.balance || 0), 0)
  return { amount, currency, granted }
}

function channelFor(providerId, state) {
  if (providerId === 'deepseek-official') {
    const api = state.api
    return api && api.ok ? { amount: api.totalBalance, currency: api.currency } : null
  }
  if (providerId === 'deepseek-account') {
    const account = state.account
    return account && account.ok ? accountChannel(account) : null
  }
  return null
}

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

/** 菜单信息行：每个可用渠道一行「渠道 余额 [峰/谷徽标] 含赠金」。 */
function channelLine(t, state, label, amount, currency, granted) {
  const peak = state.peak || null
  const isPeak = !!(peak && peak.isPeak)
  return j.jsxs('div', { className: 'btrs-line', children: [
    j.jsx('span', { className: 'btrs-label', children: label }),
    j.jsx('span', { className: 'btrs-value', children: formatMoney(amount, currency) }),
    j.jsx('span', {
      className: isPeak ? 'btrs-phase btrs-phase-peak' : 'btrs-phase btrs-phase-valley',
      title: isPeak ? t('peak.title') : t('valley.title'),
      children: isPeak ? t('peak.tag') : t('valley.tag'),
    }),
    granted > 0 ? j.jsx('span', { className: 'btrs-muted', children: t('balance.granted', { amount: formatMoney(granted, currency) }) }) : null,
  ] })
}

function BalanceRow(props) {
  const { t } = props
  const state = useSyncExternalStore(subscribe, getSnapshot)
  // 菜单每次打开都会重新挂载本行：挂载时补一次"过期才拉"的刷新。
  useEffect(() => { void refresh(false) }, [])
  if (!state) {
    return j.jsx('div', { className: 'btrs-row', children: j.jsx('span', { className: 'btrs-status', children: t('status.loading') }) })
  }
  if (state.ok === false) {
    return j.jsx('div', { className: 'btrs-row', title: state.error || undefined, children: j.jsx('span', { className: 'btrs-status', children: t('status.failed') }) })
  }
  const lines = []
  const api = state.api && state.api.ok ? state.api : null
  const account = state.account && state.account.ok ? accountChannel(state.account) : null
  if (api) lines.push(channelLine(t, state, t('channel.api'), api.totalBalance, api.currency, Number(api.grantedBalance) || 0))
  if (account) lines.push(channelLine(t, state, t('channel.account'), account.amount, account.currency, account.granted))
  if (lines.length === 0) return null // 无任何 DeepSeek 渠道：不出行，保持菜单干净
  return j.jsx('div', { className: 'btrs-row', title: t('row.tooltip'), children: lines })
}

// 点击刷新的加载环最短停留时间：金额不变时点击反馈也不能一闪而过（MyDsh 版口径）。
const MANUAL_SPINNER_MIN_MS = 450

/**
 * composer.dock 常驻计费 pill：排在官方 StatsPills（活动/用量）之后，
 * 形态对齐官方读数 pill（静态 span、tertiary 色阶、tabular-nums）。
 * 单渠道优先展示：API 余额优先，其次账户钱包；悬停给完整口径（含另一渠道余额）
 * 与最近更新时间。点击 / Enter / Space 立即强制刷新一次（MyDsh 版交互移植）。
 */
/** 模型目录显示名：整页只拉一次，失败静默回退 model id。 */
let traeCatalogPromise = null
function loadTraeCatalog() {
  if (traeCatalogPromise === null) {
    traeCatalogPromise = fetch(TRAE_CATALOG_URL, { headers: { Accept: 'application/json' } })
      .then((response) => response.json())
      .then((body) => (body && body.ok === true
        ? { provider: typeof body.provider === 'string' ? body.provider : 'Trae CN', models: body.models || {} }
        : null))
      .catch(() => null)
  }
  return traeCatalogPromise
}

/** 当前会话选中的 provider（来自 model-selection 的每会话目录）；不可用时返回 null。 */
let clientContext = null
const EMPTY_DIRECTORY_STATE = { current: null }
const NOOP_UNSUBSCRIBE = () => {}
/** 懒取服务：apply 时模型选择服务可能尚未注册，渲染时再解析。 */
function modelDirectoryResolver() {
  if (clientContext === null) return null
  try {
    if (typeof clientContext.get === 'function') {
      const service = clientContext.get('modelDirectories')
      if (service) return service
    }
    return clientContext.modelDirectories ?? null
  } catch {
    return null
  }
}
function useCurrentProviderId(sessionId) {
  const resolver = modelDirectoryResolver()
  const directory = react.useMemo(() => {
    if (resolver === null || typeof sessionId !== 'string' || sessionId === '') return null
    try {
      return resolver.directoryFor(sessionId)
    } catch {
      return null
    }
  }, [resolver, sessionId])
  const subscribe = react.useCallback(
    (onChange) => (directory === null ? NOOP_UNSUBSCRIBE : directory.store.subscribe(onChange)),
    [directory],
  )
  const getSnapshot = react.useCallback(
    () => (directory === null ? EMPTY_DIRECTORY_STATE : directory.store.getSnapshot()),
    [directory],
  )
  const state = react.useSyncExternalStore(subscribe, getSnapshot)
  return state && state.current && typeof state.current.provider === 'string' ? state.current.provider : null
}

/** 本会话累计积分（网关 session 口径，含标题生成等辅助调用）。 */
function useTraeSessionUsage(sessionId, enabled) {
  const [usage, setUsage] = react.useState(null)
  react.useEffect(() => {
    let alive = true
    if (!enabled || typeof sessionId !== 'string' || sessionId === '') {
      setUsage(null)
      return () => { alive = false }
    }
    const tick = async () => {
      try {
        const response = await fetch(`${TRAE_USAGE_URL}?session=${encodeURIComponent(sessionId)}`, {
          headers: { Accept: 'application/json' },
        })
        const body = await response.json()
        if (alive && body && body.ok === true) setUsage(body)
      } catch {
        // 读不到就保持上一次读数
      }
    }
    tick()
    const timer = setInterval(tick, 60_000)
    return () => { alive = false; clearInterval(timer) }
  }, [sessionId, enabled])
  return usage
}

function BalancePill(props) {
  const { t } = props
  const state = useSyncExternalStore(subscribe, getSnapshot)
  const providerId = useCurrentProviderId(props.sessionId)
  const traeUsage = useTraeSessionUsage(props.sessionId, providerId === 'trae')
  const [manualPending, setManualPending] = react.useState(0)
  const manualTimers = react.useRef(new Set())
  useEffect(() => () => {
    for (const timer of manualTimers.current) clearTimeout(timer)
    manualTimers.current.clear()
  }, [])
  if (!state || state.ok === false) return null // 常驻行保持安静：首载/失败不出 pill
  const api = state.api && state.api.ok ? state.api : null
  const account = state.account && state.account.ok ? accountChannel(state.account) : null
  const channel = api
    ? { amount: api.totalBalance, currency: api.currency }
    : account
      ? { amount: account.amount, currency: account.currency }
      : null
  if (!channel && providerId !== 'trae') return null
  const peak = state.peak || null
  const isPeak = !!(peak && peak.isPeak)
  let tooltip = t('row.tooltip')
  const apiTotal = api ? formatMoney(api.totalBalance, api.currency) : null
  const accountTotal = account ? formatMoney(account.amount, account.currency) : null
  if (apiTotal && accountTotal) {
    tooltip = t('tooltip.channels', { api: apiTotal, account: accountTotal }) + '\n' + tooltip
  }
  if (state.fetchedAt) {
    tooltip = tooltip + '\n' + t('balance.updated', { time: formatClockTime(state.fetchedAt) })
  }
  tooltip = (tooltip ? tooltip + '\n' : '') + t('refresh')
  /** 强制刷新 + 最短加载环停留，保证点击反馈可见。 */
  const manualRefresh = () => {
    setManualPending((count) => count + 1)
    const startedAt = Date.now()
    Promise.resolve(refresh(true))
      .catch(() => {})
      .finally(() => {
        const wait = MANUAL_SPINNER_MIN_MS - (Date.now() - startedAt)
        const done = () => setManualPending((count) => Math.max(0, count - 1))
        if (wait <= 0) { done(); return }
        const timer = setTimeout(() => {
          manualTimers.current.delete(timer)
          done()
        }, wait)
        manualTimers.current.add(timer)
      })
  }
  const refreshing = manualPending > 0
  if (providerId === 'trae') {
    const trae = state.trae && state.trae.ok ? state.trae : null
    const remaining = trae ? formatCredits(trae.remaining) : '—'
    let traeTooltip = trae
      ? t('trae.tooltip', { remaining, used: formatCredits(trae.used) })
      : t('trae.unavailable')
    if (traeUsage && typeof traeUsage.credits === 'number') {
      traeTooltip += '\n' + t('trae.sessionUsed', { credits: formatCredits(traeUsage.credits) })
    }
    traeTooltip += '\n' + t('refresh')
    return j.jsx('span', {
      className: 'btrs-dock-anchor',
      title: traeTooltip,
      role: 'button',
      tabIndex: 0,
      'aria-label': t('refresh'),
      onClick: manualRefresh,
      onKeyDown: (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        manualRefresh()
      },
      children: j.jsxs('span', {
        className: 'btrs-dock-pill',
        'data-clickable': '',
        'data-refreshing': refreshing ? 'true' : undefined,
       children: [
          j.jsx('span', { className: 'btrs-dock-value', children: t('trae.remaining', { credits: remaining }) }),
          refreshing ? j.jsx('span', { className: 'btrs-spinner', 'aria-hidden': 'true' }) : null,
        ],
      }),
    })
  }
  return j.jsx('span', {
    className: 'btrs-dock-anchor',
    title: tooltip,
    role: 'button',
    tabIndex: 0,
    'aria-label': t('refresh'),
    onClick: manualRefresh,
    onKeyDown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      manualRefresh()
    },
    children: j.jsxs('span', {
      className: 'btrs-dock-pill',
      'data-clickable': '',
      'data-refreshing': refreshing ? 'true' : undefined,
      children: [
        j.jsx('span', { className: 'btrs-dock-value', children: formatMoney(channel.amount, channel.currency) }),
        refreshing
          ? j.jsx('span', { className: 'btrs-spinner', 'aria-hidden': 'true' })
          : j.jsx('span', {
            className: isPeak ? 'btrs-phase btrs-phase-peak' : 'btrs-phase btrs-phase-valley',
            title: isPeak ? t('peak.title') : t('valley.title'),
            children: isPeak ? t('peak.tag') : t('valley.tag'),
          }),
      ],
    }),
  })
}

// ---------------------------------------------------------------------------
// 绝对时钟（自 MyDsh 版移植）：对话内时间统一为 YYYY-MM-DD HH:mm:ss.SSS
// ---------------------------------------------------------------------------

/**
 * React 把 Fiber 指针挂在宿主 DOM 节点的随机 `__reactFiber$…` 键下。
 * 从时钟 span 向上走到 MessageIconActions，读取原始事件时间，
 * 保证秒/毫秒精确而不是从紧凑标签重新解析。
 */
function reactEventTime(node) {
  let fiber = null
  for (const key of Object.getOwnPropertyNames(node)) {
    if (key.startsWith('__reactFiber$')) { fiber = node[key]; break }
  }
  for (let depth = 0; fiber !== null && fiber !== undefined && depth < 40; depth += 1) {
    const props = fiber.memoizedProps
    if (props && typeof props.time === 'number' && (props.clock === 'start' || props.clock === 'end')) return props.time
    fiber = fiber.return
  }
  return null
}

/**
 * 收集需要改写的时钟元素。
 *  - [data-clock="start"]：第一个子元素即时钟 span（用户/steering 行）；
 *  - [data-clock="end"]：末子元素是 endInfo（可能还装着官方用量 pill），
 *    只改写其中末尾的纯文本时钟 span，避免破坏用量面板；
 *  - [data-turn-trigger] time[datetime]：轮次触发器行。
 */
function clockElements(root) {
  const elements = new Set()
  const isPlainClockSpan = (el) => el !== null && el !== undefined && el.tagName === 'SPAN'
    && el.firstElementChild === null
    && el.getAttributeNames().every((name) => name === 'class')
  for (const clock of root.querySelectorAll('[data-clock="start"]')) {
    const span = clock.firstElementChild
    if (isPlainClockSpan(span)) elements.add(span)
  }
  for (const clock of root.querySelectorAll('[data-clock="end"]')) {
    const info = clock.lastElementChild
    if (info === null || info.tagName !== 'SPAN') continue
    const inner = info.lastElementChild
    if (isPlainClockSpan(inner)) elements.add(inner)
  }
  for (const time of root.querySelectorAll('[data-turn-trigger] time[datetime]')) elements.add(time)
  return elements
}

/** 就地改写紧凑时间标签为绝对格式；无关转写文本不动。 */
function applyAbsoluteClocks(document) {
  for (const element of clockElements(document)) {
    let time = reactEventTime(element)
    if (time === null) {
      const raw = element.getAttribute('datetime')
      time = raw === null ? null : Date.parse(raw)
    }
    if (time === null) continue
    const text = formatAbsoluteClock(time)
    if (text !== '' && element.textContent !== text) element.textContent = text
  }
}

function touchesClock(record) {
  const target = record.target
  const element = target.nodeType === 1 ? target : target.parentElement
  if (element !== null && element !== undefined
    && (element.closest('[data-clock]') !== null || element.closest('[data-turn-trigger]') !== null)) return true
  if (record.type !== 'childList') return false
  for (const node of record.addedNodes) {
    if (node.nodeType !== 1) continue
    if (node.matches('[data-clock], [data-turn-trigger]')
      || node.querySelector('[data-clock], [data-turn-trigger]') !== null) return true
  }
  return false
}

/** 核心重渲染会恢复紧凑标签：MutationObserver 自动重新校正。 */
function installAbsoluteClocks() {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || document.body === null) return () => {}
  let queued = false
  const schedule = () => {
    if (queued) return
    queued = true
    const flush = () => { queued = false; applyAbsoluteClocks(document) }
    if (typeof queueMicrotask === 'function') queueMicrotask(flush)
    else setTimeout(flush, 0)
  }
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (touchesClock(record)) { schedule(); return }
    }
  })
  observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  applyAbsoluteClocks(document)
  return () => observer.disconnect()
}

// ---------------------------------------------------------------------------
// 轮末元信息（自 MyDsh 版移植）：耗时 · 费用估算 + 提供方/模型落款 + 绝对时间
// ---------------------------------------------------------------------------

/**
 * 按轮积分读取（trae 路由）：轮末读取网关按窗口归集的积分。
 * 结算可能滞后数秒，pending 时轮询；超时、未结算或网关不可用返回 unavailable——不显示 0。
 * @param {boolean} enabled 是否 trae 路由
 * @param {number|undefined} start 轮次开始（epoch ms）
 * @param {number|undefined} end 轮次结束（epoch ms）
 */
function useTurnCredits(enabled, start, end) {
  const [state, setState] = react.useState({ status: 'idle', credits: 0 })
  react.useEffect(() => {
    let alive = true
    let timer = null
    if (!enabled || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
      setState({ status: 'idle', credits: 0 })
      return () => { alive = false }
    }
    setState({ status: 'pending', credits: 0 })
    // marginMs=0：DSH 的轮次窗口已完整包住该轮的全部网关请求，放宽边缘会把相邻轮次算进来。
    const url = `${TRAE_USAGE_URL}?start=${Math.floor(start)}&end=${Math.ceil(end)}&marginMs=0`
    let attempts = 0
    const poll = async () => {
      attempts += 1
      let next = true
      try {
        const response = await fetch(url, { headers: { Accept: 'application/json' } })
        const body = await response.json()
        if (!alive) return
        if (!body || body.ok !== true) {
          setState({ status: 'unavailable', credits: 0 })
          next = false
        } else if (typeof body.requests === 'number' && body.requests > 0 && body.unsettled === 0
          && body.pending !== true && typeof body.credits === 'number') {
          setState({ status: 'ready', credits: body.credits })
          next = false
        } else if (attempts >= 12) {
          setState({ status: 'unavailable', credits: 0 })
          next = false
        } else {
          setState({ status: 'pending', credits: 0 })
        }
      } catch {
        if (!alive) return
        setState({ status: 'unavailable', credits: 0 })
        next = false
      }
      if (next && alive) timer = setTimeout(poll, 1200)
    }
    timer = setTimeout(poll, 500)
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [enabled, start, end])
  return state
}

/**
 * 创建轮末元信息组件。渲染在官方操作行 copy 与 branch 之间（list 条目）。
 * 费用只对官方两渠道（deepseek-official / deepseek-account）按官方价目估算；
 * trae 路由改读网关按轮积分（/plugins/better-session/trae-usage）；其余路由显示 `费用 —`。
 * @param {Function} t 词典函数。
 * @param {Function} onTurnEnd 轮末回调（触发余额强制刷新）。
 * @param {number} mountAt 插件挂载时刻（历史轮判定基准）。
 */
/** 本会话累计积分（仅在最新一轮读取；网关 session 口径，含辅助调用）。 */
function useTraeSessionTotal(enabled, sessionId) {
  const [state, setState] = react.useState({ status: 'idle', credits: 0 })
  react.useEffect(() => {
    let alive = true
    let timer = null
    if (!enabled || typeof sessionId !== 'string' || sessionId === '') {
      setState({ status: 'idle', credits: 0 })
      return () => { alive = false }
    }
    let attempts = 0
    const poll = async () => {
      attempts += 1
      let next = true
      try {
        const response = await fetch(`${TRAE_USAGE_URL}?session=${encodeURIComponent(sessionId)}`, {
          headers: { Accept: 'application/json' },
        })
        const body = await response.json()
        if (!alive) return
        if (body && body.ok === true && body.pending !== true) {
          setState({ status: 'ready', credits: typeof body.credits === 'number' ? body.credits : 0 })
          next = false
        } else if (attempts >= 10) {
          setState({ status: 'unavailable', credits: 0 })
          next = false
        } else {
          setState({ status: 'pending', credits: 0 })
        }
      } catch {
        if (!alive) return
        setState({ status: 'unavailable', credits: 0 })
        next = false
      }
      if (next && alive) timer = setTimeout(poll, 1500)
    }
    timer = setTimeout(poll, 800)
    return () => { alive = false; if (timer) clearTimeout(timer) }
  }, [enabled, sessionId])
  return state
}

function createTurnMeta(t, onTurnEnd, mountAt) {
  function TurnMeta({ messageId, useChat, sessionId }) {
    const metaRef = react.useRef(null)
    const turn = useChat((snapshot) => findTurnForMessage(snapshot, messageId))
    const usage = useChat((snapshot) => {
      if (turn === null || turn === undefined) return undefined
      const tail = findTurnTail(snapshot, turn.turn)
      return tail && tail.data ? tail.data.tokenUsage : undefined
    })
    const fallbackRoute = useChat((snapshot) => {
      for (const node of snapshot.nodes.values()) {
        if (node.kind !== 'assistant-step' || !node.data) continue
        const finalNode = node.data.finalNode
        if (!finalNode || finalNode.messageId !== messageId) continue
        return finalNode.providerMetadata || node.data.providerMetadata || null
      }
      return null
    })
    const closingTime = useChat((snapshot) => {
      if (turn === null || turn === undefined) return undefined
      const tail = findTurnTail(snapshot, turn.turn)
      return tail && tail.data && tail.data.closing ? tail.data.closing.time : undefined
    })
    const routeForCost = displayRoute(usage, fallbackRoute)
    const traeRoute = routeForCost !== null && routeForCost.provider === 'trae'
    const turnStart = turn && turn.start ? turn.start.time : undefined
    const turnFinish = turn && turn.end ? turn.end.time : undefined
    const traeCredits = useTurnCredits(traeRoute, turnStart, turnFinish)
    const latestTurn = useChat((snapshot) => {
      let max = -1
      for (const node of snapshot.nodes.values()) {
        if (!node) continue
        // 轮号在 node.data.turn（assistant 等业务载荷）或 node.location.turn 上
        const dataTurn = node.data && typeof node.data.turn === 'number' ? node.data.turn : -1
        const locationTurn = node.location && typeof node.location.turn === 'number' ? node.location.turn : -1
        if (dataTurn > max) max = dataTurn
        if (locationTurn > max) max = locationTurn
      }
      return max
    })
    const isLatestTurn = turn !== null && turn !== undefined && turn.turn === latestTurn
    const [traeCatalog, setTraeCatalog] = react.useState(null)
    react.useEffect(() => {
      let alive = true
      if (!traeRoute) return () => { alive = false }
      loadTraeCatalog().then((value) => { if (alive) setTraeCatalog(value) })
      return () => { alive = false }
    }, [traeRoute])
    const sessionTotal = useTraeSessionTotal(traeRoute && isLatestTurn, sessionId)
    const hasTurn = turn !== null && turn !== undefined
    const turnEnd = turn && turn.end && Number.isFinite(turn.end.time) ? turn.end.time : undefined
    const observedEnd = react.useRef(Number.isFinite(turnEnd) && turnEnd < mountAt)
    // 新结束的轮次：去重 + 时间窗判定后触发一次余额强制刷新（MyDsh 版行为）。
    react.useEffect(() => {
      if (!turn || !Number.isFinite(turnEnd)) return
      if (observedEnd.current) return
      observedEnd.current = true
      if (!shouldRefreshOnTurnEnd(turnEnd, mountAt, Date.now())) return
      onTurnEnd(turn.turn, turnEnd)
    }, [onTurnEnd, mountAt, turn, turnEnd])
    // 带元信息的行标记 data-btrs-signed：抬高行高并隐藏核心紧凑时钟。
    react.useLayoutEffect(() => {
      const node = metaRef.current
      if (node === null) return
      const row = node.closest('[data-clock="end"]')
      if (row === null) return
      row.dataset.btrsSigned = 'true'
      return () => { delete row.dataset.btrsSigned }
    }, [messageId, hasTurn])
    if (!turn) return null
    const start = turnStart
    const end = turnFinish
    if (!Number.isFinite(start) || !Number.isFinite(end)) return null
    const messageTime = Number.isFinite(closingTime) ? closingTime : end
    const durationMs = Math.max(0, end - start)
    const peak = turnPeak(turn)
    const routeInfo = chooseRoute(usage, fallbackRoute)
    const cost = routeInfo === null ? null : computeTurnCost(usage, routeInfo.route, peak)
    if (cost !== null) cost.approximate = routeInfo.approximate
    const route = routeForCost
    const routeLabel = route === null
      ? t('turn.routeUnknown')
      : route.provider === 'trae'
        ? `${(traeCatalog && traeCatalog.provider) || 'Trae CN'} / ${(traeCatalog && traeCatalog.models && traeCatalog.models[route.model]) || route.model}`
        : `${route.provider} / ${route.model}`
    const timeLabel = formatAbsoluteClock(messageTime)
    const periodLabel = peak ? t('peak.tag') : t('valley.tag')
    const costText = traeRoute
      ? traeCredits.status === 'ready'
        ? t('turn.credits', { credits: formatCredits(traeCredits.credits) })
        : traeCredits.status === 'unavailable'
          ? t('turn.creditsUnavailable')
          : t('turn.creditsPending')
      : cost === null ? t('turn.costUnavailable') : t('turn.cost', { cost: formatCost(cost.amount) })
    const children = [
      react.createElement('span', { key: 'line', className: 'btrs-turn-meta-line' }, [
        react.createElement('span', { key: 'duration' }, t('turn.duration', { duration: formatDuration(durationMs) })),
        react.createElement('span', { key: 'sep', className: 'btrs-turn-meta-sep', 'aria-hidden': 'true' }, '·'),
        react.createElement('span', { key: 'cost', className: 'btrs-turn-meta-cost' }, costText),
        ...(traeRoute && isLatestTurn && sessionTotal.status === 'ready' ? [
          react.createElement('span', { key: 'sep2', className: 'btrs-turn-meta-sep', 'aria-hidden': 'true' }, '·'),
          react.createElement('span', {
            key: 'session',
            className: 'btrs-turn-session',
            title: t('turn.sessionTotalTip'),
          }, t('turn.sessionTotal', { credits: formatCredits(sessionTotal.credits) })),
        ] : []),
      ]),
      react.createElement('span', { key: 'signature', className: 'btrs-turn-signature' }, [
        react.createElement('span', { key: 'route', className: 'btrs-turn-route', title: t('turn.routeTip') }, routeLabel),
        timeLabel === '' ? null : react.createElement('time', {
          key: 'time',
          className: 'btrs-turn-time',
          dateTime: new Date(messageTime).toISOString(),
        }, timeLabel),
      ]),
    ]
    let title
    if (traeRoute) {
      title = traeCredits.status === 'ready'
        ? t('turn.creditsTip')
        : traeCredits.status === 'unavailable' ? t('turn.creditsUnavailableTip') : t('turn.creditsPendingTip')
    } else if (cost !== null) {
      title = t('turn.costTip', {
        hit: cost.table.hit,
        miss: cost.table.miss,
        output: cost.table.output,
        period: periodLabel,
      })
      if (cost.approximate) title += '\n' + t('turn.costApprox')
    } else {
      title = t('turn.usageUnavailable')
    }
    return react.createElement('span', {
      ref: metaRef,
      className: 'btrs-turn-meta',
      'data-btrs-turn-meta': true,
      'data-btrs-period': peak ? 'peak' : 'valley',
      'data-btrs-cost': traeRoute || cost === null ? '' : String(cost.amount),
      ...(traeRoute && traeCredits.status === 'ready' ? { 'data-btrs-credits': String(traeCredits.credits) } : {}),
      title,
      style: { order: 99 },
    }, children)
  }
  return TurnMeta
}

/**
 * 模型标签（trigger / menu / option 三个位置）。
 * 非 deepseek 渠道复刻官方 fallback；deepseek 渠道追加余额峰谷徽标（option 行除外，
 * 避免模型列表里每行都重复同一份渠道信息）。
 */
function ModelLabel(props) {
  const { provider, model, placement, resolveText, t } = props
  const state = useSyncExternalStore(subscribe, getSnapshot)
  const name = model && typeof model.name === 'string' ? model.name : ''
  const badge = model && model.badge
  const badgeNode = badge ? j.jsx(Tag, { tone: badge.tone, className: 'btrs-badge-tag', children: resolveText(badge.text) }) : null

  const providerId = provider && provider.id
  const isDeepseek = providerId === 'deepseek-official' || providerId === 'deepseek-account'
  let balanceNode = null
  if (isDeepseek && placement !== 'option' && state && state.ok !== false) {
    const channel = channelFor(providerId, state)
    if (channel) {
      const isPeak = !!(state.peak && state.peak.isPeak)
      balanceNode = j.jsx(Tag, {
        tone: isPeak ? 'warning' : 'success',
        className: 'btrs-balance-tag',
        children: t(isPeak ? 'trigger.balancePeak' : 'trigger.balanceValley', { balance: formatMoney(channel.amount, channel.currency) }),
      })
    }
  }

  // 无任何附加节点：与官方 fallback 完全一致——纯文本
  if (!badgeNode && !balanceNode) return name

  const nameNode = j.jsx('span', { className: 'btrs-inline-name', children: name })
  if (placement === 'trigger') {
    // 官方口径：trigger 的 badge 在名字前；余额徽标固定在名字后
    return j.jsxs('span', { className: 'btrs-inline', children: [badgeNode, nameNode, balanceNode] })
  }
  return j.jsxs('span', { className: 'btrs-inline', children: [nameNode, badgeNode, balanceNode] })
}

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
function apply(ctx) {
  try {
    injectStyles()
    // 供 composer pill 判断当前会话选中的 provider（model-selection 的每会话目录）。
    clientContext = ctx
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'better-session: dictionaries')

    /** 解析目录 badge 的 LocalizedText（字符串直用；译文按当前语言主子标签选，en 兜底）。 */
    const resolveText = (text) => {
      if (typeof text === 'string') return text
      if (text && typeof text === 'object') {
        const snap = ctx.locale.getLocale()
        const active = String((snap && snap.active) || '').toLowerCase()
        const primary = active.split('-')[0]
        const keys = Object.keys(text)
        return text[primary] ?? text[active] ?? text.en ?? (keys.length > 0 ? text[keys[0]] : '')
      }
      return ''
    }

    // 启动是 all-or-nothing：单个槽位注册失败绝不能拖垮整页，只降级为"功能缺失 + 明确日志"。
    const safeInject = (slot, options, Component) => {
      ctx.slots.inject(slot, () => {
        try {
          ctx.slots.register(options, Component)
        } catch (err) {
          console.error('[better-session] slot registration failed: ' + slot, err)
        }
      })
    }

    safeInject('conversation.input.model.options', {
      name: 'conversation.input.model.options',
      id: 'better-session-balance-row',
      order: 100,
      locale: NS,
      inject: () => ({}),
    }, BalanceRow)

    // 常驻读数：官方 StatsPills（activity order 0 / usage order 1）同排追加计费 pill。
    safeInject('conversation.composer.dock', {
      name: 'conversation.composer.dock',
      id: 'better-session-balance-pill',
      order: 2,
      locale: NS,
      inject: () => ({}),
    }, BalancePill)

    // —— MyDsh 版移植：全局时钟毫秒化 + 轮次分隔线/已完成下划线（CSS 层）——
    ctx.effect(() => installAbsoluteClocks(), 'better-session: absolute clocks')

    // 轮末元信息：耗时 · 费用估算 + 提供方/模型落款 + 绝对时间。
    // 词典用 ctx.locale.bind(NS) 就地绑定（该槽位 register options 无 locale 面）。
    const turnMetaT = ctx.locale.bind(NS)
    const TurnMeta = createTurnMeta(turnMetaT, notifyTurnEnd, startedAt)
    safeInject('conversation.chat.assistant-actions', {
      name: 'conversation.chat.assistant-actions',
      id: 'better-session-turn-meta',
      order: 1000,
    }, TurnMeta)

    // conversation.input.model.label（single, inline）已由 @local/dsh-trae-companion 注册
    // （为 trae 渠道渲染费率/余额，对非 trae 渠道渲染纯模型名）。single 槽位按 priority
    // 竞选、lowest renders：以更低 priority 抢占是合法机制，但会让 trae 模型失去其显示——
    // 不抢注，触发器徽标暂缓。若要启用：注册时传 priority: -1（ModelLabel 组件保留在本文件），
    // 并自行承担对 trae-companion 的显示回归。
  } catch (err) {
    console.error('[better-session] apply failed', err)
  }
}

exports.name = PLUGIN_ID
exports.inject = ['slots', 'locale']
exports.apply = apply

return module.exports;}});
