/**
 * dsh-better-session —— Client 半（源码）
 *
 * 本文件是 client bundle 的"内体"：scripts/build.mjs 会把它包进
 * `window.__ModuleLoader__.load({ id, factory: (require) => { ... }})` 闭包外壳，
 * 生成 lib/client.js。模块格式为 CJS（factory 收到 require），外部化模块仅限：
 *   react / react/jsx-runtime
 * （浏览器端 require 解析自 __ModuleLoader__ 冻结模块表，与 node_modules 布局无关。）
 *
 * 注册两个官方槽位：
 *   - conversation.input.right（list）：DeepSeek 官方模型选择器左侧的行内余额
 *     （与 Trae companion 的余额读数同槽位、同形制，点击可立即强制刷新）；
 *   - conversation.chat.assistant-actions（list，ui-chat 声明）：轮末元信息
 *     （耗时 · 费用估算 + 提供方/模型落款 + 绝对时间）。
 * 另有全局 DOM 增强层：对话时间毫秒化 + 时钟/操作常驻、
 * 轮次分隔线、移除"已完成"标题下划线。
 * 本插件不抢占 conversation.input.model.label（inline single），保留 Trae
 * companion 在该槽位的模型标签与余额显示。
 */
const j = require('react/jsx-runtime')
const react = require('react')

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
/* 模型选择器旁的 DeepSeek 余额：与 Trae companion 的 composer 余额读数同形制 */
.btrs-inline-balance{display:inline-flex;align-items:center;gap:4px;box-sizing:border-box;max-width:100%;min-width:0;padding:1px 8px;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(20px + var(--dsh-content-font-delta-secondary,0px));font-variant-numeric:tabular-nums;white-space:nowrap}
.btrs-inline-balance-icon{display:inline-flex;align-items:center;justify-content:center;width:16px;height:16px;flex:none;font-size:16px;font-weight:500;line-height:16px;color:currentColor}
.btrs-inline-balance-text{min-width:0;overflow:hidden;text-overflow:ellipsis}
.btrs-inline-balance[data-stale="true"]{color:var(--dsw-alias-state-warn-label)}
/* 轮末元信息（耗时 · 费用 + 落款），作为官方操作行的额外条目排在官方控件之后 */
.btrs-turn-meta{display:flex;align-items:flex-start;gap:10px;flex:1 1 auto;min-width:0;margin-left:8px;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:calc(var(--dsh-content-font-size-secondary,13px) - 1px);line-height:calc(24px + var(--dsh-content-font-delta,0px))}
.btrs-turn-meta-line{display:inline-flex;align-items:center;gap:6px;flex:none;line-height:calc(28px + var(--dsh-content-font-delta,0px))}
.btrs-turn-signature{display:flex;flex-direction:column;align-items:flex-end;min-width:0;margin-left:auto;text-align:right}
.btrs-turn-route{line-height:calc(28px + var(--dsh-content-font-delta,0px));max-width:28em;overflow:hidden;text-overflow:ellipsis}
.btrs-turn-time{line-height:calc(24px + var(--dsh-content-font-delta,0px));font-variant-numeric:tabular-nums}
/* 带轮末元信息的行：抬高行高并隐藏核心紧凑时钟（绝对时间由元信息自行渲染） */
[data-clock="end"][data-btrs-signed]{height:auto!important;min-height:calc(28px + var(--dsh-content-font-delta,0px));align-items:flex-start!important}
[data-clock="end"][data-btrs-signed] [data-btrs-core-clock]{display:none!important}
.btrs-turn-meta-sep{opacity:.55}
.btrs-turn-session{font-variant-numeric:tabular-nums}
.btrs-turn-meta-cost{font-variant-numeric:tabular-nums}
/* 时钟与操作按钮常驻（覆盖核心按新旧程度的 hover 显隐） */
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
/* 余额读数可点击强制刷新：焦点环与加载环 */
.btrs-inline-balance[data-clickable]{cursor:pointer}
.btrs-inline-balance[data-clickable]:hover{color:var(--dsw-alias-label-secondary)}
.btrs-inline-balance[data-clickable]:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.btrs-inline-balance[data-refreshing="true"] .btrs-inline-balance-text{color:var(--dsw-alias-label-tertiary)}
.btrs-spinner{width:10px;height:10px;flex:none;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l4);border-top-color:var(--dsw-alias-label-secondary);animation:btrs-spin .8s linear infinite}
@keyframes btrs-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.btrs-spinner{animation:btrs-fade 1.2s ease-in-out infinite}}
@keyframes btrs-fade{50%{opacity:.35}}
`

function injectStyles() {
  if (typeof document === 'undefined') return () => {}
  const tagId = PLUGIN_ID + '/session.css'
  let tag = document.querySelector('style[data-plugin-css="' + tagId + '"]')
  if (tag === null) {
    tag = document.createElement('style')
    tag.dataset.plugin = PLUGIN_ID
    tag.dataset.pluginCss = tagId
    document.head.appendChild(tag)
  }
  // 重载时复用同一标签并写入最新 CSS；随机 owner 防止旧实例的清理误删新实例的样式。
  const owner = Date.now().toString(36) + ':' + Math.random().toString(36).slice(2)
  tag.dataset.btrsStyleOwner = owner
  tag.textContent = CSS_TEXT
  return () => {
    const current = document.querySelector('style[data-plugin-css="' + tagId + '"]')
    if (current === tag && current.dataset.btrsStyleOwner === owner) current.remove()
  }
}

// ---------------------------------------------------------------------------
// 词典（zh / en；{param} 占位符由 locale 服务填充）
// ---------------------------------------------------------------------------
const zh = {
  'balance.loading': '余额 …',
  'balance.unavailable': '余额暂不可用',
  'balance.value': '余额 {amount}',
  'balance.staleSuffix': '（已过期）',
  'balance.currentPeriod': '当前：{period}',
  'peak.tag': '峰',
  'valley.tag': '谷',
  'peak.title': '峰时',
  'valley.title': '谷时（空闲时段）',
  'row.tooltip': '高峰：北京时间周一至周五（法定节假日除外）9:00–12:00、14:00–18:00；其余时段（含周末与节假日）为谷时，谷价约为峰价一半。',
  'tooltip.channels': 'API 余额 {api} · 账户余额 {account}',
  'balance.updated': '更新于 {time}',
  'refresh': '点击刷新余额',
  'refresh.failed': '最近一次刷新失败，当前显示上次读数',
  'turn.duration': '耗时 {duration}',
  'turn.cost': '费用 {cost}',
  'turn.costUnavailable': '费用 —',
  'turn.costTip': '按 {date} 核对的 DeepSeek 官方价估算：缓存命中 ¥{hit}/M，未命中 ¥{miss}/M，输出 ¥{output}/M（{period}）',
  'turn.costApprox': '本轮含多次模型请求，按最后一条路由单价估算。',
  'turn.pricingStale': '⚠ 价目自 {date} 核对后已过期（已 {days} 天未复核），估算可能过时；请核对官方价格。',
  'holiday.reviewDue': '⚠ {years} 年法定节假日表尚未更新，峰谷判断可能不准确。',
  'turn.usageUnavailable': '本轮用量不完整，无法估算费用',
  'turn.costUnsupported': '当前提供方或模型未配置估算价目，无法估算费用',
  'turn.cacheWriteUnsupported': '本轮含未定价的缓存写入 token，无法估算费用',
  'turn.credits': '消耗 {credits}',
  'turn.creditsPending': '消耗 …',
  'turn.creditsUnavailable': '消耗 —',
  'turn.creditsTip': 'Trae 本轮积分用量（网关结算口径，结算延迟通常 1–8 秒）',
  'turn.creditsPendingTip': '正在读取本轮 Trae 积分…',
  'turn.creditsUnavailableTip': '本轮 Trae 积分暂不可用',
  'turn.sessionTotal': '本会话 {credits}',
  'turn.sessionTotalTip': '该会话全部轮次的网关结算积分（含标题生成等辅助调用）',
  'turn.routeTip': '提供方 / 模型',
  'turn.routeUnknown': '未知提供方 / 未知模型',
}
const en = {
  'balance.loading': 'Balance …',
  'balance.unavailable': 'Balance unavailable',
  'balance.value': 'Balance {amount}',
  'balance.staleSuffix': ' (stale)',
  'balance.currentPeriod': 'Now: {period}',
  'peak.tag': 'P',
  'valley.tag': 'V',
  'peak.title': 'Peak hours',
  'valley.title': 'Off-peak hours',
  'row.tooltip': 'Peak hours are 09:00–12:00 and 14:00–18:00 Beijing time, Monday to Friday except Chinese public holidays; all other hours are off-peak at about half price.',
  'tooltip.channels': 'API {api} · Account {account}',
  'balance.updated': 'Updated {time}',
  'refresh': 'Click to refresh balance',
  'refresh.failed': 'The last refresh failed; showing the last reading',
  'turn.duration': 'Took {duration}',
  'turn.cost': 'Cost {cost}',
  'turn.costUnavailable': 'Cost —',
  'turn.costTip': 'Estimated from DeepSeek list prices checked {date}: cache hit ¥{hit}/M, miss ¥{miss}/M, output ¥{output}/M ({period})',
  'turn.costApprox': 'This turn used multiple model requests; priced with the last route.',
  'turn.pricingStale': '⚠ The price table has not been rechecked for {days} days since {date}; estimates may be outdated. Please verify official pricing.',
  'holiday.reviewDue': '⚠ The public-holiday table has not been updated for {years}; peak/off-peak classification may be inaccurate.',
  'turn.usageUnavailable': 'Turn usage is incomplete; cost cannot be estimated',
  'turn.costUnsupported': 'No estimate price is configured for this provider or model',
  'turn.cacheWriteUnsupported': 'This turn includes unpriced cache-write tokens; cost cannot be estimated',
  'turn.credits': 'Used {credits}',
  'turn.creditsPending': 'Used …',
  'turn.creditsUnavailable': 'Used —',
  'turn.creditsTip': 'Trae credits for this turn (gateway settlement; typically 1–8s behind)',
  'turn.creditsPendingTip': 'Reading this turn’s Trae credits…',
  'turn.creditsUnavailableTip': 'Trae credits are unavailable for this turn',
  'turn.sessionTotal': 'Session {credits}',
  'turn.sessionTotalTip': 'Gateway-settled credits for the whole session (including auxiliary calls such as title generation)',
  'turn.routeTip': 'Provider / model',
  'turn.routeUnknown': 'Unknown provider / unknown model',
}

// ---------------------------------------------------------------------------
// 共享数据 store：模块级单例，行内余额、轮末刷新和菜单状态共用一份轮询。
// useSyncExternalStore 要求快照引用稳定：只在 publish 时整体替换。
// ---------------------------------------------------------------------------
let snapshot = null
const listeners = new Set()
let pollTimer = null
let boundaryTimer = null
let inFlight = false
let lastFetchAt = 0
let queuedForce = false
let forceWaiters = []
// 轮末刷新：刚结束的轮次在 500ms 防抖后强制拉一次余额。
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

function refresh(force) {
  if (inFlight) {
    if (!force) return Promise.resolve()
    // 进行中被强制请求：当前请求结束后补一次；调用方等补拉真正完成。
    queuedForce = true
    return new Promise((resolve) => { forceWaiters.push(resolve) })
  }
  const now = Date.now()
  if (!force && now - lastFetchAt < MIN_FETCH_GAP_MS) return Promise.resolve()
  inFlight = true
  return (async () => {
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
      const error = String((err && err.message) || err).slice(0, 200)
      // 已成功后遇到临时失败：保留上次读数并标记 stale，不让行内余额消失。
      if (snapshot && snapshot.ok === true) publish({ ...snapshot, refreshError: error })
      else publish({ ok: false, error, fetchedAt: Date.now() })
    } finally {
      inFlight = false
      if (queuedForce) {
        queuedForce = false
        void refresh(true)
      } else {
        const waiters = forceWaiters
        forceWaiters = []
        for (const resolve of waiters) resolve()
      }
    }
  })()
}

// ---------------------------------------------------------------------------
// 展示工具
// ---------------------------------------------------------------------------
const CURRENCY_SYMBOL = { CNY: '¥', USD: '$' }

function formatMoney(amount, currency) {
  const symbol = CURRENCY_SYMBOL[currency] || (currency + ' ')
  return symbol + Number(amount).toFixed(2)
}

/** 与 Trae companion 的余额读数一致：本地化分组，最多两位小数。 */
function formatBalanceNumber(amount) {
  const value = Number(amount)
  return Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : '—'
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

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

// 点击刷新的加载环最短停留时间：金额不变时点击反馈也不能一闪而过。
const MANUAL_SPINNER_MIN_MS = 450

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

/**
 * 当前会话选中的 provider（来自 model-selection 的每会话目录）。
 * ui-model-selection 是可选依赖，服务由 apply 的 ctx.inject 绑定；不可用时返回 null。
 */
let clientContext = null
function modelDirectoryService() {
  if (clientContext === null) return null
  try {
    return typeof clientContext.get === 'function' ? clientContext.get('modelDirectories') ?? null : clientContext.modelDirectories ?? null
  } catch {
    return null
  }
}
const EMPTY_DIRECTORY_STATE = { current: null }
const NOOP_UNSUBSCRIBE = () => {}
function useCurrentProviderId(sessionId) {
  const resolver = modelDirectoryService()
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

/**
 * composer 行内余额：挂在 conversation.input.right，位于模型选择器左侧，
 * 只为当前会话的 DeepSeek 官方渠道渲染。Trae 渠道由 trae-companion 自己的
 * 同名槽位条目显示，两者互斥且使用相同的行内读数样式。
 */
function BalanceInline(props) {
  const providerId = useCurrentProviderId(props.sessionId)
  if (providerId !== 'deepseek-official' && providerId !== 'deepseek-account') return null
  return j.jsx(BalanceInlineBody, { t: props.t, providerId })
}

function BalanceInlineBody(props) {
  const { t, providerId } = props
  const state = useSyncExternalStore(subscribe, getSnapshot)
  const [manualPending, setManualPending] = react.useState(0)
  const manualTimers = react.useRef(new Set())
  useEffect(() => () => {
    for (const timer of manualTimers.current) clearTimeout(timer)
    manualTimers.current.clear()
  }, [])

  const api = state && state.api && state.api.ok ? state.api : null
  const account = state && state.account && state.account.ok ? accountChannel(state.account) : null
  let channel = null
  let failed = false
  let failure = ''
  if (state !== null) {
    if (state.ok === false) {
      failed = true
      failure = typeof state.error === 'string' ? state.error : ''
    } else if (providerId === 'deepseek-official') {
      if (state.api && state.api.ok) {
        channel = { amount: Number(state.api.totalBalance), currency: state.api.currency || 'CNY' }
      } else if (state.api && state.api.ok === false) {
        failed = true
        failure = typeof state.api.error === 'string' ? state.api.error : ''
      }
    } else if (state.account && state.account.ok) {
      channel = accountChannel(state.account)
    } else if (state.account && state.account.ok === false) {
      failed = true
      failure = typeof state.account.error === 'string' ? state.account.error : ''
    }
  }
  const loading = state === null
  if (!loading && !failed && channel === null) return null

  const stale = channel !== null && typeof state.refreshError === 'string'
  const symbol = channel ? (CURRENCY_SYMBOL[channel.currency] || '¥') : '¥'
  const text = channel
    ? t('balance.value', { amount: formatBalanceNumber(channel.amount) }) + (stale ? t('balance.staleSuffix') : '')
    : loading ? t('balance.loading') : t('balance.unavailable')

  let tooltip
  if (channel) {
    const period = state.peak && state.peak.isPeak ? t('peak.title') : t('valley.title')
    tooltip = t('balance.currentPeriod', { period }) + '\n' + t('row.tooltip')
    const apiTotal = api ? formatMoney(api.totalBalance, api.currency) : null
    const accountTotal = account ? formatMoney(account.amount, account.currency) : null
    if (apiTotal && accountTotal) {
      tooltip = t('tooltip.channels', { api: apiTotal, account: accountTotal }) + '\n' + tooltip
    }
    if (state.fetchedAt) {
      tooltip += '\n' + t('balance.updated', { time: formatClockTime(state.fetchedAt) })
    }
    if (stale) tooltip += '\n' + t('refresh.failed')
    const holidays = holidayReviewStatus(Number.isFinite(state.serverTime) ? state.serverTime : Date.now())
    if (holidays.due) tooltip += '\n' + t('holiday.reviewDue', { years: holidays.dueYears.join('/') })
  } else {
    tooltip = failure || (loading ? t('balance.loading') : t('balance.unavailable'))
  }
  tooltip += '\n' + t('refresh')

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
  const ariaLabel = `${text} · ${t('refresh')}${state && state.refreshError ? ' · ' + t('refresh.failed') : ''}`
  return j.jsxs('span', {
    className: 'btrs-inline-balance',
    title: tooltip,
    role: 'button',
    tabIndex: 0,
    'aria-label': ariaLabel,
    'aria-busy': refreshing ? 'true' : undefined,
    'data-btrs-inline-balance': '',
    'data-btrs-provider': providerId,
    'data-btrs-balance-state': channel ? (stale ? 'stale' : 'live') : (loading ? 'loading' : 'unavailable'),
    'data-clickable': '',
    'data-refreshing': refreshing ? 'true' : undefined,
    'data-stale': stale ? 'true' : undefined,
    onClick: manualRefresh,
    onKeyDown: (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return
      event.preventDefault()
      manualRefresh()
    },
    children: [
      j.jsx('span', { className: 'btrs-inline-balance-icon', 'aria-hidden': 'true', children: symbol }),
      j.jsx('span', { className: 'btrs-inline-balance-text', children: text }),
      refreshing ? j.jsx('span', { className: 'btrs-spinner', 'aria-hidden': 'true' }) : null,
    ],
  })
}

// ---------------------------------------------------------------------------
// 绝对时钟：对话内时间统一为 YYYY-MM-DD HH:mm:ss.SSS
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
    && el.getAttributeNames().every((name) => name === 'class' || name === 'data-btrs-core-clock')
  for (const clock of root.querySelectorAll('[data-clock="start"]')) {
    const span = clock.firstElementChild
    if (isPlainClockSpan(span)) elements.add(span)
  }
  for (const clock of root.querySelectorAll('[data-clock="end"]')) {
    const info = clock.lastElementChild
    if (info === null || info.tagName !== 'SPAN') continue
    const inner = info.lastElementChild
    if (isPlainClockSpan(inner)) {
      // 当前版核心的操作行把用量/时钟放在最后一个 span 中。标记纯时钟 span，
      // 由插件样式只在已经签名的轮次上隐藏它，用量控件保持原样。
      if (clock.hasAttribute('data-btrs-signed')) inner.dataset.btrsCoreClock = 'true'
      elements.add(inner)
    }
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
// 轮末元信息：耗时 · 费用估算 + 提供方/模型落款 + 绝对时间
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
 * 创建轮末元信息组件。作为官方操作行的 list 条目渲染，排在官方控件之后。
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
    // 只有本组件确实能渲染替代时间时才签名并隐藏核心时钟；否则保留核心时钟。
    const canRenderMeta = hasTurn && Number.isFinite(turnStart) && Number.isFinite(turnFinish)
    const turnEnd = turn && turn.end && Number.isFinite(turn.end.time) ? turn.end.time : undefined
    const observedEnd = react.useRef(Number.isFinite(turnEnd) && turnEnd < mountAt)
    // 新结束的轮次：去重 + 时间窗判定后触发一次余额强制刷新。
    react.useEffect(() => {
      if (!turn || !Number.isFinite(turnEnd)) return
      if (observedEnd.current) return
      observedEnd.current = true
      if (!shouldRefreshOnTurnEnd(turnEnd, mountAt, Date.now())) return
      onTurnEnd(turn.turn, turnEnd)
    }, [onTurnEnd, mountAt, turn, turnEnd])
    // 带元信息的行标记 data-btrs-signed：抬高行高并标记、隐藏核心紧凑时钟。
    react.useLayoutEffect(() => {
      if (!canRenderMeta) return
      const node = metaRef.current
      if (node === null) return
      const row = node.closest('[data-clock="end"]')
      if (row === null) return
      row.dataset.btrsSigned = 'true'
      const info = row.lastElementChild
      const coreClock = info !== null && info.tagName === 'SPAN' ? info.lastElementChild : null
      if (coreClock !== null && coreClock.tagName === 'SPAN') coreClock.dataset.btrsCoreClock = 'true'
      return () => {
        delete row.dataset.btrsSigned
        for (const marked of row.querySelectorAll('[data-btrs-core-clock]')) delete marked.dataset.btrsCoreClock
      }
    }, [messageId, canRenderMeta])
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
        date: cost.pricingCapturedAt,
        hit: cost.table.hit,
        miss: cost.table.miss,
        output: cost.table.output,
        period: periodLabel,
      })
      if (cost.approximate) title += '\n' + t('turn.costApprox')
      const priceStatus = pricingReviewStatus(Date.now())
      if (priceStatus.stale) {
        title += '\n' + t('turn.pricingStale', { date: priceStatus.capturedAt, days: priceStatus.elapsedDays })
      }
      const holidays = holidayReviewStatus(Date.now())
      if (holidays.due) title += '\n' + t('holiday.reviewDue', { years: holidays.dueYears.join('/') })
    } else if (routeInfo === null || pricingFor(routeInfo.route.model) === null) {
      title = t('turn.costUnsupported')
    } else if (typeof usage?.cacheWriteTokens === 'number' && usage.cacheWriteTokens > 0) {
      title = t('turn.cacheWriteUnsupported')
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

// ---------------------------------------------------------------------------
// 插件入口
// ---------------------------------------------------------------------------
function apply(ctx) {
  try {
    ctx.effect(() => injectStyles(), 'better-session: styles')
    ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'better-session: dictionaries')

    // 模型目录服务由 ui-model-selection 提供（manifest 的 dsh.client.inject 保证先加载）。
    // 渲染时通过 Cordis 可选服务查找，缺失时行内余额安静隐藏。
    ctx.effect(() => {
      clientContext = ctx
      return () => { if (clientContext === ctx) clientContext = null }
    }, 'better-session: model directory context')

    // 启动是 all-or-nothing：单个槽位注册失败绝不能拖垮整页，只降级为"功能缺失 + 明确日志"。
    const safeInject = (slot, options, Component) => {
      ctx.slots.inject(slot, () => {
        try {
          return ctx.slots.register(options, Component)
        } catch (err) {
          console.error('[better-session] slot registration failed: ' + slot, err)
          return () => {}
        }
      })
    }

    // composer 模型选择器左侧的行内余额；Trae 模型由 trae-companion 的
    // trae-credit 条目负责，两者条件互斥，不重复显示。
    safeInject('conversation.input.right', {
      name: 'conversation.input.right',
      id: 'better-session-balance-inline',
      order: 1,
      locale: NS,
    }, BalanceInline)

    // 全局时钟毫秒化 + 轮次分隔线/已完成下划线（CSS 层）。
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

    // conversation.input.model.label 留给模型目录/companion 的贡献，不抢注。
  } catch (err) {
    console.error('[better-session] apply failed', err)
  }
}

exports.name = PLUGIN_ID
exports.inject = ['slots', 'locale']
exports.apply = apply
