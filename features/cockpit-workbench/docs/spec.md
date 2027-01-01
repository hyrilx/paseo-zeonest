---
feature: cockpit-workbench
status: active
sdkBaseline: 0.22.1
updated: 2027-01-01
---

# 工作台：驾驶舱 规格契约

## 领域术语与边界

### 核心术语

- **Paseo 原生左右融合形态（Native Split-Rail Cockpit）**：一期不新建独立全屏页重绘对话，而是将驾驶舱无缝融入 Paseo 原生三栏工作流：
  - **左栏（注意力分诊侧栏视图，`addSidebarView("cockpit-triage")`）**：按需替换 Paseo 左侧边栏列表，承载当前安装宿主的六级注意力分诊队列、父子折叠与多选批量广播；顶栏常驻「返回默认侧栏」按钮（`client.sidebarView.selectDefault()`）。
  - **中栏（Paseo 原生工作区主画布）**：100% 复用 Paseo 原生对话流、输入框、文件预览、终端、新建工作区/Agent 与时间线能力。
  - **右栏（右侧可折叠决策简报抽屉，`addWorkspacePanel("cockpit-brief", { locations: ["explorer", "workspace"] })`）**：挂载于工作区 Explorer 右侧，自动跟随当前工作区主画布聚焦会话（`useWorkspaceLayout` + `selectFocusedAgentId`），支持手动锁定某会话；按 `autoOpenBriefMode` 四档策略联动（默认 `urgent_only` 仅待决策/异常自动展开，另支持 `when_collapsed` 仅右侧 Explorer 收起时自动展开、已展开则保持现状，`always` 始终自动展开，`manual` 纯手动）。
- **单宿主权威名册（Single-Host Authoritative Roster）**：`addSidebarView` 跨宿主挂载且 `PluginSidebarViewProps` 不含 `host` 字段；插件在服务端经 `paseo.hosts.list().self.serverId` 下发 `hostId`（并与 `SidebarHeaderItem` / `WorkspacePanel` 的 `props.host.id` 对齐），左栏与角标严格按 `hosts: [installationHostId]` 过滤，以单活按 ref 键控的 `useAgent`/`useWorkspace`/`useProject` 实体观测器驱动实时重算（解决 Paseo `0.22.1` 插件服务端未开启 `projectlessWorkspaces` 且 `*Ref[]` 数组引用可能复用的双重边界）。无项目工作区独立分组，父缺席时可见子 Agent 提升为根节点。
- **六级注意力分诊桶（`CockpitBucket`）**：严格按紧迫度排序：`decision`（待审批/提问/计划或折叠子 Agent 待决策上浮，**永远穿透 Snooze**）`>` `alert`（报错、活跃轮次静默超 `stuckMinutes` 且非等待权限、同工具按不同 `callId` 终态连错达 `toolErrorLoopThreshold`，或子异常上浮）`>` `review`（顶层新未读或 `keepUnread: true`，且未 Snooze、未等子任务）`>` `running`（运行中、活跃 `backgroundWork`，或父空闲但子运行标 `waitingOnChildren` 抑制误报）`>` `snoozed`（暂缓至 `snoozedUntil`）`>` `idle`（空闲已读）。`pinned` 在各自桶内置顶。
- **轮次绑定双层摘要**：确定性抽取按 `turnId` 严格过滤最新轮次产出助手/用户摘录、改动文件与工具统计；可选 AI 一句话小结（默认关闭）支持「Paseo 后台助手（`finally` 必 `archive()`）」与「自定义 OpenAI/Anthropic HTTP（密钥绑定目标 origin 且 `0o600` 落盘）」双引擎，自动模式绑定 `(agentId, turnId, taskVersion)`，新轮/归档/清除/关闭 AI/停机立即作废且无匹配 `turnId` 时跳过绝不跨轮串写。
- **CLI 受控兜底（`CliAgentControl`）**：因 Paseo `0.22.1` `PaseoAgentHandle` 未公开中断与改名，服务端先核验 `paseo daemon status --home <home> --json` 的 `workerPid === process.ppid`，再以 `shell: false` 执行 `paseo agent stop` / `paseo agent update --name`。

### 职责范围（Scope）

- 注册侧边栏顶部入口（`addSidebarHeaderItem`，由 Zeonest 壳透明收口/支持常驻）：主点击切换驾驶舱左栏分诊视图（`client.sidebarView.toggle`），行尾展示实时 `待决策/未读` 计数角标。
- 注册全局动作与快捷键：`cockpit.toggle-sidebar`（`Mod+Alt+C`）、`cockpit.next-urgent`（跳至下一条待决策/异常/未读会话）、工作区动作 `cockpit.open-brief`（`Mod+Alt+I` 切换右侧决策简报）、命令中心项与通知点击路由。
- 在左栏与右侧简报闭环支持：单条就地审批/提问/计划响应（保留 `selectedActionId` 等原生语义，提交进入「已发送、待确认」）、快捷回复（`queue`/`steer`/`interrupt`）、排队消息撤回/插队、后台任务停止、CLI 中断/改名、条件自动已读与字段级回执（保持未读/稍后/置顶/流程标签）、归档二次确认（透传工作区 `warnings`），以及多选受控批量广播（显式 `queue` 策略、并发上限与可取消）。
- 提供关闭态可用的配置页（`cockpit-workbench-settings`，复用 `kit/client`）管理分诊阈值、右栏四档自动展开策略、通知/提示音及双引擎 AI 小结与源站绑定密钥。

### 非目标（Non-Goals）

- **一期不含独立「全局总览看板」页面（`addScreen`）与嵌入式 `<AgentChat>` 跨工作区双窗对比**（留作二期演进）；不重复提供新建 Agent / 新建 Worktree 入口（直接复用 Paseo 原生入口）与同工作区旁分屏按钮。
- 不跨远程宿主聚合（左栏严格单宿主纯粹模式）；不直接读写宿主私有 `paseo.db` 或私建 daemon WebSocket。
- **严禁批量批准权限**；不提供无二次确认的批量归档或硬删除。
- 不重复建设全量历史 FTS 检索（`full-search`）、深层 Token/Cache 火焰图（`session-stats`）或 Git Hunk 暂存（`git-workbench`）。
- 永不对 `background: true` 会话自动触发 AI 小结或系统通知，不镜像完整对话正文至 `state.json`，不把 API Key 写入普通 `defineSettings`。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/settings.ts`（关闭态常驻）**：唯一同步注册 `cockpit-workbench-preferences` 经 `runtime.ts` 共享；同步注册配置页 RPC（`secret.status`、`secret.save`、`models.list`、`summary.test`），teardown 后拒调。
- **`server/rpc.ts`（同步预注册，[ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)）**：同步声明 `watch` 订阅与全部业务 RPC，统一经 `activation.ts` 世代守卫，未启用/失败/cleanup 后立即拒调并闭合订阅流。
- **`server/index.ts` → 四阶段有序停机与轮内进度观测**：先订阅共享设置再 `read()`（单调序号防旧读倒灌）；首次绑定 `paseo` 拉取 `hosts.list().self.serverId` 并对关注项执行冷启动 `refresh()` 补偿（按每会话版本防旧读覆盖较新 `permission.after`）；活跃运行轮次建立有限并发（16）`timeline.subscribe` 推进 `lastProgressAt` 与按不同 `callId` 终态去重的连错计数，权限等待期暂停卡滞并在解决后重建基准；`30s` 扫描器仅查活跃轮次。停机按四阶段执行：① 停止接收新请求与计时器 → ② 取消延迟小结、退订时间线并递增世代令牌 → ③ 追踪并等待在途自建后台助手 `agents.create()` 在受控清理路径完成 `archive()` → ④ 关闭订阅流完成 cleanup。
- **`client/index.ts` & `client/web.ts`**：单实例级 `client.subscribe(watchCockpitSub)` 配单调 `revision` 防旧 `snapshot` 倒灌；注册 `addSidebarView`、`addWorkspacePanel`、`addSidebarHeaderItem`、`addAction`、`addKeybinding`、`addCommandCenterItem` 与 `onNotificationOpen`（异常倒序回滚，cleanup 幂等）；Web 端原始键盘监听严格隔离在 `client/web.ts`（`Platform.OS === "web"` 门控）。条件自动已读仅在**驾驶舱左栏激活**或**右侧简报抽屉可见且处于跟随态**时对本宿主当前聚焦 Agent 计时（`autoReadDelayMs`），切回默认侧栏且未开简报时暂停自动消未读。

### 状态、安全与持久化契约

| 存储载体 | 路径 / 作用域 | 边界与安全语义 |
| --- | --- | --- |
| `cockpit-workbench-preferences` | `defineSettings`（`scope: "host"`, `v1`） | `{}` 解析完整默认配置（含四档 `autoOpenBriefMode`，默认 `urgent_only`）；不含任何凭据 |
| 本地状态账本 `state.json` | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/cockpit-workbench/state.json` | `0o700` 目录、`O_NOFOLLOW` 读（上限 `2 MiB`）、`0o600` `.tmp` `fsync` + `rename` 原子写与串行队列；写前执行 UTF-8 字节预算裁剪（≤ `1.5 MiB`）确保任意成功写入必可同版本回读；自动已读携 `(expectedUnreadVersion, expectedTurnId)` 条件更新，手动回执字段级 patch |
| HTTP 密钥 `secrets.json` | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/cockpit-workbench/secrets.json` | `0o700` 目录 + `0o600` 原子替换；绑定 `(boundProtocol, boundOrigin)`，切端点后拒绝复用旧密钥直至重确认保存；fetch 强制 `redirect: "error"`，报错经 `scrubSecret` 脱敏 |

### 界面与交互约束

- **原生三栏自适应与 compact 适配**：左栏分诊视图适配 Paseo 侧栏窄宽（`240~320px`）与移动抽屉（点击 Agent 后调用 `dismiss()` 自动收起侧栏露主画布）；右侧简报面板 `minWidth: 320`，兼容 Explorer 与宽屏主区拖拽及移动端覆盖层，不嵌套重复外层滚动。
- **零空载弹窗与单属主隔离**：批量广播、归档告警确认与重命名弹窗在关闭时返回 `null` 零挂载，并按 `owner: "sidebar" | "brief"` 隔离防止双栏同时打开重复弹窗；通知点击（`onNotificationOpen`）跳转至对应原生 Agent 并展开简报抽屉。

### 公开测试接缝（Test Seams）

- **纯分诊、摘要与预算接缝**：`shared/{settings,triage,summary}`（[shared.test.ts](../tests/shared.test.ts)）。
- **服务端状态机、并发与安全接缝**：`StateStore`、`SecretStore`、`createCliAgentControl`、`SummaryEngine`、`CockpitService`、`contributeSettings`、`contributeRpc`、`contributeServer`（[server.test.ts](../tests/server.test.ts)）。
- **客户端融合视图、策略与配置页接缝**：`contributeClient`、`CockpitSidebarView`、`CockpitBriefPanel`、`CockpitSettings` 与 `cockpit-store`/`audio`/`web`（[client.test.tsx](../tests/client.test.tsx)、[feature.test.ts](../tests/feature.test.ts)；真实像素、明暗对比与原生三栏交互由独立预览宿主实测）。

## 核心不变量

- **未启用拒绝、同步预注册与四阶段有序停机回收**：`server/rpc.ts` 同步预注册全部订阅与业务 RPC，未启用/失败/cleanup 后立即拒调并闭合订阅流；停机禁止后续发提示、写账本或发通知，同时允许受控清理路径回收在途 `agents.create()` 返回的后台助手并执行 `archive()`（验证：[server.test.ts](../tests/server.test.ts)）。
- **单宿主权威名册、实体级响应与父子分诊一致性**：客户端严格按当前安装宿主 `hostId` 过滤集合且由实体快照响应驱动重算（即使 `*Ref[]` 数组引用复用仍即时更新），父缺席时可见子 Agent 提升为根；分诊严格遵循 `decision > alert > review > running > snoozed > idle`，折叠子告警上浮、父等子归 `running`、`decision` 穿透 `snoozed`（验证：[shared.test.ts](../tests/shared.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **权限冷启动补偿、原生动作保留与防倒灌确认**：冷启动对关注项 `refresh()` 补偿并按每会话版本防旧读覆盖较新 `permission.after`；单条审批支持 `selectedActionId` 等原生响应且严禁批量批准，提交进入待确认态待权威事件或重读确认（验证：[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **轮内真实进度卡滞判定、权限暂停计时与按 `callId` 去重连错**：活跃轮次经受控时间线观测推进 `lastProgressAt`，等待权限暂停卡滞并在解决后重建基准；同工具连错严格按不同 `callId` 终态失败计数（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **轮次绑定 AI 小结与源站绑定密钥防泄露**：自动 AI 小结按 `(agentId, turnId, taskVersion)` 严格过滤与提交，无匹配 `turnId` 跳过绝不跨轮串写，永不自动触发于 `background: true`；HTTP 密钥以 `0o600` 落盘且绑定 `(protocol, origin)`，切换端点或跨源重定向拒绝带密钥请求且报错脱敏（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **账本字节预算可回读、单调修订保护、条件自动已读与字段级回执安全**：`state.json` 写前执行 UTF-8 字节预算裁剪确保每次成功写入均小于读取上限；客户端 `applyWatchEvent` 拒绝旧 `revision` 快照倒灌；自动已读携 `(expectedUnreadVersion, expectedTurnId)` 条件更新且仅在左栏或右栏活跃时触发，手动修改采用字段级 patch（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)、[feature.test.ts](../tests/feature.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **广播显式 `queue` 防竞态打断、可取消部分失败隔离与归档告警确认**：默认广播对所有目标显式传 `activeTurnBehavior: "queue"`（`skip_running` 模式发送前二次核查），去重限并发且支持任务取消与逐条结果回报；工作区归档透传宿主 `warnings` 由用户显式确认 `force`（验证：[server.test.ts](../tests/server.test.ts)）。
- **CLI `workerPid` 核验、右栏四档联动、Web 隔离与 `kit/client` 契约**：CLI 中断/改名强制 `shell: false` 与 `workerPid === process.ppid`；左栏严格遵循四档 `autoOpenBriefMode`（含 `when_collapsed` 在已展开 Explorer 时保持现状）；Web DOM 仅限 `client/web.ts` 门控并跳过 IME/输入态，配置页 `{}` 默认值有效且遵循 `kit/client` revision 冲突保护（验证：[server.test.ts](../tests/server.test.ts)、[feature.test.ts](../tests/feature.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2027-01-01 | 一期采用「Paseo 原生左右融合形态」（`addSidebarView` 左栏分诊 + 原生主画布 + `addWorkspacePanel(explorer)` 右侧简报），全局看板留作二期 | 否决独立全屏页嵌入 `<AgentChat>` 重绘主工作流（割裂原生终端/文件预览/胶囊/新建工作流并增加双套维护面） | 二期规划跨工作区全景泳道看板时按需增量新增 `addScreen` |
| 2027-01-01 | 左栏严格单宿主纯粹模式（经 `paseo.hosts.list().self.serverId` + `props.host.id` 锚定），按 ref 单活实体观测器驱动实时重算 | 否决纯服务端 `agents.list`（`0.22.1` 漏无项目工作区）、跨宿主混显（与单宿主账本/RPC 语义冲突）及仅订阅 `*Ref[]` | 未来扩展多宿主联邦账本或上游开启 `projectlessWorkspaces` 时重评 |
| 2027-01-01 | 右栏 Explorer 简报支持 `urgent_only`（默认）/ `when_collapsed` / `always` / `manual` 四档联动，自动已读仅在左栏或右栏活跃时触发；移除重复的新建与旁分屏入口 | 否决每次点击均强行劫持已展开 Explorer（打断 Git/文件活动面板）、切回默认侧栏仍静默消未读，以及与 Paseo 原生入口冲突的新建弹窗与低频旁分屏按钮 | 用户可在配置页随时切换四档联动策略 |
| 2027-01-01 | 单条原生权限响应、默认全目标显式 `queue` 广播、四阶段停机回收、轮次绑定 AI 小结、源站绑定 `0o600` 密钥、写前 UTF-8 字节预算、单调 `watch` 修订保护与 `workerPid` CLI 兜底 | 否决批量批准、依赖发送前快照省略 `activeTurnBehavior`、停机遗弃助手、未绑 `turnId` 跨轮串写、无修订守卫的异步快照回填与未绑 origin 复用密钥 | 待 SDK 原生提供取消/改名与加密凭据后替换 CLI/密钥层 |
