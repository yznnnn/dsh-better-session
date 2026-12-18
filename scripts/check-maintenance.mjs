#!/usr/bin/env node
/**
 * 维护到期检查：价目是否超过复核期、法定节假日表是否已覆盖所需年份。
 * 用法：npm run maintenance [-- --now 2027-11-01]
 * 退出码：0 全部正常；1 有事项需要人工核对/更新。
 */
import { pricingReviewStatus } from '../lib/turncost.js'
import { HOLIDAY_YEARS, HOLIDAY_RULES_META, holidayReviewStatus } from '../lib/meta.js'

function parseNow(argv) {
  const index = argv.indexOf('--now')
  if (index === -1) return Date.now()
  const raw = argv[index + 1]
  if (!raw) throw new Error('--now 需要一个日期或时间')
  const input = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T12:00:00+08:00` : raw
  const value = Date.parse(input)
  if (!Number.isFinite(value)) throw new Error(`无法解析 --now 时间: ${raw}`)
  return value
}

let now
try {
  now = parseNow(process.argv.slice(2))
} catch (error) {
  console.error(`[better-session] ${error.message}`)
  process.exit(2)
}

const price = pricingReviewStatus(now)
const holiday = holidayReviewStatus(now)
const stalePrice = price.stale
const staleHoliday = holiday.due

console.log('[better-session] 维护检查')
console.log(`检查时间（北京时间）：${new Date(now + 8 * 3_600_000).toISOString().replace('T', ' ').slice(0, 19)}`)
console.log('')
console.log(`[价目表] 最近核对：${price.capturedAt}；复核周期：${price.reviewAfterDays} 天；数据：lib/pricing-data.js`)
if (price.elapsedDays === null) {
  console.log('  ⚠ 无法计算价目年龄，请检查 capturedAt 与 reviewAfterDays。')
} else if (stalePrice) {
  console.log(`  ✗ 已 ${price.elapsedDays} 天未复核（到期日 ${new Date(price.staleAt + 8 * 3_600_000).toISOString().slice(0, 10)}），估算可能过时。`)
  console.log(`  → 核对 ${price.source}`)
  console.log('  → 更新 lib/pricing-data.js 的 families / aliases / capturedAt，同步 README 价目表并运行 npm run check。')
} else {
  console.log(`  ✓ 已 ${price.elapsedDays} 天，未超过复核期。`)
}

console.log('')
console.log(`[峰谷 / 法定节假日] 覆盖：${HOLIDAY_YEARS.join(', ')}；核对：${HOLIDAY_RULES_META.reviewedAt}；数据：lib/meta.js`)
if (holiday.due) {
  console.log(`  ✗ 需要更新：${holiday.dueYears.join(', ')} 年（当前北京时间 ${holiday.currentYear} 年 ${holiday.month} 月，${HOLIDAY_RULES_META.annualUpdateMonth} 月起要求覆盖次年）。`)
  console.log('  → 查阅国务院办公厅次年部分节假日安排，更新 lib/meta.js 的 HOLIDAY_RANGES / HOLIDAY_YEARS / reviewedAt。')
  console.log('  → 更新 test/turncost.test.mjs 的覆盖断言与 docs/MAINTENANCE.md 的年度记录。')
} else if (holiday.missingYears.length > 0) {
  console.log(`  ✓ 当前不需要提醒；${holiday.missingYears.join(', ')} 年表尚未发布属于正常情况，${HOLIDAY_RULES_META.annualUpdateMonth} 月起再检查。`)
} else {
  console.log('  ✓ 当前年与次年均已覆盖。')
}

console.log('')
if (stalePrice || staleHoliday) {
  console.log('结论：有维护事项到期，请按上面步骤更新；插件仍可运行，但估算/峰谷判断的可信度会下降。')
  process.exitCode = 1
} else {
  console.log('结论：维护状态正常。')
  process.exitCode = 0
}
