---
feature: chat-history
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# 历史对话展开 规格契约

## 领域术语与边界

### 核心术语

- **分叉历史摘要块（`<chat-history-summary>`）**：Paseo 分叉对话时生成的前序会话文本摘要，包裹于成对的 `<chat-history-summary>...</chat-history-summary>` 标签内；单条用户消息可含一段或多段顶层摘要块与当前提问正文，摘要内部亦可嵌套更早一层的历史摘要标签。
- **代码字面量避让扫描（`scanLines`）**：逐行跟踪 `0..3` 空格缩进的 ```` ``` ```` / `~~~` 围栏代码块（兼容首行前缀摘要标签及 `[User]` / `[Assistant]` 首行紧接代码围栏）、等长反引号行内代码与反斜杠转义，确保代码示例内的伪标签与角色标记绝不被当作结构切分。
- **四角色条目模型（`HistoryRole`）**：有损行式摘要经 `parseHistory` 在非代码且非嵌套层（`nested === 0`）按行首 `[Label]`（`1..160` 字符）切分为四类角色：
  - **`meta`**：摘要前导未标注元信息（如 `Source agent:`、`Source directory:`）以及显式 `[Meta]` / `[System]` / `[Thought]`；
  - **`user`** 与 **`assistant`**：对应 `[User]` 与 `[Assistant]` 对话消息；
  - **`action`**：除上述角色及源省略提示外的一切 `[工具或操作名称]`；
  - **源省略与截断提示**：独立成行的 `[Earlier chat history omitted]` 与 `[Message truncated]` 置位 `omitted` / `truncated` 告警，不归入 `action`。
- **实时附件投影盲区与 Canonical 快照重投影**：新建分叉会话发送首条消息时，宿主将历史置于独立 `chat_history` 文本附件；在 `@getpaseo/protocol@0.22.1` 中，前端 `AgentTimelineItem` 的 `user_message` 投影仍仅含 `text` / `messageId` / `clientMessageId` / `images`（不含 `attachments`），且宿主按源消息引用与转换器身份缓存投影结果。客户端通过「先 `timeline.subscribe` + `timeline.refetch({ projection: "canonical" })` + 按消息 ID 冻结不可变快照并移除重注册 `addTimelineTransformer`」触发宿主原位重投影。

### 职责范围（Scope）

- 纯客户端识别 `user_message` 正文或 canonical 追补快照中的 `<chat-history-summary>`，在原消息位渲染可折叠 `Chat history` 卡片与右侧当前用户正文气泡。
- 在折叠卡片内按四角色排版、提取首段 `meta` 中的 `Source agent`、提示源省略/截断、用原生 `<Markdown>` 渲染 `assistant` 预览与全文、支持 `action` 单项展开、分页阅读、长文展开及「查看摘要原文」核对。
- 注册宿主级 `chat-history-preferences` 与 `kit/client` 配置页，提供默认展开、单条预览长度与每次显示条数的免重载实时生效。

### 非目标（Non-Goals）

- 不设服务端业务运行时、不注册业务 RPC 或 `defineSubscription`、不读写宿主机历史磁盘文件、不把摘要写回服务端或重发给 Agent。
- 不调用 `agent.reload()` 重载会话（避免重开底层 provider session 或打断正在流式输出的回复），亦不自建替代原生 Fork 的分叉入口。
- 不猜测或补造源摘要已省略的工具入参、执行结果与成功/失败状态；不按正文文本模糊匹配历史，亦绝不截断超长完整消息充当残缺摘要。
- 不复刻被替换 `user_message` 原生气泡上的附件胶囊、图片预览（`images`）与回退菜单（受限于 `0.22.1` 时间线转换器整项替换机制）。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（受壳开关控制）**：
  - 依次注册 `addTimelineRenderer`（`kind: "chat-history"`, `version: 1`, `chatHistorySchema`）与初始纯文本 `addTimelineTransformer(historyTransformer)`（`id: "chat-history"`, `itemType: "user_message"`）；初始转换器注册失败时立即回滚渲染器并抛错。
  - 启动 `observeHistory(client.paseo, publish)`：每次收到新快照（`active === true`），先调用旧 `removeTransformer()` 再注册持有新快照的 `createHistoryTransformer(records)`；若动态重注册失败则告警并退回纯文本 `historyTransformer`。
  - 停用 cleanup 幂等置 `active = false`，停止观察器、逆序移除转换器与渲染器，并返回 `stopObservation()` 的 `Promise<void>` 等待全部订阅 `release()` 完成。
- **`client/settings.tsx` + `server/settings.ts`（关闭态仍始终可用）**：
  - 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 与 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，服务端仅保留 `server/settings.ts` 同步调用 `server.registerSettings(preferences)`，零 `server/rpc.ts`、零 `server/index.ts`。
  - 客户端配置页 `chat-history-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不重复渲染外层功能标题。
- **`client/backfill.ts`（活跃目录与 Canonical 时间线追补状态机）**：
  - 通过 `paseo.agents.list({ scope: "active", sort: [{ key: "updated_at", direction: "desc" }], page: { limit: 32 }, subscribe: {}, signal })` 跟踪未归档活跃会话；每个会话先建 `timeline.subscribe`，待 `subscription.ready` 后以 `projection: "canonical"`、`limit: 100` 从 `tail` 向 `before` 最多拉取 `4` 页，并按旧页优先（`pages.reverse()`）写入缓存。
  - 常规记录变更经 `30ms` 防抖合批发布；遇 `subscription_restored`、`replacement` 或流/分页 `epoch` 变化时立即（`0ms`）清空该会话已发布快照、递增 `generation`/`revision` 并重排追补；遇目录、订阅或读取异常时重置当前观察集并按 `1s → 30s` 指数退避重试（成功读页重置为 `1s`）。

### 状态、缓存与持久化契约

| 载体 / 阈值 | 作用域与精确上限 | 边界与兼容语义 |
| --- | --- | --- |
| `chat-history-preferences`（`defineSettings`） | 宿主级（`scope: "host"`, `v1`）；`{}` 解析为 `{ defaultExpanded: false, previewLength: 1800, pageSize: 40 }` | `previewLength` 为 `0..20000` 整数（`0` 直接展示全文），`pageSize` 为 `10..200` 整数（含 Meta/消息/操作）；保存后经 `useSettings` 实时推送生效，不存储任何历史对话内容 |
| 会话观察与读取并发（`observeHistory`） | 活跃未归档会话 `MAX_AGENTS = 32`（LRU），并发读取 `MAX_READS = 4`，单次追补 `MAX_PAGES = 4` × `PAGE_SIZE = 100` | 新增或活跃更新刷新近期度，超 `32` 个时淘汰最久未更新会话并释放订阅；移除或 `archivedAt` 置位立即退订清记录；超出观察范围的持久态会话依赖正文内嵌标签直解 |
| 快照缓存与单条上限（`records`） | 最多 `MAX_RECORDS = 256` 条记录、总计 `MAX_CACHE_CHARS = 4,194,304`（`4 × 1024 × 1024`，约 400 万字符）；单条 `MAX_MESSAGE_CHARS = 1,048,576`（约 100 万字符） | 普通无摘要消息与超 `1,048,576` 字符消息均记 `histories: null`（参与重号冲突拦截但不折叠、绝不截断摘要）；超 `256` 条或 `4,194,304` 字符时按插入/更新序淘汰最旧记录 |

### 界面与交互约束

- **折叠卡片与局部状态周期**：多段摘要分别渲染为 `Chat history`、`Chat history 2`…，折叠头部显示 `Source agent` 与 `M 条消息 · N 项操作`（`meta` 不计入两数但计入分页条数）；未手动切换时实时跟随 `defaultExpanded`，手动点按后保留至卸载或 `agentId` 切换（`<HistoryMessageContent key={agentId}>`）。
- **角色排版、Markdown 与当前用户气泡**：`user` 采用右对齐气泡（宽屏 `maxWidth: "90%"` / compact `"100%"`），`meta` 采用浅底信息卡，`action` 默认单行折叠（无详情展开提示「摘要未保留操作详情。」），`assistant` 预览与全文均渲染原生 `<Markdown>`（含嵌套 `<chat-history-summary>` 时降级可选 `<Text>`）；下方当前用户气泡无额外角色标题，仅剥离标签外残留首尾空行并保留内部换行与缩进，纯历史附件（`!body.trim()`）不渲染空泡。
- **原文对照、分页加载与长文预览**：展开区提供「查看摘要原文 / 返回对话视图」无损对照标签内原文，超出 `pageSize` 时按「显示后续 N 条（剩余 M 条）」逐页挂载，单条超出 `previewLength`（`> 0`）时提供「展开全文 / 收起全文」。
- **配置异常降级与触控高度**：`useSettings` 处于 `loading` / `invalid` / `error` 时回退 `defaultPreferences` 保证历史可展开阅读，`invalid` / `error` 额外渲染顶部告警条；折叠头（`52px`）、分页按钮（`44px`）、操作行（`40px`）与全文/原文切换（`36px`）保证触控高度。

### 公开测试接缝（Test Seams）

- **纯文本扫描与转换器契约接缝**：通过 `splitHistoryMessage`、`parseHistory`、`createHistoryTransformer` 及 `live-attachment.test.ts` 的宿主 `user_message` 投影输入模型，覆盖代码围栏避让、多段/嵌套标签、CRLF/大文本、无附件透传及 ID 冲突毒化。
- **异步目录与 Canonical 追补接缝**：通过 `observeHistory` + `tests/fixtures/paseo.ts`（`fakePaseo` 受控 `deferred` 门闩）驱动先订阅后追补、实时流覆盖在途旧读、`epoch` 替换、LRU/并发/字符上限、故障退避自愈及停止后迟到回调拦截。
- **esbuild 客户端组件树接缝**：在 `ui.test.tsx` 内存打包 `client/index.ts`、`ChatHistoryRenderer` 与 `ChatHistorySettings`，覆盖四角色渲染、重注册触发缓存消息折叠、明暗主题与 compact 布局、`useSettings` 异常降级及 `kit/client` 草稿冲突保护（真实宿主 Fork 首帧至追补切换在独立预览宿主实测）。

## 核心不变量

- **零业务 RPC、纯原生时间线贡献与逆序清理闭环**：服务端仅在 `server/settings.ts` 同步注册 `chat-history-preferences`，不暴露任何业务 RPC 或读写会话文件；客户端初始转换器注册失败必须立即回滚渲染器，动态重注册失败自动退回纯文本转换器，停用 cleanup 必须幂等逆序移除贡献并等待全部订阅 `release()` 完成（验证：[settings.test.ts](../tests/settings.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **成对标签严格平衡与代码字面量避让**：`splitHistoryMessage` 仅识别围栏代码块（`0..3` 空格缩进 ```` ``` ```` / `~~~`，兼容同行前缀标签与 `[User]` / `[Assistant]` 首行围栏）、等长反引号行内代码及反斜杠转义之外的顶层平衡标签；不完整、孤立闭合或位于代码示例内的标签必须整条返回 `null` 保持原生展示，标签外正文原样无损拼接（验证：[parse.test.ts](../tests/parse.test.ts)、[live-attachment.test.ts](../tests/live-attachment.test.ts)）。
- **四角色无损归类、源截断诚实告警与嵌套摘要防吞没**：`parseHistory` 仅在非代码且 `nested === 0` 处按行首 `[Label]`（`1..160` 字符）切分四角色，结构行 `[Earlier chat history omitted]` 与 `[Message truncated]` 必须置位 `omitted` / `truncated` 告警且严禁误判为 `action`；含嵌套 `<chat-history-summary>` 的 `assistant` 条目必须降级为可选纯文本，防止被 `<Markdown>` 当作 HTML 吞没（验证：[parse.test.ts](../tests/parse.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **先订阅后追补、实时流优先与跨世代立即失效**：`observeHistory` 必须在 `subscription.ready` 落定后才发起 `canonical` 分页读取；读取在途期间若实时流收到新 `user_message` 推进 `revision` 必须丢弃旧页并补排追补；遇 `subscription_restored`、`replacement` 或 `epoch` 变化必须立即同步清空该会话快照并拒绝旧世代迟到响应，全程严禁调用 `agent.reload()`（验证：[backfill.test.ts](../tests/backfill.test.ts)）。
- **正文直解优先、精确 ID 快照毒化防串借与重注册刷缓存**：`item.text` 已含有效摘要标签时优先直解防重复追加；无标签消息仅按 `messageId` / `clientMessageId` 精确查表，凡无 ID、跨 `agentId` 撞号、双 ID 矛盾或与普通无摘要记录（`histories: null`）重号一律毒化返回 `undefined`，严禁串借他人历史；每次快照变更必须先移除旧转换器再注册持有私有克隆快照的新转换器（验证：[backfill.test.ts](../tests/backfill.test.ts)、[live-attachment.test.ts](../tests/live-attachment.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **有界观察/分页/缓存上限、超大消息零截断与退避自愈**：严格执行 `32` 个活跃未归档会话 LRU、`4` 并发读取、`4` 页 × `100` 条（旧页先入保留最新消息）、`256` 条记录与 `4 × 1024 × 1024` 总字符上限；单条超 `1024 × 1024` 字符的消息必须跳过补取匹配、严禁截断伪造摘要；目录、订阅或读取异常保留原生展示并按 `1s..30s` 退避重建订阅（验证：[backfill.test.ts](../tests/backfill.test.ts)）。
- **当前气泡首尾空行净化、纯附件免空泡与主题/会话隔离**：当前用户气泡无额外角色标题，仅剥离标签外残留首尾空行并保留内部换行与缩进，纯历史附件（`!body.trim()`）严禁伪造空用户气泡；全部原生 `Text` 颜色严格取自 `theme.colors`，「查看摘要原文」无损展示标签内完整文本，切换 `agentId` 立即重置折叠与分页状态（验证：[ui.test.tsx](../tests/ui.test.tsx)）。
- **显示偏好实时生效、手动折叠优先与 `kit/client` 草稿冲突保护**：偏好保存实时同步至未手动切换的折叠区、预览长度（`0` 为全文）与分页条数，不覆盖已手动展开/收起状态，读取异常时告警并回退默认值保持历史可读；配置页通过 `kit/client` 校验整数范围、携原始 `revision` 串行保存、拦截远端 `stale` 冲突保留草稿，常态「恢复默认」仅非破坏性填充草稿（验证：[settings.test.ts](../tests/settings.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 纯插件侧通过 `addTimelineTransformer` + `addTimelineRenderer` 解析 `<chat-history-summary>`，渲染「默认折叠历史 + 无角色标题右侧当前用户气泡」，且 `assistant` 预览与全文均走原生 `<Markdown>` | 否决修改 Paseo 宿主源码扩展接口（用户拍板仅限 Zeonest 插件）；否决手动粘贴导入历史文本的独立侧栏（脱离对话流头部语境）；否决首版保留「User · 当前消息」标题及仅全文才渲染 Markdown（气泡留白臃肿且长回复预览丢失排版） | 待 Paseo SDK 支持保留原生用户消息附件/图片/回退菜单的前置插槽扩展点后重评 |
| 2026-11-16 | 采用「先 `timeline.subscribe` + `timeline.refetch({ projection: "canonical" })` + 按消息 ID 冻结不可变快照并移除重注册转换器」自愈新建分叉会话首条 `chat_history` 附件 | 否决自动调用 `agent.reload()`（重开 provider session 会打断流式回复）；否决原地修改单一转换器背后的可变缓存（宿主缓存源消息投影，不重注册不刷新）；否决按正文模糊匹配或截断超 `1 Mi` 字符消息（串借历史与残缺摘要风险） | 经 `0.19.0`、`0.20.0` 与 `0.22.1` 复核，`AgentTimelineItem` 的 `user_message` 仍不含 `attachments` 且转换器仍为无 `agentId` 同步函数；待 SDK 向转换器直接开放文本附件后移除 `backfill.ts` |
| 2026-12-04 | 配置页 `chat-history-settings` 迁移至 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），移除重复顶层大标题，常态「恢复默认」统一为非破坏性填充草稿 | 否决继续维护功能内手写草稿/冲突状态机及在常态下点击「恢复默认」直接覆写宿主配置（与壳标题重复、易漏判并发 revision 边界且误点即丢失已保存偏好） | 无 |
| 2026-12-08 | 统一三维度受控标签为 `["对话展示", "通用", "时间线"]` 并完成 Paseo `0.20.0` 基线核验（兼容 `#11974` 宿主轮次折叠） | 否决沿用早期拆词孤儿标签与无需重注册的可变查找假定（`0.20.0` 仍不向客户端转换器透传 `chat_history` 文本附件） | 无 |
