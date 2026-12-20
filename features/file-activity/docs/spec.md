---
feature: file-activity
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# 文件活动 规格契约

## 领域术语与边界

### 核心术语

- **文件活动四分类（`Kind`）与多源工具投影**：仅从所选会话时间线的 `tool_call` 提取本地文件记录（`unknown` 工具名按 `[./:]` 剥离命名空间前缀后小写匹配，如 `functions.edit`）：
  - **新增（`create`）**：仅限明确声明新建的 `create_file`、`apply_patch` 的 `*** Add File:` 或 unified diff 中 `oldFileName === "/dev/null"`，展示新增全文并按文本行数统计 `+N`。
  - **删除（`delete`）**：`delete_file`、`remove_file`、`*** Delete File:` 或 `newFileName === "/dev/null"`；有删除 diff 时展示 diff，否则明确标注缺失删除前正文。
  - **修改（`edit`）**：原生 `edit` / `write`、`*** Update File:`（含 `*** Move to:` 重命名 `old → new`）、双侧非 `/dev/null` 的 unified diff（含 `a/old` → `b/new` 重命名），以及 `unknown` 中的 `edit` / `edit_file` / `multi_edit` / `str_replace` / `str_replace_editor` / `replace_file_content` / `multi_replace_file_content`（支持 `edits` / `chunks` / `replacementChunks` / `ReplacementChunks` 拆为多条 `callId:index` 活动）与 `write` / `write_file` / `write_to_file`（未记录文件此前是否存在，统一归入修改并展示提交正文）。
  - **查询（`read`）**：原生 `read`、`read` / `read_file` / `view_file` / `get_file`（解析 `offset` / `start_line` / `limit` / `end_line` 请求范围与文本输出），以及非 `web_search` 的原生 `search`（按 `filePaths` 去重逐路径生成查询记录，区分 `glob` 查找与文本搜索并附 `numMatches` 命中摘要）。
- **工具自带 Diff vs 客户端片段 Diff（`isSnippetDiff`）**：
  - 工具自带 `unifiedDiff` 或补丁块渲染为 `DIFF`，将首块新行区间注入文件级 `lineStart` / `lineEnd`（兼容无 `@@` 头的内嵌行号 `+12 code` 提取首行并自动隐藏空行号列）。
  - 仅提供替换前后片段时，客户端在 `before.length + after.length <= 400,000` 字符且计算耗时 `<= 50ms` 熔断阈值内生成 `片段 DIFF · 相对行号`；片段相对行号绝不写入文件级 `lineStart` / `lineEnd`（除非输入块显式携带 `StartLine` / `EndLine`）。
- **会话跟随态与锁定态（`followActive`）**：工作区面板通过 `useWorkspaceLayout` 按「聚焦 `paseo/agent` 标签页 → 聚焦主栏激活 `paseo/agent` → 任一主栏激活 `paseo/agent`」优先级解析聚焦会话；切去查看文件或终端时保留 `lastFollowedId` 不闪空，无聚焦且工作区仅 1 个非后台会话时自动选中；手动选定会话即进入锁定态（`followActive: false`）。
- **轮次投影与合成轮次重绑（`rebindSyntheticTurn`）**：优先采用宿主 `turnId`；无 `turnId` 的 `user_message` 先分配合成轮次 ID，待后续首条携带宿主 `turnId` 的 `tool_call`（含非文件 `shell` 调用）到达时原地重绑至真实 `turnId` 防分裂幽灵轮次；既无 `turnId` 又无前序用户消息的记录归入 `unassigned`（「未归属轮次」）。
- **文件聚合组（`FileGroup`）与主类别（`primaryKind`）**：按归一化项目相对路径（工作区外回退原路径）合并同一文件的操作序列、累计 `+N −M` 与各分类计数；无写操作时主类别为 `read`，否则若最后一次写操作为 `delete` 则取 `delete`，否则含 `create` 取 `create`，其余取 `edit`。

### 职责范围（Scope）

- 纯客户端在 Explorer 或主工作区面板自动跟随或手动锁定查看工作区会话的本地文件增删改查活动。
- 提供「最新轮 / 手动选轮 / 全会话」三范围、「时间线 / 按文件汇总」双视图、多关键词实时过滤、四分类与「仅变更」筛选、双栏行号代码/差异预览。
- 提供一键在 `paseo/file` 打开源文件并定位行号、复制相对路径、向当前会话 `useComposers` 输入框插入带行号路径引用、面板内「仅看第 N 轮」切换，以及宿主级默认与预览偏好配置。

### 非目标（Non-Goals）

- 不设服务端业务运行时、不注册任何业务 RPC 或 `defineSubscription`、不读取宿主机磁盘文件补齐历史或删除前正文、不监控文件系统（`fs.watch`）、不上传或持久化聊天与代码正文。
- 不猜测任意 `shell` / `bash` 命令、未识别 `unknown` 工具、`web_search` 网页搜索或 `http(s):` / `data:` 远程 URI 为本地文件活动。
- 不把搜索命中路径等同于已读完全文，亦不把未完成请求（`running` / `failed` / `canceled`）中的差异当作已落盘结果。
- 不通过 DOM 查询、宿主私有全局对象或内部模块绕过 `@getpaseo/plugin@0.22.1` 公开契约限制去实现随主对话阅读滚动选轮或反向滚动定位主对话消息。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts` → `client/runtime.tsx`（受壳开关控制）**：
  - 注册双位置（`["explorer", "workspace"]`、`minWidth: 340`）工作区面板 `file-activity`（满足宿主「+」无参 `{}` 启动器并承载会话跟随/锁定外壳）与会话面板 `file-activity-agent`（直绑 `params.agentId`）。
  - 注册 Agent 动作 `files.activity`（默认快捷键 `Mod+Alt+F`）及关联命令 `file-activity-current`（无 `addAction` 宿主桩回退直挂 `onSelect`）、工作区命令 `file-activity-open` 与斜杠命令 `/file-activity`，统一默认打开至 Explorer。
  - 任一贡献注册抛错时立即触发 `stop()` 逆序回滚已注册项；插件卸载 `stop()` 幂等置 `stopped = true`，并行逆序移除贡献且 `await` 所有活跃时间线观察器的 `release()` Promise 落定。
- **`client/settings.tsx` + `server/settings.ts`（关闭态仍始终可用）**：
  - 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 与 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)，服务端仅保留 `server/settings.ts` 同步调用 `server.registerSettings(preferences)`，零 `server/rpc.ts`、零 `server/index.ts`。
  - 客户端配置页 `file-activity-settings` 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`），不重复渲染外层大标题或嵌套 `ScrollView`。
- **`client/timeline.ts`（单会话按需订阅与分页状态机）**：
  - 仅在面板挂载且宿主配置脱离 `loading` 后，对当前唯一选中的 `host + agent` 建立 `agent.timeline.subscribe`；等待 `subscription.ready` 后以 `projection: "canonical"`、`limit: 100` 从 `tail` 向 `before` 游标分页回溯至 `maxEntries`。
  - 加载期实时流暂存有界 `buffer`，分页完成后与历史记录按 `callId` 去重合并；遇 `replacement`、`subscription_restored` 或流/分页 `epoch` 变化时调用 `invalidate` 串行重拉。
  - 双计数器（订阅世代 `observation` + 拉取世代 `generation`）配合 `stopped` 守卫拦截切会话、重试或卸载前的一切迟到异步结果。

### 状态与持久化契约

| 状态载体 | 作用域与 Schema | 生效时机与隐私/兼容边界 |
| --- | --- | --- |
| `file-activity-preferences`（`defineSettings`） | 宿主级（`scope: "host"`, `v1`）；`{}` 解析为 `latest` / `timeline` / `time` / 升序 / 含未完成 / 不换行 / `5000` 条 / `300` 行 | `maxEntries`（`1000`、`5000`、`20000`，变更触发重订阅）、`previewLines`（`100`、`300`、`1000`，单向抬升已展开行数）与 `wordWrap` 保存后对已开面板**实时生效**；其余 5 项仅作用于新建或无持久态面板；配置读取失败时展示重试栏并回退默认值运行 |
| 工作区面板 `tab.state`（`workspaceViewSchema`） | 单面板实例持久化：`{ followActive?, selectedAgentId, views: Record<agentId, ViewState> }` | 缺省 `followActive` 时按 `!selectedAgentId` 推导以保持旧版已锁定会话不漂移；损坏数据静默回退默认；按 `agentId` 隔离记忆各会话视图状态 |
| 会话视图 `ViewState`（`viewSchema`） | 单会话持久化：`{ mode, layout?, turnId, sort, descending, includeUnsuccessful, kinds<=4 }` | 缺省 `layout` 回退 `defaults.defaultView`；**严禁写入 `searchQuery`、展开项 ID 或任何文件路径与代码正文**（检索词与时间线记录仅驻留内存） |

### 界面与交互约束

- **紧凑工具栏、动态标签页标题与智能空态**：工具栏收束为「查看范围 + 视图切换 + 刷新」「路径/工具搜索 + 排序 + 升降序 + 未完成开关」「四分类语义圆点计数胶囊 + 一键仅变更」（手动模式附第 4 行轮次下拉与上下轮按钮）；标签页标题按当前筛选文件数动态设为 `文件活动 (N)`（`0` 或会话不可用时 `setTitle(null)`）；非全会话模式当前轮无活动而他轮有活动时，空态提供一键跳至最近活跃轮次或查看全会话。
- **代码预览与行号/换行排版**：预览区限高嵌套滚动（compact `280px` / 宽屏 `380px`），过滤 `Index:` / `diff --git` / `---` / `+++` 文件头，支持分批继续展开、`<= 5,000` 行「展开全部」与自动换行切换（换行态移除横向 `ScrollView` 并启用 Web `overflowWrap: "anywhere"`）。
- **聚合默认展开与 compact 触控边界**：按文件汇总多次操作默认展开最新带 `diff`（次选带 `content`）的步骤；compact 模式下交互控件保证 `38–44px` 最小触控高度，配置页双栏退化为无 `flex: 1` 自然纵向堆叠防重叠。

### 公开测试接缝（Test Seams）

- **纯投影与差异行号解析接缝**：通过 `client/activity.ts` 与 `client/code-lines.ts` 覆盖多工具命名空间剥离、`callId` 生命周期合并、`apply_patch` 与 unified diff 多文件拆解、片段熔断、相对路径防穿越、合成轮次重绑、按文件聚合及内嵌行号提取。
- **时间线异步状态机接缝**：通过 `observeTimeline` + `fakeAgent` 受控 Promise 验证订阅就绪、反向分页、`replacement` / `subscription_restored`、缺页报错与慢 `release()` 等待。
- **esbuild 宿主桩组件与预览宿主实测接缝**：通过 `tests/fixtures/host.ts` 内存打包真实客户端组件树，驱动 `useWorkspaceLayout` 跟随/锁定、归档告警、`paseo/file` 打开、`useComposers` 引用插入及 `kit/client` 冲突保护（320px/390px 窄栏像素防断行与主区分屏拖拽在独立预览宿主实测）。

## 核心不变量

- **零业务 RPC 与非本地文件工具零猜测**：服务端仅同步注册 `file-activity-preferences` 设置，不运行任何服务端业务或磁盘 IO；客户端严禁将 `shell` 命令、未识别 `unknown` 工具、`web_search` 或 `http(s):` / `data:` URI 猜测为本地文件活动（验证：[activity.test.ts](../tests/activity.test.ts)、[settings.test.tsx](../tests/settings.test.tsx)）。
- **模糊写入保守归类与失败错误有界提取**：未记录目标此前是否存在的原生 `write` 及 `write` / `write_file` / `write_to_file` 必须统一归入 `edit`（「修改」）并明示说明，严禁猜测为 `create`；`status === "failed"` 的工具调用必须从字符串或错误对象提取最长 `400` 字符的具体错误原因并在展开卡片中透出（验证：[activity.test.ts](../tests/activity.test.ts)、[panel.test.tsx](../tests/panel.test.tsx)）。
- **多文件补丁无读盘拆解与重命名追踪**：`apply_patch`（`*** Begin Patch` 的 Add / Delete / Update / `Move to`）与多文件 unified diff（含 `/dev/null` 增删与 `a/old` → `b/new` 重命名）必须在纯内存拆解为独立文件活动项并保留 `No newline` 尾部语义（验证：[activity.test.ts](../tests/activity.test.ts)、[code.test.tsx](../tests/code.test.tsx)）。
- **工具生命周期合并保序与合成轮次无损重绑**：同一 `callId` 的运行态与终态记录必须去重合并，保留首次 `seq`、首次归属轮次及终态省略的初始请求参数（如读取 `offset`）；无 `turnId` 用户消息建立的合成轮次在后续工具调用（含非文件 `shell` 调用）携带宿主 `turnId` 时必须原地重绑，且非文件工具不得创建孤儿轮次（验证：[activity.test.ts](../tests/activity.test.ts)、[timeline.test.ts](../tests/timeline.test.ts)）。
- **客户端片段 Diff 阈值熔断与行号坐标隔离**：替换前后片段总长 `> 400,000` 字符或计算超 `50ms` 时必须放弃生成片段 diff；`isSnippetDiff` 的相对行号严禁写入文件级 `lineStart` / `lineEnd` 误导源文件跳转（验证：[activity.test.ts](../tests/activity.test.ts)）。
- **代码预览有界展开与完整原文复制**：预览区剔除文件头噪声并对无 `@@` 头的内嵌行号 diff 隐藏空行号槽；「展开全部」仅在可见行 `<= 5,000` 时开放，而「复制」按钮在任何行数截断或头部过滤态下必须复制完整未裁剪原始文本（验证：[code.test.tsx](../tests/code.test.tsx)）。
- **工作区相对路径防穿越与已完成删除禁开**：`resolveDisplayPath` 仅对位于有效工作区目录（`workspace.directory ?? agent.cwd`）内且不含 `..` / `../` 越界的路径标记 `inWorkspace: true` 并剥离相对路径；`paseo/file` 打开入口仅对 `inWorkspace === true` 且非已完成删除（单条 `delete + completed` 或文件组 `primaryKind === "delete" && !hasIncomplete`）开放，引用插入须携带 `:lineStart[-lineEnd]` 并聚焦活跃输入框（验证：[activity.test.ts](../tests/activity.test.ts)、[panel.test.tsx](../tests/panel.test.tsx)）。
- **响应式会话目录作用域过滤与非侵入跟随保活**：会话目录通过 `useAgents` 严格过滤当前 `host.id`、当前 `workspaceId` 且 `!background`（按 `lastActivityAt` 降序，由独立子组件调 `useAgent` 严守 Hooks 规则）；跟随模式下主区切至文件或终端标签页时必须保留上次有效跟随会话不闪空、不退订，仅单可用会话时自动选中，重命名会话不得重启时间线订阅（验证：[workspace.test.tsx](../tests/workspace.test.tsx)）。
- **锁定会话/手动轮次失效绝不静默跳转与持久态隐私红线**：手动锁定的会话归档或不可用时，必须立即卸载面板释放旧订阅、重置 `tab.setTitle(null)` 并显式告警，**严禁静默跳至其他会话**；手动选定的轮次滑出历史上限时同样必须保持原选值并告警，**严禁静默切回最新轮**；`tab.state` 严禁写入搜索词或任何文件正文（验证：[workspace.test.tsx](../tests/workspace.test.tsx)、[panel.test.tsx](../tests/panel.test.tsx)）。
- **订阅就绪后分页、历史缺页零伪装与释放等待闭环**：`observeTimeline` 必须在 `subscription.ready` 落定后才发起 `canonical` 反向分页；遇 `gap`、`staleCursor`、`error` 或跨 `agentId` 页必须报错（`partial: true`）并释放订阅，遇容量截断、游标停滞或无序号实时帧必须标记 `partial: true` 提示不完整；面板卸载、切换会话、注册失败回滚或插件 `stop()` 必须阻断一切迟到回调并 `await` 已开始的 `release()` 完成（验证：[timeline.test.ts](../tests/timeline.test.ts)、[panel.test.tsx](../tests/panel.test.tsx)、[workspace.test.tsx](../tests/workspace.test.tsx)）。
- **配置实时生效、草稿冲突保护与存量视图隔离**：配置页兼容 `{}` 默认值，通过 `kit/client` 校验原始 revision、防重复提交、保留失败/冲突草稿并在 compact 下无重叠单列堆叠；配置 `loading` 态延迟启动时间线订阅，保存 `maxEntries`、`previewLines`、`wordWrap` 对已挂载面板即时生效，而默认范围/视图/排序/未完成偏好不得覆盖已有面板按会话保存的视图状态（验证：[settings.test.tsx](../tests/settings.test.tsx)、[panel.test.tsx](../tests/panel.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-20 | 采用纯客户端消费时间线工具记录（零业务 RPC、零读盘），并将未区分新建/覆盖的 `write` 统一归入「修改」 | 否决服务端读取宿主机当前磁盘补齐历史或凭当前文件是否存在反推新增/覆盖：当前磁盘已被后续轮次或用户改写，冒充历史快照会产生失真 diff | 无（历史可信度底线） |
| 2026-11-20 | 同时注册工作区面板 `file-activity` 与会话面板 `file-activity-agent`（`v0.2.0` 扩展至 `["explorer", "workspace"]` 双位置及 `minWidth: 340`） | 否决仅注册 `addAgentPanel` 或仅限 `explorer` 单位置：Paseo 侧边栏「+」启动器仅列出接受无参 `{}` 的工作区面板，仅挂 `explorer` 则无法拖拽分屏到主区审阅宽幅 diff | 无 |
| 2026-11-20 | 仅提供「最新轮（随新消息）/ 手动选轮 / 全会话」及面板内切轮，不实现主对话滚动联动与反向定位消息 | 经核查 `@getpaseo/plugin` `0.15.4` → `0.19.0` → `0.20.0` → `0.22.1` 公开客户端契约均未导出主对话阅读滚动位置订阅或滚动至指定时间线消息的接口；否决抓取宿主 DOM、私有全局对象或内部模块绕过边界 | 待 Paseo SDK 公开主对话阅读视口订阅与消息定位接口后重评 |
| 2026-12-04 | 配置页迁移至 `kit/client`，compact 窄屏取消双列容器子项 `flex: 1` 改为自然纵向堆叠 | 否决手写草稿状态机与窄屏保留子列 `flex: 1`：手写易漏判 revision 冲突与 `save()` 失败返回值，390px 实机验收证实纵向堆叠保留 `flex: 1` 会导致上下两张配置卡片标题重叠 | 无 |
| 2026-12-05 | 基于 `useAgents` / `useAgent`（按 `lastActivityAt desc`）与 `useWorkspaceLayout` 默认自动跟随主区聚焦会话，锁定会话失效时停订告警不跳转 | 否决 `0.15.4` 手写全量 `agents.list` 分页 + React Query 轮询/手动刷新、否决在 `.map` 内动态调 `useAgent` 破坏 Hooks 规则，亦否决锁定会话归档后静默跳到其他会话误导审阅上下文 | 无 |
| 2026-12-05 | 新增按相对路径归一化的「按文件汇总」双视图、`paseo/file` 行号直达、`useComposers` 引用插入、合成轮次重绑及内嵌行号 diff 空槽裁剪 | 否决仅保留扁平时间线单行手风琴（高频读写与搜索刷屏且无法对照）、否决忽略无 `turnId` 用户消息与 `shell` 工具交错（实机触发幽灵「未提供用户消息」轮次）及渲染无坐标空白行号列挤占窄侧栏 | 若后续需响应同 `epoch` 原地回退，评估在 `timeline.ts` 增补 `event.type === "rewind"` 区间裁剪或失效重拉 |
| 2026-12-08 | 升级 Paseo `0.20.0` 时接入原生动作 `files.activity`（默认快捷键 `Mod+Alt+F`）、Explorer `minWidth: 340` 及动态标签页标题 `文件活动 (N)` | 否决抢占通用浏览器/编辑器快捷键（如 `Mod+F` / `Mod+P`）及在无有效会话时残留旧标签页计数标题（已通过在会话不可用或计数归零时显式调用 `tab.setTitle(null)` 消除残留） | 无（已于 `2026-12-20` 升级 `0.22.1` 时将 `client/settings.tsx` 旧版本号文案统一为无版本号现行表述） |
