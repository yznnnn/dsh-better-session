# 维护日历

插件把容易变化的外部事实集中成两份可核对的数据：

| 数据 | 唯一维护位置 | 复核节奏 |
|---|---|---|
| DeepSeek 官方模型价目、别名 | `lib/pricing-data.js` | 自 `capturedAt` 起每 30 天（`reviewAfterDays`） |
| 峰谷时段、法定节假日表 | `lib/meta.js`（`PEAK_HOURS` / `HOLIDAY_RANGES` / `HOLIDAY_YEARS` / `HOLIDAY_RULES_META`） | 每年 11 月起确认已覆盖“当前年 + 次年” |

运行到期检查：

```sh
npm run maintenance

# 验证未来某天的提醒，不改系统时钟
npm run maintenance -- --now 2027-11-01
npm run maintenance -- --now 2027-03-01
```

全部正常退出码为 `0`；价目超过复核期或需要更新节假日表时退出码为 `1`，并打印下一步要改的文件。`npm test` / `npm run check` 保持与当前日期无关，方便离线或在 CI 中运行。

## 每月 / 每 30 天：复核价目

1. 打开 `lib/pricing-data.js` 里的 `source`（DeepSeek 官方“模型 & 价格”页）。
2. 核对 `families` 中的模型族是否仍适用，以及 `peak` / `offPeak` 的 `hit`、`miss`、`output` 三档（单位：人民币元 / 百万 tokens）。价目只存模型族一份，`aliases` 只写 `别名 -> 模型族`，不要给别名重复抄价格。
3. 只有实际对照官方页面后，才把 `capturedAt` 改为核对当天（北京时间 `YYYY-MM-DD`）。它是本插件最近一次核对日期，不宣称是官方调价生效日。
4. `reviewAfterDays` 是本项目自定的复核期限。超过后客户端在 DeepSeek 费用 tooltip 显示“价目已过期，估算可能过时”，但仍继续估算并在 tooltip 注明核对日期，不会阻断页面或伪造最新价。
5. 同步 README 的价目表与核对日期，然后运行 `npm run check` 和 `npm run maintenance`。

如果官方新增或改名模型：

- 同价的新模型名加入 `aliases`；独立定价的新模型族加入 `families`。
- 不再适用、且官方不再按同价提供的别名应删除；不要保留一个无依据的价格。
- 若某轮含当前价目未覆盖的缓存写入 token，现有估算逻辑仍返回 `费用 —`。

## 每年 11 月：复核峰谷与法定节假日

1. 查看官方定价页的峰谷规则是否变化：北京时间周一至周五（不含法定节假日）9:00–12:00、14:00–18:00 为峰时，其余为谷时。若变了，更新 `lib/meta.js` 的 `PEAK_HOURS`、`HOLIDAY_RULES_META.source` 与客户端 tooltip 文案。
2. 查阅国务院办公厅发布的次年部分节假日安排，把放假区间写入 `lib/meta.js` 的 `HOLIDAY_RANGES`，把年份加入 `HOLIDAY_YEARS`，更新 `HOLIDAY_RULES_META.reviewedAt`。调休上班日若落在周末，按当前规则仍为谷时，无需单列；若规则变了需同步 Host/Client 两处判定和测试。
3. 更新 `test/turncost.test.mjs` 的年份覆盖、代表日期断言，以及 `scripts/check-maintenance.mjs --now` 的边界检查。
4. 运行 `npm run check`、`npm run maintenance`。发布前可在本文件下方记录一次。

提醒逻辑（`holidayReviewStatus`，按北京时间）：

- 当前年未覆盖：全年提示更新；
- 次年未覆盖：只在 11 月及以后提示，之前视为正常的尚未发布窗口；
- 客户端余额 tooltip 与 DeepSeek 费用 tooltip 会附节假日表待更新提示，`npm run maintenance` 打印具体缺失年份并返回非零退出码。

## 年度核对记录

维护者在每次完成复核后追加一行：

| 复核日期（北京时间） | 价目 | 峰谷 / 节假日 | 备注 |
|---|---|---|---|
| 2026-12-18 | 已核对，价格无变化，核对日改为 2026-12-18 | 已覆盖 2026–2027；规则未变 | 建立数据文件与到期检查 |
