/**
 * DeepSeek 官方价目表 —— 只放数据，不放计算逻辑；Host 不使用，Client 由
 * scripts/build.mjs 内联。单位：人民币元 / 百万 tokens。
 *
 * 更新流程（详见 docs/MAINTENANCE.md）：
 *   1. 打开 source 指向的官方定价页，核对模型族、别名及峰/谷三桶单价；
 *   2. 只改 families / aliases；同一模型族的别名不重复存价格；
 *   3. 把 capturedAt 改成实际核对当天（北京时间 YYYY-MM-DD）；
 *   4. 运行 npm run check && npm run maintenance，并更新 README 的价目表。
 *
 * reviewAfterDays 是本项目自定的复核期限，不代表官方价格有效期。
 * 超过期限后客户端会在费用 tooltip 中提示估算可能过时；不会阻止估算或让插件失效。
 */
export const PRICING_DATA = {
  schemaVersion: 1,
  currency: 'CNY',
  unit: 'per_million_tokens',
  source: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing',
  capturedAt: '2026-12-18',
  reviewAfterDays: 30,
  families: {
    'deepseek-flash': {
      peak: { hit: 0.04, miss: 2, output: 8 },
      offPeak: { hit: 0.02, miss: 1, output: 4 },
    },
    'deepseek-v4-pro': {
      peak: { hit: 0.3, miss: 9, output: 27 },
      offPeak: { hit: 0.15, miss: 4.5, output: 13.5 },
    },
  },
  aliases: {
    // 官方定价页脚注 1：旧模型名仍可调用，由 deepseek-flash 同价计费。
    'deepseek-v4-flash': 'deepseek-flash',
    'deepseek-v4-flash-vision-exp': 'deepseek-flash',
    // DSH / 历史版本的显示与路由别名。
    'deepseek-v4.1-flash': 'deepseek-flash',
  },
}
