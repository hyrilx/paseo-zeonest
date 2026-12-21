---
feature: pi-status-bridge
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# Pi 状态桥接 规格契约

## 领域术语与边界

### 核心术语

- **内容寻址预加载观察器（`observer-<hash>.mjs`）**：由服务端 bundle 内嵌静态源码（仅使用 Node 内建 `node:http`、`node:string_decoder`、`node:worker_threads`）按 SHA-256 前 `16` 位十六进制哈希原子发布至 `~/.zeonest/pi-status-bridge/observer-<hash>.mjs` 的 ESM 模块；经 `NODE_OPTIONS --import` 早于 Pi `takeOverStdout()` 介入，旁路观测 stdout 中的 `extension_ui_request`（`method: "setStatus"`）。
- **真实会话握手门禁（`sessionReady`）**：观察器启动后先在内存收集 `setStatus`（如 `session_start` 首帧），直至观测到 stdout 写出顶层 `{ type: "response", command: "get_state", success: true }` 才开启 HTTP 发送，从而彻底隔离 Paseo 以相同启动环境拉起、仅请求 `get_commands` 的临时 MCP 能力探测进程。
- **有界首部快跳解析（Bounded Header Fast-Skip）**：观察器单行解析缓冲上限为 `1,048,576` 个 JS 字符；超长行仅经 `Buffer.from` 独立拷贝前 `4,096` 字符（防大字符串切片驻留内存）并截取闭合最后一个完整顶层逗号前字段（绝不猜测载荷内嵌字段），既让无关大体积工具结果/图片/通知零误报透传并兼容超长 `get_state` 握手，又能在 `statusKey` 位于首部时识别超长 `setStatus`、隐藏旧值并记录绑定该 `key` 的可恢复告警。
- **单桥接回环通道与会话租约（`Bridge` & `LEASE_MS`）**：每个启用周期在首个交互式 Pi 会话打开时于 `127.0.0.1:0` 惰性绑定单个随机回环端口（`POST /snapshot`），为每场会话签发独立 `256-bit` bearer token 与单调递增快照序号 `sequence`；超过 `16,000ms`（`16s`）无有效快照即判定租约到期，立即隐藏该会话旧状态并生成区分「尚未收到连接 / 通道已断开」的桥接告警。
- **会话汇总胶囊与单独常驻胶囊（Summary vs Pinned Pill）**：客户端默认将同一 `(agentId, workspaceId)` 的未隐藏状态与桥接告警合并为单个 `Pi 状态 · N[ · M 异常]` 汇总胶囊；列入 `pinnedKeys` 的非告警状态脱离汇总渲染为独立正文胶囊（不计入汇总数，全常驻且无异常时自动移除空汇总），所有条目在 `StatusStore` 中严格按首次出现顺序原位更新。

### 职责范围（Scope）

- 在 `agent.open.before` 为交互式 Node Pi RPC 会话无侵入注入预加载观察器，经本机回环 HTTP、`zeonest.pi-status-bridge.watch` 原生实时订阅与 `addComposerPill` 在输入框上方展示会话级状态胶囊及 `0.20.0+` 有界滚动详情浮层（支持全文选择、复制与桥接异常提示）。
- 通过原生宿主设置 `pi-status-bridge-preferences`（`scope: "host"`, `version: 3`）管理隐藏列表 `hiddenKeys`、单独常驻列表 `pinnedKeys` 及 `key -> 单行 /命令` 展开映射 `actions`，保存后经 `settings.subscribe` 实时推送免重载生效，并在发送展开命令前执行双重会话空闲与命令加载校验。

### 非目标（Non-Goals）

- 不生成或要求配置启动包装器，不修改 `agents.providers.pi.command`、daemon 配置、Pi 本体或目标扩展源码；不拦截 `fs.writeSync(1)`、原生文件描述符直写或非 Node 编译版可执行文件。
- 不拦截非 `pi` provider（亦不隐式推导自定义 `extends: pi`）、`history` 会话或无 `workspaceId` 会话；不对已运行进程热补注入，亦不在功能关闭、重载或退出时终止用户的 Pi 进程。
- 不接管 Pi 原生 `select` / `confirm` / `input` / `editor` 对话框或伪造 `ctx.ui.custom()`、`setFooter`、`setWidget` 等终端 TUI 组件；不从会话历史恢复旧状态，不从插件状态正文猜测业务严重级别。
- 不执行 shell、不将状态正文插值拼入 `/命令`、不提供任意客户端命令发送 RPC，且绝不在 Agent 运行或等待权限期间自动取消、排队或重载会话以强塞展开命令。

## 运行端与宿主契约

### 分端入口与同步预注册分层

| 模块入口 | 注册项与核心职责 | 未启用 / 异常态边界 | Teardown / Cleanup 语义 |
| --- | --- | --- | --- |
| `server/settings.ts` + `configuration.ts` | 遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 同步 `registerSettings(preferences)`；仅当存在活跃 `watch` 订阅者时惰性挂载 `settings.subscribe` | 功能关闭态仍可读写设置；零文件准备、零端口监听、零设置类自定义 RPC | 解绑设置读取器与上游 `settings.subscribe` 监听 |
| `server/rpc.ts` | 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 同步预注册 `zeonest.pi-status-bridge.{list,watch,expand}`；`watch` 建连即推首帧，后续 `50ms` 防抖合批与序列化去重 | 经 `activeBridge()` 守卫，未启用或已停止时同步抛错拒绝（零配置读取、零业务 IO） | 置 `closed = true`，主动以已停止错误闭合全部活跃订阅流并解绑监听 |
| `server/index.ts` | 激活 `Bridge` 并挂载 `agent.open.before`、`agent.close.after`、`agent.archive.after`；合并 `NODE_OPTIONS` 后**显式返回含新 `env` 的完整请求对象** | 仅处理含 `workspaceId` 的交互式 `pi` 请求；任何准备或配置读取失败均回滚半开会话并 Fail-Open 降级，不阻断 Pi 启动 | 置 `stopped = true`，逆序注销 hooks/激活态，清空令牌/锁并 `closeAllConnections()` 关闭 HTTP |
| `client/index.ts` + `runtime.tsx` | 单实例仅建一条 `client.subscribe(watchStatuses)`，按会话协调 `addComposerPill` 原位 `update`（正文变化零注册重建） | 订阅关闭或报错立即调 `source.fail()` 隐藏旧态转 `TriangleAlert`；终态停止错误不重连，瞬时错误 `1s → 30s`（最多 `8` 次）退避重连 | 取消重连定时器、`AbortController.abort()`、释放订阅句柄、移除全部胶囊并清空 store |
| `client/settings.tsx` + `settings-page.tsx` | 注册 `pi-status-bridge-settings`，复用 `kit/client`（`useDraftSettings` / `SettingsStateGate` / `SettingsActionBar`） | 关闭态可配；过期 `revision` 锁定保存直至显式放弃，`invalid` 态支持显式重置默认 | 无后台常驻副作用，随宿主设置表面自然卸载 |

### 公开 RPC 与实时订阅契约

- **`zeonest.pi-status-bridge.watch`（`defineSubscription`）**：输入 `{}`，事件载荷为 `BridgeSnapshot`（`{ statuses, warnings }`）；客户端唯一实时状态源，建连立即推送当前快照，后续在状态变更、会话移除、租约到期或偏好保存时经 `50ms` 防抖合批与 JSON 序列化去重推送。
- **`zeonest.pi-status-bridge.list`（`defineRpc`）**：输入 `{}`，返回单次 `BridgeSnapshot`；保留契约向后兼容，与 `watch` 共享 `activeBridge()` 同步门禁。
- **`zeonest.pi-status-bridge.expand`（`defineRpc`）**：输入 `{ agentId, key, command }`（均非空字符串），在服务端 `busy` 会话互斥锁与双重 `agent.refresh()` 空闲校验通过后调用 `agent.send(command)`，返回 `{ message }`。

### 观察器、回环通道与设置协议

| 协议 / 状态载体 | 精确常量与容量上限 | 校验、容错与生命周期规则 |
| --- | --- | --- |
| 观察器文件发布（`preload.ts`） | `~/.zeonest/pi-status-bridge/observer-<16hex>.mjs`；目录 `0o700`、临时文件 `wx` + `0o600` | `lstat` 拒目录/文件软链；同目录随机 `.tmp` 经 `link()` 硬链接原子发布（并发 `EEXIST` 幂等收敛）并 `unlink` 清理；全文比对防篡改（不符报错拒覆写），返回 `realpath` 匹配 `import.meta.url` |
| 启动注入与环境剥离 | `ZEONEST_PI_STATUS_{URL,TOKEN,PRELOAD,BASE_NODE_OPTIONS}` | `NODE_OPTIONS` 优先级：会话 `request.env` > `config.providers.pi.env` > daemon `process.env`（重复 `--import` 幂等还原 `base`）；观察器在用户代码前恢复原 `NODE_OPTIONS` 并删净 4 个注入变量，仅主线程 `--mode rpc\|rpc-ui` 且无全局 Symbol 标记时挂载 |
| `stdout.write` 旁路与状态容量 | 行上限 `1,048,576` 字符、首部 `4,096` 字符；每会话 `<= 128` 项、`key` `1..256`、`text <= 65,536`、总序列化 `<= 500,000 B` | `Reflect.apply` 原样透传后再以 `StringDecoder("utf8")` 解码；超长行/超长文本删该 `key` 旧值并告警，项数/总长超限跳过或回滚旧值并告警（**绝不静默截断**）；同 `key` 有效更新或 `null`/`undefined` 清除后撤销告警 |
| 观察器 HTTP 发送 | `200ms` 脏合批、`5,000ms`（25 tick）心跳、请求超时 `2,000ms` | 定时器与 socket 均 `unref()`；快照含 `{ version: 1, sequence: 0.., statuses, warning }`；遇 `403`/`410` 立即 `stopTransport()`，其他故障 `200ms..2,000ms` 指数退避持续满 `16,000ms` 停发，`stderr` 每进程仅打印首条诊断 |
| 服务端 HTTP 接收与租约（`bridge.ts`） | `POST http://127.0.0.1:<port>/snapshot`；`256-bit`（`32 B` hex）token；body `<= 524,288 B`（`512 KiB`）；`warning <= 1,024`；租约 `16,000ms` | 拒任意 `Origin` 头、非 `POST /snapshot`、未知或读包期间并发失效的 token（`403`）；body 超 `512 KiB` 返 `413` 毁连接；畸形/越界包返 `400`；仅 `packet.sequence > session.sequence` 采纳并经 `plainStatus` 剥离 OSC/CSI ANSI 与非 `\t\n` 控制字符；跳过无变化心跳通知 |
| `pi-status-bridge-preferences` | `defineSettings`（`scope: "host"`, `version: 3`）；`hiddenKeys` / `pinnedKeys` / `actions` 各 `<= 128` | `{}` 解析为三空数组；`v1`/`v2` 自动迁移保留 `hiddenKeys` 与 `actions`、`pinnedKeys` 置 `[]`、丢弃 `v1` `labelLength`；过滤纯空白状态且 **`hiddenKeys` 优先于 `pinnedKeys`**；`action.key` 唯一，`command` 限 `<= 2,048` 字符且匹配单行 `/^\/[a-zA-Z0-9_.:-]+(?: [^\r\n\u0000]*)?$/` |
| `/命令` 展开守卫（`actions.ts`） | `zeonest.pi-status-bridge.expand` + 服务端 `busy: Set<agentId>` + 浮层共享 `lock` | 校验新鲜快照存在且 `command` 未变 → `agent.refresh()` 核验同工作区未归档 `pi` 会话处于 `idle`、无 `activeTurn` 与 `pendingPermissions` → `agent.commands()` 确认已加载且 `kind !== "skill"`（`0.22.1` 仍不区分扩展命令与提示词模板）→ 二次 `refresh()` 防 TOCTOU → `agent.send` |

### 界面与交互约束

- **会话级胶囊收敛与原位刷新**：汇总胶囊按状态与异常数展示 `Pi 状态 · N`（`Activity` 图标）、`Pi 状态 · N · M 异常` 或 `Pi 状态 · M 异常`（`TriangleAlert` 图标），常驻胶囊经 `pillLabel` 折叠空白且不做字符数截断；`StatusStore` 更新保留既有 `entry.id` 首次出现位置，新增或移除后重现项排末尾，仅标签或告警态变化时调 `registration.update`，正文变化不重建胶囊或已打开浮层。
- **Paseo `0.20.0` 原始有界 Popover 画布适配**：`StatusDetails` 不设不透明 `backgroundColor`（透明继承宿主弹层表面），根容器 `flex: 1, minHeight: 0`（宽屏 `width: 400`，compact 自适应底部面板），采用带底边框的固定顶栏 + 自管边距（宽屏 `14px` / compact `16px`）的内部 `<ScrollView>`，条目以细顶线分隔、全文 `selectable` 不限行数，操作按钮 `minHeight: 44` 并跨行共享互斥锁防连点。
- **配置页草稿与冲突保护**：`StatusBridgeSettings` 支持英文逗号 `,`、中文逗号 `，` 与换行分隔 key 列表，常态「恢复默认」仅将空默认值填入本地草稿不自动落盘，不渲染重复顶层大标题或嵌套外层 `ScrollView`。

### 公开测试接缝（Test Seams）

- **回环桥接与租约状态机接缝**：通过 `createBridge`（注入可控时钟与短 `leaseMs`）驱动真实本机 HTTP 请求验证鉴权、`Origin` 封禁、单调序号防复活、`16s` 租约隐藏/恢复、心跳去重与设置过滤。
- **真实 Node 子进程预加载与可选 Pi CLI 接缝**：通过 `child_process.spawn` 运行 `fake-pi.mjs`（及本机配置 `ZEONEST_TEST_PI_ENTRY` 或 `PATH` `pi` 时在隔离 `PI_CODING_AGENT_DIR` 下启动真实 Pi RPC）验证 `agent.open.before` 返回环境、`stdout.write` 全保真透传、分片 UTF-8、超长行首部快跳自愈、子进程/worker 凭据剥离、MCP 探测隔离及 `unref` 自然退出。
- **服务端契约与 esbuild 客户端宿主桩接缝**：通过 `server/{settings,rpc,index}`、`executeExpansion` 及 esbuild 内存编译客户端组件树验证同步预注册、Fail-Open 降级、双重 `refresh` 展开守卫、有界退避重连、原位顺序、`0.20.0` 浮层 `ScrollView` 边距与 `kit/client` 冲突保护（真实浏览器多视口像素排版在独立预览宿主 `~/.paseo-zeonest-preview` 实测）。

## 核心不变量

- **同步预注册与未启用/停机零业务逃逸**：`server/rpc.ts` 必须在读取壳开关前同步声明 `list`、`watch` 与 `expand`，未启用或停用后同步拒绝调用且零配置读取；功能停用或 `rpc.ts` cleanup 必须主动闭合所有活跃订阅并解绑惰性 `settings.subscribe`（验证：[server.test.ts](../tests/server.test.ts)）。
- **`agent.open.before` 返回新请求副本、精确作用域与 Fail-Open 容错**：仅对含 `workspaceId` 的交互式 `pi` 请求合并既有 `NODE_OPTIONS`（幂等去重自身 `--import`）并**显式返回新 `PluginSessionOpenRequest`**（跨 IPC 原地改副本无效）；非 `pi`、`history` 或无工作区请求原样跳过，文件准备/配置读取失败、信号中止或中途卸载必须回滚半开会话并保持 Pi 正常启动（验证：[preload.test.ts](../tests/preload.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **观察器原子防软链防篡改发布与并发幂等**：`observer-<hash>.mjs` 准备阶段必须经 `lstat` 拒绝符号链接目录与文件，以同目录排他临时文件硬链接原子收敛并发创建并校验全文一致，遇同名文件被篡改必须直接抛错绝不覆盖（验证：[server.test.ts](../tests/server.test.ts)）。
- **用户代码前凭据剥离与子进程/Worker/MCP 探测三重隔离**：观察器必须在应用代码执行前恢复原始 `NODE_OPTIONS` 并删净 4 个 `ZEONEST_PI_STATUS_*` 变量（确保子进程、嵌套 Pi 与 `worker_threads` 保留用户选项但零凭据继承，非 RPC 进程不改写 `stdout.write`），且在首个成功 `get_state` 响应前严禁向正式会话通道发包（验证：[preload.test.ts](../tests/preload.test.ts)）。
- **`process.stdout.write` 语义全保真与非阻塞自然退出**：观察器必须原样保留 `stdout.write` 的 receiver、重载参数、编码、回调引用、同步异常及 `false` 背压返回值，支持分片多字节 UTF-8；HTTP 超时/断连/`403` 停发不得污染 RPC 字节流，心跳计时器与套接字必须 `unref()` 绝不拖住已结束的 Pi 进程（验证：[preload.test.ts](../tests/preload.test.ts)）。
- **超长 RPC 行有界首部快跳、超限禁截断与按 Key 告警自愈**：超 `1,048,576` 字符的无关工具/通知输出（含载荷内嵌同名字段或 `statusKey` 落在前 `4,096` 字符外的自定义输出）必须零告警完整透传，超长 `get_state` 仍须完成握手；状态本身超限时必须隐藏旧文本并告警（**严禁静默截断充当全文**），无关 key 更新不得误消告警，待同一 `key` 发布有效状态或清除后自动撤销告警（验证：[preload.test.ts](../tests/preload.test.ts)）。
- **回环鉴权、`Origin` 封禁与单调序号防旧态复活**：HTTP 端点仅绑定 `127.0.0.1`，必须拒绝任意 `Origin` 头、错误令牌、重开轮换后的旧令牌与会话移除后令牌（`403`）以及畸形/超长文本载荷（`400`）；`packet.sequence <= session.sequence` 的迟到乱序包严禁复活已清除状态（验证：[bridge.test.ts](../tests/bridge.test.ts)）。
- **16 秒租约断流与订阅中断隐藏旧态及受控退避**：会话超 `16,000ms` 无有效快照或客户端 `watch` 订阅异常/关闭时，必须立即隐藏旧状态并在原胶囊入口转为明确告警（空闲同内容心跳跳过冗余推送）；客户端遇终态停止错误严禁重连死循环，瞬时错误须受限于有界指数退避并在 cleanup 时彻底取消（验证：[bridge.test.ts](../tests/bridge.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **展开命令双重 `refresh` 空闲门禁、禁 `skill` 与双端互斥锁**：`expand` 必须核验状态新鲜且命令映射未变，在 `agent.commands()`（拒绝未加载命令与 `kind === "skill"`）前后执行两次 `agent.refresh()` 确认同工作区未归档 `pi` 会话处于 `idle` 且无活跃轮次或待批权限，并由客户端跨行共享锁与服务端 `agentId` `busy` 锁双重防并发重入（验证：[server.test.ts](../tests/server.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **首次出现顺序原位刷新、按需常驻分流与全文无损复制**：条目更新必须保持首次出现顺序且正文变化零胶囊重建，常驻项脱离汇总、全常驻且无异常时不留空汇总胶囊，浮层全文 `selectable` 不截断且复制完整原文（验证：[ui.test.tsx](../tests/ui.test.tsx)）。
- **`v1`/`v2 → v3` 无损设置迁移、`hiddenKeys` 优先与 `kit/client` 实时联动**：`pi-status-bridge-preferences` 须无损迁移 `v1`/`v2` 至 `v3`（丢弃 `labelLength`）、保证 `hiddenKeys` 优先于 `pinnedKeys`、经 `kit/client` 拦截非法命令与过期 `revision` 冲突并保留草稿，保存后实时触发订阅推送（验证：[bridge.test.ts](../tests/bridge.test.ts)、[server.test.ts](../tests/server.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **Paseo `0.20.0` 原始有界 Popover 自管边距滚动与主题透明继承**：`StatusDetails` 严禁覆写不透明 `backgroundColor`，必须在宽屏（`400px`）与 compact 底部面板下自管内边距、固定顶栏、内部 `<ScrollView>` 及 `44px` 最小触控高度（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-15 | 采用 `key -> 单行 /命令` 显式映射 + 执行前双重 `refresh()` 空闲与命令加载校验来桥接 Pi 侧展开能力 | 否决自动捕获点击回调或通用桥接 `ctx.ui.custom()`（Pi `setStatus` 仅含 key/文本无回调协议，TUI 组件无跨端协议）；否决状态正文插值、shell 执行、任意命令 RPC 或打断运行中轮次 | 待 Paseo SDK 区分 Pi 扩展命令与提示词模板（`0.20.0`～`0.22.1` 仍同为 `kind: "command"`）并提供不触发模型轮次的原子扩展回调 API 后收紧校验 |
| 2026-11-16 | 弃用首版启动包装器与 `labelLength`（12–120 字符截断），改为 `agent.open.before` 返回新请求注入 `NODE_OPTIONS --import` 内容寻址观察器 + `get_state` 握手门禁，胶囊省略统一交 Paseo 布局 | 否决手动生成包装器并改 `agents.providers.pi.command`（侵入宿主配置、升级易失配且多一层子进程信号代理）；否决在 Pi 扩展内 patch `ctx.ui.setStatus`（晚于早加载扩展首帧且受 `/reload` UI 上下文替换影响）；否决原地改 `request.env` 不返回（跨 IPC 副本被丢弃）及插件侧双重字符截断 | 若 Paseo 内置 Pi provider 原生消费并向插件 SDK 暴露 `setStatus` 状态流，可整体退役预加载观察器与回环 HTTP |
| 2026-11-16 | 拆出 `server/rpc.ts` 在读取壳开关前同步预注册业务 RPC（后含 `watch` 订阅），未启用时由 `activeBridge()` 同步拒绝 | 否决在 `server/index.ts` 等待异步开关读取后再调 `server.handle`：宿主在同步入口返回瞬间即冻结方法目录，迟到注册会导致客户端报方法不存在 | 待 Paseo SDK 支持异步初始化阶段动态注册 RPC/订阅后随 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 统一重评 |
| 2026-11-16 | 观察器设 `1,048,576` 行缓冲上限，超长行仅拷贝解析前 `4,096` 字符内完整顶层路由字段，并对状态超限按 `key` 绑定自愈告警 | 否决无上限缓冲整行（大图片/工具结果易撑爆内存）或把所有超长 RPC 行一律记为不可恢复的粘滞桥接告警 | 无（内存有界与零误报底线） |
| 2026-11-16 | 默认按会话合并为单个 `Pi 状态 · N` 汇总胶囊，新增 `pinnedKeys`（`v3`）按需独立常驻、首次出现顺序原位刷新，并去除浮层双层白底 | 否决无条件每 key 一胶囊（Paseo 胶囊栏不换行不横滑，多插件状态会严重挤压所有胶囊）与按字典序重排条目造成跳动 | 待 Paseo 宿主为胶囊栏提供原生横向滚动或溢出折叠容器后再评估多胶囊默认策略 |
| 2026-11-26 | 保持功能内部显式校验 `provider === "pi"`，后配合 `feature.json` 三维度受控标签 `["对话展示", "Pi", "输入框胶囊"]` 标注生态归属 | 否决在 `feature.json` 增设 `providers` 由壳包装原生 Context 自动禁用非 Pi 逻辑：同宿主多 provider 会话常并存、服务端启动期无 `server.paseo` 且壳拦截无法覆盖所有扩展面，易致双端状态割裂 | 无（遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 极简壳边界） |
| 2026-12-05 | 配置页迁入 `kit/client`；新增 `watchStatuses`（`defineSubscription`）+ 惰性 `settings.subscribe` 实时推送，替代客户端 `1s` `listStatuses` 轮询 | 否决手写设置表单状态机（易漏判 `save()` 布尔返回值与 revision 冲突）及无活跃 Pi 会话时仍每秒空转的客户端定时轮询（保留 `listStatuses` 仅作契约兼容） | 无 |
| 2026-12-08 | 升级 Paseo `0.20.0` 时为 `StatusDetails` 补齐自管边距、固定顶栏与内部 `<ScrollView>`，并保留命令式 `addComposerPill` 与 `NODE_OPTIONS --import` 注入 | 否决强迁 `0.20.0` 声明式 `addComposerPillItem`：本功能本无 `agents.list` 目录轮询、仅维护单条全局 `watchStatuses` 订阅，且单会话需同时挂载汇总胶囊与多个 `pinned` 独立胶囊，而 `ComposerPillProps` 无多实例标识与独立浮层锚点；同时 `0.20.0` `wrap` 仅限 `launchWrap: true` provider，不替代 `--import` | 待 `addComposerPillItem` 原生支持单贡献按动态 key 列表渲染多枚独立锚点胶囊后再重评 |
