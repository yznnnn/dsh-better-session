# better-session

独立维护的 DeepSeek Harness（DSH）Web 会话体验插件，包名 `dsh-better-session`。当前适配并安装验证于 **DSH 0.3.0-rc.3**（`desktop` profile）。

## 功能

### 模型选择器旁余额与峰谷

- **行内余额**（`conversation.input.right`，order 1）：当前会话选中 DeepSeek 官方模型时，在 composer 模型选择器的左侧显示 `¥ 余额 6,071.75` —— `¥` 是人民币行内图标，后面是“余额 + 千分位金额”。位置、字号、字色、间距与 Trae companion 的余额读数保持一致。
- **跟随当前渠道**：`deepseek-official` 显示 API key 渠道余额（配置了 `DEEPSEEK_API_KEY`）；`deepseek-account` 显示 DeepSeek 账号的钱包余额（充值与赠金合并，优先 CNY）。两者都配置时，行内只显示当前所选模型对应渠道的余额；悬停仍可看到两渠道汇总。
- **只保留这一处**：已删除模型菜单根页的余额信息行和 `conversation.composer.dock` 的常驻计费 / 积分 pill，不再在其它地方重复显示余额。Trae 模型继续由 trae-companion 自己的行内条目显示 Trae 余额，本插件不重复渲染。
- **点击行内余额立即强制刷新**：点击 / Enter / Space 触发一次强制读取，金额变灰 + 加载环（最短停留 450ms）；悬停显示当前峰谷、两渠道汇总、最近更新时间与刷新提示。峰谷仍按北京时间规则计算，并用于轮次费用估算；峰谷切换时刻由 store 定时器到点自动翻面（±1.5s），可见行内读数不再带峰/谷徽标。法定节假日表缺失所需年份且已到更新窗口时，悬停底部会提示需要更新。
- **状态**：首次加载时显示 `余额 …`；当前渠道未配置时保持安静不渲染；查询失败显示 `余额暂不可用`，可点击重试；已有成功读数后若临时刷新失败，继续显示上次读数并附 `（已过期）` 与悬停说明，后台轮询或再次点击可恢复。
- 仅在**有会话**且当前模型属于 DeepSeek 官方渠道时渲染（槽位为 session 作用域）。

### Trae 轮次积分（网关口径）

- **轮末积分**：trae 路由的回复操作行显示 `耗时 8.3s · 消耗 0.35`；最新一轮再追加 `本会话 0.37`（会话累计，含标题生成等辅助调用）。
- **口径**：按轮积分来自 TraeProvider 网关 `/api/usage/turn`（时间窗归集，`marginMs=0`），会话累计来自 `/api/usage/session`；`pending` 时轮询、超时显示 `消耗 —`，不伪造 0。
- **辅助调用**：Host 通过 `llm-pi-ai/request-headers` 注入 `x-dsh-session` / `x-dsh-purpose`；`session-title` 等辅助调用不计入按轮积分，但计入会话累计（真实扣费）。
- **落款显示名**：`Trae CN / GLM-5.3-Flash`（网关目录 `/plugin/dsh/provider.json` 的 displayName/name，Host 代理为 `/plugins/better-session/trae-catalog`）。
- Trae 模型的 composer 行内余额读数由 trae-companion 提供；本插件不再显示旧的 dock 积分 pill。当前模型由 `ui-model-selection` 的 `modelDirectories` 服务读取；该依赖缺失时本插件不显示行内余额，不阻塞插件加载。

### 轮次元信息与转写视觉清理

- **轮末元信息**（`conversation.chat.assistant-actions`，order 1000）：每轮已完成回复的操作行里，常驻 `耗时 12.3s · 费用 ¥0.0065`；行尾以落款显示 `提供方 / 模型`（取该轮最后一条路由，无路由时回退助手 provider 元数据），绝对时间右对齐放在下一行。
  - DeepSeek 费用按官方公示价目表和该轮实际 token 用量估算：缓存命中、缓存未命中、输出三桶分别计价；峰谷按**该轮发生时间**（起止均值）判断，而不是按当前时间。支持 `deepseek-flash`（含 v4/v4.1 别名）与 `deepseek-v4-pro`。
  - 费用 tooltip 会注明最近核对价目的日期（如“按 2026-12-18 核对的 DeepSeek 官方价估算”）；从核对日算起超过 30 天未复核时，明确追加“价目已过期，估算可能过时”的警告。核对日与复核期来自 `lib/pricing-data.js`，不是官方价格有效期声明。
  - 多路由重试的轮次按最后一条官方路由单价估算，tooltip 说明“按最后一条路由单价估算”。
  - 非官方路由（含 trae 网关）显示 `费用 —` 并说明该提供方或模型没有配置估算价目；官方路由只有在缓存命中、未命中、输出与精确总量齐全且自洽时才估算。缺缓存桶、总量对不上、负数/非整数或发生价目表未覆盖的缓存写入都显示 `费用 —`，不把缺失读数当成 0。
- **轮末余额刷新**：观测到新结束的轮次（挂载后 15s 时间窗内），500ms 防抖后强制刷新一次余额。
- **对话时间毫秒化**：用户消息、助手回复、轮次触发器等对话内时间统一显示为 `YYYY-MM-DD HH:mm:ss.SSS`，取消息事件的原始时间（React Fiber）保证毫秒精确；核心重渲染后由 MutationObserver 自动校正。
- **时钟与操作常驻**：用户消息的时钟、“复制”、助手回复的“复制”和“新对话分支”等操作按钮默认显示（CSS 覆盖核心的 hover 显隐），旧消息同样常驻。带轮末元信息的回复只隐藏核心重复时钟，不触碰官方用量 pill。
- **轮次分隔线**：每轮之间一条细分隔线；最后一轮不出尾部横线。
- **去掉“已完成”下划线**：移除轮次过程标题（`已完成` / `Completed`）下方的 `border-bottom`。

## 结构

```text
package.json               dsh.client(web) + dsh.bundle.patch + engines.dsh
cordis.patch.yml           insert 行：id better-session / name dsh-better-session
lib/index.js               Host 半：/plugins/better-session/state 聚合路由（余额/峰谷/网关积分单一数据源）
                           + /plugins/better-session/trae-usage 积分代理（窗口 / 会话两种口径）
                           + /plugins/better-session/trae-catalog 模型显示名代理
lib/pricing-data.js        独立的官方价目数据：来源、核对日期、复核期、模型族、别名（只存一份价格）
lib/meta.js                Host/Client 共享常量（路由、余额端点、峰谷时段、节假日表与维护元数据/覆盖检查）
lib/turncost.js            Client 内联纯函数层：峰谷判定、价目解析与校验、复核状态、路由选择、费用估算、格式化、快照查找
client/index.js            Client 半源码（__ModuleLoader__ 闭包内体），只 require react / react/jsx-runtime
scripts/build.mjs          构建 lib/client.js（内联 pricing-data+meta+turncost）+ 离线校验（purity / 路由一致性 / 外壳形态 / 符号不撞名 / sanity 断言）
scripts/check-maintenance.mjs  维护到期检查（价目超过复核期、节假日表缺少当前/次年覆盖时返回非零）
test/turncost.test.mjs     纯函数与 DSH 0.3 ChatSnapshot 形状测试（含与 Host isPeakTime 两年逐时对照）
test/host.test.mjs         Host 半契约测试（credentials / webServer 路由 / request-headers / Trae 代理）
docs/MAINTENANCE.md        价目/峰谷规则月度与年度维护清单、核对记录
```

## 数据与安全

- **凭据不出 Host**：API key 通过 `credentials.resolve('DEEPSEEK_API_KEY')` 解析（覆盖凭据存储与启动环境变量），仅用于 Host 进程内调用官方余额接口；浏览器只拿到聚合 JSON。
- 账号渠道复用 DSH 内置 `deepseekAccount` 服务的 `getBalance`（未登录返回 null，账户渠道不显示行内余额）。
- 服务端缓存：成功 30s / 失败 10s；客户端共享 store 轮询 60s、最小拉取间隔 20s、行内余额挂载时按需补拉、轮末防抖强制刷新。
- **路由继承 DSH `webServer` 的默认登录鉴权**，只接受同源 GET/HEAD（带 Origin 时校验 Host 头），不返回 CORS 头，`Cache-Control: no-store`。
- Trae 网关地址只在 Host 进程内从 DSH home 的 `trae-companion.json` 读取；浏览器只拿聚合后的积分结果，不接触网关地址与 key。

## 价格与峰谷规则

峰谷口径为官方定价页脚注 2（`lib/meta.js` 单一来源，Host/Client 两半共用；规则最近复核 2026-12-18）：

- 高峰 = 北京时间周一至周五（不含法定节假日）9:00–12:00、14:00–18:00；
- 其余（周末、法定节假日全天、调休上班的周末）均为谷时，谷价 = 峰价一半。
- 内置 2026–2027 两年国务院法定节假日表，每年 11 月需在 `lib/meta.js` 追加次年区间。当前年缺失全年提醒；次年缺失从 11 月起提醒；正常时 `npm run maintenance` 退出 `0`，需要维护时退出 `1` 并列出缺失年份。

价目数据位于 `lib/pricing-data.js`，来源为 [DeepSeek 官方「模型 & 价格」](https://api-docs.deepseek.com/zh-cn/quick_start/pricing)，**2026-12-18 实际核对**。`families` 每个模型族只维护一份价格，`aliases` 只映射到族名；`capturedAt` 是本插件核对日期，`reviewAfterDays` 是自定的复核期限。当前值：

| 模型 | 时段 | 缓存命中 ¥/M | 缓存未命中 ¥/M | 输出 ¥/M |
|---|---|---:|---:|---:|
| `deepseek-flash`（同一族；别名见数据文件） | 峰 | 0.04 | 2 | 8 |
| `deepseek-flash` | 谷 | 0.02 | 1 | 4 |
| `deepseek-v4-pro` | 峰 | 0.30 | 9 | 27 |
| `deepseek-v4-pro` | 谷 | 0.15 | 4.5 | 13.5 |

费用是**按官方价目表估算**，不是服务端账单。超过复核期后客户端会提示价格可能过期，但不会自动猜测新价格或伪造最新价。

维护节奏与逐项核对步骤见 [docs/MAINTENANCE.md](docs/MAINTENANCE.md)：每月/每 30 天复核价目，每年 11 月复核峰谷与法定节假日表。

## 开发、测试与安装

要求 Node.js 20+。运行、构建和测试没有第三方 npm 依赖；也不需要先 `npm install`。

```sh
# 重新生成 lib/client.js（修改 client/index.js / lib/turncost.js / lib/pricing-data.js / lib/meta.js 后必须运行）
npm run build

# 纯函数/ChatSnapshot 形状测试 + Host 契约测试
npm test

# 构建并跑全部测试
npm run check

# 检查价目是否超过复核期、节假日表是否该更新（到期时退出 1，可接 CI 定时任务）
npm run maintenance
```

安装到 DSH（0.3.0-rc.3 实测）：

- 在 DSH 的 **Plugins** 页面将本仓库目录作为本地插件添加；插件管理器会把 `link:<本仓库绝对路径>` 记入目标 profile 的依赖与 bundles。本机已安装于 `desktop` profile，安装项为 `C:\Users\yzn\project\dsh-better-session` 的目录链接。
- 源码目录即安装目录（link），因此构建后通常只需在插件管理中对该插件重新启用/重载（或重开 DSH）即可让 Host 与 Client 产物重新装载。仅修改源码不重新构建，不会更新浏览器端 `lib/client.js`。

## 验证清单

1. `npm test`：27 个纯函数 / ChatSnapshot 形状 / 维护状态测试 + 1 个 Host 契约测试全部通过（Host 的 Trae 网关请求使用测试桩，不发真实网络请求）。
2. `npm run build`：purity、两半路由一致、内联符号与 sanity 断言全部通过；Client 仅 require `react` / `react/jsx-runtime`。
3. `npm run maintenance`：核对日当天检查通过；用 `npm run maintenance -- --now 2027-03-01` 可验证过期提示、`--now 2027-11-01` 可验证次年节假日表提醒（两者退出码应为 `1`，不改系统时间）。
4. 安装后通过 DSH 实时 Slots 检查，确认 `better-session` 的两个条目 active，且旧槽位不再有本插件条目：
   - `conversation.input.right` → `better-session-balance-inline`（order 1，与 trae-companion 的 `trae-credit` 同槽位）
   - `conversation.chat.assistant-actions` → `better-session-turn-meta`（order 1000）
5. 在已登录的 Web 页面手动确认：
   - 选中 DeepSeek API 模型时，模型选择器左侧显示 `¥ 余额 x,xxx.xx`，数值与 API 渠道余额一致；切到 DeepSeek 账号模型时显示账号钱包余额；切到 Trae 模型时，这里只显示 trae-companion 的余额读数，本插件不额外渲染。
   - 模型菜单根页不再出现本插件的余额行，`conversation.composer.dock` 不再出现本插件的余额/积分 pill；点击行内余额出现加载环并立即刷新，查询失败后仍可重试。
   - trae 模型：轮末出现 `耗时 … · 消耗 …`（最新一轮带 `本会话 …`），落款显示 `Trae CN / GLM-5.3-Flash`。DeepSeek 模型：轮末 `费用 …`。
   - 每轮回复操作行出现 `耗时 … · 费用 …` 与 `提供方 / 模型` 落款 + 毫秒时间，且不出现重复核心时钟、官方用量 pill 仍可点开；对话内时间全部为 `YYYY-MM-DD HH:mm:ss.SSS`；复制/分支按钮无需悬停即见；轮间有分隔线；“已完成”下方无横线。
   - Console 无 `slot entry crashed` / fiber FAILED；非 DeepSeek 模型行外观与官方一致。
6. 卸载插件并重载后，槽位、样式、时钟改写无残留。

## 已知边界

- **不抢注模型标签槽位**：`conversation.input.model.label`（single, inline）保持由模型目录 / Trae companion 的条目负责，本插件不再保留未注册的 `ModelLabel` 组件，也不依赖 DSH 内部 UI primitives。DeepSeek 余额只出现在 composer 模型选择器左侧的 `conversation.input.right`；`/model` 命令弹层与模型菜单不显示余额。
- **trae 轮积分**：轮末读数走 TraeProvider 网关的 `/api/usage/turn?start&end`（按时间窗归集，结算延迟通常 1–8 秒），Host 代理为 `/plugins/better-session/trae-usage`；网关地址取自 `$DSH_HOME/trae-companion.json`（由 `@local/dsh-trae-companion` 写入）。pending 时轮询、超时显示 `消耗 —`，不伪造 0。时间窗无法区分同时进行的两个 DSH 会话；单可见会话的 Web UI 下可接受。
- **轮末余额刷新是 60s 轮询 + 按需 + 轮末补拉的组合**：未移植“页面可见时每 5s 轮询”，峰谷翻面靠 store 定时器，不依赖高频轮询。
- **轮末时钟改写不碰用量面板**：官方 turn-tail 的 `endInfo` 在 Detailed 模式含用量 pill；时钟层只改写其中的纯文本时钟 span，重复时钟由 `data-btrs-core-clock` 标记后隐藏。
- 节假日表目前只含 2026/2027；过期年份回退为“仅周末+已列节假日”规则（法定节假日当天的 weekday 会被误判为峰时）。运行时只提示、不自动获取新节假日，需按维护清单更新 `lib/meta.js` 的 `HOLIDAY_RANGES / HOLIDAY_YEARS / HOLIDAY_RULES_META.reviewedAt`。
- 价目表同样是人工核对快照：到期后 tooltip 会明确警告，但不会自动联网取价或自动改价；如需更新，按 `docs/MAINTENANCE.md` 修改独立数据文件并重新构建。
- 行内余额按当前模型渠道展示；`is_available=false`（API 余额不足）当前不做特殊警示，后续可加。`conversation.input.right` 与 trae-companion 共用，后者若改动槽位或 DOM 顺序可能影响相邻布局。
- 绝对时钟依赖核心的 `data-clock` / `data-turn-trigger` DOM 约定与 React Fiber 私有指针（`__reactFiber$…`）；核心升级若改变这些约定，改写会静默不生效（保留核心原文本，不显示假毫秒）。轮次分隔线/常态操作行与去下划线也依赖当前核心 DOM 属性（`data-chat-flow-kind`、`data-turn-tail`、`data-turn-process`、`data-actions-reveal`）。
