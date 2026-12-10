---
feature: billion-context
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# Billion Context 规格契约

## 领域术语与边界

### 核心术语

- **托管服务账本（`ManagedRecord`）**：持久化于 `$PASEO_HOME/zeonest/billion-context/service.json` 的单宿主共享记录，含 `format: 1`、`revision`（每次写入刷新的 UUID 乐观锁令牌）、固定回环 `port`、`desired: "running" | "stopped"`、已验证 `identity`、首次启动过渡态 `spawnedPid` / `launchedAt` 及最近一次 `error`。
- **受管实例身份三元组（`OwnedIdentity`）**：经 `GET /__bili/plugin/manifest`（`proxy: "billion-context"`）与 `GET /__bili/health` 双握手确认的 `{ pid, instanceId, startedAt, version }`；唯有 `pid + instanceId + startedAt` 与账本全等（或首次启动尚未落盘 `identity` 时匹配 `spawnedPid` 且 `startedAt` 落在 `[-2s, +12s]` 时间窗内），才判定为自有受管进程。
- **客户端访问地址模板（`browserOrigin`）**：仅在 `resolveDashboard` 生成客户端打开 URL 时于内存替换末尾英文半角端口槽 `:{port}`（**严禁将展开后的端口号写回持久化设置**）；服务端探活与注入 Pi 的连接地址恒定使用宿主回环 `http://127.0.0.1:<port>`。
- **双阶段精确会话映射**：从 Paseo `agent.persistence.sessionId` 提取 `conversationId`，请求 `GET /__bili/plugin/status?conversationId=<id>` 换取真实 Bili `sessionId`（拒绝 `null` 与 `fallback: true`），返回前二次 `refresh()` 核验会话未归档或跨工作区漂移。
- **强制更换端口（`rotate`）**：「强制」仅指经二次确认后显式变更已钉死的持久化固定端口（前提是原受管进程已优雅退出或身份记录可安全释放），**绝不发送 `SIGKILL`，亦绝不自动打断或重开存量已运行 Pi 会话**。

### 职责范围（Scope）

- 按 `PASEO_HOME` 独占托管单个固定端口的本地 `bili start` 守护进程，提供实时状态流订阅、5 秒健康巡检与原端口崩溃自愈、60 秒去重异常通知及点击直达配置页。
- 在交互式 Pi 会话打开前（`agent.open.before`）以 Fail-Closed 模式核验服务并注入固定连接环境变量。
- 通过侧边栏（全局总览）与会话级命令中心（当前会话精确详情）打开 Bili 原生 Web Dashboard。

### 非目标（Non-Goals）

- 不介入上下文压缩算法、对话存储或 Dashboard 渲染（不以拦截 shim 魔改前端塞入 `<HtmlFrame>`），不替用户安装 `bili` CLI 或 Pi 扩展，禁止受管进程后台自动升级或热重启。
- 不拦截非 `pi` provider 或非 `interactive`（如 `history`）会话，不中断、不热改写、不自动重开存量已运行 Pi 会话。
- 不在插件卸载、重载或退出 Paseo 时终止后台受管 `bili` 进程，绝不发送 `SIGKILL`，不按端口或未验证 PID 盲杀进程，不支持 Windows 原生宿主启动器（`win32` 显式拒绝）。
- 不监听非 `127.0.0.1` 网卡，不绕过 Bili `/__bili/*` 回环与 `Host`/`Origin` 本地校验代建无鉴权隧道，不退回 Pi inline 模式或 `fallback=latest` 最近会话，不占用聊天输入框胶囊区（`addComposerPill`）。

## 运行端与宿主契约

### 分端入口与同步预注册分层

- **`client/index.ts`（启用后运行）**：注册跳板屏幕 `billion-context-dashboard`、侧边栏顶部项 `billion-context-sidebar`（收口于壳折叠卷轴区）、会话级命令 `billion-context-session`（`context: "agent"`，按需取当前选中 `{ workspace, agent }`，零会话列表轮询），以及 `onNotificationOpen`（匹配 `kind: "billion-context-alert"` 时调 `openSettings("billion-context-settings")` 由壳透明直达配置页）。
- **`client/settings.tsx`（始终可用）**：将实时服务控制区 `ServiceControls` 置于 `SettingsStateGate` 之外（确保配置损坏时仍可查看状态与停止服务），下方复用 `kit/client` 编辑 `billion-context-preferences`。
- **服务端双入口职责矩阵**：

| 服务端入口 | 同步注册 / 生命周期项 | 未启用或配置损坏态边界 | Teardown / Cleanup 行为 |
| --- | --- | --- | --- |
| `server/settings.ts` | `registerSettings(preferences)`、`serviceStatus`、`serviceStatusSubscription`、`serviceControl` + 唯一 `ManagedService` | 状态查询与实时订阅始终可用；`serviceControl` 仅放行 `stop`（特判跳过 `readPreferences()`），拒绝 `start` / `restart` / `rotate` | 置 `closed = true`，完结全部活跃订阅流，调用 `manager.close()`（**保留后台 `bili` 进程存活**） |
| `server/rpc.ts` | `listDashboardWorkspaces`、`resolveDashboard`（及待清理零调用的 `listDashboardAgents`） | 受 `activation.ts` 守卫，未启用或已停止时立即同步拒绝，零业务 IO | 置 `closed = true` 永久封闭旧句柄，重新激活后旧句柄亦不可复活 |
| `server/index.ts` | 激活 `rpc.ts` 控制器、注册 `agent.open.before`、拉起 5 秒巡检与去重异常告警 | 功能未启用时不执行（生产路径下 `rpc.ts` 恒注入受管 `target.origin`，旧自动发现与多实例分支恒不触发） | 卸载 hook、停止 5 秒定时器、中断在途会话解析，**绝不向 `bili` 进程发信号** |

### 状态、锁与子进程协议

- **宿主设置**：`defineSettings`（`id: "billion-context-preferences"`，`scope: "host"`，`version: 1`），`{}` 解析为 `{ biliCommand: "bili", serverOrigin: "", browserOrigin: "" }`（`serverOrigin` 仅保留旧数据反序列化兼容）。
- **账本与三级并发锁**：`service.json` 拒绝符号链接目录与文件（`O_NOFOLLOW`）、限长 `16 KiB`，损坏时直接报错保留现场绝不覆盖；写入采用 `0o700` 目录 + 同目录 `0o600` 临时文件 `sync()` + `rename` 原子替换。并发控制由同实例 `ensuring` 启动合并、`work` 排他锁，以及 `service.lock` + `service.lock.reaper` 二级跨进程文件锁（仅当锁符合 schema 且 `kill(pid, 0)` 报 `ESRCH` 时回收死锁，未知格式或 `EPERM` 绝不误删，2 秒超时）共同保障。
- **守护进程启动与环境净化**：通过原生 `spawnProcess`（`detached: true` + `unref()`，无 shell）固定执行 `bili start --host 127.0.0.1 --port <port> --no-auto-update`；注入 `BILI_STRICT_PORT=1`（禁端口被占时静默顺延）与 `ACP_AUTO_UPDATE=0` / `ACP_AUTO_RESTART_ON_UPDATE=0`（防后台自升级换 PID 失管），并显式剥离 `BILI_PARENT_PID`、`BILI_LAUNCH_TOKEN`、`BILI_LAUNCHER_LANE`、`BILI_LAUNCHER_DIRECT`、`BILI_LAUNCHER_PLUGIN`（防继承外部 launcher 上下文随父进程退出陪葬），按 `150ms` 间隔轮询探活（上限 `10s`）。

### 界面与宿主承载约束

- `DashboardScreen` 作为自动直达跳板页（以 `[host.id, workspaceId, agentId, openedAt]` 为组件 `key` 支持重复点击重入并丢弃过期响应）：桌面端调用 `navigation.openBrowser`（宿主 `paseo/browser` 仅限挂载于 `workspace` 主区，故侧边栏总览静默借用首个可用工作区挂标签，失败且有多工作区时才展示工作区切换器，绝不擅自跳系统外部浏览器）；Web/iOS/Android 调用 `openExternalUrl` 并同步渲染 `<ExternalLink>` 手势链接防弹窗拦截。
- 配置页 `stop` / `restart` / `rotate` 二次确认绑定当前 `status.revision`，实时流推送新 revision 时自动作废旧确认框。

### 待排期 L1 历史遗留清理边界（自动发现与多实例选择层）

- **可安全移除范围**：整文件删除 `server/discovery.ts`、`tests/discovery.test.ts`、`server/instances.ts`、`tests/instances.test.ts`（仅将单端点 `readStatus` 的 `statusSchema` 精确校验内联入 `server/service.ts`）；从 `shared/contracts.ts`、`server/rpc.ts`、`server/service.ts`、`client/screen.tsx` 及关联单测中移除零调用的 `listDashboardAgents` / `listAgents`、`DashboardInstance` / `instanceIdentity`、`resolveDashboard` 的 `instanceOrigin` / `instanceKey` 入参与多实例 `union` 出参，以及前端「选择 dashboard 实例」区块。
- **必须保留与平滑过渡红线**：① `preferencesSchema` 保持 `version: 1` 且**严禁启用 `.strict()`**（确保含历史 `serverOrigin` 的存量配置可无损 strip 反序列化，不跌入 `invalid`），完整保留 `shared/settings.ts` 的 `validOrigin` 与 `browserOrigin` 校验；② `server/http.ts` 的 `readManifest`、`readHealth`、`readStatus` 均被 `managed-platform.ts` 三元组探活与 `service.ts` 会话映射现役调用，严禁误删；③ `listDashboardWorkspaces` 仍被桌面侧边栏总览借用工作区依赖，严禁误删。

### 公开测试接缝（Test Seams）

- **守护进程状态机与真实子进程集成接缝**：通过 `ManagedService`（注入可控 `ManagedPlatform` 时钟/探针桩）验证锁竞争、崩溃自愈与去重告警边界；通过 `managed-integration.test.ts` 调用真实 `spawnProcess` 启动本地 HTTP fixture（`fake-bili.cjs`）验证随机端口持久化、跨重载 PID 接管、确认换端口与优雅停止。
- **双端贡献、会话 Hook 与跳板路由接缝**：通过 `server/{settings,rpc,index}` 验证同步注册分层与 `agent.open.before` Fail-Closed 注入；通过 `client/index.ts`、`DashboardScreen` 与 `ServiceControls` 验证实时状态订阅、revision 确认框失效与桌面/Web 承载分流。

## 核心不变量

- **同步预注册分层与未启用/坏配置逃生通道**：`server/rpc.ts` 业务 RPC 在未启用、已停止或 cleanup 后必须同步拒绝且旧句柄不可复活；同时在功能关闭或 `preferences` 损坏态，`server/settings.ts` 必须保持状态订阅与 `serviceControl("stop")` 可用，并严格拒绝 `start` / `restart` / `rotate`（验证：[server.test.ts](../tests/server.test.ts)、[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[managed.test.ts](../tests/managed.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **三元组进程归属核验、环境净化与无 `SIGKILL` 优雅终止**：受管子进程必须注入严格端口/禁自动更新变量并剥离继承的 `BILI_*` 父进程/启动器标记；唯有固定端口同时通过 `manifest` 与 `health` 校验且 `pid + instanceId + startedAt` 与账本全等（或首次启动期匹配 `spawnedPid` 与启动时间窗）时，才允许复用进程或发送 `SIGTERM`；停止最多等待 `6s` 且严禁升级 `SIGKILL`，对存活但无法验证身份的 PID 或异己同端口实例严禁接管或盲杀（验证：[managed.test.ts](../tests/managed.test.ts)、[managed-integration.test.ts](../tests/managed-integration.test.ts)）。
- **固定端口钉死、跨重载保活与停止意愿持久**：仅首次尚无 `service.json` 时允许端口占用自动重试（最多 `3` 次），账本一旦落盘端口即固定不漂移（`rotate` 换端口须携带匹配 `revision` 二次确认且不打断存量已运行 Pi）；插件 disable/reload/teardown 绝不停止后台 `bili` 进程；手动停止写入 `desired: "stopped"` 后，监控器、重载与会话入口均不得自动拉起（验证：[managed.test.ts](../tests/managed.test.ts)、[managed-integration.test.ts](../tests/managed-integration.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **账本防软链/防覆写与死锁安全收割**：`service.json` 读写必须拒绝符号链接、超 `16 KiB` 文件与损坏内容（损坏时直接报错保留现场，绝不覆写），跨进程文件锁仅收割确认 `ESRCH` 的合法死锁记录（验证：[managed.test.ts](../tests/managed.test.ts)）。
- **交互式 Pi 会话绑定 Fail-Closed 门禁**：`agent.open.before` 仅拦截 `provider === "pi" && purpose === "interactive"` 请求，在确认托管服务健康后注入 `BILI_PI_INLINE=0` 与 `BILLION_CONTEXT_ATTACH=http://127.0.0.1:<port>`；若服务未就绪、已手动停止、端口冲突或检测到 `BILLION_CONTEXT_PLUGIN=0` / `BILI_NATIVE_PI=0` / `BILI_PROVIDER_REWRITES` 冲突变量，必须直接抛错阻断本次 Pi 打开，严禁退回 inline 模式（验证：[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[managed.test.ts](../tests/managed.test.ts)）。
- **异常巡检去重告警与点击直达**：启用态 5 秒巡检在进程意外退出（含原端口自愈或失败）、健康校验失败、端口冲突或初次启动失败时以固定键 `billion-context:service-error` 发送去重通知（正常运行与手动停止零误报，通知异常完全隔离），点击通知经 `onNotificationOpen` 直达 `billion-context-settings`（验证：[managed.test.ts](../tests/managed.test.ts)、[launcher-hooks.test.ts](../tests/launcher-hooks.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **双阶段精确会话映射与防归档 TOCTOU**：会话详情必须基于 `agent.persistence.sessionId` 执行查询前后双重 `refresh()` 核验，仅接受非 `fallback` 的真实 Bili `sessionId`；未建立压缩会话、已归档或会话身份漂移时直接报错，绝不回退最近会话（验证：[server.test.ts](../tests/server.test.ts)、[instances.test.ts](../tests/instances.test.ts)）。
- **零 SSRF、禁重定向与 Origin 模板内存展开白名单**：服务端健康与会话查询仅请求本机回环端点，严禁跟随 3xx 重定向、响应体限长 `256 KiB` 且绝不回显非 200 错误正文；`browserOrigin` 仅允许合法 `http(s)` 源地址与末尾英文半角 `:{port}` 占位槽（严禁包含账密、路径、查询参数、全角括号或控制字符），且端口替换仅在内存返回时执行，严禁写回持久化设置（验证：[server.test.ts](../tests/server.test.ts)、[discovery.test.ts](../tests/discovery.test.ts)）。
- **输入框胶囊零占用与双轨浏览器承载**：严禁注册聊天输入框胶囊（`addComposerPill`）；桌面端 `openBrowser` 侧边栏总览静默借用首个可用工作区挂标签且失败不擅自跳系统外部浏览器，Web/移动端同步渲染显式外部链接防弹窗拦截，跨宿主或重复打开通过组件 `key` 隔离旧响应（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 采用 `DashboardScreen` 自动直达跳板页 + 桌面端 `navigation.openBrowser`（侧边栏总览静默借用首个可用工作区挂标签）+ Web/移动端外部打开双轨方案 | 否决 `DocumentFrame`（仅接受本地 `blob:`/`file:` 且禁脚本）；桌面内置 `paseo/browser` 仅限挂载于 `workspace` 主区（不支持 `explorer` 侧边栏）且侧边栏无活跃工作区上下文；否决首版每次先手动选工作区再点打开的二次跳转步骤 | 待宿主提供跨平台受控 `WebView` 或无工作区全局浏览器标签接口后重评 |
| 2026-11-17 | 会话详情迁至会话级 Command Center（`context: "agent"`），严格按 `agent.persistence.sessionId` 精确换取 Bili `sessionId` | 否决常驻聊天框胶囊 `addComposerPill`：Paseo 胶囊栏不换行、不可横向滑动且 SDK 无容器样式控制，多胶囊并存会互相挤压截断，迁走后同时省去客户端会话列表轮询；否决 `fallback=latest` 或按目录猜测（同目录并行多 Pi 会话下极易串台） | 无 |
| 2026-11-19 | 经历「手动填端口 → 扫 `bili.log`/状态文件自动发现 + 多实例选择」后，彻底收口为按 `PASEO_HOME` 独占托管固定端口 `bili start`、跨重载保活且 `agent.open.before` Fail-Closed | 否决自动发现与退回 inline：① `bili.log` 累积上百条历史死端口淹没早期存活实例且探活易超时误报；② 多独立 Pi 进程共享底层存储，多个 inline 实例均能读到同一会话导致“假阳性归属”歧义；③ 随机端口使远程隧道/反代无法固定上游。否决插件 cleanup 杀 `bili`（任一子功能启停重载都会打断所有活跃 Pi 会话） | 已于 2026-12-10 拍板确认遗留自动发现与多实例层（见上文 L1 清理边界）可排期删除 |
| 2026-11-19 | HTTP 三元组核验进程归属、仅发 `SIGTERM` 等 6 秒不升级 `SIGKILL`、`win32` 原生宿主显式拒绝启动，且服务端死守 `127.0.0.1` + `browserOrigin` `:{port}` 仅内存展开 | 否决仅按 PID/端口盲杀或容忍 Windows `.cmd` 包装器子进程 PID 偏离（防 OS PID 复用误杀）；否决 `--host 0.0.0.0` 直连（Bili 无内置鉴权且 `/__bili/*` 硬校验回环来源与本地 `Host`/`Origin`，连 Tailscale IP 直连亦被拒，远程/移动端须走 SSH 隧道或受保护反代） | 待 Windows 下能建立无包装器直连 PID 与 HTTP 身份的可靠归属证明后重评 |
| 2026-12-05 | 将状态流 `defineSubscription` 与 `stop` 逃生控制置于 `server/settings.ts`，与 `server/rpc.ts` 业务门禁分离，并接入 60 秒去重异常通知 | 否决客户端 3 秒轮询（空闲开销且后台崩溃无感知）；否决将服务控制全部封进受开关阻断的 `server/rpc.ts`（会导致关闭功能或配置损坏后无法从界面停止已留存的后台守护进程） | 无 |
| 2026-12-07 | Paseo `0.20.0` 专项评估后维持 `openBrowser` / 外部链接双轨方案，不将原版 Bili SPA 嵌入新增的 `<HtmlFrame>` | 否决 `<HtmlFrame>` 直嵌或服务端内联 shim 硬嵌：① 仅收 `html: string` 无外部 URL `src`，且宿主白名单禁引第三方 `WebView`；② `csp.resourceDomains`/`connectDomains` 仅允许 `https:`/`wss:` 域名，硬性封杀 `http:` 与 `127.0.0.1` IP，阻断 Bili SPA 静态资源、`fetch`、`WebSocket` 与 `EventSource`；③ 严格沙箱禁用 Bili 前端依赖的 `localStorage`/`sessionStorage`、Cookie 与路由导航；④ 注入 `postMessage` 网络拦截 shim 与 Bili 前端打包强耦合、升级极易崩坏 | 待宿主提供受控 `WebView`，或改走 Bili `/__bili/*` JSON 接口自建 Paseo 原生总览页（局部自绘图表可配合 `<HtmlFrame>` + `postMessage`）时重评 |
