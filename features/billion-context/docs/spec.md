---
feature: billion-context
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
---

# Billion Context 规格契约

## 领域术语与边界

### 核心术语

- **托管服务账本（`ManagedRecord`）**：持久化于 `$PASEO_HOME/zeonest/billion-context/service.json` 的单宿主共享记录，含 `format: 1`、`revision`（每次写入刷新的 UUID 乐观锁令牌）、固定回环 `port`、`desired: "running" | "stopped"`、已验证 `identity`、首次启动过渡态 `spawnedPid` / `launchedAt` 及最近一次 `error`。
- **受管实例身份三元组（`OwnedIdentity`）**：经 `GET /__bili/plugin/manifest`（`proxy: "billion-context"`）与 `GET /__bili/health` 双握手确认的 `{ pid, instanceId, startedAt, version }`；唯有 `pid + instanceId + startedAt` 与账本全等（或首次启动尚未落盘 `identity` 时匹配 `spawnedPid` 且 `startedAt` 落在 `[-2s, +12s]` 时间窗内），才判定为自有受管进程。
- **客户端访问地址模板（`browserOrigin`）**：仅在服务端生成完整 Dashboard 或单条会话浏览器 URL 时于内存替换末尾英文半角端口槽 `:{port}`（**严禁将展开后的端口号写回持久化设置**）；服务端探活、聚合总览查询与注入 Pi 的连接地址恒定使用宿主回环 `http://127.0.0.1:<port>`。
- **双阶段精确会话映射**：从 Paseo `agent.persistence.sessionId` 提取 `conversationId`，请求 `GET /__bili/plugin/status?conversationId=<id>` 换取真实 Bili `sessionId`（拒绝 `null` 与 `fallback: true`），返回前二次 `refresh()` 核验会话未归档或跨工作区漂移。
- **强制更换端口（`rotate`）**：「强制」仅指经二次确认后显式变更已钉死的持久化固定端口（前提是原受管进程已优雅退出或身份记录可安全释放），**绝不发送 `SIGKILL`，亦绝不自动打断或重开存量已运行 Pi 会话**。
- **禁用态逃生条（`SettingsEscapeHatch`）**：当「托管 Bili 服务」管理迁至仅启用态可见的侧边栏原生页后，配置页在正常启用且配置有效时隐藏服务管理区；仅当子功能未启用或配置损坏且检测到受管进程仍在运行、异常或冲突时，在配置页顶部按需展示轻量状态行与二次确认「停止服务」入口。

### 职责范围（Scope）

- 按 `PASEO_HOME` 独占托管单个固定端口的本地 `bili start` 守护进程，提供实时状态流订阅、5 秒健康巡检与原端口崩溃自愈、60 秒去重异常通知及点击直达原生总览页。
- 在侧边栏提供 Paseo 原生总览页面（`billion-context-dashboard`），完整呈现 Bili Web 总览页的全部信息（顶部告警/状态横幅、10 项核心指标/回本与美元估算、按协议分布、系统状态与托管 Bili 服务管理、最近活跃会话），并扩展定时自动刷新、全部会话检索分页、Pi 会话互跳、上游连通检测、运行日志速览、快捷进入启动器配置及通过外部浏览器打开完整 Web Dashboard 的入口。
- 在交互式 Pi 会话打开前（`agent.open.before`）以 Fail-Closed 模式核验服务并注入固定连接环境变量；通过会话级命令中心（经独立轻量屏 `billion-context-session`）或原生页关联会话行打开精确会话详情：桌面端在对应 Workspace 内置浏览器标签页（`navigation.openBrowser`）打开，无对应工作区或 Web/移动端统一走外部浏览器（`openExternalUrl`）。

### 非目标（Non-Goals）

- 不介入上下文压缩算法或对话存储，不把 Bili 原版 Web SPA 以 `<HtmlFrame>` + 拦截 shim 硬嵌渲染，不替用户安装 `bili` CLI 或 Pi 扩展，禁止受管进程后台自动升级或热重启。
- 不拦截非 `pi` provider 或非 `interactive`（如 `history`）会话，不中断、不热改写、不自动重开存量已运行 Pi 会话。
- 不在插件卸载、重载或退出 Paseo 时终止后台受管 `bili` 进程，绝不发送 `SIGKILL`，不按端口或未验证 PID 盲杀进程，不支持 Windows 原生宿主启动器（`win32` 显式拒绝）。
- 不监听非 `127.0.0.1` 网卡，不绕过 Bili `/__bili/*` 回环与 `Host`/`Origin` 本地校验代建无鉴权隧道，不退回 Pi inline 模式或 `fallback=latest` 最近会话，不占用聊天输入框胶囊区（`addComposerPill`），不再维护历史日志自动发现与多实例选择层。

## 运行端与宿主契约

### 分端入口与同步预注册分层

- **`client/index.ts`（启用后运行）**：注册原生总览页面 `billion-context-dashboard`（透传 `openSettings("billion-context-settings")` 回调供页头快捷跳转配置）、独立会话详情路由 `billion-context-session`（供命令中心在桌面端调用 `navigation.openBrowser` 于当前工作区标签页打开，不污染总览页）、侧边栏顶部项 `billion-context-sidebar`（收口于壳折叠卷轴区）、会话级命令 `billion-context-session`（`context: "agent"`，带 `{ workspaceId, agentId, openedAt }` 进入 `billion-context-session`），以及 `onNotificationOpen`（匹配 `kind: "billion-context-alert"` 时调 `openScreen({ screenId })` 直达原生总览页）。
- **`client/settings.tsx`（始终可用）**：聚焦启动器配置（`biliCommand`、`browserOrigin`），通过 `kit/client` 管理草稿与保存；顶部挂载 `SettingsEscapeHatch`（置于 `SettingsStateGate` 之外，正常启用且配置有效时不渲染，仅未启用或配置损坏且后台进程残留/异常时按需显示轻量停止逃生条）。
- **服务端双入口职责矩阵**：

| 服务端入口 | 同步注册 / 生命周期项 | 未启用或配置损坏态边界 | Teardown / Cleanup 行为 |
| --- | --- | --- | --- |
| `server/settings.ts` | `registerSettings(preferences)`、`serviceStatus`、`serviceStatusSubscription`、`serviceControl` + 唯一 `ManagedService` | 状态查询与实时订阅始终可用；`serviceControl` 仅放行 `stop`（特判跳过 `readPreferences()`），拒绝 `start` / `restart` / `rotate` | 置 `closed = true`，完结全部活跃订阅流，调用 `manager.close()`（**保留后台 `bili` 进程存活**） |
| `server/rpc.ts` | `resolveDashboard`、`readDashboardOverview`、`listBiliSessions`、`readBiliUpstreams`、`testBiliUpstream`、`readBiliLogs` | 受 `activation.ts` 守卫，未启用或已停止时立即同步拒绝，零业务 IO；总览/会话/上游/日志读接口仅探测已运行状态，绝不自动拉起已停止服务 | 置 `closed = true` 永久封闭旧句柄，重新激活后旧句柄亦不可复活 |
| `server/index.ts` | 激活 `rpc.ts` 控制器、注册 `agent.open.before`、拉起 5 秒巡检与去重异常告警 | 功能未启用时不执行 | 卸载 hook、停止 5 秒定时器、中断在途请求，**绝不向 `bili` 进程发信号** |

### 状态、锁、HTTP 边界与子进程协议

- **宿主设置**：`defineSettings`（`id: "billion-context-preferences"`，`scope: "host"`，`version: 1`），`{}` 解析为 `{ biliCommand: "bili", serverOrigin: "", browserOrigin: "" }`；`preferencesSchema` 保持无 `.strict()` 以兼容历史 `serverOrigin` 无损反序列化。
- **账本与三级并发锁**：`service.json` 拒绝符号链接目录与文件（`O_NOFOLLOW`）、限长 `16 KiB`，损坏时直接报错保留现场绝不覆盖；写入采用 `0o700` 目录 + 同目录 `0o600` 临时文件 `sync()` + `rename` 原子替换。并发控制由同实例 `ensuring` 启动合并、`work` 排他锁，以及 `service.lock` + `service.lock.reaper` 二级跨进程文件锁（仅对确认 `ESRCH` 的合法死锁记录回收，2 秒超时）共同保障。
- **守护进程启动与环境净化**：通过原生 `spawnProcess`（`detached: true` + `unref()`，无 shell）固定执行 `bili start --host 127.0.0.1 --port <port> --no-auto-update`；注入 `BILI_STRICT_PORT=1`、`ACP_AUTO_UPDATE=0`、`ACP_AUTO_RESTART_ON_UPDATE=0`，显式剥离 `BILI_PARENT_PID`、`BILI_LAUNCH_TOKEN`、`BILI_LAUNCHER_LANE`、`BILI_LAUNCHER_DIRECT`、`BILI_LAUNCHER_PLUGIN`，按 `150ms` 轮询探活（上限 `10s`）。
- **本机回环只读聚合与连通测试**：`server/http.ts` 仅允许访问受管本机回环地址（`127.0.0.1` / `localhost` / `::1`），严禁跟随 3xx 重定向、不带 Cookie/鉴权头、不回显非 200 错误正文；`/plugin/manifest`、`/health`、`/plugin/status` 限长 `256 KiB`，`/overview`、`/sessions`、`/upstream(s)`、`/logs` 限长 `2 MiB`。`POST /__bili/upstream/test` 显式携带回环 `Origin` 以通过 Bili 本地管理门禁。

### 界面与宿主承载约束

- 原生页面按「页头操作栏（状态徽标、自动刷新开关、打开完整 Dashboard、启动器配置）+ 告警横幅 + 分段导航（总览 / 全部会话 / 上游与日志）」组织；总览页完整包含托管 Bili 服务管理与系统状态卡、10 项核心指标卡（宽屏多列、compact 两列）、按协议分布、最近活跃会话（宽屏表格、compact 卡片），并支持复制 Session ID、通过 `navigation.openAgent` 跳回匹配活跃 Paseo Pi 会话，以及查看单条会话详情。
- 浏览器打开分流规则：① 原生页顶部「打开完整 Dashboard」在全平台统一调用 `openExternalUrl` 打开外部浏览器（不借用无关工作区）；② 会话级命令中心（经 `billion-context-session`）与原生页中已关联活跃 Paseo 工作区的会话行，在桌面端（存在 `navigation.openBrowser`）优先于对应 Workspace 内置浏览器标签页打开（失败时不擅自切外部浏览器并保留 `<ExternalLink>` 兜底），未关联工作区的历史会话及 Web/移动端走 `openExternalUrl`。
- 托管服务的 `stop` / `restart` / `rotate` 二次确认绑定当前 `status.revision`，实时状态流推送新 revision 时自动作废旧确认框。

### 公开测试接缝（Test Seams）

- **守护进程状态机与真实子进程集成接缝**：通过 `ManagedService`（可控 `ManagedPlatform` 桩）验证锁竞争、崩溃自愈与去重告警；通过 `managed-integration.test.ts` 与真实 `spawnProcess`（`fake-bili.cjs`）验证端口持久化、跨重载接管、确认换端口与优雅停止。
- **服务端聚合 RPC、会话映射与安全边界接缝**：通过 `server/{settings,rpc,index}` 与 `server/service.ts` 验证同步预注册分层、未启用拒绝、不自动拉起已停止服务、本机回环/禁重定向/字节上限、`browserOrigin` 内存展开与双重 `refresh()` 精确会话映射。
- **客户端原生页与配置逃生接缝**：通过 `client/index.ts`、`DashboardScreen`、`ManagedServicePanel` 与 `DashboardSettings` 验证总览全量渲染、托管服务控制与 revision 失效、全部会话/上游/日志交互、外部浏览器打开、告警通知直达原生页及配置页按需逃生条。

## 核心不变量

- **同步预注册分层与未启用/坏配置逃生通道**：`server/rpc.ts` 全部业务 RPC 在未启用、已停止或 cleanup 后必须同步拒绝且旧句柄不可复活；同时在功能关闭或 `preferences` 损坏态，`server/settings.ts` 必须保持状态订阅与 `serviceControl("stop")` 可用，严格拒绝 `start` / `restart` / `rotate`，配置页仅在未启用或配置损坏且后台进程残留/异常时按需显示逃生停止条（验证：[server.test.ts](../tests/server.test.ts)、[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[managed.test.ts](../tests/managed.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **三元组进程归属核验、环境净化与无 `SIGKILL` 优雅终止**：受管子进程必须注入严格端口/禁自动更新变量并剥离继承的 `BILI_*` 父进程/启动器标记；唯有固定端口同时通过 `manifest` 与 `health` 校验且 `pid + instanceId + startedAt` 与账本全等（或首次启动期匹配 `spawnedPid` 与启动时间窗）时，才允许复用进程或发送 `SIGTERM`；停止最多等待 `6s` 且严禁升级 `SIGKILL`，对存活但无法验证身份的 PID 或异己同端口实例严禁接管或盲杀（验证：[managed.test.ts](../tests/managed.test.ts)、[managed-integration.test.ts](../tests/managed-integration.test.ts)）。
- **固定端口钉死、跨重载保活与停止意愿持久**：仅首次尚无 `service.json` 时允许端口占用自动重试（最多 `3` 次），账本一旦落盘端口即固定不漂移（`rotate` 换端口须携带匹配 `revision` 二次确认且不打断存量已运行 Pi）；插件 disable/reload/teardown 绝不停止后台 `bili` 进程；手动停止写入 `desired: "stopped"` 后，监控器、重载、原生总览读接口与会话入口均不得自动拉起（验证：[managed.test.ts](../tests/managed.test.ts)、[managed-integration.test.ts](../tests/managed-integration.test.ts)、[server.test.ts](../tests/server.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **账本防软链/防覆写与死锁安全收割**：`service.json` 读写必须拒绝符号链接、超 `16 KiB` 文件与损坏内容（损坏时直接报错保留现场，绝不覆写），跨进程文件锁仅收割确认 `ESRCH` 的合法死锁记录（验证：[managed.test.ts](../tests/managed.test.ts)）。
- **交互式 Pi 会话绑定 Fail-Closed 门禁**：`agent.open.before` 仅拦截 `provider === "pi" && purpose === "interactive"` 请求，在确认托管服务健康后注入 `BILI_PI_INLINE=0` 与 `BILLION_CONTEXT_ATTACH=http://127.0.0.1:<port>`；若服务未就绪、已手动停止、端口冲突或检测到 `BILLION_CONTEXT_PLUGIN=0` / `BILI_NATIVE_PI=0` / `BILI_PROVIDER_REWRITES` 冲突变量，必须直接抛错阻断本次 Pi 打开，严禁退回 inline 模式（验证：[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[managed.test.ts](../tests/managed.test.ts)）。
- **异常巡检去重告警与点击直达原生页**：启用态 5 秒巡检在进程意外退出（含原端口自愈或失败）、健康校验失败、端口冲突或初次启动失败时以固定键 `billion-context:service-error` 发送去重通知（正常运行与手动停止零误报，通知异常完全隔离），点击通知经 `onNotificationOpen` 直达原生总览页 `billion-context-dashboard`（验证：[managed.test.ts](../tests/managed.test.ts)、[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **双阶段精确会话映射与防归档 TOCTOU**：会话详情必须基于 `agent.persistence.sessionId` 执行查询前后双重 `refresh()` 核验，仅接受非 `fallback` 的真实 Bili `sessionId`；未建立压缩会话、已归档或会话身份漂移时直接报错，绝不回退最近会话（验证：[server.test.ts](../tests/server.test.ts)）。
- **零 SSRF、禁重定向与 Origin 模板内存展开白名单**：服务端健康、总览、会话、上游与日志接口仅允许请求本机回环端点，严禁跟随 3xx 重定向、受响应体积上限保护且绝不回显非 200 错误正文；`browserOrigin` 仅允许合法 `http(s)` 源地址与末尾英文半角 `:{port}` 占位槽（严禁包含账密、路径、查询参数或控制字符），且端口替换仅在内存返回时执行，严禁写回持久化设置（验证：[server.test.ts](../tests/server.test.ts)）。
- **输入框胶囊零占用与清晰浏览器承载分流**：严禁注册聊天输入框胶囊（`addComposerPill`）；原生总览页「打开完整 Dashboard」统一走 `openExternalUrl` 外部浏览器（不借用无关工作区）；命令中心当前会话详情（经独立 `billion-context-session` 路由）与原生页关联到活跃工作区的会话详情在桌面端优先调用 `navigation.openBrowser` 于对应工作区标签页打开（桌面失败时不擅自跳外部浏览器并保留 `<ExternalLink>` 兜底），无关联工作区或 Web/移动端走 `openExternalUrl`（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-17 | 会话详情入口放在会话级 Command Center（`context: "agent"`），严格按 `agent.persistence.sessionId` 精确换取 Bili `sessionId` | 否决常驻聊天框胶囊 `addComposerPill`（胶囊栏不换行易截断）；否决 `fallback=latest` 或按目录猜测（并行多 Pi 会话易串台） | 无 |
| 2026-11-19 | 按 `PASEO_HOME` 独占托管固定端口 `bili start`、跨重载保活、`agent.open.before` Fail-Closed，并彻底删除旧自动发现与多实例选择层 | 否决自动发现日志/多实例并存（历史死端口污染、多实例共享存储引发归属歧义、随机端口不利远程隧道）；否决插件 cleanup 杀 `bili`（任一子功能重载都会打断活跃 Pi 会话） | 无 |
| 2026-11-19 | HTTP 三元组核验进程归属、仅发 `SIGTERM` 等 6 秒不升级 `SIGKILL`、`win32` 原生宿主显式拒绝启动，服务端死守 `127.0.0.1` + `browserOrigin` 仅内存展开 | 否决仅按 PID/端口盲杀或容忍 Windows `.cmd` 包装器子进程 PID 偏离；否决 `--host 0.0.0.0` 直连（Bili 无内置鉴权且 `/__bili/*` 强制回环来源） | 待 Windows 下可建立可靠直连 PID 与 HTTP 归属证明后重评 |
| 2026-12-05 | 将状态流 `defineSubscription` 与 `stop` 逃生控制置于 `server/settings.ts`，与 `server/rpc.ts` 业务门禁分离，并接入 60 秒去重异常通知 | 否决将服务控制全部封进受开关阻断的 `server/rpc.ts`（关闭功能或配置损坏后无法停止留存后台守护进程） | 无 |
| 2026-12-12 | 侧边栏入口重构为 Paseo 原生总览页（聚合 Bili `/__bili/*` JSON 完整呈现 Web 总览全部内容 + 全部会话/上游检测/日志速览 + 托管服务管理），顶部「打开完整 Dashboard」统一走外部浏览器；当前会话命令中心（经独立 `billion-context-session` 路由）及原生页已关联工作区的会话详情在桌面端恢复优先于对应 Workspace 内置浏览器标签打开；配置页仅在未启用或坏配置且后台进程残留/异常时按需显示轻量停止逃生条 | 否决总览页继续借用无关工作区开浏览器（把侧边栏降格为跳板按钮）；否决 `<HtmlFrame>` 魔改硬嵌 Bili SPA（受 CSP 封杀 `http://127.0.0.1` 与沙箱禁存储）；否决在配置页完全删除停止通道（破坏关闭/坏配置态后台进程可停性） | 待宿主提供无工作区限制的原生受控本地 WebView 或命令中心直调 `openBrowser` 后重评 |
| 2026-12-21 | **[0.22.1 宿主能力边界]** 保留 `resolveDashboard` 的宿主 `workspaces.ref(workspaceId).refresh()` 未归档核验；受限于 Paseo `0.22.1` 插件服务端未开启 `CLIENT_CAPS.projectlessWorkspaces`，从无项目（`managed`）工作区触发会话级命令打开精确会话详情时将被核验拦截（仍可通过侧边栏原生总览页查看全部会话） | 否决跳过工作区/会话双重核验或由客户端传参绕过服务端校验 | 待上游 Paseo 插件服务端开启 `projectless_workspaces` 后复测 |
