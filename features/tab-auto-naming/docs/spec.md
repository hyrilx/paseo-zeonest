---
feature: tab-auto-naming
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# Tab 自动命名 规格契约

## 领域术语与边界

### 核心术语

- **双引擎命名器（`NamingEngine`）**：生成会话 Tab 标题的两套可切换后端引擎：
  - **Paseo 宿主模型（`paseo`）**：通过 `paseo.agents.create({ background: true, ... })` 创建临时后台助手会话，调用宿主已配置的 `provider/model`（支持 `follow_agent` 跟随当前对话模型或 `fixed` 指定固定模型），取回结果后在 `finally` 中强制 `archive()` 清理。
  - **自定义 HTTP 接口（`http`）**：服务端直连 OpenAI 兼容（`/chat/completions`）或 Anthropic（`/messages`）接口，支持自定义 Base URL、模型自动发现（`/models`）及可选本地免密服务（如 Ollama）；API Key 独立隔离于 `$PASEO_HOME/zeonest/tab-auto-naming/secrets.json`。
- **命名时机策略（`TriggerMode`）**：
  - `after_first_turn`（默认）：首轮对话完成（`agent.turn.after`）后结合首轮问答命名一次。
  - `on_first_message`：首条用户消息发出（`agent.turn.before`）即命名一次，追求最快出标题。
  - `periodic`：首轮完成后命名，之后每间隔 `periodicIntervalTurns` 轮复评一次（上限 `maxAutoRenames` 次）；若模型返回保留标记 `KEEP`，保持原标题不变。
- **已有标题处理与手动改名锁定（`OverwritePolicy` & `AgentNamingMetadata`）**：在 `agent.metadata["zeonest.tabAutoNaming"]` 持久化 `{ lastAutoTitle, namingCount, lastNamedTurnCount, initialTitleAtCreate, locked, updatedAt }`。`smart` 模式下首次自动命名允许覆盖 Paseo 内置默认生成标题（但跳过创建时显式传入的标题）；一旦自动命名后检测到当前 `agent.title` 与 `lastAutoTitle` 不一致，即判定用户手动改名并自动置 `locked: true` 停止后续自动覆写。另提供 `empty_only`（仅空标题命名）与 `always`（始终按策略更新）。
- **CLI 标题写回器（`CliAgentRenamer`）**：因 `@getpaseo/plugin@0.22.1` 的 `PaseoAgentHandle` 仍未暴露重命名方法，服务端参照壳重载模式先以 `paseo daemon status --home <home> --json` 核验 `workerPid === process.ppid`，再执行 `paseo agent update <agentId> --name <title> --home <home> --json` 写回 Tab 标题。

### 职责范围（Scope）

- 跨所有 Paseo Provider 自动监听会话生命周期，抽取精简对话上下文并生成符合字数、语言、表情与附加提示词约束的 Tab 标题。
- 提供关闭态仍可用的原生配置页（`tab-auto-naming-settings`），管理双引擎模型配置、受保护 API Key、命名时机、已有标题保护、风格与上下文采样，并内置「测试生成」在线试跑。
- 启用后在对话上下文提供 Command Center「重新命名当前 Tab」与「切换锁定状态」、`/rename [补充要求]` 斜杠命令，以及全局打开配置页命令。

### 非目标（Non-Goals）

- 不自动重命名 Workspace 标题或 Git 分支，不修改对话消息内容，不接管或修改 Paseo daemon 的 `config.json`（`metadataGeneration`）。
- 不把 HTTP API Key 写入 Paseo 普通 `defineSettings` JSON 或向客户端回传明文；不缓存或持久化聊天正文。
- 永不对 `background: true` 后台会话触发自动命名（防止辅助命名会话递归死循环）；不占用侧边栏入口或输入框胶囊空间。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（关闭态始终可用）**：唯一一次同步调用 `server.registerSettings(preferences)` 并向 `server/runtime.ts` 桥接配置句柄；同步注册 5 个配置页 RPC（`secret.status`、`secret.save`、`paseo.models`、`http.models`、`test`），支持在启用前配通模型与密钥并试跑；插件 teardown 置 `closed = true` 后在入口拒绝后续调用。
- **`server/rpc.ts`（同步预注册业务 RPC）**：同步声明 `agent.rename` 与 `agent.toggle-lock`，均受 `closed` 与 `server/activation.ts` 世代令牌守卫，未启用、启动失败或 cleanup 后立即拒绝业务 IO。
- **`server/index.ts`（受壳开关控制）**：激活世代令牌并注册 `agent.create.after`、`agent.turn.before`、`agent.turn.after` 钩子；配置变更经 `PluginSettings.read()` 实时热生效，无需重载插件。cleanup 倒序注销全部钩子、中止在途请求并失效世代令牌，阻断迟到异步回调写回标题或 metadata。
- **`client/index.ts`（受壳开关控制）**：注册全局配置命令、Agent 级重命名与锁定切换命令及 `/rename` 斜杠命令；任一步注册失败倒序回滚，cleanup 倒序幂等清理。
- **`client/settings.tsx`（关闭态始终可用）**：导出 `tab-auto-naming-settings`，非密钥配置复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），API Key 走独立受保护服务端 RPC 卡片，不重复渲染大标题或嵌套外层 `ScrollView`。

### 状态与持久化契约

| 存储载体 | 作用域与路径 | 权限与边界契约 |
| --- | --- | --- |
| `tab-auto-naming-preferences`（`defineSettings`） | 宿主级（`scope: "host"`, `v1`） | `{}` 解析为有效默认值（`engine: "paseo"`, `paseoModelMode: "follow_agent"`, `triggerMode: "after_first_turn"`, `overwritePolicy: "smart"`, `maxLength: 18`, `language: "auto"`, `contextTurns: 3`, `maxContextChars: 4000`）；不含任何凭据 |
| HTTP API Key（`secrets.json`） | `$PASEO_HOME/zeonest/tab-auto-naming/secrets.json` | 目录 `0o700`、同目录临时文件 `0o600` 原子 `rename` + 进程内串行写队列；客户端仅见 `hasApiKey` 与掩码预览；报错信息经 `scrubSecret` 脱敏 |
| 每会话命名态（`agent.metadata`） | `agent.metadata["zeonest.tabAutoNaming"]` | 仅存结构化状态（`lastAutoTitle`、`namingCount`、`lastNamedTurnCount`、`initialTitleAtCreate`、`locked`、`updatedAt`），零对话正文 |

### 界面与交互约束

- 配置页遵循 Paseo 原生 `SettingsSection` / `SettingsCard` / `SettingsRow` 与 `theme.colors`，宽屏与 `layout.compact`（`390px`）自动单列折排；HTTP 接口仅在选中 `http` 引擎时展示，周期复评参数仅在选中 `periodic` 模式时展示。
- API Key 输入框默认 `secureTextEntry`，与普通配置保存解耦；「测试生成」支持复用已存密钥或试用未保存密钥，明晰反馈生成结果、保留状态、模型与耗时，不暴露底层凭据。

### 公开测试接缝（Test Seams）

- **纯共享提示词与决策接缝**：`shared/{settings,prompt}`（捕获空配置默认值、字段越界、`<think>` 剥离、引号/前缀清洗、`KEEP` 判定、Unicode 截断、上下文预算分配与触发/覆盖/锁定状态机缺陷；不测私有字符串工具）。
- **服务端集成接缝**：`SecretStore`、`createCliAgentRenamer`、`generateTitleWithEngine`、`TabAutoNamingService`、`contributeSettings`、`contributeRpc`、`contributeServer`（注入临时目录、mock `exec`/`fetch`/`PaseoApi`，捕获 `0o600` 落盘、`workerPid` 校验、密钥脱敏、后台助手强制归档、并发防重入、手动改名竞态保护与未启用拒调；不测真实远端 LLM）。
- **客户端与配置页接缝**：`contributeClient` 与 `TabAutoNamingSettings`（捕获命令/斜杠命令注册回滚、`/rename` 传参、双引擎条件显隐、`kit/client` 冲突恢复、密钥单向提交与测试生成反馈；真实宿主样式与端到端改名由预览宿主验收覆盖）。

## 核心不变量

- **空配置默认值与参数边界有效**：`preferences.schema.parse({})` 必须产出完整合法默认配置，严格限制 `maxLength`（`6..80`）、`periodicIntervalTurns`（`2..20`）、`maxAutoRenames`（`1..10`）、`contextTurns`（`1..10`）、`maxContextChars`（`500..16000`）、`httpTimeoutMs`（`3000..60000`）与 `extraPrompt`（`<= 2000`）（验证：[prompt.test.ts](../tests/prompt.test.ts)）。
- **标题清洗、`<think>` 剥离、`KEEP` 识别与字符截断**：`normalizeGeneratedTitle` 必须剥离 `<think>` 推理块、包裹引号、常见标题前缀与尾部句读，在复评模式准确识别 `KEEP`，并按 Unicode 字符数截断至不超过 `Math.min(maxLength, 200)`（验证：[prompt.test.ts](../tests/prompt.test.ts)）。
- **后台会话永不触发、子 Agent 可控与三档时机精确判定**：`background: true` 或带助手标记的会话必须无条件跳过；`on_first_message`、`after_first_turn` 与 `periodic`（含间隔轮数与最大次数上限）必须严格按策略触发且不重复命名（验证：[prompt.test.ts](../tests/prompt.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **手动改名保护、创建显式标题保留与写前竞态二次复核**：`smart` 策略必须跳过创建时显式传入标题的会话，检测到 `agent.title !== lastAutoTitle` 时自动锁定并持久化 `locked: true`；在异步生成完成后写回标题前须二次读取最新 `agent.title`，若期间已被用户手动改名则放弃覆写并锁定（验证：[server.test.ts](../tests/server.test.ts)）。
- **API Key 受限存储、零明文回传与报错脱敏**：密钥严禁写入 `defineSettings`，必须以 `0o700` 目录与 `0o600` 原子文件持久化；服务端 RPC 仅返回 `hasApiKey` 与掩码预览，HTTP 仅放行 `http(s):` 协议并将所有报错中的明文密钥替换为 `[REDACTED]`（验证：[server.test.ts](../tests/server.test.ts)）。
- **CLI 改名 `workerPid` 核验与 Paseo 后台助手强制归档**：写回标题前必须核验目标 `--home` daemon 的 `workerPid === process.ppid`，失配立即拒绝执行；Paseo 宿主模型引擎创建的后台助手无论成功、超时或异常都必须在 `finally` 中调用 `archive()`（验证：[server.test.ts](../tests/server.test.ts)）。
- **未启用/卸载拒绝业务 RPC、同会话防重入与迟到异步阻断**：业务 RPC 在未启用、启动失败或 cleanup 后必须立即拒调，配置页 RPC 在关闭态可用且 teardown 后拒调；同一会话并发触发须合并/防重入，cleanup 后的迟到异步结果不得写回标题或 metadata（验证：[server.test.ts](../tests/server.test.ts)）。
- **客户端注册原子回滚、`/rename` 强制重命名与配置页 `kit/client` 契约**：客户端入口部分注册失败必须倒序回滚；`/rename` 与命令中心手动重命名强制执行并透传补充要求；配置页复用 `kit/client` 校验 `save()` 布尔返回与远端冲突，且 API Key 表单不污染普通设置草稿（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-12 | 通过带 `workerPid` 预检的本机 `paseo agent update <id> --name <title> --home <home>` 写回 Tab 标题 | 否决直接调用 `paseo.agents.ref(id).setTitle`（`@getpaseo/plugin@0.20.0`～`0.22.1` `PaseoAgentHandle` 未暴露改名方法）及直写宿主私有 `paseo.db`（耦合内部库表、绕过 daemon 实时广播） | 待 `@getpaseo/plugin` 在 `PaseoAgentHandle` 公开原生 `setTitle`/`rename` 方法后替换 CLI 调用 |
| 2026-12-12 | 采用 Paseo 宿主模型（后台 Agent）+ 自定义 HTTP 接口（OpenAI 兼容 / Anthropic）双引擎并存，默认 `paseo` 跟随当前会话模型 | 否决单引擎方案：纯 HTTP 要求用户先自备 API Key 提高冷启动门槛，纯 Paseo 后台 Agent 冷启动延迟较高且无法使用极速廉价网关或本地 Ollama | 若 Paseo SDK 新增轻量级直调模型补全 API，可升级 `paseo` 引擎实现 |
| 2026-12-12 | 非密钥配置存于原生 `defineSettings`（复用 `kit/client`），HTTP API Key 独立存于 `$PASEO_HOME/zeonest/tab-auto-naming/secrets.json`（`0o600`） | 否决把 API Key 存入 `defineSettings`（普通 JSON 非凭据保险箱，且会被客户端全量回读）；否决全盘自建存储放弃 `kit/client`（失去原生 revision 冲突保护与统一设置页交互） | 待 Paseo SDK 提供原生加密凭据存储 API 后重评 |
| 2026-12-12 | 每会话命名状态存入 `agent.metadata["zeonest.tabAutoNaming"]`，`smart` 模式允许首轮覆盖 Paseo 默认标题并自动锁定手动改名 | 否决仅存进程内存（插件重载后丢失已命名/锁定状态导致重复覆写用户标题）；否决默认 `empty_only`（若 Paseo 内置标题抢先生成则插件永远不生效） | 无 |
| 2026-12-12 | 手动入口采用 Command Center + `/rename` 斜杠命令，不增设侧边栏或输入框胶囊，标签取 `["效率工具", "通用"]` | 否决常驻输入框胶囊（挤占对话输入区横条且自动命名属低频后台能力） | 若用户后续强烈需要直观的单会话锁定状态指示再评估可选胶囊 |
