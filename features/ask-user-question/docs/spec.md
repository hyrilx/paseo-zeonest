---
feature: ask-user-question
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# 问答选项回顾 规格契约

## 领域术语与边界

### 核心术语

- **双源问答归一模型（`Questionnaire`）**：将两类已完成（`status === "completed"`）的 Pi 问答扩展记录投影为统一的只读题目、候选选项与结果视图：
  - **`rpiv` 问答（`ask_user_question`，兼容 `@juicesharp/rpiv-ask-user-question@2.13.9`）**：支持 `1～4` 道题、每题 `2～4` 个带必填 `description` 与可选 `preview` 的选项及 `header` / `multiSelect`；当宿主保留 `detail.type === "unknown"` 时客户端直接解析完整参数与 `details` 结果；当宿主内置 Pi 适配器剥离选项参数、仅保留 `plain_text`（`label === "Questions"`）摘要时，先投影为轻量查找句柄（`Lookup`），待首次展开时经只读 RPC 从当前 Pi 会话文件按需恢复。
  - **`pi-goal-x` 问答（`goal_question` / `goal_questionnaire`，兼容 `pi-goal-x@0.34.1`）**：纯客户端从 `detail.type === "unknown"` 的原始参数与 `details.version === 3` 文本结果（`content[0].text`）逐题配对，零会话文件读取；先过滤空白选项再计算零基 `recommended` 推荐项，保留题目 `context` 并支持无选项的 `自由回答`。
- **答案归属四态（`Answer["kind"]`）与同名歧义消解**：
  - **`option` / `multi`**：明确点选单选或多选项（`multi` 可同时附带自由补充 `answer`，以 `、` 拼接），仅此类答案在候选列表中勾选高亮 `（已选）`。
  - **`custom`**：明确自由输入（含 `rpiv` 中文本与某选项同名的自定义回答，或 `pi-goal-x` 未命中任何候选选项的回答），前缀标注 `自定义：`（`null` 或空串显示 `（空回答）`），绝不勾选同名选项。
  - **`unspecified`**：`pi-goal-x` 结果仅含答案纯文本；当题目允许自由输入（`allow_custom !== false`）且答案与某选项同名，或存在多个同名选项（`matches > 1`）导致无法区分点选与手输时归入此态——仅显示答案原文，绝不误标 `（已选）` 或 `自定义：`。
- **活跃分支父链回溯（Active Branch Walk）**：Pi 会话 JSONL 为记录分叉与 `rewind` 历史的追加树（每行含 `id` 与 `parentId`）；服务端恢复仅从文件末尾最新有效节点（`leaf`）沿 `parentId` 向根回溯当前有效活跃分支，自动隔离被 `rewind` 丢弃的历史分支。

### 职责范围（Scope）

- 在聊天时间线将已完成的 `ask_user_question`、`goal_question` 与 `goal_questionnaire` 转换为默认折叠、贴合 Paseo 原生工具行风格的「问答」块。
- 展开后按原顺序展示题干、上下文、全部候选选项、推荐/已选标记、独立可展开的 `preview` 原文（含未选中项）、每题 `notes` 与全局 `globalNote` 补充说明，以及部分提交「未回答」标注、工具内取消与错误状态。
- 对被宿主压成 `Questions` 摘要的 `ask_user_question` 提供首次展开懒加载只读 RPC 恢复、失败自动重试 1 次、手动点击重试及原始 Q/A 文本无损兜底。

### 非目标（Non-Goals）

- 无独立配置项（零 `defineSettings`、零配置页），不安装、启用或包装上游 Pi 扩展，不改写 Agent 收到的答案。
- 不接管提问进行中（`running`）的选择交互界面，亦不接管宿主层标记为 `failed` 或 `canceled` 的 `tool_call` 记录。
- 不写任何文件、不接受客户端传入文件路径、不扫描其他会话目录，且不为 `pi-goal-x` 读取任何会话文件。
- 不修改 Paseo 宿主或伪造原生工具调用去改变宿主每轮工具调用的折叠分组统计。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（受壳开关控制）**：
  - 严格按「先 `addTimelineRenderer`（`kind: "ask-user-question"`, `version: 1`, `schema: timelineSchema`）→ 后 `addTimelineTransformer`」顺序注册；若转换器注册抛错立即调用 `removeRenderer()` 原子回滚。
  - 卸载 `cleanup()` 通过 `active` 布尔守卫保证幂等，并在 `try / finally` 中先卸载转换器、确保渲染器在任何异常下仍被释放一次。
- **`client/transform.ts` + `shared/goal-questionnaire.ts`（同步纯内存投影）**：
  - 转换器零异步 IO；对参数/结果 Schema 失配、题号越界或重复、强制单选未命中、回显分隔符 `\n\n---\n\n` 切分不唯一，或 `Questions` 摘要超出 `lookupSchema`（`callId` `1..2048` 字符、`summary <= 262,144` 字符）的记录一律返回 `undefined` 回退原生展示。
- **`server/rpc.ts` + `server/index.ts` + `server/activation.ts`（同步 RPC 预注册与世代守卫）**：
  - 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册只读 RPC `zeonest.ask-user-question.recover`。
  - `server/index.ts` 在功能启用时通过 `activate()` 建立单活跃世代 `AbortController`（重复启动抛错）。
  - RPC 处理函数在入口、`agents.ref(agentId).refresh()` 后、读盘异常分支、读盘完成后及返回前全程调用 `check()` 校验 `!stopped && !signal.aborted`，拦截未启用、已停止及重载期间的迟到调用。

### 状态、缓存与只读文件契约

| 载体 / 边界 | 精确契约与阈值 | 安全与容错语义 |
| --- | --- | --- |
| 宿主会话句柄解析（`recover`） | RPC 入参仅含 `{ agentId, callId, summary }`（`agentId` `1..2048` 字符）；路径唯一取自宿主 `agent.persistence.nativeHandle`，强制 `provider === "pi"`、绝对路径且以 `.jsonl` 结尾 | 严禁客户端传路径；读盘异常经 `check()` 后静默返回 `null` 不泄露宿主路径；读完复核 `handle.current()?.persistence` 的 `sessionId` 与 `nativeHandle` 未漂移 |
| 会话文件与载荷硬上限（`readSession` / `parseSession`） | 只读 `open(path, "r")` + `file.stat().isFile()` 普通文件校验；会话文件硬上限 **`32 MiB`**（`33,554,432` 字节，按 `stat.size` 定长 `Buffer` 读取防并发追加膨胀）；恢复载荷硬上限 **`1 MiB`**（`1,048,576` UTF-8 字节） | `finally` 必关句柄；仅容忍末尾正在追加的最后一行半截 JSON，中间损坏行、重复节点 ID、父链环路或 `isError: true` 工具结果一律返回 `null` |
| 客户端恢复缓存（`RecoveredQuestionnaire`） | React Query `queryKey: ["zeonest", "ask-user-question", host.id, agentId, callId, summary]`；`enabled: requested`、`staleTime: Infinity`、`gcTime: 60_000`、`retry: 1`、`refetchOnWindowFocus: false` | 默认折叠零请求；首次展开触发恢复，抛错或返回 `null` 自动重试 1 次，失败态保留原始 `summary` 问答并展示「重试读取选项」按钮 |

### 界面与交互约束

- **原生对齐的紧凑工具行与状态优先级**：
  - 对齐 Paseo 原生 `tool-call-badge` 与 `agy-steps` `StepsTimelineCard` 盒模型：外层使用 `marginHorizontal: -13` 对齐原生工具行左边线，不附加多余底部留白；内层统一圆角框（`borderRadius: 8`、`borderWidth: 1`、`overflow: "hidden"`）在折叠态边框透明，展开态描边 `colors.border`。
  - 顶部折叠行 `paddingHorizontal: 8`、`paddingVertical: 4`，最小高度按 `platform === "web" ? 30 : 44` 适配，悬停或展开时背景切为 `colors.surface1`、按压态 `opacity: 0.9`；左侧 `22×22` 槽位内嵌 `12px` 图标（按空闲/悬停/展开切换 `MessageCircleQuestion` / `ChevronRight` / `ChevronDown`，出错态着色 `statusDanger`）；主标题 `13.5px / 18px` 不收缩，状态副标题 `12px / 18px` 单行截断（`numberOfLines={1}`、`marginLeft: 8`）。
  - 摘要状态按 `!result`（`选项回顾`）→ `result.error`（`出错`，`statusDanger`）→ `result.cancelled`（`已取消`）→ `answers.length < questions.length`（`部分回答`）→ `已回答` 派生。
- **边框内展开区与独立原文预览**：
  - 展开区置于统一 `8px` 圆角外框内部，顶部使用 `1px` `colors.border` 分隔线（`paddingHorizontal: compact ? 10 : 12`、`paddingVertical: 10`），底色保持透明以与内部 `colors.surface1` 预览块形成层级对比；题间使用顶部分隔线，不为选项套独立卡片；颜色全取自 `theme.colors`（透明态仅允许 `"transparent"`），长文案 `minWidth: 0` 自然换行不设 `numberOfLines`。
  - `option.preview !== undefined` 时按 `questionIndex-optionIndex` 提供独立展开开关（Web 紧凑内边距、移动端 `minHeight: 44`），可复制原文完整保留 Markdown、代码与换行。
- **宿主折叠边界（已核实 `@getpaseo/plugin@0.22.1` 与 Paseo 客户端源码）**：
  - 宿主先运行 Timeline Transformer 将 `tool_call` 替换为 `type: "plugin"`（保留 `source` 与 `turnId`），随后在「折叠工具调用（`collapseToolCalls`）」、当前进行中轮次及展开轮次后的连续工具分组（`isGroupableToolCall`）中硬编码仅接纳原生 `tool_call` 与 `thought`，故任何 `plugin` 时间线项仍会打断前后连续工具组，且上下间距由宿主按非工具项施加 `16px`。
  - 在 Paseo `0.21.1+` 新增的「按轮次折叠（`collapseTurns`）」模式下，已结束且含最终 `assistant_message` 的历史轮次会将本轮内的 `plugin` 项一并折入 `turn_summary` 并通过 `source` 计入工具统计；本功能作为纯时间线展示项维持原入口，不修改宿主或伪造工具调用。

### 公开测试接缝（Test Seams）

- **纯转换与协议解析接缝**：通过 `questionnaireTransformer.transform` 驱动 `rpiv`、`Questions` 摘要与 `pi-goal-x` 的全量/部分回答、同名歧义、分隔符冲突及非完成态回退断言。
- **服务端 RPC 与会话分支解析接缝**：通过 `server/rpc.ts`、`server/index.ts` 及 `recover` / `parseSession` / `readSession` 验证同步预注册、停用与迟到请求拦截、宿主路径/大小上限校验及 JSONL `parentId` 活跃分支恢复。
- **esbuild 客户端组件树接缝**：在内存打包真实 `client/index.ts` 与 `QuestionnaireRenderer`，配合 React Query 与宿主桩验证首次展开懒恢复、自动/手动重试、独立预览、宽屏/compact × 明暗主题着色及注册回滚（真实宿主轮次折叠表现于独立预览宿主实测）。

## 核心不变量

- **进行中及宿主失败/取消记录零劫持**：`questionnaireTransformer` 仅处理 `item.status === "completed"` 的目标工具；`running`（实时提问界面）、`failed`、`canceled` 记录及无关工具必须返回 `undefined` 交还 Paseo 原生展示，且流式与历史完成态投影结果确定性一致（验证：[transform.test.ts](../tests/transform.test.ts)、[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)）。
- **工具内报告取消或错误忠实展示、零捏造答案**：当已完成工具在结果内部报告取消（`rpiv` 的 `details.cancelled === true`，或 `pi-goal-x` 的精确取消回显语句）或错误（`rpiv` 的 `details.error`）时，必须完整保留原始选项并分别显示「已取消」或「出错」（`statusDanger` 着色），未答题目显式标为「未回答」，严禁凭空编造答案（验证：[transform.test.ts](../tests/transform.test.ts)、[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **`rpiv` 题目下标双向一致与自定义回答防误标**：`parseQuestionnaire` 强制 `1～4` 题、每题 `2～4` 选项，且每条答案的 `questionIndex` 与题干双向精确匹配、无重复且与 `unanswered` 互斥；`kind === "custom"` 的回答即使与候选选项同名也只渲染 `自定义：`（`null` 显示 `（空回答）`），绝不勾选同名选项（验证：[transform.test.ts](../tests/transform.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **`pi-goal-x` 纯客户端零读盘配对、同名歧义消解与不可靠回退**：`parseGoalQuestionnaire` 不发起任何会话文件读取，须先过滤空白选项再映射零基 `recommended`，并以完整回显前缀加 `\n\n---\n\n` 配合 `lastIndexOf` 边界唯一性校验逐题切分；仅当 `allow_custom === false` 且唯一命中 1 个选项时标为 `option`（勾选 `（已选）`），允许自由输入（`allow_custom !== false`）且答案与选项同名、或多个选项同名时一律标为 `unspecified`（仅显示答案、绝不误标已选项）；凡前缀失配、强制单选未命中、空答案或切分歧义必须返回 `undefined` 原样回退原生展示（验证：[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **只读恢复 RPC 同步预注册与全链路世代停用守卫**：`zeonest.ask-user-question.recover` 必须在 `server/rpc.ts` 同步声明；功能未启用、已停止，或在 `refresh()` 与异步读盘期间发生停用/重载世代切换时，必须立即拒绝调用并阻断迟到返回，且禁止同一运行期重复激活（验证：[server.test.ts](../tests/server.test.ts)）。
- **宿主 `nativeHandle` 唯一路径来源与有界只读文件访问**：客户端只能提交 `{ agentId, callId, summary }`（`callId` `1..2048`、`summary <= 262,144`），严禁传文件路径；服务端仅读取宿主快照中 `provider === "pi"` 的 `.jsonl` 绝对路径 `nativeHandle`，以只读模式校验 `file.stat().isFile()` 普通文件、单会话 `<= 32 MiB` 定长读取（`finally` 必关句柄）与恢复载荷 `<= 1 MiB` 硬上限，读盘异常静默返回 `null` 不泄露宿主路径，且读完须复核 `sessionId` 与 `nativeHandle` 未并发切换（验证：[transform.test.ts](../tests/transform.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **Pi 会话活跃分支父链回溯与原生摘要四重核验**：`parseSession` 仅驻留父链与目标调用载荷，仅容忍末尾正在追加的最后一行半截 JSON 而拒绝中间损坏行、重复节点 ID、父链环路或 `isError: true` 结果；必须同时通过首行 `sessionId` 头、末尾 `leaf` 沿 `parentId` 活跃分支对精确 `callId` 的唯一 `result → args` 祖先配对（防切换会话或 `rewind` 废弃分支串台）及 `nativeSummary(data) === summary` 核验，任一不符返回 `null`（验证：[server.test.ts](../tests/server.test.ts)）。
- **首次展开懒恢复、重试兜底、原生盒模型对齐、预览独立展开与注册原子回滚**：`Questions` 查找行在折叠态零请求；首次展开触发恢复后遇错或 `null` 自动重试 `1` 次，终态失败保留原始 `summary` 问答与手动「重试读取选项」按钮；时间线外层采用 `marginHorizontal: -13` 与统一 `8px` 圆角外框（折叠态透明无框、展开态 `1px` `colors.border` 包裹标题行与顶部 `1px` 分隔的详情区，Web `minHeight: 30` / 非 Web `44`，`22×22` 槽位内嵌 `12px` 图标），任意选项（含未选中项）的 `preview` 原文均可独立展开，全组件严守 `theme.colors` 着色与长文本 `minWidth: 0` 自然换行；客户端先注册 Renderer 后注册 Transformer，注册失败立即回滚 Renderer，卸载清理幂等且异常隔离（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-19 | 对被宿主压缩为 `plain_text / Questions` 的 `ask_user_question` 采用「转换器投影轻量 `Lookup` + 首次展开时经只读 RPC 从当前 Pi JSONL 活跃分支恢复」 | 否决仅匹配 `detail.type === "unknown"`（实机验证发现 Paseo 内置适配器已剥离选项参数导致不生效）；否决转换器同步读盘或渲染时全量预取（阻塞时间线且放大 `32 MiB` 文件 IO）；否决客户端传路径或无视 `parentId` 全文扫描（存在越权读盘与误借 `rewind` 废弃分支数据风险） | 若 Paseo 内置 Pi 适配器未来直接在时间线保留 `ask_user_question` 完整参数，将自动命中 `unknown` 纯客户端直解路径 |
| 2026-11-19 | 改用无外框紧凑工具行与细分隔线样式，并经用户拍板保留宿主对纯问答轮次不纳入自动工具折叠的边界 | 否决首版大外框卡片与逐选项独立卡片样式（与 Paseo 原生时间线割裂唐突）；在会话 `dc0b279e` 经 `ask_user_question` 交互确认选定「先只改插件样式」，否决直接修改本机 Paseo 宿主源码或伪造虚拟工具调用凑轮次折叠（经核查 `@getpaseo/plugin@0.20.0`～`0.22.1` 的 `PluginTimelineItem` 仍无计入宿主原生工具折叠的公开接口） | 待 Paseo SDK 为 `PluginTimelineItem` 提供参与每轮工具折叠分组的公开字段后重评 |
| 2026-11-21 | 纯客户端解析 `pi-goal-x`（`goal_question` / `goal_questionnaire`），以完整回显前缀 + `lastIndexOf` 边界唯一性校验切分，并将无法区分手输/点选的同名答案标为 `unspecified` | 否决为 `pi-goal-x` 读取会话 JSONL（宿主 `unknown` 记录已保留完整参数与文本输出，且底层结果本身无结构化已选下标）；否决按裸 `**Q:**` / `**A:**` 切分或将所有同名答案标为「已选」（上下文和自由回答均可含标记，允许自由输入时同名文本无法确认是否点选） | 若上游 `pi-goal-x` 在 `details` 中正式输出结构化选中下标与答案类型，可优先读取结构化字段 |
| 2026-11-26 | 维持客户端按工具名 + 严格 Schema 匹配、服务端 `recover` 显式校验 `persistence.provider === "pi"`，不由壳层代理 Context 自动拦截 Provider | 否决由 Zeonest 壳包装 `PluginClientContext` / `PluginServerContext` 按会话 Provider 自动禁用（`0.20.0`～`0.22.1` 下 `PluginTimelineTransformerContribution` 的 `transform` 仍无 `agentId` / `provider` 入参，且包装 Context 违反薄壳边界） | 待 Paseo SDK 为 `addTimelineTransformer` 提供会话 Provider 过滤声明或上下文参数后按需评估 |
| 2026-12-12 | 将 `QuestionnaireCard` 外部与展开盒模型对齐 Paseo 原生 `tool-call-badge` 与 `agy-steps`（`marginHorizontal: -13`、`8px` 圆角统一外框、`12px` 图标、Web `30px` 行高、展开区置于边框内顶部 `1px` 分隔且保持透明底色），维持纯时间线入口 | 否决效仿 `agy-steps` 新增输入框胶囊 + 默认 `raw` 设置开关（用户确认问答回顾维持纯时间线内联形态）；否决仅对齐折叠行保留展开区左侧竖线（视觉割裂）；否决整卡铺满 `surface1`（与内部 `option.preview` 的 `surface1` 底色撞色） | 若 Paseo SDK 未来开放让 `PluginTimelineItem` 参与 `isGroupableToolCall` 连续工具折叠组与紧凑行距的声明字段，第一时间接入 |
