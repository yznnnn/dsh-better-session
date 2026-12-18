# better-session

独立维护的 DeepSeek Harness（DSH）Web 会话体验插件，包名 `dsh-better-session`。当前适配并安装验证于 **DSH 0.3.0-rc.3**（`desktop` profile）。

## 功能

### 余额与峰谷

- **模型菜单根页信息行**：每个可用渠道一行 `渠道 余额 [峰/谷徽标] 含赠金 …`。
  - 渠道自动适配：配置了 `DEEPSEEK_API_KEY` 显示 **API** 余额（api.deepseek.com）；登录了 DeepSeek 账号显示 **账户** 钱包余额；两者都有则两行并列。
- **常驻计费 pill**（`conversation.composer.dock`，order 2）：排在官方 StatsPills（活动/用量）之后的同一环境读数行，`¥42.16 [谷]`。峰谷为单字徽标（主题 success/warn 色 + color-mix 底色，悬停徽标见全称），峰谷切换时刻由 store 定时器到点自动翻面（±1.5s）。
- **点击 pill 立即强制刷新**：点击 / Enter / Space 触发一次强制读取，金额变灰 + 加载环（最短停留 450ms）；悬停 pill 给完整口径（两渠道并存时附另一渠道余额）、最近更新时间与刷新提示。
- **刷新失败保留上次读数**：首次读取失败时保持安静的 pill 不渲染；已有成功读数后若临时刷新失败，继续显示上次余额/积分，并在悬停提示中说明“最近一次刷新失败”，后台轮询/再次点击可恢复。
- 仅在**有会话**时渲染（槽位为 session 作用域，与官方 StatsPills 行为一致）。

### Trae 轮次积分（网关口径）

- **轮末积分**：trae 路由的回复操作行显示 `耗时 8.3s · 消耗 0.35`；最新一轮再追加 `本会话 0.37`（会话累计，含标题生成等辅助调用）。
- **口径**：按轮积分来自 TraeProvider 网关 `/api/usage/turn`（时间窗归集，`marginMs=0`），会话累计来自 `/api/usage/session`；`pending` 时轮询、超时显示 `消耗 —`，不伪造 0。
- **辅助调用**：Host 通过 `llm-pi-ai/request-headers` 注入 `x-dsh-session` / `x-dsh-purpose`；`session-title` 等辅助调用不计入按轮积分，但计入会话累计（真实扣费）。
- **落款显示名**：`Trae CN / GLM-5.3-Flash`（网关目录 `/plugin/dsh/provider.json` 的 displayName/name，Host 代理为 `/plugins/better-session/trae-catalog`）。
- **模型 pill**：选中 trae 模型时，composer 常驻 pill 显示 `积分 1574.79`（点击刷新，悬停含已用与本会话积分）；选中 DeepSeek 模型时保持 `¥xx.xx [峰/谷]`。当前模型由 `ui-model-selection` 的 `modelDirectories` 服务读取；该依赖缺失时平滑回退到余额 pill，不阻塞插件加载。

### 轮次元信息与转写视觉清理

- **轮末元信息**（`conversation.chat.assistant-actions`，order 1000）：每轮已完成回复的操作行里，常驻 `耗时 12.3s · 费用 ¥0.0065`；行尾以落款显示 `提供方 / 模型`（取该轮最后一条路由，无路由时回退助手 provider 元数据），绝对时间右对齐放在下一行。
  - DeepSeek 费用按官方公示价目表和该轮实际 token 用量估算：缓存命中、缓存未命中、输出三桶分别计价；峰谷按**该轮发生时间**（起止均值）判断，而不是按当前时间。支持 `deepseek-flash`（含 v4/v4.1 别名）与 `deepseek-v4-pro`。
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
lib/meta.js                Host/Client 共享常量（路由、余额端点、峰谷时段、节假日表）
lib/turncost.js            Client 内联纯函数层：峰谷判定、官方价目、路由选择、费用估算、格式化、快照查找
client/index.js            Client 半源码（__ModuleLoader__ 闭包内体），只 require react / react/jsx-runtime
scripts/build.mjs          构建 lib/client.js（内联 meta+turncost）+ 离线校验（purity / 路由一致性 / 外壳形态 / 符号不撞名 / sanity 断言）
test/turncost.test.mjs     纯函数与 DSH 0.3 ChatSnapshot 形状测试（含与 Host isPeakTime 两年逐时对照）
test/host.test.mjs         Host 半契约测试（credentials / webServer 路由 / request-headers / Trae 代理）
```

## 数据与安全

- **凭据不出 Host**：API key 通过 `credentials.resolve('DEEPSEEK_API_KEY')` 解析（覆盖凭据存储与启动环境变量），仅用于 Host 进程内调用官方余额接口；浏览器只拿到聚合 JSON。
- 账号渠道复用 DSH 内置 `deepseekAccount` 服务的 `getBalance`（未登录返回 null，渠道行自动隐藏）。
- 服务端缓存：成功 30s / 失败 10s；客户端共享 store 轮询 60s、最小拉取间隔 20s、菜单打开时按需补拉、轮末防抖强制刷新。
- **路由继承 DSH `webServer` 的默认登录鉴权**，只接受同源 GET/HEAD（带 Origin 时校验 Host 头），不返回 CORS 头，`Cache-Control: no-store`。
- Trae 网关地址只在 Host 进程内从 DSH home 的 `trae-companion.json` 读取；浏览器只拿聚合后的积分结果，不接触网关地址与 key。

## 价格与峰谷规则

峰谷口径为官方定价页脚注 2（`lib/meta.js` 单一来源，Host/Client 两半共用）：

- 高峰 = 北京时间周一至周五（不含法定节假日）9:00–12:00、14:00–18:00；
- 其余（周末、法定节假日全天、调休上班的周末）均为谷时，谷价 = 峰价一半。
- 内置 2026–2027 两年国务院法定节假日表，每年 11 月需在 `lib/meta.js` 追加次年区间。

价目（2026-10 抓取，`lib/turncost.js`）：

| 模型 | 时段 | 缓存命中 ¥/M | 缓存未命中 ¥/M | 输出 ¥/M |
|---|---|---:|---:|---:|
| `deepseek-flash`（含 v4/v4.1 别名） | 峰 | 0.04 | 2 | 8 |
| `deepseek-flash` | 谷 | 0.02 | 1 | 4 |
| `deepseek-v4-pro` | 峰 | 0.30 | 9 | 27 |
| `deepseek-v4-pro` | 谷 | 0.15 | 4.5 | 13.5 |

费用是**按官方价目表估算**，不是服务端账单。

## 开发、测试与安装

要求 Node.js 20+。运行、构建和测试没有第三方 npm 依赖；也不需要先 `npm install`。

```sh
# 重新生成 lib/client.js（修改 client/index.js / lib/turncost.js / lib/meta.js 后必须运行）
npm run build

# 纯函数/ChatSnapshot 形状测试 + Host 契约测试
npm test

# 构建并跑全部测试
npm run check
```

安装到 DSH（0.3.0-rc.3 实测）：

- 在 DSH 的 **Plugins** 页面将本仓库目录作为本地插件添加；插件管理器会把 `link:<本仓库绝对路径>` 记入目标 profile 的依赖与 bundles。本机已安装于 `desktop` profile，安装项为 `C:\Users\yzn\project\dsh-better-session` 的目录链接。
- 源码目录即安装目录（link），因此构建后通常只需在插件管理中对该插件重新启用/重载（或重开 DSH）即可让 Host 与 Client 产物重新装载。仅修改源码不重新构建，不会更新浏览器端 `lib/client.js`。

## 验证清单

1. `npm test`：24 个纯函数 / ChatSnapshot 形状测试 + 1 个 Host 契约测试全部通过（Host 的 Trae 网关请求使用测试桩，不发真实网络请求）。
2. `npm run build`：purity、两半路由一致、内联符号与 sanity 断言全部通过；Client 仅 require `react` / `react/jsx-runtime`。
3. 安装后通过 DSH 实时 Slots 检查，确认 `better-session` 的三个条目 active：
   - `conversation.input.model.options` → `better-session-balance-row`（order 100）
   - `conversation.composer.dock` → `better-session-balance-pill`（order 2，紧随 activity 0 / usage 1）
   - `conversation.chat.assistant-actions` → `better-session-turn-meta`（order 1000）
4. 在已登录的 Web 页面手动确认：
   - 对话栏 pill `¥xx.xx [峰/谷]`，点击出现加载环并立即刷新；打开模型菜单根页出现余额信息行。
   - trae 模型：轮末出现 `耗时 … · 消耗 …`（最新一轮带 `本会话 …`），落款显示 `Trae CN / GLM-5.3-Flash`；模型 pill 显示 `积分 …`。DeepSeek 模型：轮末 `费用 …`，pill `¥… 峰/谷`。
   - 每轮回复操作行出现 `耗时 … · 费用 …` 与 `提供方 / 模型` 落款 + 毫秒时间，且不出现重复核心时钟、官方用量 pill 仍可点开；对话内时间全部为 `YYYY-MM-DD HH:mm:ss.SSS`；复制/分支按钮无需悬停即见；轮间有分隔线；“已完成”下方无横线。
   - Console 无 `slot entry crashed` / fiber FAILED；非 DeepSeek 模型行外观与官方一致。
5. 卸载插件并重载后，槽位、样式、时钟改写无残留。

## 已知边界

- **不抢注模型标签槽位**：`conversation.input.model.label`（single, inline）保持由模型目录 / Trae companion 的条目负责，本插件不再保留未注册的 `ModelLabel` 组件，也不依赖 DSH 内部 UI primitives。余额信息只在 composer 模型选择菜单根页出现；`/model` 命令弹层不走该槽位。
- **trae 轮积分**：轮末读数走 TraeProvider 网关的 `/api/usage/turn?start&end`（按时间窗归集，结算延迟通常 1–8 秒），Host 代理为 `/plugins/better-session/trae-usage`；网关地址取自 `$DSH_HOME/trae-companion.json`（由 `@local/dsh-trae-companion` 写入）。pending 时轮询、超时显示 `消耗 —`，不伪造 0。时间窗无法区分同时进行的两个 DSH 会话；单可见会话的 Web UI 下可接受。
- **轮末余额刷新是 60s 轮询 + 按需 + 轮末补拉的组合**：未移植“页面可见时每 5s 轮询”，峰谷翻面靠 store 定时器，不依赖高频轮询。
- **轮末时钟改写不碰用量面板**：官方 turn-tail 的 `endInfo` 在 Detailed 模式含用量 pill；时钟层只改写其中的纯文本时钟 span，重复时钟由 `data-btrs-core-clock` 标记后隐藏。
- 节假日表只含 2026/2027；过期年份回退为“仅周末+已列节假日”规则（法定节假日当天的 weekday 会被误判为峰时）——每年 11 月更新 `lib/meta.js` 的 `HOLIDAY_RANGES`。
- API 渠道余额优先展示；`is_available=false`（余额不足）当前不做特殊警示，后续可加。
- 绝对时钟依赖核心的 `data-clock` / `data-turn-trigger` DOM 约定与 React Fiber 私有指针（`__reactFiber$…`）；核心升级若改变这些约定，改写会静默不生效（保留核心原文本，不显示假毫秒）。轮次分隔线/常态操作行与去下划线也依赖当前核心 DOM 属性（`data-chat-flow-kind`、`data-turn-tail`、`data-turn-process`、`data-actions-reveal`）。
