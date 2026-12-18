/**
 * dsh-better-session —— Host 与 Client 共享的常量及规则覆盖检查
 * 单独成文件：Client 构建脚本会从这里抽取峰谷规则与检查逻辑，保持两半一致。
 */

/** Client 半拉取聚合状态的插件自有路由（挂在插件自己的命名空间下，不与 bundle 路由冲突）。 */
export const AGENT_STATE_ROUTE = '/plugins/better-session/state'

/**
 * 按轮积分查询的插件自有代理路由：Host 转发到 TraeProvider 网关的
 * `/api/usage/turn`（时间窗归集口径，见网关 src/gateway/usage-ledger.ts）。
 */
export const TRAE_USAGE_ROUTE = '/plugins/better-session/trae-usage'

/** 网关模型显示名代理（轮末落款把 model id 显示成目录里的名字）。 */
export const TRAE_CATALOG_ROUTE = '/plugins/better-session/trae-catalog'

/** 官方 API 余额查询端点。 */
export const BALANCE_URL = 'https://api.deepseek.com/user/balance'

/** API key 的凭据引用名（与 llm-deepseek-api-key 默认值一致）。 */
export const CREDIT_REF = 'DEEPSEEK_API_KEY'

/**
 * 高峰时段（北京时间小时区间，左闭右开）。
 * 依据官方定价页脚注 2：周一至周五（不含中国法定节假日）9:00–12:00、14:00–18:00；
 * 其余时段（周末、法定节假日全天）均为空闲（谷）时段，谷价 = 峰价一半。
 */
export const PEAK_HOURS = [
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
export const HOLIDAY_RANGES = [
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
export const HOLIDAY_YEARS = [2026, 2027]

/**
 * 峰谷与节假日规则的维护元数据。reviewedAt 是最近一次对照官方规则复核的
 * 北京日期；每年 11 月起，应确保 HOLIDAY_YEARS 覆盖"当前年 + 次年"，
 * 因为国务院通常在前一年 11 月发布次年放假安排。
 */
export const HOLIDAY_RULES_META = {
  source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  reviewedAt: '2026-12-18',
  annualUpdateMonth: 11,
}

/**
 * 法定节假日表覆盖状态（按北京时间）。
 * - 当前年份缺失：全年都应提醒；
 * - 次年缺失：仅在 annualUpdateMonth（11 月）起提醒，之前属于正常的尚未发布窗口。
 * @param {number} [nowMs]
 * @returns {{currentYear: number | null, month: number | null, coveredYears: number[], requiredYears: number[], missingYears: number[], dueYears: number[], due: boolean}}
 */
export function holidayReviewStatus(nowMs = Date.now()) {
  const coveredYears = [...HOLIDAY_YEARS]
  if (!Number.isFinite(nowMs)) {
    return { currentYear: null, month: null, coveredYears, requiredYears: [], missingYears: [], dueYears: [], due: false }
  }
  const beijing = new Date(nowMs + 8 * 3_600_000)
  const currentYear = beijing.getUTCFullYear()
  const month = beijing.getUTCMonth() + 1
  const requiredYears = [currentYear, currentYear + 1]
  const missingYears = requiredYears.filter(year => !coveredYears.includes(year))
  const dueYears = missingYears.filter(year => year === currentYear || month >= HOLIDAY_RULES_META.annualUpdateMonth)
  return { currentYear, month, coveredYears, requiredYears, missingYears, dueYears, due: dueYears.length > 0 }
}
