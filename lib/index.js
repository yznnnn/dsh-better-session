/**
 * dsh-better-session —— Host 半
 *
 * 职责：为 Client 半提供单一数据源 `/plugins/better-session/state`：
 *   - api     ：官方 API key 渠道余额（api.deepseek.com/user/balance）
 *   - account ：DeepSeek 账号登录渠道钱包（复用 deepseekAccount 服务的 getBalance）
 *   - peak    ：当前峰谷状态与下一次切换时刻（北京时间口径，含法定节假日表）
 *
 * 设计要点：
 *   - 凭据只留在 Host 进程内；浏览器仅拿到聚合后的 JSON，永不接触 API key。
 *   - 峰谷规则（官方定价页脚注 2，https://api-docs.deepseek.com/zh-cn/quick_start/pricing）：
 *     高峰 = 北京时间周一至周五（不含中国法定节假日）9:00–12:00、14:00–18:00；
 *     其余时段（周末、法定节假日全天、调休上班的周末）均为空闲（谷）时段，谷价 = 峰价一半。
 *   - 节假日表来自《国务院办公厅关于2026年部分节假日安排的通知》（国办发明电〔2025〕7号）
 *     与《国务院办公厅关于2027年部分节假日安排的通知》（国办发明电〔2026〕10号）。
 *     调休上班日全部落在周末，按"周末全天谷价"规则无需单列。
 *     ⚠️ 每年 11 月国务院发布次年安排后，在 HOLIDAY_RANGES 追加次年区间。
 */
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { AGENT_STATE_ROUTE, BALANCE_URL, CREDIT_REF, PEAK_HOURS, HOLIDAY_RANGES, HOLIDAY_YEARS, TRAE_CATALOG_ROUTE, TRAE_USAGE_ROUTE } from './meta.js'

const API_TTL_OK_MS = 30_000
const API_TTL_ERR_MS = 10_000
const ACCOUNT_TTL_OK_MS = 30_000
const ACCOUNT_TTL_ERR_MS = 10_000
const API_TIMEOUT_MS = 8_000
const ACCOUNT_TIMEOUT_MS = 5_000
const BJ_OFFSET_MS = 8 * 3_600_000

export const name = 'dsh-better-session'
export const inject = ['webServer']

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const brief = (err) => String((err && err.message) || err).slice(0, 200)

// ---------------------------------------------------------------------------
// 峰谷判定（本插件峰谷口径的唯一实现）
// ---------------------------------------------------------------------------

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

/** 北京日历日（在 +8h 平移坐标系里读 UTC getter 即为北京墙钟）。 */
function beijingParts(ms) {
  const d = new Date(ms + BJ_OFFSET_MS)
  return {
    dow: d.getUTCDay(), // 0=周日 6=周六
    hour: d.getUTCHours(),
    date: d.toISOString().slice(0, 10),
    year: d.getUTCFullYear(),
  }
}

export function isPeakTime(ms) {
  if (!Number.isFinite(ms)) return false
  const { dow, hour, date } = beijingParts(ms)
  if (dow === 0 || dow === 6) return false // 周末全天谷价（含调休上班的周末）
  if (HOLIDAYS.has(date)) return false // 法定节假日全天谷价
  for (const [start, end] of PEAK_HOURS) {
    if (hour >= start && hour < end) return true
  }
  return false
}

/** 下一次峰谷切换时刻（epoch ms）；与 isPeakTime 同源。找不到返回 null。 */
export function nextPeakChange(ms) {
  if (!Number.isFinite(ms)) return null
  const current = isPeakTime(ms)
  const day0 = Math.floor((ms + BJ_OFFSET_MS) / 86_400_000) * 86_400_000 - BJ_OFFSET_MS
  for (let day = 0; day <= 12; day++) {
    for (const edge of [0, 9, 12, 14, 18]) {
      const cand = day0 + day * 86_400_000 + edge * 3_600_000
      if (cand <= ms + 1_000) continue
      if (isPeakTime(cand) !== current) return cand
    }
  }
  return null
}

// ---------------------------------------------------------------------------
// 渠道数据
// ---------------------------------------------------------------------------

function money(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/** API key 渠道：官方 /user/balance。 */
async function fetchApiKeyBalance(key) {
  let lastErr = null
  for (let attempt = 0; attempt < 2; attempt++) {
    let res
    try {
      res = await fetch(BALANCE_URL, {
        headers: { Authorization: 'Bearer ' + key },
        signal: AbortSignal.timeout(API_TIMEOUT_MS),
      })
    } catch (err) {
      lastErr = err
      if (attempt === 0) await delay(500)
      continue
    }
    if (!res.ok) {
      lastErr = new Error('HTTP ' + res.status)
      if (res.status < 500) break
      if (attempt === 0) await delay(500)
      continue
    }
    let data
    try { data = await res.json() } catch {
      return { ok: false, error: '余额接口返回不是合法 JSON' }
    }
    const infos = Array.isArray(data && data.balance_infos) ? data.balance_infos : []
    const info = infos.find((entry) => entry && Number.isFinite(Number(entry.total_balance)))
    if (!info) return { ok: false, error: '余额接口返回结构异常' }
    return {
      ok: true,
      currency: String(info.currency || 'CNY'),
      totalBalance: Number(info.total_balance),
      grantedBalance: money(info.granted_balance),
      toppedUpBalance: money(info.topped_up_balance),
      isAvailable: data.is_available !== false,
      updatedAt: new Date().toISOString(),
    }
  }
  return { ok: false, error: '余额接口请求失败: ' + brief(lastErr) }
}

/**
 * 解析官方 API key：credentials 服务优先（其内部覆盖凭据存储与启动环境变量），
 * 服务缺失时兜底读进程环境变量。返回 null 表示未配置，抛错表示凭据读取失败。
 */
async function resolveApiKey(ctx) {
  const credentials = ctx.get('credentials')
  if (credentials !== undefined) {
    let credErr = null
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const hit = await credentials.resolve(CREDIT_REF)
        if (hit && hit.value) return hit.value
        return null // 明确未配置
      } catch (err) {
        credErr = err
        if (attempt === 0) await delay(700) // 冷启动时凭据服务可能尚未就绪
      }
    }
    throw credErr
  }
  const ambient = process.env[CREDIT_REF]
  return ambient && ambient.length > 0 ? ambient : null
}

function makeApiBalanceReader(ctx) {
  let cache = null // { at, value } value: 渠道数据 | null(未配置)
  return async function apiBalance() {
    if (cache) {
      const ttl = cache.value && cache.value.ok ? API_TTL_OK_MS : API_TTL_ERR_MS
      if (Date.now() - cache.at < ttl) return cache.value
    }
    let key = null
    let value
    try {
      key = await resolveApiKey(ctx)
    } catch (err) {
      value = { ok: false, error: '凭据读取失败: ' + brief(err) }
    }
    if (value === undefined) value = key === null ? null : await fetchApiKeyBalance(key)
    cache = { at: Date.now(), value }
    return value
  }
}

function makeAccountBalanceReader(ctx) {
  let cache = null
  return async function accountBalance() {
    if (cache) {
      const ttl = cache.value && cache.value.ok ? ACCOUNT_TTL_OK_MS : ACCOUNT_TTL_ERR_MS
      if (Date.now() - cache.at < ttl) return cache.value
    }
    let value = null
    try {
      const account = ctx.get('deepseekAccount')
      if (account && typeof account.getBalance === 'function') {
        const metadata = {
          version: String(process.env.DSH_CLIENT_VERSION || process.env.DSH_VERSION || 'web'),
          locale: 'zh',
          timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60, // 东为正的整秒
        }
        const result = await Promise.race([
          Promise.resolve(account.getBalance(metadata)),
          delay(ACCOUNT_TIMEOUT_MS).then(() => 'timeout'),
        ])
        if (result === 'timeout') {
          value = { ok: false, error: '账号余额请求超时' }
        } else if (!result) {
          value = null // 未登录或凭据被移除：渠道不存在
        } else if (result.status !== 'ready') {
          value = { ok: false, error: '账号余额接口未就绪（' + String(result.status || 'unknown') + '）' }
        } else {
          const wallet = (entry) => {
            const amount = money(entry && entry.balance)
            return amount === null ? null : { currency: String(entry.currency || 'CNY'), balance: amount }
          }
          const wallets = (Array.isArray(result.value) ? result.value : []).map(wallet).filter(Boolean)
          const bonusWallets = (Array.isArray(result.bonusWallets) ? result.bonusWallets : []).map(wallet).filter(Boolean)
          // "充值钱包为空、只有赠金"也是成功态（对齐 DSH 账号卡片判据）
          value = { ok: true, wallets, bonusWallets }
        }
      }
    } catch (err) {
      value = { ok: false, error: '账号余额异常: ' + brief(err) }
    }
    cache = { at: Date.now(), value }
    return value
  }
}

// ---------------------------------------------------------------------------
// 路由
// ---------------------------------------------------------------------------

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

// ---------------------------------------------------------------------------
// Trae 网关只读代理（按轮积分 / 会话累计 / 模型目录 / 积分余额）
// 数据源：TraeProvider 网关（/api/usage/*、/plugin/dsh/*）。
// 网关地址复用 @local/dsh-trae-companion 的状态文件（同一 profile 的显式配置），
// 只在 Host 进程内解析；浏览器只拿到积分聚合结果，不接触网关地址与 key。
// ---------------------------------------------------------------------------

const TRAE_STATE_FILE = path.join(process.env.DSH_HOME ?? path.join(homedir(), '.dsh'), 'trae-companion.json')
const TRAE_USAGE_TTL_MS = 1_200
const TRAE_URL_TTL_MS = 30_000
const TRAE_USAGE_TIMEOUT_MS = 5_000
const TRAE_USAGE_MAX_WINDOW_MS = 6 * 3_600_000
const TRAE_CATALOG_TTL_MS = 3_600_000
const TRAE_CREDIT_TTL_MS = 10_000

function makeTraeGateway() {
  let urlCache = { at: 0, url: '' }
  const cache = new Map()
  const gatewayURL = async () => {
    if (Date.now() - urlCache.at < TRAE_URL_TTL_MS) return urlCache.url
    let url = ''
    try {
      const raw = JSON.parse(await readFile(TRAE_STATE_FILE, 'utf8'))
      if (typeof raw?.gatewayURL === 'string' && raw.gatewayURL !== '') url = raw.gatewayURL.replace(/\/+$/, '')
    } catch {
      // 未配置或状态文件缺失：按不可用处理
    }
    urlCache = { at: Date.now(), url }
    return url
  }
  const cached = async (key, ttlMs, load) => {
    const hit = cache.get(key)
    if (hit !== undefined && Date.now() - hit.at < ttlMs) return hit.value
    const value = await load()
    cache.set(key, { at: Date.now(), value })
    if (cache.size > 64) cache.delete(cache.keys().next().value)
    return value
  }
  const getJSON = async (route) => {
    const base = await gatewayURL()
    if (base === '') return { ok: false, reason: 'gateway-unconfigured' }
    try {
      const response = await fetch(base + route, { signal: AbortSignal.timeout(TRAE_USAGE_TIMEOUT_MS) })
      if (!response.ok) return { ok: false, reason: `gateway-${response.status}` }
      return await response.json()
    } catch (err) {
      return { ok: false, reason: 'gateway-unreachable', error: brief(err) }
    }
  }
  return {
    usageWindow(start, end) {
      return cached(`w:${start}:${end}`, TRAE_USAGE_TTL_MS, () =>
        getJSON(`/api/usage/turn?start=${Math.floor(start)}&end=${Math.ceil(end)}&marginMs=0`))
    },
    usageSession(session) {
      return cached(`s:${session}`, TRAE_USAGE_TTL_MS, () =>
        getJSON(`/api/usage/session?session=${encodeURIComponent(session)}`))
    },
    catalog() {
      return cached('catalog', TRAE_CATALOG_TTL_MS, async () => {
        const payload = await getJSON('/plugin/dsh/provider.json')
        if (!payload || typeof payload !== 'object' || payload.ok === false) return payload
        const profile = payload.profile && typeof payload.profile === 'object' ? payload.profile : {}
        const models = {}
        for (const model of Array.isArray(profile.models) ? profile.models : []) {
          if (model && typeof model.id === 'string' && model.id !== '') {
            models[model.id] = typeof model.name === 'string' && model.name !== '' ? model.name : model.id
          }
        }
        return {
          ok: true,
          provider: typeof profile.displayName === 'string' && profile.displayName !== '' ? profile.displayName : 'Trae CN',
          models,
        }
      })
    },
    async credit() {
      const snapshot = await cached('credit', TRAE_CREDIT_TTL_MS, () => getJSON('/plugin/dsh/credit.json'))
      const balance = snapshot && typeof snapshot === 'object' ? snapshot.balance : undefined
      if (!snapshot || snapshot.ok !== true || !balance || typeof balance.remaining !== 'number') {
        return { ok: false, reason: (snapshot && snapshot.reason) || 'unavailable' }
      }
      return {
        ok: true,
        remaining: balance.remaining,
        used: typeof balance.used === 'number' ? balance.used : 0,
        granted: typeof balance.granted === 'number' ? balance.granted : 0,
        checkedIn: snapshot.checkin ? snapshot.checkin.checkedIn === true : false,
        snapshotAt: typeof snapshot.snapshotAt === 'string' ? snapshot.snapshotAt : '',
      }
    },
  }
}

export function apply(ctx) {
  // 让网关把请求归集到本会话，并区分辅助调用（标题生成/压缩默认不计入按轮积分）。
  // 头只携带会话 id 与调用用途，不含对话内容；监听器异常绝不能影响推理。
  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    try {
      if (request && request.provider === 'trae' && headers && typeof headers.set === 'function') {
        if (typeof request.sessionId === 'string' && request.sessionId !== '') headers.set('x-dsh-session', request.sessionId)
        if (typeof request.purpose === 'string' && request.purpose !== '') headers.set('x-dsh-purpose', request.purpose)
      }
    } catch {
      // 元数据头失败不能影响推理本身
    }
    return next()
  })

  const traeGateway = makeTraeGateway()
  const apiBalance = makeApiBalanceReader(ctx)
  const accountBalance = makeAccountBalanceReader(ctx)

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: AGENT_STATE_ROUTE,
    async handler(req, res) {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        }
        // 同源校验：带 Origin 的请求必须与 Host 头一致；无 CORS 头，跨源脚本读不到响应。
        const origin = String(req.headers.origin || '')
        if (origin) {
          try {
            if (new URL(origin).host !== String(req.headers.host || '')) {
              return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
            }
          } catch {
            return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
          }
        }
        const now = Date.now()
        const [api, account, trae] = await Promise.all([apiBalance(), accountBalance(), traeGateway.credit()])
        sendJson(res, 200, {
          ok: true,
          serverTime: now,
          peak: {
            isPeak: isPeakTime(now),
            nextChangeAt: nextPeakChange(now),
            holidayYears: HOLIDAY_YEARS,
          },
          api,
          account,
          trae,
        })
      } catch (err) {
        sendJson(res, 500, { ok: false, error: brief(err) })
      }
    },
  }), 'better-session: state route')

  // 按轮积分：轮末由 Client 用本轮的起止时间戳查询（窗口口径，边缘由网关控制）。
  // 带 session 参数时返回该会话累计（不限定时间窗）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TRAE_USAGE_ROUTE,
    async handler(req, res) {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        }
        // 同源校验，理由同 /state：不返回 CORS 头，跨源脚本读不到响应。
        const origin = String(req.headers.origin || '')
        if (origin) {
          try {
            if (new URL(origin).host !== String(req.headers.host || '')) {
              return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
            }
          } catch {
            return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
          }
        }
        const url = new URL(req.url, 'http://localhost')
        const session = url.searchParams.get('session')
        if (typeof session === 'string' && session !== '') {
          if (!/^[A-Za-z0-9._:-]{1,128}$/.test(session)) {
            return sendJson(res, 400, { ok: false, error: 'invalid session' })
          }
          return sendJson(res, 200, await traeGateway.usageSession(session))
        }
        const start = Number(url.searchParams.get('start'))
        const end = Number(url.searchParams.get('end'))
        if (!Number.isFinite(start) || !Number.isFinite(end) || start <= 0 || end <= 0 || end < start) {
          return sendJson(res, 400, { ok: false, error: 'start/end must be epoch milliseconds' })
        }
        if (end - start > TRAE_USAGE_MAX_WINDOW_MS) {
          return sendJson(res, 400, { ok: false, error: 'window too large' })
        }
        sendJson(res, 200, await traeGateway.usageWindow(start, end))
      } catch (err) {
        sendJson(res, 200, { ok: false, reason: 'unavailable', error: brief(err) })
      }
    },
  }), 'better-session: trae usage route')

  // 模型目录显示名（只读；用于轮末落款把 glm-5.3-flash 显示成 GLM-5.3-Flash）。
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TRAE_CATALOG_ROUTE,
    async handler(req, res) {
      try {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          return sendJson(res, 405, { ok: false, error: 'method not allowed' })
        }
        const origin = String(req.headers.origin || '')
        if (origin) {
          try {
            if (new URL(origin).host !== String(req.headers.host || '')) {
              return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
            }
          } catch {
            return sendJson(res, 403, { ok: false, error: 'cross-origin refused' })
          }
        }
        sendJson(res, 200, await traeGateway.catalog())
      } catch (err) {
        sendJson(res, 200, { ok: false, reason: 'unavailable', error: brief(err) })
      }
    },
  }), 'better-session: trae catalog route')

  console.log('[better-session] host half loaded; state route at ' + AGENT_STATE_ROUTE)
}
