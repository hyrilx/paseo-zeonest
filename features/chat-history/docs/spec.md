---
feature: chat-history
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 历史对话展开 规格契约

## 领域术语与边界

### 核心术语

- **成对摘要标签（Paired Summary Tag）**：用户消息中位于代码围栏与行内代码之外的顶层 `<chat-history-summary>...</chat-history-summary>` 成对区块；支持同条消息内多段并列摘要（`histories[]`）与外层包含内部嵌套摘要（`depth > 1` 时内层关闭角色切分并保持可选纯文本，避免被 Markdown 解析器当成 HTML 吞掉）。
- **Canonical 历史回填自愈（Backfill & Re-register）**：针对新建分叉会话首条消息的 `chat_history` 文本附件未透传至客户端 `user_message` 投影的宿主限制，客户端采用「先订阅时间线 → `timeline.refetch({ projection: "canonical" })` 补取完整消息 → 按 `messageId`/`clientMessageId` 构建不可变快照 → 卸载旧 Transformer 并重新注册新实例」触发 Paseo 重新计算已渲染消息，免去手动 `Reload agent`。
- **身份冲突毒化（Identity Poisoning）**：在 `createHistoryTransformer` 中，若同一 `messageId` 或 `clientMessageId` 对应两条不兼容记录（跨 `agentId`、双 ID 矛盾或摘要内容不同），该键立即置为 `null` 永久毒化；普通无摘要消息同样写入 `histories: null` 占位防止 alias 借用其他消息的历史。

### 职责范围（Scope）

- 识别并展开 Paseo 分叉对话中的 `<chat-history-summary>` 摘要（区分 `meta`、`user`、`assistant` 与可点击展开详情的 `action`），保留原文对照视图、原生 Markdown 助手消息渲染、分页与单条预览截断，并将当前用户正文展示在下方右侧气泡中。
- 提供 host 级显示偏好（`chat-history-preferences`），配置关闭态仍可用且保存后实时推送生效。

### 非目标（Non-Goals）

- 不修改 Paseo 宿主源码，绝不调用 `agent.reload()`（不重开会话或中断正在进行的 turn），不写入服务端文件、不修改时间线记录、不向 agent 发送消息。
- 命中消息由插件整体替换渲染：当前正文仅按可选择纯文本展示，**不复刻**该条原生用户消息的附件胶囊、图片预览（`images`）与回退菜单。
- 不补造摘要中已省略的工具参数、返回值或执行状态，不截断超长完整消息（超过 `1 MiB` 直接回退原生），不按正文文本模糊跨消息匹配历史。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（唯一服务端入口，关闭态常驻）**：仅同步调用 `server.registerSettings(preferences)` 注册宿主级设置文档 `chat-history-preferences`，返回空 cleanup；无 `server/index.ts` 与 `server/rpc.ts`。
- **`client/settings.tsx` + `client/settings-page.tsx`（关闭态常驻）**：注册原生配置页 `chat-history-settings`，复用 `kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`）。
- **`client/index.ts`（启用后运行）**：先注册 `addTimelineRenderer`（`kind: "chat-history"`, `version: 1`），再注册 `addTimelineTransformer`（失败立即回滚 renderer），并启动 `observeHistory`；每次收到不可变快照时卸载旧 Transformer 并重注册新快照实例（动态注册失败时降级回纯正文 `historyTransformer`，再失败退回原生）。cleanup 幂等置 `active = false`，停止 `observeHistory` 并返回其异步释放 Promise，同时 `try/finally` 逆序移除 Transformer 与 Renderer，阻断一切迟到回调。

### 解析、回填并发与缓存契约

- **解析边界（`client/parse.ts`）**：
  - 逐行跟踪反引号/波浪号代码围栏（含带 `[User]`/`[Assistant]` 前缀的围栏）、跨行行内代码与反斜杠转义；行首连续标签前缀亦在受保护态前提取。
  - 仅在非受保护且非嵌套态（`nested === 0`）识别 `[角色/操作]` 行首（`user`→`user`、`assistant`→`assistant`、`meta`/`system`/`thought`→`meta`、其余→`action`，来源名仅取首条 `meta` 的 `Source agent:`）以及 `[Earlier chat history omitted]` / `[Message truncated]` 提示标记（标记留在原文内不新开条目）。
  - 孤立或未闭合标签整条回退原生；标签外 `body` 零改写，仅渲染气泡时裁去首尾空白分隔行保留内部缩进与换行。
- **匹配优先级（`client/transform.ts`）**：`user_message.text` 已直接包含有效摘要标签时优先解析正文、不查回填表（避免重复叠加）；仅正文无标签时按 `messageId` / `clientMessageId` 查不可变快照，摘要取自 canonical 消息、当前正文始终取本地 `item.text`（输出浅拷贝数组防外部篡改）。
- **回填控制与容量上限（`client/backfill.ts`）**：

| 参数 / 机制 | 精确值与行为边界 |
| --- | --- |
| 活动会话观察（`MAX_AGENTS`） | 订阅最近更新的 `32` 个未归档活跃会话，超限按 Map 插入/刷新序淘汰最老会话 |
| 分页与并发（`MAX_READS` / `MAX_PAGES` × `PAGE_SIZE`） | 全局最多 `4` 路并发 `timeline.refetch({ projection: "canonical" })`；单次追补从 `tail` 向前最多 `4` 页 × `100` 条，先旧后新写入缓存以优先保留最新消息 |
| 内存缓存上限（`MAX_RECORDS` / `MAX_CACHE_CHARS` / `MAX_MESSAGE_CHARS`） | 最多缓存 `256` 条记录、总字符 `4,194,304`（`4 MiB`）FIFO 淘汰；单条完整消息超 `1,048,576` 字符（`1 MiB`）直接记 `histories: null` 跳过，绝不截断 |
| 批处理与退避重试 | 常规写入 `30ms` 合并发布，`invalidate` / 移除 / 归档立即 `flush()`；订阅或读取失败以 `1s → 30s` 指数退避重试，任一页成功后重置 `1s` |
| 竞态与重连恢复 | 严格等待 `subscription.ready` 后再发起 `refetch`；拉取期间若收到实时 `user_message`（`revision` 递增）或 `epoch` 变化，放弃旧页重拉；`subscription_restored` 与 `replacement` 立即清旧映射并重追补；`0.20.0` 新增的不变 `epoch` `rewind` 事件目前尚未监听（待后续按需演进） |

### 状态、配置与界面约束

- **宿主设置**：`chat-history-preferences`（`scope: "host"`, `version: 1`），`{}` 解析为 `{ defaultExpanded: false, previewLength: 1800, pageSize: 40 }`；合法范围 `previewLength: 0..20000`（`0` 为全文）、`pageSize: 10..200`。
- **渲染降级与交互（`client/history.tsx`）**：按 `agentId` 设组件 `key` 切换会话复位本地折叠/原文/分页状态；未手动切换的折叠区实时跟随 `defaultExpanded`，手动切换保留至卸载；长助手消息（非嵌套摘要）在预览与全文态均用 Paseo 原生 `<Markdown>`；配置 `invalid` / `error` 时顶部显示警告并回退默认值，不阻断阅读；宽屏用户气泡限宽 `90%`、compact `100%`，全量采用主题 token。

### 公开测试接缝（Test Seams）

- **纯解析与投影建模接缝**：经 `splitHistoryMessage`、`parseHistory`、`historyTransformer`（含 0.15.4/0.20.0 `user_message` 投影不含附件的对照模型）验证成对标签、代码围栏避让、多段/嵌套摘要与纯同步输出边界。
- **Canonical 回填与动态重注册接缝**：注入 SDK 替身（显式断言禁止 `agent.reload()` 与 `timeline.append()`）驱动 `observeHistory` 与 `client/index.ts`，验证先订阅后读取、竞态重拉、epoch 替换、容量/并发上限、身份毒化与动态重注册降级。
- **渲染、配置与 `kit/client` 接缝**：经 `ChatHistoryRenderer`、`ChatHistorySettings` 与 `server/settings.ts` 验证默认折叠、Markdown 预览、原文对照、配置实时同步/错误降级及草稿冲突保护（真实宿主分叉时间线流式自愈需在独立预览宿主实测）。

## 核心不变量

- **成对标签提取、代码围栏避让与正文零改写**：仅提取顶层非代码围栏/非行内代码/非转义的成对 `<chat-history-summary>`，完整保留标签外原始 `body`（含 CRLF 与缩进）；畸形、孤立或未闭合标签一律返回 `null` 保持原生；代码围栏与嵌套摘要内不误切角色行首（验证：[parse.test.ts](../tests/parse.test.ts)）。
- **未补取附件原生透传与正文优先防重**：前端 `user_message` 投影仅含文本时不含 `chat_history` 附件，未命中回填保持原生展示；正文已含摘要标签时直接解析正文、绝不叠加回填历史；`historyTransformer` 保持纯同步、确定性与输出不可变（验证：[live-attachment.test.ts](../tests/live-attachment.test.ts)、[parse.test.ts](../tests/parse.test.ts)、[backfill.test.ts](../tests/backfill.test.ts)）。
- **先订阅后回填、只读零重载与竞态自愈**：回填必须等待 `subscription.ready` 后再发起 `canonical` 拉取，全程严禁调用 `agent.reload()` 或写入时间线；在途拉取遇实时消息优先采用新消息并重追补，`subscription_restored` 与 `replacement` 立即清空旧映射并丢弃旧 epoch 迟到结果（验证：[backfill.test.ts](../tests/backfill.test.ts)）。
- **身份严格校验与冲突毒化**：跨 agent ID 冲突、双 ID 矛盾或普通消息 alias 占位均立即毒化或拒绝匹配，绝不借用其他消息的历史；仅同 agent 且历史一致的互补 ID 才合并（验证：[backfill.test.ts](../tests/backfill.test.ts)）。
- **有界观测、并发与超长不截断回退**：同时最多观察 `32` 个活跃会话、`4` 路并发拉取、单次最多 `4` 页 × `100` 条（先旧后新写入）、内存上限 `256` 条 / `4 MiB` 字符；单条超 `1 MiB` 完整消息直接跳过回退原生，绝不截断；订阅/读取失败退避自愈且 cleanup 后丢弃一切迟到句柄（验证：[backfill.test.ts](../tests/backfill.test.ts)）。
- **客户端动态重注册、降级兜底与逆序幂等卸载**：客户端先注册 renderer 后注册 transformer，卸载按逆序幂等执行且不泄漏；回填更新通过卸载并重注册新快照 Transformer 刷新已缓存消息，注册异常时降级回纯正文版本（验证：[ui.test.tsx](../tests/ui.test.tsx)）。
- **宿主设置边界、错误降级与 `kit/client` 冲突保护**：`chat-history-preferences`（v1）校验 `previewLength`（`0..20000`）与 `pageSize`（`10..200`），关闭态可读写；配置 `invalid`/`error` 时渲染区提示警告并回退默认值；配置页复用 `kit/client` 保障原 revision 提交、冲突保留草稿与常态非破坏性恢复默认（验证：[settings.test.ts](../tests/settings.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **折叠区排版、原生 Markdown 预览与手动状态保留**：历史默认折叠、多段独立折叠、纯附件不渲染空用户气泡、气泡无重复角色标题且保留内部空白；长助手消息预览与全文均使用原生 `<Markdown>`（嵌套摘要改走可选纯文本防吞标签）；配置变化实时生效且不覆盖已手动切换的折叠区（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 纯插件侧通过 Timeline Transformer + RN Renderer 解析 `<chat-history-summary>` 替换展示，并支持预览态原生 Markdown 与 3 项即时配置 | 否决修改 Paseo 宿主透传附件或加前置插槽（违反不改宿主边界）；否决独立面板手动粘贴阅读（脱离分叉对话上下文）；否决预览态降级纯文本与保留「User · 当前消息」冗余标题 | 待 Paseo 开放前置附着式时间线扩展位（可保留原生用户消息附件胶囊、图片预览与回退菜单）后重评 |
| 2026-11-16 | 采用「先订阅 + `canonical` backfill + 固定快照重新注册 Transformer」实现分叉首条消息无重载自愈，且超 `1 MiB` 不截断直接回退 | 否决要求用户手动 `Reload agent`（体验割裂）；否决自动调用 `agent.reload()`（会重开会话并中断正在进行的 turn）；否决只改 Transformer 背后的可变 Map（Paseo 按 source-reference 缓存投影不会重算）；否决按正文模糊匹配（空正文或重复正文会串台）；经核查 `0.20.0` 的 `AgentTimelineItem["user_message"]` 仍未包含 `attachments`，该机制依然必需 | 待 Paseo 在 `AgentTimelineItem["user_message"]` 透传 `chat_history` 附件（可整体删除 `client/backfill.ts`）或提供主动失效单条投影缓存 API 后重评；若需精确清理 rewind 淘汰消息缓存，可后续补充 `rewind` 事件监听 |
| 2026-12-04 | 配置页迁移复用 `kit/client`，常态「恢复默认」改为非破坏性写草稿 | 否决继续手写独立草稿/冲突状态机，以及常态点击「恢复默认」直接覆写宿主配置 | 无（遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)） |
| 2026-12-08 | 统一 `feature.json` 简介与三维度受控标签 `["对话展示", "通用", "时间线"]` | 否决保留拆词孤儿标签与内部实现视角简介 | 仅在词表或主入口形态变化时调整 |
