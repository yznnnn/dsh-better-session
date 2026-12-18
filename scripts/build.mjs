#!/usr/bin/env node
/**
 * 构建 dsh-better-session 的 Client 半：把 client/index.js 包进 __ModuleLoader__
 * 闭包外壳，写出 lib/client.js，并做离线结构校验（无第三方构建依赖）。
 *
 * 校验项（对应官方 client bundle 协议）：
 *   1. require 仅限平台/图内白名单（bundle purity）；
 *   2. STATE_URL 与 lib/meta.js 的 AGENT_STATE_ROUTE 一致（两半单一事实源）；
 *   3. 外壳 banner / footer 形态正确；
 *   4. 源码导出 apply；
 *   5. lib/pricing-data.js、lib/meta.js 与 lib/turncost.js 被内联进外壳，且客户端源码不重复定义
 *      内联符号；内联后用 node 直接跑一组峰谷/计费 sanity 断言。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPeakTime, computeTurnCost, PRICING, pricingReviewStatus } from '../lib/turncost.js'
import { PRICING_DATA } from '../lib/pricing-data.js'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const PLUGIN_ID = 'dsh-better-session'
// 仅使用浏览器壳的冻结模块表（React）；不依赖 DSH 内部的 UI 包。
const ALLOWED_REQUIRES = ['react', 'react/jsx-runtime']
// 内联进 client bundle 的共享纯函数层（剥 export / import；顺序：常量在前）
const INLINED_NAMES = [
  'PRICING_DATA', 'HOLIDAY_RULES_META', 'holidayReviewStatus', 'HOLIDAYS', 'isPeakTime',
  'PRICING', 'pricingReviewStatus', 'OFFICIAL_PROVIDERS', 'pricingFor', 'routeIsOfficial',
  'chooseRoute', 'displayRoute', 'computeTurnCost', 'turnPeak', 'pad', 'pad3', 'formatDuration',
  'formatCost', 'formatCredits', 'formatAbsoluteClock', 'formatClockTime',
  'shouldRefreshOnTurnEnd', 'findTurnForMessage', 'findTurnTail', 'BJ_OFFSET_MS',
]

const src = readFileSync(join(root, 'client/index.js'), 'utf8')
const meta = readFileSync(join(root, 'lib/meta.js'), 'utf8')

// 1. purity：浏览器 require 走冻结模块表，白名单之外一律拒绝
const requires = [...src.matchAll(/require\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1])
for (const target of requires) {
  if (!ALLOWED_REQUIRES.includes(target)) {
    throw new Error(`client bundle purity: "${target}" 不是平台模块；外部化仅限 ${ALLOWED_REQUIRES.join(', ')}`)
  }
}

// 2. 两半路由一致
const clientUrl = /const STATE_URL = ['"]([^'"]+)['"]/.exec(src)?.[1]
const metaUrl = /export const AGENT_STATE_ROUTE = ['"]([^'"]+)['"]/.exec(meta)?.[1]
if (!clientUrl || !metaUrl || clientUrl !== metaUrl) {
  throw new Error(`STATE_URL(${clientUrl}) 与 AGENT_STATE_ROUTE(${metaUrl}) 不一致`)
}

// 2b. 按轮积分代理路由同样要求两半一致
const clientTraeUrl = /const TRAE_USAGE_URL = ['"]([^'"]+)['"]/.exec(src)?.[1]
const metaTraeUrl = /export const TRAE_USAGE_ROUTE = ['"]([^'"]+)['"]/.exec(meta)?.[1]
if (!clientTraeUrl || !metaTraeUrl || clientTraeUrl !== metaTraeUrl) {
  throw new Error(`TRAE_USAGE_URL(${clientTraeUrl}) 与 TRAE_USAGE_ROUTE(${metaTraeUrl}) 不一致`)
}

// 2c. 模型目录代理路由同样要求两半一致
const clientCatalogUrl = /const TRAE_CATALOG_URL = ['"]([^'"]+)['"]/.exec(src)?.[1]
const metaCatalogUrl = /export const TRAE_CATALOG_ROUTE = ['"]([^'"]+)['"]/.exec(meta)?.[1]
if (!clientCatalogUrl || !metaCatalogUrl || clientCatalogUrl !== metaCatalogUrl) {
  throw new Error(`TRAE_CATALOG_URL(${clientCatalogUrl}) 与 TRAE_CATALOG_ROUTE(${metaCatalogUrl}) 不一致`)
}

// 3. 源码导出
if (!/exports\.apply = apply/.test(src)) throw new Error('client 源码未导出 apply')

// 4. 内联共享纯函数层：pricing-data.js（价目数据）+ meta.js（峰谷规则）+ turncost.js（计费/格式化/快照）
const inline = (file) => readFileSync(join(root, file), 'utf8')
  .replace(/^import [^\n]*$/gm, '')
  .replace(/^export const /gm, 'const ')
  .replace(/^export function /gm, 'function ')
const prelude = inline('lib/pricing-data.js') + '\n' + inline('lib/meta.js') + '\n' + inline('lib/turncost.js')
for (const name of INLINED_NAMES) {
  if (!new RegExp(`(?:const|function)\\s+${name}\\b`).test(prelude)) {
    throw new Error(`内联层缺少符号 ${name}（lib/pricing-data.js、lib/meta.js 或 lib/turncost.js 被重命名？）`)
  }
  if (new RegExp(`(?:const|let|function)\\s+${name}\\b`).test(src)) {
    throw new Error(`client 源码重复定义内联符号 ${name}（会与内联层撞名抛错）`)
  }
}

// 5. 内联层 node 侧 sanity：峰谷/计费关键口径必须在构建期就正确
const at = (iso) => Date.parse(iso)
const capturedAtMs = at(PRICING_DATA.capturedAt + 'T12:00:00+08:00')
const sanity = [
  ['工作日上午为峰', isPeakTime(at('2026-06-01T10:00:00+08:00')) === true], // 周一
  ['午休为谷', isPeakTime(at('2026-06-01T12:30:00+08:00')) === false],
  ['工作日下午为峰', isPeakTime(at('2026-06-01T15:00:00+08:00')) === true],
  ['周末为谷', isPeakTime(at('2026-06-06T10:00:00+08:00')) === false], // 周六
  ['春节工作日为谷', isPeakTime(at('2026-02-16T10:00:00+08:00')) === false],
  ['flash 峰时三桶计价', Math.abs(computeTurnCost(
    { cacheReadTokens: 1_000_000, uncachedInputTokens: 500_000, outputTokens: 250_000, totalTokens: 1_750_000 },
    { provider: 'deepseek-official', model: 'deepseek-flash' }, true,
  ).amount - 3.04) < 1e-9],
  ['flash 谷时半价', Math.abs(computeTurnCost(
    { cacheReadTokens: 1_000_000, uncachedInputTokens: 500_000, outputTokens: 250_000, totalTokens: 1_750_000 },
    { provider: 'deepseek-official', model: 'deepseek-flash' }, false,
  ).amount - 1.52) < 1e-9],
  ['不完整用量不计费', computeTurnCost(
    { uncachedInputTokens: 1, outputTokens: 1, totalTokens: 2 },
    { provider: 'deepseek-official', model: 'deepseek-flash' }, true,
  ) === null],
  ['非官方路由不计费', computeTurnCost(
    { uncachedInputTokens: 1, outputTokens: 1 },
    { provider: 'trae', model: 'deepseek-flash' }, true,
  ) === null],
  ['价目别名共用同一模型族对象', PRICING['deepseek-v4.1-flash'] === PRICING['deepseek-flash']],
  ['价目核对日期可解析且当天未过期', pricingReviewStatus(capturedAtMs).stale === false && pricingReviewStatus(capturedAtMs).elapsedDays === 0],
]
for (const [name, ok] of sanity) {
  if (!ok) throw new Error(`内联层 sanity 失败: ${name}`)
}

// 6. 包壳
const banner = `window.__ModuleLoader__.load({id:${JSON.stringify(PLUGIN_ID)},factory:(require)=>{`
const intro = 'var module={exports:{}};var exports=module.exports;'
const footer = 'return module.exports;}});'
const out = banner + '\n' + intro + '\n' + prelude + '\n' + src + '\n' + footer + '\n'

// 7. 产物自检
if (!out.startsWith(`window.__ModuleLoader__.load({id:"${PLUGIN_ID}"`)) throw new Error('banner 形态错误')
if (!out.trimEnd().endsWith('}});')) throw new Error('footer 形态错误')
if (/require\(\s*['"]@deepseek-ai\/[^'"]+['"]\s*\)/.test(src)) {
  throw new Error('存在越界 @deepseek-ai/* 值导入：客户端只允许使用冻结模块表')
}

mkdirSync(join(root, 'lib'), { recursive: true })
writeFileSync(join(root, 'lib/client.js'), out)
console.log(`[better-session] lib/client.js written: ${out.length} bytes (inlined pricing-data+meta+turncost), requires=${requires.join(', ')}, state=${clientUrl}`)
