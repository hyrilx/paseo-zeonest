---
feature: custom-usage-monitor
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# 自定义用量监控 规格契约

## 领域术语与边界

### 核心术语

- **监控策略（`UsageStrategy`）与原生用量源映射**：单条自定义 HTTP 网关采集与指标映射配置（上限 `32` 条，ID 匹配 `^[a-z0-9][a-z0-9._-]{0,47}$`）。服务端启动期按 `1:1` 同步注册为 Paseo 原生 `UsageSource`（源 ID `custom-usage.<id>`，账户 `key` 为 `hashAccountKey("zeonest-custom-usage:<id>")`，`UsageAccount.input` 严格仅含 `{ strategyId }`）。
- **启动冻结快照（`RegisteredSourceSnapshot`）与热生效边界**：Paseo `0.22.1` 仍在服务端同步入口返回时冻结 `UsageSource` 目录且 `registerUsageSource` 返回 `void` 无卸载句柄：
  - **需重载插件生效项**：新增或删除策略（含改写策略 `id`）、修改 `name`、`icon` 或 `refresh`（`automatic` / `manual`），由 `computePendingReloadReasons` 比对启动快照输出待同步原因（策略排序调整即时落盘，原生源注册顺序于下次重载同步，不单独触发 `pendingReload`）。
  - **保存即热生效项**：单条策略 `enabled` 启停、`request`（URL、方法、鉴权方式、API Key、自定义请求头、Body、超时、附加请求 `res2`）、`planLabel`、`accountLabel`、指标公式与重置规则，于下次用量刷新时动态重读生效。
- **联合求值上下文（`FormulaEvalContext`）与三类原生指标**：将主响应 `res`（对象顶层字段支持免 `res.` 前缀直读）、可选第二响应 `res2`、小写响应头 `headers`、主状态码 `status` 与基准毫秒时间戳 `nowMs` 注入无 `eval` 公式引擎，映射为 `UsageWindow`（`<= 8`，四类百分比模式 + 驱动宿主原生耗尽速度 Pace 预测的 `durationSeconds`）、`UsageBalance`（`<= 8`，单位 `usd | credits | requests | tokens`）与 `UsageDetail`（`<= 12`），辅以支持 `=` 前缀公式求值的 `planLabel` 与卡片页脚 `accountLabel`。
- **三态凭据传输模型**：磁盘持久态 `UsageStrategy`（含明文 `apiKey`）→ 客户端只读态 `PublicUsageStrategy`（剥离 `apiKey`，仅回传 `hasApiKey` 与 `maskSecret` 掩码预览）→ 模板分享态 `ExportedStrategy`（剥离 `apiKey` 并清空敏感请求头值）；编辑保存与在线测试通过 `keepExistingKey` 在服务端单向复用既有密钥。

### 职责范围（Scope）

- 在子功能原生配置页（及启用态全局命令中心快捷入口）提供多网关策略增删改、单条启停、排序、克隆、8 套预置模板创建、脱敏 JSON 导入导出、真实 HTTP 连接测试与样例 JSON 离线调试、实时 Paseo 用量卡片预览及扁平 JSON 字段路径拾取。
- 将已启用策略接入 Paseo 原生「使用情况」面板与侧边栏用量摘要（`feature.json` 标签为 `["观测分析", "通用"]`，因直接复用宿主原生用量界面而不设第三维插件自有界面入口标签）。

### 非目标（Non-Goals）

- 不自建独立侧边栏监控大盘、历史消耗时序存储、插件后台轮询定时器或超额推送告警（自动刷新缓存、手动刷新语义与全局「检查用量」隐私开关完全交由 Paseo 原生 `UsageSource` 托管）。
- 不支持会话级（`scope.kind === "session"`）用量发现、交互式 OAuth 令牌刷新或超过 2 个接口的链式编排。
- 不支持非 `http(s)://` 协议，亦不在 `fetch` 层显式禁绝标准 HTTP 重定向。
- 不支持上传自定义 SVG 文件或远程图标 URL；不使用 Paseo 原生 `defineSettings` 存储策略或密钥；不在 `StrategyStore` 引入跨进程文件锁、`O_NOFOLLOW` 软链校验或 revision 乐观锁。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/settings.tsx`（关闭态始终可用）**：导出 `custom-usage-monitor-settings` 原生配置页，子功能未启用时仍可完整编辑策略、离线调试样例 JSON 与发起在线连接测试。
- **`client/index.ts`（受壳开关控制）**：仅在启用态注册全局命令 `custom-usage-monitor-settings`（「自定义用量监控：管理策略」），调用 `openSettings("custom-usage-monitor-settings")` 经壳 Proxy 直达配置页，cleanup 逆序注销。
- **`server/settings.ts`、`server/rpc.ts` 与 `server/index.ts` 三入口职责切分**：衔接 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 与 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)：
  - `server/settings.ts` 在壳读取开关前同步注册支撑配置页自治的 7 个 RPC，未启用态保持可用以允许启用前配通网关；插件 teardown 置 `closed = true` 后在调用入口由 `ensureOpen()` 拒绝新请求。
  - `server/rpc.ts` 在壳异步读取开关前经 `readStrategiesSync` 同步读取 `strategies.json`，逐条调用 `server.registerUsageSource` 并通过 `setRegisteredSnapshot` 固化启动快照（teardown 时清空快照与动态账号标签缓存）。
  - `server/index.ts` 仅在功能启用后调用 `activateFeature()` 持有当前世代激活令牌；未启用或停用后 `UsageSource.discover()` 返回 `[]`（零账号源在 Paseo 原生面板与侧边栏完全隐身）、`fetch()` 返回 `unavailable({ kind: "no_quota" })`。当 `accountLabel` 为 `=` 动态公式或留空时，`discover()` 按内存 `dynamicAccountLabels`（最近一次成功 `fetch` 写入）→ `endpoint` 域名回退生成页脚标签。

### RPC 与原生贡献矩阵

| 入口文件 | 原生贡献 / RPC 名称 | 开关守卫与数据契约 |
| --- | --- | --- |
| `client/settings.tsx` | 设置页 `custom-usage-monitor-settings` | 关闭态可访问；由壳「功能集」承载并注入 `PluginSurfaceProps` |
| `client/index.ts` | 全局命令 `custom-usage-monitor-settings` | 仅启用态挂载；透明跳转 `custom-usage-monitor-settings` |
| `server/rpc.ts` | `registerUsageSource` (`custom-usage.<id>`) | 启动同步注册；`discover` 仅在 `isFeatureActive() && scope.kind === "global" && latest.enabled` 时返回单账号 |
| `server/index.ts` | `activateFeature()` 激活世代令牌 | 仅启用态执行；cleanup 时失效当前 `Symbol` 令牌 |
| `server/settings.ts` | `zeonest.custom-usage-monitor.strategies.{list,toggle,reorder}` | 关闭态可用（teardown 后拒绝）；均返回脱敏 `StrategiesStateOutput` 与最新 `pendingReasons` |
| `server/settings.ts` | `zeonest.custom-usage-monitor.strategies.{save,delete,import}` | 关闭态可用；`save` 支持 `previousId` 改名/改 ID 与 `keepExistingKey`，`import` 单批 `1..32` 条 |
| `server/settings.ts` | `zeonest.custom-usage-monitor.strategies.test` | 关闭态可用；传入非空 `mockJson` 走零网络离线求值，否则走真实网关探测（可复用 `existingId` 已存密钥） |

### 存储、网关请求与求值契约

| 模块 / 资产 | 容量与权限边界 | 运行与异常语义 |
| --- | --- | --- |
| `StrategyStore` (`strategies.json`) | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/custom-usage-monitor/strategies.json`（`v1`，`<= 32` 条） | 目录 `0o700` + 同目录 `.{uuid}.tmp` `0o600` 原子 `rename`（失败自动 `unlink`）；进程内按 `filePath` 串行 Promise 写队列防并发覆写；读取按 `id` 去重，同步启动读取遇文件缺失或损坏记录错误并回退 `[]` |
| `fetchStrategyData` 网关请求器 | 主请求 + 可选串行 `secondary`（`GET`/`POST`，请求头 `<= 20`，Body `<= 32 KiB`，单响应 `<= 2 MiB`） | 展开模板后强制校验 `http(s)://`；按 **UTC** 展开 `{{today}}`/`{{tomorrow}}`/`{{monthStart}}`/`{{monthEnd}}` 及 `{{timestamp}}`/`{{timestampMs}}`/`{{key}}`；支持 `bearer`（不覆盖显式 `Authorization` 头）/`header`/`query`/`none` 鉴权；主超时 `1000..18000ms`（默认 `15s`），`secondary` 共享剩余预算（保底 `1500ms`）；`401/403` 映射原生 `rejected`，`429` 解析 `Retry-After`（封顶 `86400s`）透传 `retryAt` |
| 安全公式引擎 (`shared/formula.ts`) | 表达式 `<= 1024` 字符，语法嵌套深度 `<= 40`；`flattenJsonFields` 单源 `<= 120` 项、深度 `<= 6`、数组前 `10` 项 | 纯 TS 词法与递归下降 AST 求值，内置 `pct`/`num`/`round`/`floor`/`ceil`/`abs`/`min`/`max`/`clamp`/`sum`/`len`/`find`/`coalesce`/`format`/`str`/`lower`/`upper`/`now` 18 个函数；`coerceNumber` 自动剥离千分位逗号；除零/模零返 `null`；窗口色阶 `>90 danger`、`>=70 warning`、`<=70 ok`，无上限余额按 `remaining <= 0` 判 `danger` |
| 10 模多时区重置器 (`shared/reset.ts`) | `none`、`daily`、`weekly`、`monthly`（`1..31` 日）、`rolling`（`1..525600` 分钟）、`field_{iso,unix_s,unix_ms,relative_s}`、`formula` | 时区兼容 `UTC`/`GMT`/`Z`、`local`、固定偏移 `UTC±HH[:mm]`（`<= 14h`）与 IANA 时区（`Intl.DateTimeFormat` 二次收敛解算夏令时）；`monthly` 按目标月真实天数夹逼并由相邻周期差反推 `durationSeconds`；`formula` 与 `rolling` 锚点按 `< 1e11` 自动区分 Unix 秒与毫秒 |
| 矢量图标与网关预设 (`icons.ts` / `presets.ts`) | 20 个 `24x24` `stroke="currentColor"` 单色 SVG + 8 套内置网关预设 | `assets/usage-icons/*.svg` 列入根 `package.json` 发布白名单供服务端宿主路径校验，`shared/icons.ts` 维护同源内联 SVG 供客户端主题染色；`testStrategyRpc` 原始响应预览截断上限 `8000` 字符 |

### 界面与交互约束

- **无外层嵌套滚动与响应式折列**：配置页根节点为普通 `<View>` 以复用宿主设置页滚动容器；策略列表与六段式 `StrategyEditor` 原地切换，`layout.compact` 下双栏表单自动折为纵向堆叠且图标网格由 `72px` 收窄至 `64px`。
- **弹窗与凭据遮罩**：模板选择（`PresetPickerModal`）与脱敏导入导出（`ImportExportModal`，兼容单对象、数组与 `{ strategies }` 三种导入载荷）统一使用原生 `<Modal>` + `<Modal.Content>`；API Key 输入框默认启用 `secureTextEntry`。
- **本地实时预览与焦点感知字段拾取**：编辑器基于「样例 JSON 离线调试」或最近一次成功测试载荷在客户端即时重算 `UsagePreviewCard`（客户端本地重算时 `headers` 为空对象，服务端 `testStrategyRpc` 实时探测与正式 `fetch` 注入真实小写响应头）、`ResetRuleEditor` 预计下次重置时间与诊断提示；`JsonFieldExplorer` 渲染前 `40` 条匹配字段胶囊，支持「仅看数值」筛选，点选时直填当前聚焦公式框（聚焦 `planLabel` / `accountLabel` 自动补 `=` 前缀，未聚焦时复制路径）。
- **保存前双重校验门禁**：提交保存除执行 `strategyWriteInputSchema`（含窗口/余额/明细组内 ID 唯一性及 `header`/`query` 鉴权参数名必填）外，前端强制要求至少配置 1 项指标（窗口、余额或明细）且全部必填/非空公式通过 `validateFormula` 语法预检。

### 公开测试接缝（Test Seams）

- **纯共享算法与打包白名单接缝**：通过 `shared/{formula,reset,evaluate,icons,presets,schema}` 与根 `tests/package.test.ts` 验证 20 个 SVG 磁盘字节一致性与 `findSvgIconProblem` 校验、8 套预设离线零诊断求值、原型链阻断、多时区月末夹逼及 `npm pack` 白名单完整性。
- **服务端存储、请求器与原生用量源接缝**：在系统临时目录通过 `StrategyStore`、`fetchStrategyData`（注入 `fetchImpl` 桩）、`registerCustomUsageSources` 与 `registerSettingsHandlers` 驱动 `0o600` 原子落盘、双请求拼接、`429 Retry-After`、错误密钥脱敏、未启用态零账号隐身与单策略热启停（RN 界面明暗/compact 排版与 Paseo 原生面板 Pace 预测在独立预览宿主实测）。

## 核心不变量

- **未启用态与非全局作用域原生用量源零暴露**：功能未激活、停用 cleanup 后或 `scope.kind !== "global"` 时，所有 `UsageSource.discover()` 必须返回 `[]` 且 `fetch()` 返回 `unavailable({ kind: "no_quota" })`；单策略 `enabled: false` 保存后无需重载插件即于下次 `discover()` 隐藏（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **关闭态配置 RPC 自治与卸载守卫**：`server/settings.ts` 注册的 7 个策略管理与测试 RPC 在子功能关闭态保持可用以支持启用前配置与探测，插件 teardown 置 `closed = true` 后在调用入口拒绝新请求（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **启动快照比对与待重载原因精确判定**：服务端同步注册期固化 `RegisteredSourceSnapshot`，`computePendingReloadReasons` 仅在策略新增、删除或 `name` / `icon` / `refresh` 与启动快照失配时标记 `pendingReload: true`，修改热生效字段严禁误报重载警告（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **`strategies.json` 受限权限原子写入与进程内串行互斥**：策略持久化必须确保目录 `0o700`、同目录临时文件 `0o600` 经 `rename` 原子替换并按文件路径在进程内串行排队执行，单宿主策略总数不超过 `MAX_STRATEGIES = 32`（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **API Key 全链路零明文回传、单向复用与报错脱敏**：密钥严禁写入 `defineSettings` 或 `UsageAccount.input`（严格仅含 `{ strategyId }`）；客户端读取必须经 `toPublicStrategy` 剥离 `apiKey`（仅含 `hasApiKey` 与掩码预览），编辑与在线测试通过 `keepExistingKey` 在服务端单向复用旧密钥，克隆策略强制清空密钥；长度 `>= 4` 的密钥在网络异常与非 2xx 响应摘要中必须经 `scrubSecret` 替换为 `[REDACTED]`（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **脱敏导出剥离敏感凭据与导入非破坏性去重**：`toExportedStrategy` 必须移除 `apiKey` 字段并将名称匹配 `/authorization|cookie|token|key|secret/i` 的请求头值清空；`importTemplates` 在 `32` 条上限内遇同名 ID 必须经 `slugifyStrategyId` 自动递增去重且置空 `apiKey`，严禁覆盖既有策略（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **无动态代码执行、语法边界与原型链硬隔离**：`shared/formula.ts` 严禁使用 `eval` 或 `new Function`，强制表达式长度 `<= 1024` 与语法嵌套深度 `<= 40`；属性访问与 `flattenJsonFields` 必须拦截 `__proto__`、`prototype`、`constructor` 且对象仅通过 `Object.prototype.hasOwnProperty` 读取自有键（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **数值容错求值、除零保护与空指标降级**：除零与模零必须返回 `null` 而非 `Infinity`/`NaN`，窗口百分比夹逼至 `[0, 100]`（`limit <= 0` 返回 `null` 并记录诊断）；正式 `UsageSource.fetch` 在窗口、余额与明细全为空时必须降级返回 `unavailable({ kind: "no_quota" })`（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **网关协议白名单、UTC 模板展开、双请求共享超时与 `401/403/429` 映射**：展开占位符后的主/副请求 URL 仅允许 `http:` 或 `https:` 且单响应 `<= 2 MiB`；日期占位符统一按 UTC 展开；主超时限制 `1000..18000ms` 且 `secondary` 共享剩余预算（保底 `1500ms`）；HTTP `401/403` 映射为原生 `unavailable({ kind: "rejected" })`，HTTP `429` 解析 `Retry-After`（封顶 `86400s`）输出 `retryAt`（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **多时区重置未来推进、月末天数夹逼与 `durationSeconds` 推导**：`daily`、`weekly`、`monthly` 与无未来锚点的 `rolling` 模式产出的 `resetsAt` 必须严格晚于 `nowMs` 并同步产出正整数 `durationSeconds`；`monthly` 模式在 `29..31` 日遇小月必须按目标月真实天数夹逼且跨回大月时恢复原设定日（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **内置单色 SVG 双源字节一致与预置模板离线自洽**：`USAGE_ICON_CATALOG` 全部 20 个内联 SVG 必须与随包白名单 `assets/usage-icons/*.svg` 逐字节一致并通过 Paseo `findSvgIconProblem` 校验；`STRATEGY_PRESETS` 全部 8 套预置模板对自带样例 JSON 求值必须零诊断告警且产出至少 1 项指标（验证：[feature.test.ts](../tests/feature.test.ts)、[package.test.ts](../../../tests/package.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-09 | 在 `server/rpc.ts` 按策略 `1:1` 同步独立注册 `UsageSource`（`custom-usage.<id>`），未启用时 `discover()` 返回 `[]`，`fetch()` 每次重读 `StrategyStore` | 否决单 `UsageSource` 聚合多网关（Paseo 卡片标题、图标与刷新模式绑定在源级，聚合会导致多网关无法独立命名与配图标）；否决在 `server/index.ts` 异步开关读取后再注册（Paseo `0.20.0`～`0.22.1` 仅在同步入口收集用量源且 `registerUsageSource` 无卸载句柄） | 待 Paseo SDK 支持异步动态增删改 `UsageSource` 元数据后重评免重载同步 |
| 2026-12-09 | 将 7 个策略管理与连接测试 RPC 置于 `server/settings.ts` 同步注册且不受子功能业务开关阻断 | 否决放入 `server/rpc.ts` 加 `assertFeatureActive()` 拦截：本功能配置与调试全在 `client/settings.tsx` 完成，按 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 须支持用户在首次启用并重载插件前配好模板、密钥并通过连通性测试 | 无（符合子功能配置自治契约） |
| 2026-12-09 | 自管 `$PASEO_HOME/zeonest/custom-usage-monitor/strategies.json`（`0o700`/`0o600` 原子替换 + 进程内串行写队列），不使用 `defineSettings` / `kit/client` 亦不加跨进程锁 | 否决原生 `defineSettings`：普通 JSON 设置不宜存明文 API Key，且仅提供异步 `read()` 无法支撑 `server/rpc.ts` 启动期同步读取注册 `UsageSource`；策略属单宿主个人低频配置，进程内按路径串行队列已消除并发 RPC 写覆盖 | 待 Paseo SDK 提供支持同步启动读取或异步注册用量源的原生凭据存储后重评 |
| 2026-12-09 | 内置 20 个单色 `currentColor` SVG（根 `assets/usage-icons/*.svg` + `shared/icons.ts` 双源同步），不支持上传自定义 SVG 或远程图标 URL | 否决运行时动态写 SVG 或跨目录导入：Paseo `bundle-evaluator` 以内存字符串执行服务端 bundle（无物理 `import.meta.url`），宿主强制校验插件目录内静态 `.svg` 且 `npm pack` 受严格文件白名单约束，子功能亦不可越界导入根目录资源 | 待 `UsageSourceRegistration.icon` 支持直接传入内联单色 SVG 字符串后可移除磁盘 `.svg` 副本 |
| 2026-12-09 | 自研纯 TS 递归下降公式引擎（18 个内置函数 + `Object.hasOwn` 原型链隔离）与基于 `Intl.DateTimeFormat` 二次收敛的多时区重置算法 | 否决 `eval` / `new Function`（服务端以 daemon 权限运行，导入外部策略 JSON 存在代码执行与原型污染风险）；否决纯固定偏移正则（无法处理 IANA 夏令时）或引入重型日期库（膨胀双端 bundle） | 无 |
| 2026-12-09 | 支持串行可选第二请求 `res2`（共享 `1..18s` 总超时预算）与 `429 Retry-After` 退避透传 | 否决通用多步请求图（仅 OpenAI 兼容中转 `subscription + usage` 有双接口刚需，多步编排陡增配置心智与超时风险）；否决超时上限超过 `18s`（须留出余量低于 Paseo 原生用量拉取超时） | 无 |
| 2026-12-09 | 仅通过原生 `UsageSource` 交付用量卡片（标签取 `["观测分析", "通用"]`），不自建侧边栏监控大盘或后台定时轮询 | 否决自建独立监控页与定时器：直接接入原生「使用情况」面板可自动继承宿主耗尽速度预测（Pace）、侧边栏胶囊置顶、拖拽排序与全局「检查用量」隐私开关，并避免双重轮询触发网关 `429` | 若受控词表新增原生宿主入口标签（如 `用量面板`），再评估补充第三标签 |
