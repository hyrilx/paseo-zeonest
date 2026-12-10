---
feature: ask-user-question
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 问答选项回顾 规格契约

## 领域术语与边界

### 核心术语

- **双扩展问答模型**：统一在时间线折叠行回顾两类上游 Pi 问答扩展的已完成记录，原始解析互不串线：
  - **`rpiv`（`npm:@juicesharp/rpiv-ask-user-question`，参照 `2.13.9`，工具名 `ask_user_question`）**：支持直读完整 `detail.type === "unknown"` 记录，以及当宿主适配器压缩为 `detail.type === "plain_text" && detail.label === "Questions"` 摘要时，在首次展开经只读服务端 RPC 从当前 Pi JSONL 会话恢复完整选项与答案。
  - **`pi-goal-x`（`npm:pi-goal-x`，参照 `0.34.1`，工具名 `goal_question` / `goal_questionnaire`）**：纯客户端读取 `detail.type === "unknown"` 参数与 v3 文本结果并按完整回显前缀配对，**绝不读取会话文件**。
- **防误标答案语义（`option` / `multi` / `custom` / `unspecified`）**：仅在明确确认用户点选了唯一选项时标记「已选」勾号；`rpiv` 的 `kind === "custom"`、`pi-goal-x` 允许自由输入（`allow_custom !== false`）且文本与选项同名、或同题存在多个同名选项（`matches > 1`）时，只显示答案文字、绝不猜测「已选」。
- **当前有效分支追踪（Leaf-to-Root Branch Trace）**：服务端恢复 Pi JSONL 时从文件末尾节点沿 `parentId` 回溯到根（判环、禁断链），确保只匹配当前有效对话分支，绝不借用切换会话或被 `rewind` 丢弃的历史分支数据。

### 职责范围（Scope）

- 在 Paseo 时间线中以贴近原生紧凑工具行的默认折叠块，完整回顾已完成的问答题目、原始选项（含推荐标记、说明、每项独立原文 `preview` 展开）及用户答案（含单选、多选、自定义、部分回答、取消与工具错误状态）。
- 为被宿主压缩成 `Questions` 摘要的 `rpiv` 记录提供受严格路径/分支/大小守卫的按需只读恢复能力。

### 非目标（Non-Goals）

- 不接管提问中的实时选择界面，不替换宿主标记为 `running`、`failed` 或 `canceled` 的工具记录。
- 不安装、启用或配置上游 Pi 扩展，不改写 agent 收到的答案，不提供独立配置页（无 `client/settings.*` / `server/settings.*`）。
- 不允许客户端指定任意文件路径，不扫描其他会话目录，不写文件、不读凭据、不连接外部网络。
- 不修改 Paseo 宿主源码，亦不伪造原生 `tool_call` 来干预宿主的轮次折叠统计。

## 运行端与宿主契约

### 分端入口与生命周期

- **服务端两入口切分**（遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)）：
  - `server/rpc.ts`（同步预注册）：同步注册只读 RPC `zeonest.ask-user-question.recover`；借助模块级 `stopped` 标记与 `server/activation.ts` 的单实例 `AbortController`（重复 `activate()` 抛错）在请求入口、`refresh()` 后、读盘后（含 `catch` 分支）及返回前多重校验激活代际，未启用或停用/重载后立即拒绝并阻断一切在途迟到结果。
  - `server/index.ts`（启用后激活）：调用 `activate()` 开放恢复通道，cleanup 触发 `AbortController.abort()` 并释放激活态。
- **客户端入口（`client/index.ts` + `client/transform.ts` + `client/goal-questionnaire.ts` + `client/questionnaire.tsx`）**：
  - 先注册 `addTimelineRenderer`（`kind: "ask-user-question"`, `version: 1`），后注册 `addTimelineTransformer`（`id: "ask-user-question"`, `query: { itemType: "tool_call" }`），后者失败自动回滚 renderer；cleanup 幂等且 `try/finally` 逆序卸载。
  - 阻断在途异步 IO 迟到结果由服务端 `AbortSignal` / `check()` 承担；客户端卸载后由 React 与 `@tanstack/react-query` 终止状态更新。

### 解析、只读恢复与容量契约

| 机制 / 模块 | 精确规则与边界上限 |
| --- | --- |
| `rpiv` 直读与摘要投影 | `questions` `1..4` 题、每题 `options` `2..4` 项；强制校验 `questions[questionIndex].question === answer.question`、无重复索引且 `unanswered` 不越界/不与已答重叠；`Questions` 摘要要求 `callId` `1..2048` 字符、`summary <= 262,144` 字符，不编造选项 |
| `pi-goal-x` 客户端配对 | 校验 `details.version === 3`；先过滤空白选项再以过滤后 0-based 下标对齐 `recommended`（允许 `0`/`1`/`5+` 项）；精确匹配单题/问卷取消文案保留选项；按完整回显前缀 + `\n\n---\n\n` 唯一边界切分，遇边界歧义（`lastIndexOf !== end`）、空答案或 `allow_custom === false` 无匹配项时立即回退原生 |
| 服务端路径白名单与防漂移 | 读取路径**仅**取自 `paseo.agents.ref(agentId).refresh()` 返回的 `persistence`，强制 `provider === "pi"` 且 `nativeHandle` 为 `.jsonl` 绝对路径；读盘异常捕获并返回 `null` 不泄漏路径；读完后复核 `handle.current()?.persistence` 确认 `sessionId` 与 `nativeHandle` 未漂移 |
| JSONL 读取、分支与大小上限 | `open(path, "r")` 只读打开并校验普通文件与 `stat.size <= 32 MiB`（`33,554,432` 字节）后定长读取并 `finally` 关闭句柄；首条非空记录须为 `{ type: "session", id: sessionId }`；容忍末尾半行未写完，中间行损坏直接返回 `null`；沿 `leaf -> parentId` 仅接受当前有效分支内唯一的「先结果后参数（叶→根）」非错误配对，并核对 `nativeSummary(data) === summary` 与序列化载荷 `<= 1 MiB`（`1,048,576` 字节） |
| 客户端按需恢复与缓存 | 收起态零 RPC；首次点击展开通过宿主 external 的 `@tanstack/react-query`（键含 `host.id`/`agentId`/`callId`/`summary`）触发恢复，`staleTime: Infinity`、`gcTime: 60_000`（60s 短暂内存缓存）、自动 `retry: 1`；失败保留原始 Q/A 摘要并提供「重试读取选项」手动 `refetch()` |

### 界面与宿主限制现状（`0.20.0` 核验）

- **紧凑无外框样式与标题状态优先级**：
  - 默认折叠，web `minHeight: 32` / 移动端 `minHeight: 44`，图标随收起/悬停/展开依次切换为 `MessageCircleQuestion` / `ChevronRight` / `ChevronDown`；展开区用左细线与题间细线分隔，不给选项套卡片；compact `paddingLeft: 10` / 宽屏 `14`；全量取自 `theme.colors`。
  - 标题状态优先级：`!result` → 「选项回顾」、`result.error` → 「出错」（危险色）、`result.cancelled` → 「已取消」、`result.answers.length < questions.length` → 「部分回答」、否则「已回答」；空回答显式显示 `（空回答）`，未回答题显示 `A{n}. 未回答`。
  - 每个选项 `preview`（含未选中项）均提供独立展开开关，并以 `<Text selectable>` 保留原始 Markdown、代码与换行格式。
- **宿主轮次折叠限制（`0.20.0` SDK 核验仍成立）**：
  - `@getpaseo/plugin@0.20.0` 中 `addTimelineTransformer` 仍仅接收 `{ item, phase }`（无 `agentId`/`provider`），且 `PluginTimelineItem` 仍无声明轮次折叠统计归属的接口。
  - 宿主先转换后统计工具调用，因此仅含问答、无其他原生工具调用的轮次能否纳入宿主轮次折叠完全由宿主决定，插件无法干预。

### 公开测试接缝（Test Seams）

- **双扩展纯解析接缝**：经 `questionnaireTransformer`、`parseQuestionnaire`、`parseGoalQuestionnaire`、`selectedLabels`、`answerText` 验证 `rpiv` 直读/摘要投影与 `pi-goal-x` 自由输入/重名/多行安全切分/歧义回退。
- **服务端安全恢复与生命周期接缝**：经 `parseSession`、`readSession`、`server/rpc.ts`、`server/index.ts`（注入临时真实 `.jsonl` 文件与受控 `paseo` 句柄桩）验证分支回溯、跨会话漂移、`32 MiB`/`1 MiB` 双上限与跨代停用守卫。
- **渲染与按需查询接缝**：经 `QuestionnaireRenderer`、`client/index.ts` 与 React Query 渲染夹具验证默认折叠、独立 `preview`、首次展开按需 RPC、自动/手动重试、缓存复用及逆序幂等清理（宽屏/compact 明暗视觉与实机历史重开由独立预览宿主验收）。

## 核心不变量

- **`rpiv` 直读无损、语义防误标与畸形回退**：完整 `rpiv` 记录无损保留题目/选项/预览/补充/部分回答/取消/错误且输出纯 JSON 确定性；`kind === "custom"` 即使文本与选项同名绝不标「已选」；`questionIndex` 越界/重复/题干不符、`unanswered` 冲突或非完成态/非目标工具一律返回 `undefined` 回退原生（验证：[transform.test.ts](../tests/transform.test.ts)）。
- **`pi-goal-x` 自由输入/重名防误标与歧义安全回退**：先过滤空白选项再计算 0-based `recommended`；仅在 `allow_custom === false` 且唯一命中时标 `option`，允许自由输入或重名选项标 `unspecified` 不标「已选」；取消文案保留选项不造答案；边界重复歧义、空答案、非 v3 或多行冲突均安全回退原生，同时允许答案正文包含普通 `---`/`**Q:**`/`**A:**` 且不误切（验证：[goal-questionnaire.test.ts](../tests/goal-questionnaire.test.ts)）。
- **路径隔离、当前有效分支追踪与会话防漂移**：恢复路径仅来自宿主 `persistence.nativeHandle`（`provider === "pi"`、绝对路径、`.jsonl`），读错不泄漏路径且读后复核 `sessionId`/`nativeHandle` 防会话切换；仅沿 `leaf -> parentId` 匹配当前有效分支，拒绝分叉/rewind 丢弃节点、断链、环、重复节点、`isError: true`、中间行损坏、前缀匹配或摘要不符，容忍末尾半行写入（验证：[server.test.ts](../tests/server.test.ts)）。
- **双容量硬上限与跨代同步 RPC 守卫**：会话文件读取严格限制 `<= 32 MiB` 且定长只读关闭句柄，恢复载荷序列化限制 `<= 1 MiB`；`server/rpc.ts` 同步预注册，未启用、停用、重复启动或异步 IO 期间停用/重启后的迟到请求必须拒绝（验证：[server.test.ts](../tests/server.test.ts)）。
- **首次展开按需恢复、自动/手动重试与客户端逆序清理**：默认折叠且收起态零 RPC，首次展开才发请求并复用内存缓存，返回 `null` 或报错自动重试 `1` 次后保留原始 Q/A 摘要并提供手动重试；每选项 `preview` 含未选中项均可独立原文展开；客户端先注册 renderer 后注册 transformer，失败回滚且 cleanup 幂等逆序释放（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-20 | `rpiv` 采用「直读 `unknown` + 首次展开只读 RPC 从 Pi JSONL 恢复 `Questions` 摘要」双路径，路径强制仅取宿主 `persistence.nativeHandle` | 否决仅做直读（宿主压缩为 `Questions` 摘要时完全失效）；否决在 Transformer 中同步读盘或预加载全量问答（违反同步契约且扩大 IO 面）；否决客户端传路径或扫描 `~/.pi/agent/sessions/`（任意文件读与跨会话泄漏风险） | 待 Paseo 内置 Pi 适配器在时间线完整保留 `ask_user_question` 原始参数与结构化结果后重评 |
| 2026-11-20 | 接受宿主轮次折叠统计限制并改用原生紧凑无外框工具行样式，复用宿主 external `@tanstack/react-query` 做按需恢复与 60s 缓存 | 否决修改 Paseo 宿主源码或伪造原生 `tool_call` 欺骗分组（破坏时间线一致性）；否决初版大外框与逐选项卡片（与宿主风格割裂）；否决自建客户端缓存状态机（宿主已提供 external `@tanstack/react-query`） | 待 `@getpaseo/plugin` 提供声明轮次折叠归属 API 或变更 external 白名单时重评 |
| 2026-11-21 | `pi-goal-x` 采用纯客户端完整回显前缀配对，歧义/允许自由输入/重名选项均不猜「已选」 | 否决复用服务端读 Pi JSONL（宿主已保留 `unknown` 参数与结果，无需增加服务端 IO）；否决宽松正则切分或仅凭字符串相等标「已选」（多行答案易错切且无法区分手输与点选） | 待 `pi-goal-x` 在 `details` 中输出结构化选中索引与输入来源时重评 |
| 2026-12-08 | 保持客户端 schema 防御 + 服务端 `provider === "pi"` 显式校验，标签收口为 `["对话展示", "Pi", "时间线"]` | 否决由壳代理拦截非 Pi 会话（`addTimelineTransformer` 拿不到 `provider`，且违背 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 最小外壳边界） | 若 Paseo SDK 未来向 Timeline Transformer 暴露 `provider` 元数据，可在功能内前置短路 |
