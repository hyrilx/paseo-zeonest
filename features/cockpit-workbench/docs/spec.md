---
feature: cockpit-workbench
status: active
sdkBaseline: 0.22.1
updated: 2027-01-02
---

# 工作台：驾驶舱 规格契约

## 领域术语与边界

### 核心术语

- **Paseo 原生左右融合形态（Native Split-Rail Cockpit）**：一期不新建独立全屏页重绘对话，而是将驾驶舱无缝融入 Paseo 原生三栏工作流：
  - **左栏（注意力分诊侧栏视图，`addSidebarView("cockpit-triage")`）**：按需替换 Paseo 左侧边栏列表，承载当前安装宿主的七级注意力分诊队列、父子折叠与多选批量广播；顶栏常驻「返回默认侧栏」按钮（`client.sidebarView.selectDefault()`）。
  - **中栏（Paseo 原生工作区主画布）**：100% 复用 Paseo 原生对话流、输入框、文件预览、终端、新建工作区/Agent 与时间线能力。
  - **右栏（右侧可折叠决策简报抽屉，`addWorkspacePanel("cockpit-brief", { locations: ["explorer", "workspace"] })`）**：挂载于工作区 Explorer 右侧，自动跟随当前工作区主画布聚焦会话（`useWorkspaceLayout` + `selectFocusedAgentId`），支持手动锁定某会话；按 `autoOpenBriefMode` 四档策略联动（默认 `urgent_only` 仅待决策/异常自动展开，另支持 `when_collapsed` 仅右侧 Explorer 收起时自动展开、已展开则保持现状，`always` 始终自动展开，`manual` 纯手动）。
- **单宿主权威名册（Single-Host Authoritative Roster）**：`addSidebarView` 跨宿主挂载且 `PluginSidebarViewProps` 不含 `host` 字段；插件在服务端经 `paseo.hosts.list().self.serverId` 下发 `hostId`（并与 `SidebarHeaderItem` / `WorkspacePanel` 的 `props.host.id` 对齐），左栏与角标严格按 `hosts: [installationHostId]` 过滤，以单活按 ref 键控的 `useAgent`/`useWorkspace`/`useProject` 实体观测器驱动实时重算（解决 Paseo `0.22.1` 插件服务端未开启 `projectlessWorkspaces` 且 `*Ref[]` 数组引用可能复用的双重边界）。无项目工作区独立分组，父缺席时可见子 Agent 提升为根节点。
- **七级注意力分诊桶（`CockpitBucket`）与全桶统一工作区主卡模型**：
  - 严格按紧迫度排序：`decision`（待审批/提问/计划或折叠子 Agent 待决策上浮，**永远穿透 Snooze**，且 UI 显性禁用稍后按钮并说明原因）`>` `alert`（未解除的活跃报错 `hasActiveError`、活跃轮次静默超 `stuckMinutes` 且非等待权限/非运行内置子智能体、同工具按不同 `callId` 终态连错达 `toolErrorLoopThreshold`，或子异常上浮）`>` `review`（顶层新未读、`keepUnread: true` 或**稍后处理到期唤醒 `isSnoozeExpired`**，且未处于未来 Snooze、未等子任务）`>` `running`（运行中、活跃 `backgroundWork`、`waitingOn > 0`、运行中内置子智能体，或父空闲但子运行标 `waitingOnChildren` 抑制误报）`>` `snoozed`（暂缓至未来 `snoozedUntil > now`，实时展示剩余倒计时与唤醒时间）`>` `idle`（近期活跃且已读空闲）`>` `dormant`（沉睡：无未读/运行/决策/告警且未置顶，距最近活跃已超 `staleInactiveDays`，默认 7 天，默认折叠）。`pinned` 在各自桶内置顶且豁免沉睡。
  - **稍后处理到期显性唤醒与出错可解除语义**：
    - 区分 `isSnoozed`（`snoozedUntil > now`）与 `isSnoozeExpired`（`snoozedUntil <= now`）：稍后到期后不再静默沉回 `idle`/`dormant`，而是自动唤醒升入 `review`（若已有更高优先级桶则保留高桶但仍标记 `isSnoozeExpired` 与 `isUnread: true`），服务端定时扫描（及启动后首扫）按 `snoozedUntil` 去重递增 `unreadVersion`、发出「稍后提醒到期」桌面通知与声音并实时推送；**到期态免疫 `autoReadReceipt`**，须用户显式标已读/再稍后/取消稍后或发送回复才清除 `snoozedUntil`（`markAllRead` 仅清除已到期稍后而保留未来稍后）。
    - 出错状态支持在左栏（悬停轨与 `···` 菜单）及右栏报错卡一键「解除出错」（`updateReceipt({ dismissError: true, dismissErrorAt })`）：记录 `errorDismissedAt` / `errorDismissedTurnId`、清空 `lastError` 并在无活跃轮次时同步标已读直接沉入 `idle`；后续开启新轮次（`handleTurnBefore`）时仅重置旧解除记录而不恢复旧告警，仅当新轮次再次失败或出现更新的出错时间戳时才重新进入 `alert`。
  - **全桶统一工作区不分裂模型**：左栏七个桶**全部以 Workspace 为一等主卡**，任意工作区按其成员中最高紧迫度整体升入对应桶，**绝不将一个工作区拆分到多个桶**（避免一会话运行后同工作区其余会话消失或跨桶重复）。单会话工作区直接展示紧凑单卡（不套子行、不冗余展示首个 Agent 标题）；多会话工作区在活跃桶内直接内联展示全部成员会话行以便单点切换（非活跃 `idle`/`dormant` 桶默认折叠为「N 会话 ▾」，点击原地展开同等成员行）。
  - **双层子智能体全量感知（Paseo 原生子会话 + Provider 内置子智能体 + 后台工作）**：
    - 客户端名册兼容 `parentAgentId`、`parentAgent?.id` 与 `labels["paseo.parent-agent-id"]`；
    - 服务端在 `bindPaseo` 订阅 `paseo.observeEvents(["agent.provider_subagents.update", "agent.background_work.update"])`，并在冷启动/增量刷新/实时时间线/简报读取中提取 `tool_call` 的 `detail.type === "sub_agent"` 与 `PaseoAgent.waitingOn`，按 `id` / `toolCallId` 权威合并（实时事件优先、保留运行中子任务与最近动作）；运行中内置子智能体同步推进父轮次进度并暂停父会话静默卡滞误报；
    - 无论父会话处于 `running` 还是 `idle/review`，只要存在运行中子任务（Paseo 子会话或 Provider 子智能体），左栏均显性展示子任务计数胶囊（父空闲标「等待 N 个子任务」，父运行标「N 子任务运行 ▾」）并支持就地展开子任务树；右栏「子任务与父子链路」同步展示父会话、Paseo 子会话（可跳转/独立）与 Provider 内置子智能体（标题、状态、说明/最近动作）。
  - **Paseo 原生静谧视觉与零冗余交互（60/30/10 + 紧急微标线）**：
    - **左栏（2 层紧凑头 + 原生线性行 + 悬停原位操作）**：彻底移除外框卡片墙、彩色分支标签与每卡底部常驻按钮栏。顶部收拢为 2 层（极简顶栏 + 搜索框内置漏斗），状态筛选条采用**动态非零状态胶囊**（全 0 且未选中时自动隐藏省高度）。列表回归 Paseo 原生 `surface0` 无边框圆角行（透明融接原生侧栏底色），90% 画面采用灰阶层级与等宽分支名（`tabular-nums` 对齐全部数字，仅 `diffStat` 保留克制绿红），仅 `decision`/`alert` 紧急项加 **2px 左侧语义微标线 + 极淡染色** 供余光扫视。桌面端指针悬停在永久锚定行尾的 `···` 左侧原位追加轻图标操作轨（`停止`/`已读·未读`/`置顶`/`稍后·唤醒`/`简报`，零行高跳变、不偷换目标），全行保留可聚焦/触控 `···` 菜单；多会话工作区主点击直达最高优先级 `primaryNode`，点击行尾 `N 会话 ▾` 收展成员行，成员行与所在桶一致时不重复渲染桶名；**多会话工作区处于折叠态时聚合透出成员的流程状态标签（按 `blocked > followup > reviewing > ready` 排序并附同标签计数）与待决策/运行子任务信号**，折叠不隐藏成员跟进状态。
    - **右栏（情境优先流 + 吸底排队队列与多行自适应回复合台 + 危险动作隔离）**：顶栏仅保留高频轻操作（运行中 `中断`、`已读·未读`、`置顶`、`刷新`；compact 下自动图标化保标题宽度）与同行精简元信息（含最近活跃），将低频/危险动作（`改名`、`归档会话`、`归档工作区`）统一收口至 `···` 溢出菜单防误触；同工作区多会话切换改为有界可滚动下拉列表。正文按紧迫度流式呈现且**零空洞占位**（无关联父/子 Agent、后台任务或子智能体时静默省略对应区块；已完成历史子智能体超 3 条、长摘录超 140 字自动折叠可展开），「会话洞察」压缩为单行 4 指标横向数据条（窄宽自适应 2×2，兼显费用与 Token 摘要）与紧凑「文件活动」合并，流程标签与稍后处理收拢为紧凑两行；**排队消息队列（含 `待恢复排队消息` 托盘与 `队列待刷新` 锁）下移紧贴底部「快捷回复」正上方形成统一发送与待发编排台**（可折叠、有界滚动防挤爆正文），且**快捷回复框支持按多行内容动态自适应撑高（约 10 行）并配一键放大/收起编辑区**，避免多行输入频繁翻页。
    - **触感反馈与极限数据防护**：遵循高频交互零拖沓动画原则，交互控件通过原生 `Pressable` 即时压感反馈（`scale: 0.97` / 透明度微变）与充足热区提供清晰反馈；全部文本列严格 `minWidth: 0` + 截断/换行策略、固定图标与尾操作 `flexShrink: 0`，确保 240px 侧栏与 320px 抽屉在超长名称/分支、超大数字与缺省字段下绝不挤爆或出现孤立分隔符。
- **结构化提问就地作答（`QuestionForm`）与排队消息保序编辑**：
  - 服务端按 Paseo 原生 `kind === "question"` 协议解析 `req.input.questions[]`（单选/多选/自定义输入/多题页签）并在服务端内存保留原始 `req.input`，提交时无损合成 `updatedInput: { ...origInput, answers }`（每题按协议同时写入 `answers[header]` 与 `answers[question]`）；仅当非结构化提问或超长命令/计划（`>1600` 字符）时仍设 `requiresNativeUi: true` 引导原生会话。
  - 因 Paseo `0.22.1` 队列原语仅提供 `withdraw` / `promote`，`manageQueue(action: "edit")` 在首次撤回前严格预检目标及全部后续排队项均为无附件、无 `providerSwitch`、未 `held`、用户来源（`sender.kind === "user"`）且未超长（≤ 32,000 字符）的可无损重建纯文本（含不可重建项时零撤回拒绝），并按单会话串行互斥（覆盖同会话发消息、广播与队列管理）先撤回目标、再在停机守卫下撤回后续条目，为每条回填消息分配稳定唯一 `messageId` 按原序重入队；`dispose()` 完整等待已接受的在途编辑完成恢复；撤回或发送遇不确定网络异常时按 `messageId` 核对权威队列绝不盲目重复发送，并以结构化 `recoveryItems`（区分 `unrecovered` 与 `uncertain`）在服务端会话记录持久化留存且经 `watch`/`brief` 持续可达（规避宿主 30s 插件 RPC 超时丢弃恢复载荷），支持服务端原样无损重发（失败自动转 `uncertain`）与显式清除；仅当权威队列核验全部回填 ID 齐全且连续无穿插时才上报 `orderPreserved: true`。
- **右栏能力去重与兄弟子功能受控联动**：严守仓库禁止跨功能源码 import 红线，右栏移除驾驶舱重复开发的「本轮文件列表」「工具调用统计」「Token 用量」，仅保留宿主原生「分支 + 绿红着色 `diffStat`」；通过只读运行态探测、只读伴随订阅（`zeonest.session-stats.watch`，仅在右栏可见、所属工作区活跃且目标非草稿/非 `initializing` 会话时订阅，不再随全局 `watch.revision` 并发轰炸一次性 `refresh`）与手动刷新 RPC 感知同插件兄弟子功能 `session-stats`（会话洞察）与 `file-activity`（文件活动）的启用状态（草稿占位 ID 如 `tab_*`/`draft_msg_*` 与 `initializing` 态展示平和初始化占位，探测失败优雅降级）：已启用时内嵌展示 `session-stats` 只读核心摘要并提供一键打开「会话洞察」「文件活动」面板入口；未启用时隐藏对应区块并在右栏底部展示轻量占位提示及「前往功能集开启」入口。
- **轮次绑定双层摘要**：确定性抽取在 `handleTurnAfter` 借助当次活连接（受控超时兜底）按 `turnId` 严格过滤最新轮次（统一 `limit: 100, wholeTurns: true` 避免尾部 `turnId: null` 遮蔽）产出助手/用户摘录；可选 AI 一句话小结（默认关闭）支持「Paseo 后台助手（`finally` 必 `archive()`）」与「自定义 OpenAI/Anthropic HTTP（密钥绑定目标 origin 且 `0o600` 落盘，`max_tokens: 600`）」双引擎，HTTP 引擎复用已提取的同 `turnId` 确定性摘要而无需强依赖二次拉取时间线，自动模式绑定 `(agentId, turnId, taskVersion)`，新轮/归档/清除/关闭 AI/停机立即作废且无匹配 `turnId` 时跳过绝不跨轮串写；自动复盘失败记录轮次绑定的运行时 `aiSummaryError` 并在右栏「最新进展」给出轻提示与一键重试，不再静默吞错。
- **CLI 受控兜底（`CliAgentControl`）**：因 Paseo `0.22.1` `PaseoAgentHandle` 未公开中断与改名，服务端先核验 `paseo daemon status --home <home> --json` 的 `workerPid === process.ppid`，再以 `shell: false` 执行 `paseo agent stop` / `paseo agent update --name`。

### 职责范围（Scope）

- 注册侧边栏顶部入口（`addSidebarHeaderItem`，由 Zeonest 壳透明收口/支持常驻）：主点击切换驾驶舱左栏分诊视图（`client.sidebarView.toggle`），行尾展示实时 `待决策/未读` 计数角标。
- 注册全局动作与快捷键：`cockpit.toggle-sidebar`（`Mod+Alt+C`）、`cockpit.next-urgent`（跳至下一条待决策/异常/未读会话）、工作区动作 `cockpit.open-brief`（`Mod+Alt+I` 切换右侧决策简报）、命令中心项与通知点击路由。
- 在左栏与右侧简报闭环支持：单条就地审批/结构化提问就地作答/计划响应（保留 `selectedActionId` 与原生 `updatedInput.answers` 语义，提交进入「已发送、待确认」）、快捷回复（`queue`/`steer`/`interrupt`）、排队消息保序编辑/插队/撤回、后台任务停止、CLI 中断/改名、条件自动已读与左栏全态快捷操作（置顶/标已读·保持未读/稍后处理/中断/简报）、流程标签、实时倒计时稍后处理、归档二次确认（透传工作区 `warnings`），以及多选受控批量广播（显式 `queue` 策略、并发上限与可取消）。
- 提供关闭态可用的配置页（`cockpit-workbench-settings`，复用 `kit/client`）管理分诊阈值、长期未活跃沉睡时长（`staleInactiveDays`，默认 7 天）、右栏四档自动展开策略、通知/提示音及双引擎 AI 小结与源站绑定密钥。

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
- **`server/index.ts` → 长驻/临时宿主连接隔离、四阶段有序停机与轮内进度观测**：先订阅共享设置再 `read()`（单调序号防旧读倒灌）；严格区分长驻订阅连接（仅 `watchCockpitSub` 通过 `signal` 绑定、支持多订阅自动故障转移）与临时 hook/RPC 连接（仅在当次调用作用域内按参数透传使用，绝不覆盖长驻 `this.paseo`、绝不在短命作用域上挂载 `observeEvents` / `timeline.subscribe`）；首次绑定长驻连接拉取 `hosts.list().self.serverId` 并对关注项执行冷启动 `refresh()` 补偿（按每会话版本防旧读覆盖较新 `permission.after`）；活跃运行轮次建立有限并发（16）`timeline.subscribe` 推进 `lastProgressAt` 与按不同 `callId` 终态去重的连错计数，权限等待期暂停卡滞并在解决后重建基准；`30s` 扫描器同时检查活跃轮次卡滞与稍后处理到期唤醒（并在 `start()` 后执行首扫）。停机按四阶段执行：① 停止接收新请求与计时器 → ② 取消延迟小结、退订时间线并递增世代令牌 → ③ 追踪并等待在途自建后台助手 `agents.create()` 在受控清理路径完成 `archive()` → ④ 关闭订阅流完成 cleanup。
- **`client/index.ts` & `client/web.ts`**：单实例级 `client.subscribe(watchCockpitSub)` 配单调 `revision` 防旧 `snapshot` 倒灌；注册 `addSidebarView`、`addWorkspacePanel`、`addSidebarHeaderItem`、`addAction`、`addKeybinding`、`addCommandCenterItem` 与 `onNotificationOpen`（异常倒序回滚，cleanup 幂等）；Web 端原始键盘监听、窗口可见性与聚焦监听及 DOM 可见性防线严格隔离在 `client/web.ts`（`Platform.OS === "web"` 门控，非 Web 默认 `true`）。条件自动已读严格受**窗口可见且聚焦 + 当前活跃工作区 + 严格聚焦该对话 Tab（`paseo/agent`）**三重门控（不加 AFK 键鼠静置检测），且仅在驾驶舱左栏激活或右侧简报抽屉可见且处于跟随态时对非 `keepUnread`、非 `isSnoozeExpired`、非等子任务的未读会话计时（`autoReadDelayMs`）。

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
- **单宿主权威名册、实体级响应、全桶工作区不分裂与双层子智能体一致感知**：客户端严格按当前安装宿主 `hostId` 过滤集合且由实体快照响应驱动重算（即使 `*Ref[]` 数组引用复用仍即时更新），兼容 `parentAgentId`/`parentAgent?.id`/`labels["paseo.parent-agent-id"]`，父缺席时可见子 Agent 提升为根；服务端结合 `observeEvents(["agent.provider_subagents.update", "agent.background_work.update"])`、时间线 `detail.type === "sub_agent"` 与 `waitingOn` 全量感知双层子智能体（按 `id`/`toolCallId` 去重且不因父会话 `running` 隐藏运行中子任务）；七级分诊按 `decision > alert > review > running > snoozed > idle > dormant` 将整个 Workspace 整体归入其最高紧迫度桶（绝不分裂工作区），多会话工作区在活跃桶内联展示全部成员行、非活跃桶默认折叠展开，置顶项豁免 `dormant`，`decision` 穿透 `snoozed` 并在 UI 显性禁点提示（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **权限冷启动补偿、结构化提问就地作答、原生动作保留与防倒灌确认**：冷启动对关注项 `refresh()` 补偿并按每会话版本防旧读覆盖较新 `permission.after`；单条审批支持 `selectedActionId` 与结构化 `questions` 就地作答（保留原始 `req.input` 并双写 `answers[header]`/`answers[question]`）且严禁批量批准，提交进入待确认态待权威事件或重读确认（验证：[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **排队消息保序编辑与兄弟功能零源码耦合降级**：`manageQueue(action: "edit")` 在目标已进入 `dispatching` 时零副作用中止，仅在目标成功撤回后受控重排后续静态排队项；右栏去重且严禁跨功能源码 import，兄弟功能 `session-stats` / `file-activity` 未启用或探测失败时优雅隐藏数据并在底部占位提示去功能集开启（验证：[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **轮内真实进度卡滞判定、权限暂停计时与按 `callId` 去重连错**：活跃轮次经受控时间线观测推进 `lastProgressAt`，等待权限暂停卡滞并在解决后重建基准；同工具连错严格按不同 `callId` 终态失败计数（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **长驻订阅与临时作用域隔离、轮次绑定 AI 小结（含失败透出）与源站绑定密钥防泄露**：仅 `watchCockpitSub` 绑定长驻 `PaseoApi`（支持多订阅故障转移），hook 与一次性 RPC 的短命 `context.paseo` 仅按参数透传绝不覆盖长驻连接或挂载 `observeEvents`/`timeline.subscribe`；`handleTurnAfter` 借助当次活连接提取同轮确定性摘要，延迟与手动 AI 复盘统一 `limit: 100, wholeTurns: true`（HTTP 引擎已有同轮摘要时不强依赖二次拉取时间线，`max_tokens: 600`），按 `(agentId, turnId, taskVersion)` 严格过滤与提交，失败时透出轮次绑定运行时 `aiSummaryError` 供重试且不静默吞错，永不自动触发于 `background: true`；HTTP 密钥以 `0o600` 落盘且绑定 `(protocol, origin)`，切换端点或跨源重定向拒绝带密钥请求且报错脱敏（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **伴随洞察防草稿误报与零轰炸订阅**：右栏识别并跳过草稿/占位 ID（`tab_*`/`draft_msg_*` 等）与 `initializing` 会话并展示平和占位；仅在面板可见且所属工作区活跃时对真实会话使用只读伴随订阅 `zeonest.session-stats.watch`（不再随全局 `watch.revision` 并发调用一次性 `refresh`），手动重试保留 `refresh` RPC（验证：[client.test.tsx](../tests/client.test.tsx)）。
- **账本字节预算可回读、单调修订保护、三重门控自动已读、稍后到期唤醒与出错解除**：`state.json` 写前执行 UTF-8 字节预算裁剪确保每次成功写入均小于读取上限；客户端 `watch` 订阅具备断线指数退避重连与快照补偿，`applyWatchEvent` 拒绝旧 `revision` 快照倒灌；`addSidebarView` 注册完成后同步 `sidebarView.isActive`（含挂载后重核），自动已读严格受「窗口可见且聚焦 + 当前活跃工作区 + 严格聚焦该对话 Tab」三重门控，携 `(expectedUnreadVersion, expectedTurnId)` 条件更新且在等待子任务或 `isSnoozeExpired` 期间禁止消未读；稍后处理到期后自动升入 `review`（服务端定时与启动扫描按 `snoozedUntil` 去重提醒）直至用户显式标已读/再稍后/取消稍后或发消息才清除（`markAllRead` 保留未来稍后）；「解除出错」记录 `errorDismissedAt`/`errorDismissedTurnId`、清 `lastError` 并标已读沉入 `idle`，新轮开始仅清旧解除记录而不恢复旧告警，仅新轮再失败或更新出错时间戳才重新告警；同 `turnId` 异步子任务续回与运行中 Provider 子任务在父空闲态完成时推进未读时间戳进入 `review`（且免疫 `tab-auto-naming` 等元信息改名误复活未读）；时间线子智能体探测支持向前回溯分页（最多 8 页 / 800 条）并在局部尾页刷新时不丢失更早历史子任务，手动修改采用字段级 patch（验证：[shared.test.ts](../tests/shared.test.ts)、[server.test.ts](../tests/server.test.ts)、[feature.test.ts](../tests/feature.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **广播显式 `queue` 防竞态打断、可取消部分失败隔离与归档告警确认**：默认广播对所有目标显式传 `activeTurnBehavior: "queue"`（`skip_running` 模式发送前二次核查），去重限并发且支持任务取消与逐条结果回报；工作区归档透传宿主 `warnings` 由用户显式确认 `force`（验证：[server.test.ts](../tests/server.test.ts)）。
- **CLI `workerPid` 核验、右栏四档联动、Web 隔离与 `kit/client` 契约**：CLI 中断/改名强制 `shell: false` 与 `workerPid === process.ppid`；左栏严格遵循四档 `autoOpenBriefMode`（含 `when_collapsed` 在已展开 Explorer 时保持现状）；Web DOM 仅限 `client/web.ts` 门控并跳过 IME/输入态，配置页 `{}` 默认值有效且遵循 `kit/client` revision 冲突保护（验证：[server.test.ts](../tests/server.test.ts)、[feature.test.ts](../tests/feature.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2027-01-01 | 一期采用「Paseo 原生左右融合形态」（`addSidebarView` 左栏分诊 + 原生主画布 + `addWorkspacePanel(explorer)` 右侧简报），全局看板留作二期 | 否决独立全屏页嵌入 `<AgentChat>` 重绘主工作流（割裂原生终端/文件预览/胶囊/新建工作流并增加双套维护面） | 二期规划跨工作区全景泳道看板时按需增量新增 `addScreen` |
| 2027-01-01 | 左栏严格单宿主纯粹模式（经 `paseo.hosts.list().self.serverId` + `props.host.id` 锚定），按 ref 单活实体观测器驱动实时重算 | 否决纯服务端 `agents.list`（`0.22.1` 漏无项目工作区）、跨宿主混显（与单宿主账本/RPC 语义冲突）及仅订阅 `*Ref[]` | 未来扩展多宿主联邦账本或上游开启 `projectlessWorkspaces` 时重评 |
| 2027-01-01 | 右栏 Explorer 简报支持 `urgent_only`（默认）/ `when_collapsed` / `always` / `manual` 四档联动，自动已读仅在左栏或右栏活跃时触发；移除重复的新建与旁分屏入口 | 否决每次点击均强行劫持已展开 Explorer（打断 Git/文件活动面板）、切回默认侧栏仍静默消未读，以及与 Paseo 原生入口冲突的新建弹窗与低频旁分屏按钮 | 用户可在配置页随时切换四档联动策略 |
| 2027-01-01 | 单条原生权限响应、默认全目标显式 `queue` 广播、四阶段停机回收、轮次绑定 AI 小结、源站绑定 `0o600` 密钥、写前 UTF-8 字节预算、单调 `watch` 修订保护与 `workerPid` CLI 兜底 | 否决批量批准、依赖发送前快照省略 `activeTurnBehavior`、停机遗弃助手、未绑 `turnId` 跨轮串写、无修订守卫的异步快照回填与未绑 origin 复用密钥 | 待 SDK 原生提供取消/改名与加密凭据后替换 CLI/密钥层 |
| 2027-01-01 | 左栏演进为「全桶统一工作区主卡 + 多会话内联行」（绝不分裂工作区）并采用线性精简去框视觉 + 渐进显露操作；服务端新增 `provider_subagents.update` + 时间线 `sub_agent` + `background_work` 双层子智能体感知；右栏同步轻图标顶栏、2×2 洞察网格与无重复 diffStat 文件活动联动 | 否决「活跃桶单 Agent / 非活跃桶工作区」混合粒度（导致同工作区一会话运行后其余会话被拆散/隐藏、切会话须跳中栏）；否决各元数据外框套框与空闲卡片常驻大块按钮栏；否决仅依赖 `useAgents().parentAgentId` 导致内置子智能体不可见 | 待 Paseo SDK 原生暴露 `listProviderSubagents` RPC、队列原地修改或面板注册表查询 API 后进一步精简服务端补全路径 |
| 2027-01-02 | 左栏升级为 Paseo 原生无边框线性行、2 层紧凑头 + 动态非零状态胶囊、悬停原位尾操作 + `···` 全态菜单、折叠多会话聚合透出成员流程标签及紧急项 2px 微标线；右栏升级为情境优先流（零空洞占位）、单行 4 指标洞察联动、`···` 危险动作隔离、底部排队队列与多行自适应/可放大快捷回复合台 | 否决每卡 1px 外框+底部常驻按钮栏与 4~5 层顶栏叠罗汉；否决折叠多会话吞掉成员 `flowTag` 状态；否决将排队消息留在正文中部远离快捷回复框或将多行回复框锁死在 3~4 行小高度；否决顶栏直放归档按钮与空子任务占位卡片 | 待 Paseo 公开原生菜单/Popover 锚定组件后进一步替换轻量内联菜单 |
| 2027-01-02 | 长驻订阅与短命 hook/RPC `PaseoApi` 严格隔离；伴随洞察改为按可见活跃工作区+真实会话订阅 `session-stats.watch`；自动已读仅做「窗口可见且聚焦 + 活跃工作区 + 严格聚焦对话 Tab」三重门控（不加 AFK 静置检测）；稍后到期显性唤醒进 `review` 并免疫自动已读；出错支持一键解除并在新轮开始仅清空旧解除记录而不提前复燃 | 否决每次 hook/RPC 覆盖长驻 `this.paseo`、随全局 `watch.revision` 并发轰炸 `session-stats.refresh`、增加 30 秒 AFK 键鼠静置检测（用户拍板 Q3 备选）、稍后到期静默沉回空闲、以及无解除出口的永久出错告警 | 待 Paseo 公开服务端全局长驻 `PaseoApi` 与宿主级活跃工作区/Tab 状态 API 后进一步精简 |
