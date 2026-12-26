---
feature: ask-user-question
status: active
sdkBaseline: 0.22.1
updated: 2026-12-26
---

# 问答选项回顾 规格契约

## 领域术语与边界

### 核心术语

- **三源问答归一模型（`Questionnaire`）**：将三类已完成（`status === "completed"`）的问答记录投影为统一的只读题目、候选选项与结果视图：
  - **`rpiv` 问答（`ask_user_question`，兼容 `@juicesharp/rpiv-ask-user-question@2.13.9`）**：支持 `1～4` 道题、每题 `2～4` 个带必填 `description` 与可选 `preview` 的选项及 `header` / `multiSelect`；当宿主保留 `detail.type === "unknown"` 时客户端直接解析完整参数与 `details` 结果；当宿主内置 Pi 适配器剥离选项参数、仅保留 `plain_text`（`label === "Questions"`）摘要时，先投影为轻量查找句柄（`Lookup`），待首次展开时经只读 RPC 从当前 Pi 会话文件按需恢复。
  - **`pi-goal-x` 问答（`goal_question` / `goal_questionnaire`，兼容 `pi-goal-x@0.34.1`）**：纯客户端从 `detail.type === "unknown"` 的原始参数与 `details.version === 3` 文本结果（`content[0].text`）逐题配对，零会话文件读取；先过滤空白选项再计算零基 `recommended` 推荐项，保留题目 `context` 并支持无选项的 `自由回答`。
  - **Antigravity 问答（`ask_question`，兼容 `agy 1.6.x` 与 Paseo ACP）**：从 `detail.type === "unknown"` 的 `{ questions: [{ question, options, is_multi_select? }] }` 解析任意题数（`>= 1`）与任意选项数（`>= 1`）；展示时将选项开头的 `(Recommended)` 前缀归一化为 `recommended: true`（渲染 `（推荐）`），若归一化会与同题另一不同原始选项标签冲突则保留原文防误标。当 `detail.output` 已为结果文本（如子 Agent 回放或上游回填）时纯客户端直解；当 `detail.output === null`（当前 ACP 常态）时先投影为携带原始题目与选项的轻量查找句柄（`AntigravityLookup`），默认折叠展示 `N 个问题 · 选项回顾`，首次展开时经只读 RPC 从当前 Antigravity 会话本地 `transcript_full.jsonl` 按需恢复答案，失败或不可用时完整保留题目与候选选项。
- **答案归属四态（`Answer["kind"]`）、`skipped` 与同名歧义消解**：
  - **`option` / `multi`**：明确点选单选或多选项（`multi` 可附带自由补充 `answer`，以 `、` 拼接），仅此类答案在候选列表中勾选高亮 `（已选）`。Antigravity 文本结果按原始选项全文精确匹配（多选按最长原始候选前缀配合 `", "` 切分，优先完整消耗选项再保留尾部自定义内容），唯一命中即标为 `option` / `multi` 并存入归一化展示标签。
  - **`custom`**：明确自由输入（含 `rpiv` 中文本与某选项同名的自定义回答，或 `pi-goal-x` / Antigravity 未命中候选选项的回答），前缀标注 `自定义：`（`null` 或空串显示 `（空回答）`），绝不勾选同名选项。
  - **`unspecified`**：`pi-goal-x` 允许自由输入（`allow_custom !== false`）且答案与选项同名，或 `pi-goal-x` / Antigravity 存在多个相同原始选项标签（`matches > 1`）导致无法确认所选项时归入此态——仅显示答案原文，绝不误标 `（已选）` 或 `自定义：`。
  - **`skipped`（可选下标数组）**：Antigravity 中 `A<n>: User Skipped`（且不存在同名原始选项）记录至 `result.skipped`；单题展示 `已跳过`，全部题目均为 `skipped` 时折叠行状态显示 `已跳过`（不影响既有 `unanswered` 显示 `部分回答` / `未回答`）。
- **会话日志定位与分支隔离**：
  - **Pi 活跃分支父链回溯**：仅从宿主 `persistence.nativeHandle`（`.jsonl` 绝对路径）末尾最新有效节点（`leaf`）沿 `parentId` 向根回溯当前有效活跃分支，隔离 `rewind` 废弃分支。
  - **Antigravity 本地完整转录配对**：从宿主 `persistence` 提取受控对话 ID（`metadata.pluginProviderPersistence.data.sessionId` / `conversationId` 或 `sessionId` 包装 JSON），定位 `<antigravityDataDir>/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl`；按 `PLANNER_RESPONSE.tool_calls` 与后续 `GENERIC` 步骤严格 FIFO 队列顺序消费，通过规范化题目/选项/多选标记完全相等匹配，并要求唯一有效命中（多条完全相同题目命中时 fail-closed 返回 `null` 防串台）。

### 职责范围（Scope）

- 在聊天时间线将已完成的 `ask_user_question`、`goal_question`、`goal_questionnaire` 与 `ask_question` 转换为默认折叠、贴合 Paseo 原生工具行风格的「问答」块。
- 展开后按原顺序展示题干、上下文、全部候选选项、推荐/已选标记、独立可展开的 `preview` 原文（含未选中项）、每题 `notes` 与全局 `globalNote` 补充说明，以及部分提交「未回答」、Antigravity「已跳过」、工具内取消与错误状态。
- 对 Pi `Questions` 摘要与 Antigravity 无输出 `ask_question` 提供首次展开懒加载只读 RPC 恢复、失败自动重试 1 次、手动点击重试及无损兜底（Pi 保留原始 Q/A 摘要，Antigravity 保留全部题目与候选选项）。
- 提供关闭态仍可访问的宿主级原生配置页 `ask-user-question-settings`（设置文档 `ask-user-question-preferences`，`v1`），允许覆写本机 Antigravity 数据目录，保存后立即生效，无需重载插件。

### 非目标（Non-Goals）

- 不安装、启用或包装上游 Pi 扩展或 Antigravity CLI，不改写 Agent 收到的答案。
- 不接管提问进行中（`running`）的选择交互界面，亦不接管宿主层标记为 `failed` 或 `canceled` 的 `tool_call` 记录。
- 不写任何业务文件、不接受客户端传入文件路径、不扫描会话目录或读取无关会话正文，且不为 `pi-goal-x` 读取任何会话文件。
- 不修改 Paseo 宿主或伪造原生工具调用去改变宿主每轮工具调用的折叠分组统计。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（受壳开关控制）**：严格按「先 `addTimelineRenderer`（`kind: "ask-user-question"`, `version: 1`, `schema: timelineSchema`）→ 后 `addTimelineTransformer`」顺序注册；转换器注册抛错立即调用 `removeRenderer()` 原子回滚。卸载 `cleanup()` 经 `active` 守卫保证幂等，在 `try / finally` 中先卸载转换器并保证渲染器必释放一次。
- **`client/transform.ts` + `client/goal-questionnaire.ts` + `shared/antigravity.ts`（同步纯内存投影）**：零异步 IO；对参数/结果 Schema 失配、题号越界或重复、强制单选未命中、切分不唯一或超出载荷阈值（`callId` `1..2048` 字符、Pi `summary <= 262,144` 字符、Antigravity `antigravityQuestions` 序列化 `<= 262,144` UTF-8 字节）的记录一律返回 `undefined` 回退原生展示。
- **`client/settings.tsx` + `server/settings.ts` + `server/settings-store.ts`（关闭态常驻可用）**：遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，服务端同步注册宿主级 `ask-user-question-preferences`（`v1`）并绑定只读配置读取器（卸载时仅解除自身绑定）；客户端 `ask-user-question-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不重复大标题或嵌套 `ScrollView`。
- **`server/rpc.ts` + `server/index.ts` + `server/activation.ts`（同步 RPC 预注册与世代守卫）**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册只读 RPC `zeonest.ask-user-question.recover`（Pi）与 `zeonest.ask-user-question.recover-antigravity`（Antigravity）；`server/index.ts` 经 `activate()` 建立单活跃世代 `AbortController`（重复启动抛错）；两项 RPC 在入口、`refresh()`（及无项目工作区回退 `timeline.refetch({ direction: "tail", limit: 1 })`）后、配置读取后、读盘异常分支、读盘完成后及返回前全程执行 `check()`，拦截未启用、已停止与重载期间迟到请求。

### 状态、配置与只读文件契约

| 载体 / 边界 | 精确契约与阈值 | 安全与容错语义 |
| --- | --- | --- |
| 宿主配置 `ask-user-question-preferences` | `scope: "host"`, `version: 1`；`{}` 解析为 `{ antigravityDataDir: "" }`；非空须为去除首尾空白后的绝对路径或 `~/` 路径且不含 `\0` 与换行 | 留空按 `ANTIGRAVITY_HOME` → `~/.gemini/antigravity-cli` 自动探测；每次 Antigravity 恢复按需读取最新配置，保存后立即生效，配置损坏时回退自动探测 |
| Pi 会话恢复（`recover`） | 入参仅 `{ agentId, callId, summary }`；路径唯一取自宿主 `persistence.nativeHandle`（`provider === "pi"`、绝对路径、`.jsonl` 结尾） | 严禁客户端传路径；读盘异常静默返回 `null` 不泄露路径；读完复核 `sessionId` 与 `nativeHandle` 未漂移 |
| Antigravity 会话恢复（`recover-antigravity`） | 入参仅 `{ agentId, callId, antigravityQuestions }`（`1..64` 题）；对话 ID 唯一取自宿主 `persistence`（`provider` 匹配 `antigravity`/`agy` 前缀，ID 通过安全单段校验无 `/`/`\`/`..`/`\0`），拼接 `<dataDir>/brain/<id>/.system_generated/logs/transcript_full.jsonl` | 严禁客户端传路径或会话 ID；校验相对路径不逃逸 `brain/`；仅保留 `ask_question` FIFO 队列位与目标题目对比，不驻留无关工具正文；读完复核 `provider` 与 `conversationId` 未漂移 |
| 文件与载荷硬上限（`readSession`） | 只读 `open(path, "r")` + `file.stat().isFile()`；单文件上限 **`32 MiB`** 定长 `Buffer` 读取；恢复载荷上限 **`1 MiB`** UTF-8 字节 | `finally` 必关句柄；仅容忍末尾正在追加的最后一行半截 JSON，中间损坏行、错误结果、非唯一命中或超出上限一律返回 `null` |
| 客户端恢复缓存（`Recovered*Questionnaire`） | React Query `staleTime: Infinity`、`gcTime: 60_000`、`retry: 1`、`refetchOnWindowFocus: false`；Antigravity 缓存键含宿主配置 `revision` 与 `antigravityDataDir` 且仅在展开态 `enabled` | 折叠态零请求；首次展开触发恢复，切换目录配置后折叠行零请求、下次展开立即按新配置重拉且绝不回显旧答案；失败自动重试 1 次并提供手动重试按钮（移动端 `minHeight: 44`） |

### 界面与交互约束

- **原生对齐的紧凑工具行与状态优先级**：沿用 Paseo 原生 `tool-call-badge` 盒模型（`marginHorizontal: -13`、统一 `8px` 圆角外框、折叠态透明描边、展开态 `1px` `colors.border`、顶部 `paddingHorizontal: 8` / `paddingVertical: 4`、Web `minHeight: 30` / 非 Web `44`、`22×22` 槽位 `12px` 图标）。状态按 `!result`（`选项回顾`）→ `result.error`（`出错`，`statusDanger`）→ `result.cancelled`（`已取消`）→ 全部题目在 `result.skipped`（`已跳过`）→ `answers.length < questions.length`（`部分回答`）→ `已回答` 派生；有题目即展示 `N 个问题 · <状态>`。
- **展开详情、预览与无答案兜底**：展开区置于统一边框内顶部 `1px` 分隔（底色透明、`paddingHorizontal: compact ? 10 : 12`、`paddingVertical: 10`）；颜色全取自 `theme.colors`，长文案 `minWidth: 0` 自然换行；`option.preview` 独立展开。Antigravity 恢复加载中或不可用时，顶部展示提示文案与「重试读取答案」按钮，同时直接展示完整题目与候选选项且不伪造 `A1. 未回答`。
- **配置页约束**：基于 `kit/client` 统一草稿、校验、远端 revision 冲突保护、保存/放弃修改/恢复默认/重新读取及 `invalid` 重置反馈；不渲染重复大标题或外层 `ScrollView`。

### 公开测试接缝（Test Seams）

- **纯转换与三源协议解析接缝**：通过 `questionnaireTransformer.transform` 与 `shared/antigravity.ts` 驱动 `rpiv`、`pi-goal-x` 与 Antigravity（直解与 `null` 延迟查找、`(Recommended)` 归一化与冲突防护、单选/多选/自定义/同名/跳过/取消/切分歧义及载荷上限）行为断言。
- **服务端 RPC、设置注册与双生态文件恢复接缝**：通过 `server/rpc.ts`、`server/index.ts`、`server/settings.ts`、`server/session.ts` 与 `server/antigravity-session.ts` 验证同步预注册、世代停用守卫、配置热读取、路径穿越拦截、Pi 活跃分支与 Antigravity FIFO 转录匹配。
- **客户端组件树与配置页接缝**：通过 esbuild 内存打包 `client/index.ts`、`QuestionnaireRenderer` 与 `AskUserQuestionSettings`，验证懒恢复、重试兜底、原生盒模型、宽屏/compact × 明暗主题着色及 `kit/client` 配置保存交互（真实宿主与浏览器像素表现于独立预览宿主实测）。

## 核心不变量

- **进行中及宿主失败/取消记录零劫持**：`questionnaireTransformer` 仅处理 `item.status === "completed"` 的目标工具；`running`（实时提问界面）、`failed`、`canceled` 记录及无关工具必须返回 `undefined` 交还 Paseo 原生展示，且流式与历史完成态投影结果确定性一致（验证：[transform.test.ts](../tests/transform.test.ts)、[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)、[antigravity.test.ts](../tests/antigravity.test.ts)）。
- **工具内报告取消、跳过或错误忠实展示、零捏造答案**：当已完成工具在结果内部报告取消（`rpiv` `details.cancelled`、`pi-goal-x` 取消回显、Antigravity `CANCELED`/取消正文）、跳过（Antigravity `User Skipped`）或错误（`rpiv` `details.error`）时，必须完整保留原始选项并分别显示「已取消」「已跳过」「出错」（`statusDanger`），未答题目显式标为「未回答」或「已跳过」，严禁编造答案（验证：[transform.test.ts](../tests/transform.test.ts)、[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)、[antigravity.test.ts](../tests/antigravity.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **`rpiv` 题目下标双向一致与自定义回答防误标**：`parseQuestionnaire` 强制 `1～4` 题、每题 `2～4` 选项，答案下标与题干双向精确匹配、无重复且与 `unanswered` 互斥；`kind === "custom"` 即使与候选选项同名也只渲染 `自定义：`（`null` 显示 `（空回答）`），绝不勾选同名选项（验证：[transform.test.ts](../tests/transform.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **`pi-goal-x` 纯客户端零读盘配对、同名歧义消解与不可靠回退**：`parseGoalQuestionnaire` 不读取会话文件，先过滤空白选项再映射零基 `recommended`，以完整回显前缀加 `\n\n---\n\n` 与 `lastIndexOf` 边界唯一性逐题切分；仅 `allow_custom === false` 且唯一命中 1 项时标为 `option`，允许自由输入同名或重复选项同名一律标为 `unspecified`，格式异常返回 `undefined` 回退原生（验证：[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **Antigravity 双轨直解/懒恢复、推荐归一化防冲突与精确勾选口径**：`ask_question` 不受 1～4 题或 2～4 选项限制；开头 `(Recommended)` 仅在不与其他选项冲突时归一化为 `recommended: true`；`detail.output` 为有效文本时纯客户端直解，为 `null` 时投影为带全部题目选项的 `AntigravityLookup`（载荷上限 `262,144` 字节）；单选全文精确匹配原始选项、多选按最长原始前缀 `, ` 切分并保留尾部自定义，同名重复选项退回 `unspecified`，未命中标 `custom`，`A<n>: ` 切分不唯一或格式失配不误配答案（验证：[antigravity.test.ts](../tests/antigravity.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **只读恢复 RPC 同步预注册、全链路世代守卫与宿主配置热生效**：`zeonest.ask-user-question.recover` 与 `zeonest.ask-user-question.recover-antigravity` 必须在 `server/rpc.ts` 同步声明；未启用、已停止或异步 IO 期间发生世代切换必须立即拒绝并阻断迟到返回，禁止重复激活；`ask-user-question-preferences`（`v1`）对 `{}` 解析为 `{ antigravityDataDir: "" }`，拒绝非绝对/非 `~/` 或含控制符路径，在功能关闭态仍可注册与配置，保存后下一次恢复即时读取生效（验证：[server.test.ts](../tests/server.test.ts)、[antigravity.test.ts](../tests/antigravity.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **宿主身份唯一来源、路径穿越防护与有界只读文件访问**：客户端严禁传文件路径或会话 ID；Pi 仅读宿主 `persistence.nativeHandle`（`provider === "pi"`、`.jsonl` 绝对路径），Antigravity 仅读宿主 `persistence` 经单段安全校验的对话 ID 拼接于配置目录（或 `ANTIGRAVITY_HOME` / `~/.gemini/antigravity-cli`）`brain/<id>/.system_generated/logs/transcript_full.jsonl`；统一以只读模式校验普通文件、`<= 32 MiB` 定长读取（`finally` 必关句柄）与 `<= 1 MiB` 载荷上限，异常静默返回 `null` 不泄露路径，读完必复核持久化标识未并发切换（验证：[transform.test.ts](../tests/transform.test.ts)、[server.test.ts](../tests/server.test.ts)、[antigravity.test.ts](../tests/antigravity.test.ts)）。
- **Pi 活跃分支四重核验与 Antigravity 转录 FIFO 唯一配对**：Pi `parseSession` 仅驻留父链与目标调用，通过首行 `sessionId`、`leaf` 沿 `parentId` 活跃分支精确 `callId` 唯一配对及 `nativeSummary` 核验；Antigravity `parseAntigravityTranscript` 仅按 `PLANNER_RESPONSE.tool_calls` → `GENERIC` FIFO 顺序追踪队列位（不驻留无关载荷），容忍末尾半行 JSON 而拒绝中间损坏行，将非 `ERROR` 同题完成次数与答案解析成功分离校验——仅在同题非错误完成记录恰好为 `1` 条且成功解析时返回，否则（含一条正常与一条歧义并存）返回 `null` 绝不串台（验证：[server.test.ts](../tests/server.test.ts)、[antigravity.test.ts](../tests/antigravity.test.ts)）。
- **首次展开懒恢复、无损兜底、原生盒模型与注册原子回滚**：查找行折叠态零请求；首次展开触发恢复、失败自动重试 1 次并提供手动重试（Pi 保留 `summary`，Antigravity 始终展示全部题目与候选选项且无答案时不伪造 `未回答`）；时间线维持 `marginHorizontal: -13` 与统一 `8px` 圆角外框、预览独立展开、`theme.colors` 着色与长文本 `minWidth: 0` 换行；配置页复用 `kit/client` 携 `revision` 保存；客户端先注册 Renderer 后注册 Transformer，失败立即回滚，卸载幂等且异常隔离（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-19 | Pi `plain_text / Questions` 采用轻量 `Lookup` + 首次展开按需只读 RPC 从当前 Pi JSONL 活跃分支恢复 | 否决仅匹配 `unknown`（宿主剥离参数不生效）、转换器同步读盘或客户端传路径（阻塞/越权/串台风险） | 若 Paseo 内置 Pi 适配器未来保留完整 `ask_user_question` 参数则自动走纯客户端直解 |
| 2026-11-21 | `pi-goal-x` 纯客户端零读盘配对，允许自由输入同名答案归入 `unspecified` | 否决读盘或裸 `**Q:**`/`**A:**` 切分，防止误标手输内容与正文内标记冲突 | 若上游 `pi-goal-x` 在 `details` 输出结构化选中下标则优先直读 |
| 2026-12-12 | 对齐 Paseo 原生 `tool-call-badge` 盒模型（`marginHorizontal: -13`、`8px` 统一外框、展开区透明底色），维持纯时间线入口 | 否决输入框胶囊与整卡铺 `surface1`（与预览块撞色），亦不伪造工具调用干预宿主连续工具分组 | 待 Paseo SDK 开放 `PluginTimelineItem` 参与连续工具分组与紧凑行距字段后接入 |
| 2026-12-26 | Antigravity `ask_question` 采用「直解优先 + 首次展开只读 RPC 恢复 `transcript_full.jsonl` 答案 + 完整题目选项兜底」双轨，精确命中唯一选项勾选高亮并归一化开头 `(Recommended)` 为 `（推荐）`，新增宿主级配置页覆写 Antigravity 数据目录并将生态标签更新为 `通用` | 否决纯客户端仅展选项无答案（回看价值残缺）；否决仅直解 `detail.output`（实查 `agy 1.6.4` + Paseo `0.22.4` ACP 全部已完成记录 `detail.output` 恒为 `null`）；否决读取截断版 `transcript.jsonl`（长提问会截断 `tool_calls`）；否决沿用 `pi-goal-x` 全标 `unspecified`（Antigravity 恒带 Other 输入，全标 `unspecified` 会导致勾选高亮彻底失效）；否决通过额外分页拉取时间线去猜重复同名提问序号（失败/回退易致错位，严格唯一命中 fail-closed 更安全） | 若上游 `agy acp` / Paseo 未来在 `tool_call_update` 直接回填 `rawOutput` 结构化或文本答案，将自动命中纯客户端直解路径免读盘 |
