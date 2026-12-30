---
feature: pi-status-bridge
status: active
sdkBaseline: 0.22.1
updated: 2026-12-30
---

# Pi 状态桥接 规格契约

## 领域术语与边界

### 核心术语

- **内容寻址预加载观察器（`observer-<hash>.mjs`）**：由服务端 bundle 内嵌模板结合 `shared/protocol.ts` 唯一常量源生成的独立 ESM 模块（仅用 Node 内建 `node:http`、`node:string_decoder`、`node:worker_threads`），按 SHA-256 前 `16` 位十六进制哈希原子发布至 `~/.zeonest/pi-status-bridge/observer-<hash>.mjs`；经 `NODE_OPTIONS --import` 早于 Pi `takeOverStdout()` 介入，旁路观测 stdout 中 `extension_ui_request` 的 `setStatus` 与字符串数组版 `setWidget`。
- **双源条目模型（`status` vs `widget`）**：统一桥接 Pi RPC 的两类 Fire-and-Forget 持久状态帧——`setStatus`（`kind: "status"`）与字符串数组版 `setWidget`（`kind: "widget"`，默认 `placement: "aboveEditor"`，Pi RPC 本体已过滤 TUI 组件工厂）；以 `(kind, key)` 隔离存储防同名碰撞，并记录单条内容变更时间戳 `updatedAt`。
- **真实会话门禁（`sessionReady`）**：观察器启动期先在内存缓冲状态与小组件，**仅在观测到明确的真实会话 RPC 成功响应**（`type: "response", success: true` 且 `command` 为 `get_state` / `prompt` / `new_session` / `switch_session`，绝不采信无请求归属的 `message_start` 等会话事件或 `get_commands`）后开闸并立即触发首推，彻底隔离仅请求 `get_commands` 的临时 MCP 能力探测进程。
- **单向双阶段租约与幽灵会话回收（`Bridge`）**：每场会话维护显式状态机：`starting`（`30,000ms` 冷启动宽限期）→ `probing`（可选宿主存活探针）→ `unconnected`（未连接告警）；首个更高序号包可从上述任一状态跃迁至 `connected`（`16,000ms` 稳态租约）→ `disconnected`（可随新包恢复）。`snapshot()` 严格只读不修改状态；定时器在存在活跃会话时运行（`.unref()`）不依赖订阅者数量；异步探针返回时核验运行世代、当前 Session 对象引用与 `probing` 态，仅当宿主明确返回非存活（`false`，如启动被他插件否决）时回收，探针异常按未知保留告警。
- **有界首部快跳与按 `(kind, key)` 独立告警自愈**：单行缓冲上限 `1,048,576` 字符，超长行经 `Buffer.from` 独立拷贝前 `4,096` 字符解析完整顶层路由字段（支持 `statusKey` 与 Pi `1.12.0` 先序输出的 `widgetKey`，首部无 key 不猜测）；观察器按 `(kind, key)` 独立追踪告警（上限 `16` 条，第 `17` 条起折叠入 `limit:overflow`），同 `(kind, key)` 有效更新或清除（含 `widgetLines` 缺失/`undefined`/`null`/`[]`）后精准撤销，总序列化预算（`500,000 B`）覆盖含告警在内的完整请求体。
- **深模块运行时（`StatusBridgeRuntime`）**：单一服务端协调器替代旧版碎片化全局单例，统一托管 `PluginSettings` 缓存（仅在连续监听期间可信，最后解绑立即失效缓存；首次监听先挂订阅再读并受来源世代与事件序号双重保护；无监听的独立 RPC 重新读取；区分宿主 `invalid` 降级与瞬态读取异常）、激活世代守卫、会话互斥锁与 `Bridge` 引用。

### 职责范围（Scope）

- 在 `agent.open.before` 为非后台、含 `workspaceId` 的交互式 `pi` RPC 会话无侵入注入观察器，经回环 HTTP、`zeonest.pi-status-bridge.watch` 实时订阅与 `addComposerPill` 呈现汇总/常驻胶囊及 `0.20.0+` 有界滚动浮层（全文查看、多条长文折叠展开、无损复制、原位常驻/隐藏/撤销/恢复隐藏、直达配置、显式空闲重连会话及显式调用映射 `/命令`）。
- 通过原生宿主设置 `pi-status-bridge-preferences`（`scope: "host"`, `version: 4`）管理 `includeWidgets`、结构化 `hiddenKeys` / `pinnedKeys` 与 `actions`，配置页控件置顶并提供已发现 Key 快捷点选与订阅重连入口，保存实时推送免重载生效。

### 非目标（Non-Goals）

- 不生成启动包装器，不修改 `agents.providers.pi.command`、daemon 配置、Pi 本体或扩展源码；不拦截 `fs.writeSync(1)`、原生 fd 直写或非 Node 可执行文件。
- 不拦截非 `pi` provider、`history` 会话、`background: true` 后台助手或无 `workspaceId` 会话；不对已运行进程热补注入，亦不在停用/重载时终止用户 Pi 进程。
- 不接管 `select` / `confirm` / `input` / `editor` 对话框或 `ctx.ui.custom()` / `setFooter` / TUI 组件工厂版 `setWidget`；不从历史恢复旧状态，不将状态正文落盘或外发。
- 不执行 shell、不将状态正文插值拼入 `/命令`、不提供任意命令 RPC，不自动重载或排队打断运行中会话；明确披露 Paseo `0.22.1` 尚无跨客户端原子 idle-only 前置条件，故 `expand` 与 `reconnect` 均为显式用户操作 + 尽力空闲校验（拒 `running`/`activeTurn`/`nextTurnPending`/`pendingPermissions`）+ 本插件单会话互斥锁。

## 运行端与宿主契约

### 分端入口与生命周期分层

| 模块入口 | 注册项与核心职责 | 未启用 / 异常态边界 | Teardown / Cleanup 语义 |
| --- | --- | --- | --- |
| `shared/protocol.ts` | 全部容量、超时、环境变量与协议常量唯一真相源 | 纯常量与校验辅助，零端依赖 | 无运行时状态 |
| `server/settings.ts` + `runtime.ts` | 遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 同步注册 `preferences`（`v4`）并绑定 `StatusBridgeRuntime`；连续监听期缓存最新配置，最后解绑废弃缓存；宿主 `invalid` 态降级默认偏好并附 `preferences_invalid` 告警不掐断实时流（读取异常与 `invalid` 区分） | 关闭态可读写配置；零文件准备、零端口监听、零设置类自定义 RPC | 解绑设置句柄与上游 `settings.subscribe`，清空缓存 |
| `server/rpc.ts` | 遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 同步预注册 `list`、`watch`、`expand`、`reconnect`；`watch` 建连即推首帧，后续 `50ms` 防抖合批与序列化去重 | 经 `runtime.requireActive()` 同步拒绝未启用/已停止调用（零配置读取与业务 IO）；`invalid` 配置放行 `watch`/`list` 降级推送但拒 `expand` | 置 `closed = true`，主动以已停止错误闭合全部活跃订阅并解绑监听 |
| `server/index.ts` | 激活 `Bridge`、挂载 `agent.open.before` / `close.after` / `archive.after`，注入宿主存活探针，规范拼接无前导空格 `NODE_OPTIONS` 并显式返回新请求对象 | 仅处理非 `background` 且含 `workspaceId` 的交互式 `pi` 请求；异常/中止回滚半开会话并 Fail-Open 放行 Pi | 置 `stopped = true`，逆序注销 hooks 与激活态，清空令牌/锁并 `closeAllConnections()` 关闭 HTTP |
| `client/index.ts` + `runtime.tsx` + `store.ts` | 单实例维持一条 `watchStatuses` 订阅，维护条目、隐藏摘要、独立 ID 多告警、跨浮层 `undoHide` 与连接态/手动重连出口，按会话协调主题着色汇总胶囊与常驻胶囊原位 `update` | 仅剩活跃隐藏项时保留可恢复锚点胶囊防丢失撤销/恢复入口；订阅异常隐藏旧态并保留手动重连（浮层 + 设置页无会话兜底）；终态停止不重连，瞬时错误 `1s → 30s`（最多 `8` 次）退避 | 取消重连定时器、`AbortController.abort()`、释放订阅、移除全部胶囊、重置连接态并清空 store |
| `client/settings.tsx` + `settings-page.tsx` | 注册 `pi-status-bridge-settings`，复用 `kit/client` 控件置顶布局、结构化数组 key 芯片（无损承载含逗号/空格合法 key）、已发现 Key 快捷点选与订阅重连条 | 关闭态可手工编辑；过期 `revision` 锁保存，`invalid` 态可显式重置默认 | 无后台常驻副作用，随宿主设置页自然卸载 |

### 公开 RPC、实时订阅与数据结构契约

- **`zeonest.pi-status-bridge.watch`（`defineSubscription`）** / **`list`（`defineRpc`）**：输出 `BridgeSnapshot`：
  - `statuses`：当前可见条目 `{ agentId, workspaceId, kind, key, text, placement?, updatedAt, command, pinned }`；
  - `hiddenStatuses`：当前会话活跃隐藏项轻量摘要 `{ agentId, workspaceId, kind, key, preview, updatedAt }`（`preview <= 120` 字符，不回传隐藏全文）；
  - `warnings`：结构化告警 `{ id, agentId, workspaceId, code, key, message }`（`code`: `channel_unconnected | channel_disconnected | status_limit | preferences_invalid | subscription_error`，独立 `id` 彻底杜绝多告警覆盖）；
  - `discoveredKeys`：本周期内存态有界（`<= 128` LRU，`close()` 清空）已观测目录 `{ key, kind, sampleText, lastSeenAt, activeSessions }`；`sampleText <= 120` 字符，**隐藏 key 与已禁用 widget 的 `sampleText` 固定返回 `""`**，`lastSeenAt` 仅随内容或活跃会话集合变化更新（绝不因相同心跳刷新破坏去重）。
- **`zeonest.pi-status-bridge.expand`（`defineRpc`）**：输入 `{ agentId, key, command, kind? }`（新客户端必传 `kind`，缺省仅兼容解释为 `"status"` 绝不跨类型任选）；受按 `agentId` `busy` 锁、有效配置、精确 `(kind, key)` 新鲜可见条目、`agent.commands()`（拒未加载与 `skill`）及发送前二次复核（运行世代、Session 引用、最新有效偏好、精确条目未变且会话仍 `idle` 无 `activeTurn`/`nextTurnPending`/`pendingPermissions`）保护后调用 `agent.send(command)`。
- **`zeonest.pi-status-bridge.reconnect`（`defineRpc`）**：输入 `{ agentId, workspaceId }`；与 `expand` 共用按 `agentId` `busy` 锁，仅允许当前同工作区、确属桥接通道且仍处于 `channel_unconnected` / `channel_disconnected` 的 Session，经 `agent.refresh()` 后再次核验运行世代、Session 引用、仍处断连态及空闲条件（含 `!nextTurnPending`），放行后调用 `agent.reload()` 并返回「已触发重连，等待观察器连接」（不提前宣称已连通）。

### 观察器、回环通道与设置协议

| 协议 / 状态载体 | 精确常量与容量上限（唯一源：`shared/protocol.ts`） | 校验、容错与生命周期规则 |
| --- | --- | --- |
| 观察器发布与环境净化 | `~/.zeonest/pi-status-bridge/observer-<16hex>.mjs`（目录 `0o700`、文件 `0o600`）；`ZEONEST_PI_STATUS_{URL,TOKEN,PRELOAD,BASE_NODE_OPTIONS}` | `lstat` 拒软链、`wx` 临时文件 `link()` 原子发布并全文验真防篡改、返回 `realpath`；无前导空格规范拼接且空/非空 `base` 连续注入均幂等去重；用户代码前恢复原 `NODE_OPTIONS` 并删净 4 变量，仅主线程 `--mode rpc\|rpc-ui` 挂载 |
| `stdout.write` 旁路与状态/小组件容量 | 行上限 `1,048,576`、首部 `4,096`；每会话 `<= 128` 条、`key` `1..256`、`text <= 65,536`（含换行）、widget `<= 512` 行、整包 `<= 500,000 B`、告警 `<= 16` | `Reflect.apply` 原样透传后以 `StringDecoder("utf8")` 解码并按 LF 切帧（剥离可选尾 `\r`，不切 `U+2028/2029`）；超限隐藏旧值并按 `(kind, key)` 独立告警（超 15 条折入 `limit:overflow`，绝不静默截断）；整包字节检查防触发 HTTP `413` |
| 回环 HTTP 与双阶段租约 | `POST http://127.0.0.1:<port>/snapshot`；`256-bit` token；body `<= 512 KiB`；冷启动 `30,000ms` / 稳态 `16,000ms`；`200ms` 脏合批 / `5,000ms` 心跳 | 拒 `Origin`、非 `POST /snapshot`、失效/未知 token（`403`）、超限体（`413`）、畸形包（`400`）；`sequence > session.sequence` 防旧态复活；`plainStatus` 归一化 `\r` 并剥离 OSC/CSI/2 字节 ESC/C1 与 C0 控制符；未变正文保留原 `updatedAt`，空闲同内容心跳免推送 |
| `pi-status-bridge-preferences` | `scope: "host"`, `version: 4`；`includeWidgets: true`；`hiddenKeys` / `pinnedKeys` / `actions` 各 `<= 128` | `{}` 解析为 `{ includeWidgets: true, hiddenKeys: [], pinnedKeys: [], actions: [] }`；无损迁移 `v1`/`v2`/`v3 → v4`；全中文校验提示；`hiddenKeys` 优先于 `pinnedKeys`；原位隐藏不删 `pinnedKeys`（恢复保留原常驻），原位常驻自动移出 `hiddenKeys` |

### 界面与交互约束

- **胶囊视觉与稳定性**：汇总胶囊保持稳定紧凑文案（`Pi 状态 · N` / `Pi 状态 · N · M 异常` / `Pi 状态 · M 异常` / 仅剩活跃隐藏项时 `Pi 状态 · N 已隐藏` 静音锚点），经主题着色 `PluginButtonIcon` 区分告警态（`statusWarning`）、静音隐藏态（`EyeOff`）与常态（`Activity`），`title` 保持简短摘要（兼顾桌面提示与 compact 底部面板标题栏，不在 compact 重复主标题）；常驻胶囊取首非空行并按码点限宽 `36` 字符（`…`）防挤爆胶囊栏，`title` 为 `Pi 状态/Pi 小组件 · <key>`；正文变更零重建胶囊。
- **Paseo `0.20.0+` 原始有界 Popover 画布与原位管理**：`StatusDetails` 根容器与 `<ScrollView>` 零不透明 `backgroundColor`（透明继承画布，宽屏 `400px` / compact 自适应），顶栏含图标、摘要与 `openSettings` 快捷按钮；条目卡分栏展示 `key`、类型徽标（`小组件`/`常驻`/`异常`）、相对更新时间与紧凑操作（桌面 `minHeight: 30` / compact `44`）：原位常驻/隐藏（直连 `useSettings`，仅 `ready && !saving` 时携所见 `revision` 写整文档，校验 `save()` 返回 `true` 才示成功与写入 `StatusStore` 跨浮层 `undoHide`，撤销基于最新配置仅逆转目标 key 隐藏态；冲突提示重读不盲重试）、无损复制（1.8s 瞬态反馈、与展开锁解耦）、多条长文（>8 行）折叠展开及展开命令条；告警卡按 `code` 提供「空闲时重连会话 / 重新连接订阅 / 打开配置修复」；有隐藏项时底栏呈现可展开「已隐藏 N 项」一键恢复抽屉。
- **配置页无损数组草稿与控件前置**：首屏直达小组件开关、已发现 Key 快捷点选区、结构化数组芯片列表（逗号/空格 key 往返零破坏，手输框单独支持 `,`/`，`/`\n` 批量新增并自动去重与重叠提示）、展开命令映射、`SettingsActionBar` 及无会话兜底的订阅重连条；不重复大标题或嵌套外层 `ScrollView`。

### 公开测试接缝（Test Seams）

- **协议、设置迁移与回环状态机接缝**：通过 `shared/{protocol,settings,text}` 与 `createBridge` 验证 `v1–v3 → v4` 迁移、中文校验、`plainStatus`、`pillLabel`、双阶段租约与只读 `snapshot()`、可控 Promise 异步探针竞态、`(kind, key)` 隔离、`discoveredKeys` 隐私与心跳去重。
- **真实 Node 子进程与可选真实 Pi CLI 接缝**：通过 `spawn` 驱动 `fake-pi.mjs` 与真实 Pi RPC 验证 `setStatus`+`setWidget`、多 key 独立告警及 `limit:overflow`、严格 RPC 响应 `sessionReady`（含启动期 `message_start` 探测隔离）、CRLF 帧、首部快跳、凭据剥离与 `unref` 退出。
- **服务端运行时、动作守卫与 esbuild 客户端桩接缝**：通过 `server/{settings,rpc,index,actions}`、根 `tests/tooling.test.ts` 与 esbuild 客户端组件验证配置空窗失效与 `invalid` 降级、跳过 `background`、空 `base` 幂等 `NODE_OPTIONS`、`expand`/`reconnect` 异步复核与 `nextTurnPending` 拦截、多告警不撞 ID、隐藏末项保留锚点与跨浮层撤销、并发 `save()` 返回值处理、逗号 key 无损往返及设置页订阅重连（多视口明暗像素排布在独立预览宿主实测）。

## 核心不变量

- **同步预注册、连续监听缓存语义与配置损坏优雅降级**：`server/rpc.ts` 同步声明 `list`、`watch`、`expand`、`reconnect`，未启用或停用后同步拒绝且零业务 IO；`StatusBridgeRuntime` 仅在连续订阅期缓存配置（末订阅退出即废弃缓存，首订阅先挂监听再读并受世代与序号双重守卫，无监听独立调用重读），宿主 `invalid` 态降级默认偏好并附 `preferences_invalid` 告警不掐断订阅，同时 `expand` 拒绝执行（验证：[server.test.ts](../tests/server.test.ts)、[tooling.test.ts](../../../tests/tooling.test.ts)）。
- **`agent.open.before` 返回新副本、跳过后台会话、空 `base` 幂等注入与 Fail-Open**：仅处理非 `background` 且含 `workspaceId` 的交互式 `pi` 请求，无前导空格规范拼接并在空/非空 `base` 下连续注入幂等去重自身 `--import`，返回新请求对象；异常/中止/停机回滚半开会话并放行 Pi（验证：[preload.test.ts](../tests/preload.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **观察器防软链防篡改发布与严格 RPC 响应握手隔离**：`observer-<hash>.mjs` 经 `lstat` 拒软链、`wx` + `link()` 原子发布并全文验真；用户代码前恢复原 `NODE_OPTIONS` 并删净 4 变量隔离嵌套子进程与 worker；仅在真实会话 RPC 成功响应开闸（绝不因启动期 `message_start` 或 `get_commands` 误放行 MCP 探测进程）（验证：[preload.test.ts](../tests/preload.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **`stdout.write` 全保真、`setStatus`/`setWidget` 隔离、按 Key 独立告警与整包预算**：零篡改透传 `stdout.write` 参数/回调/异常/背压，按 LF（去可选 `\r`）切帧与 `unref` 退出；超长无关行零告警透传，状态/小组件超限隐藏旧值并按 `(kind, key)` 独立记录与精准撤销（超 15 条折入 `limit:overflow`），`500,000 B` 预算覆盖含告警整包防 HTTP `413`（验证：[preload.test.ts](../tests/preload.test.ts)、[bridge.test.ts](../tests/bridge.test.ts)）。
- **回环鉴权、只读快照、单向双阶段租约与竞态安全幽灵回收**：仅监听 `127.0.0.1`，拒 `Origin`/无效令牌（`403`）与超限/畸形包（`413`/`400`），`sequence` 防旧态复活、`updatedAt` 随正文变化保留；`snapshot()` 严格只读，冷启动 `30s` 异步探针返回前核验运行世代、Session 引用与 `probing` 态，仅确认非存活时回收，探针异常绝不误删；`discoveredKeys` 对隐藏项与禁用 widget 隐藏样本且不随相同心跳刷新时间（验证：[bridge.test.ts](../tests/bridge.test.ts)、[server.test.ts](../tests/server.test.ts)）。
- **展开命令与空闲重连双检守卫（含 `nextTurnPending` 与断连归属）**：两动作共用按 `agentId` `busy` 锁并拒 `running`/`activeTurn`/`nextTurnPending`/`pendingPermissions`；`expand` 缺省 `kind` 仅解释为 `"status"` 并在发送前复核运行世代、Session 引用、有效偏好与精确 `(kind, key)` 条目命令未变；`reconnect` 仅允许同工作区确属桥接且仍处断连态的 Session，刷新后二次复核仍断连且空闲才调用 `agent.reload()`（验证：[server.test.ts](../tests/server.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **多告警独立 ID、隐藏末项保锚点、跨浮层撤销与全场景手动重连**：`StatusStore` 为每条告警分配独立 ID 绝不覆盖丢弃，保持条目首次出现顺序且正文变更零重建；仅剩活跃隐藏项时保留静音锚点胶囊且 `undoHide` 驻留 store 跨浮层可用；订阅断连/耗尽退避后于浮层与配置页均提供可重置退避的手动重连出口（验证：[bridge.test.ts](../tests/bridge.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **有界 Popover 透明继承、原生设置并发安全写回与无损数组草稿 `v1–v3 → v4`**：`StatusDetails` 根与 `<ScrollView>` 零不透明底色并自管边距滚动，原位常驻/隐藏/撤销仅在 `ready && !saving` 携所见 `revision` 校验 `save()` 布尔返回（冲突提示重读不盲重试，隐藏保留 `pinnedKeys`，撤销基于最新值仅逆转隐藏）；配置页以结构化数组承载已存与快捷点选 key（含逗号/空格往返无损），无损迁移 `v1`/`v2`/`v3 → v4` 并经 `kit/client` 保护未保存草稿（验证：[bridge.test.ts](../tests/bridge.test.ts)、[server.test.ts](../tests/server.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 经 `agent.open.before` 返回新请求注入 `NODE_OPTIONS --import` 内容寻址观察器，配合 `server/rpc.ts` 同步预注册与 `1,048,576`/`4,096` 有界首部快跳 | 否决启动包装器改 `providers.pi.command`（侵入宿主且增加信号代理）、否决异步注册 RPC（0.22.1 目录快照已冻结）、否决无上限行缓冲（大图片撑爆内存） | Paseo 内置 Pi provider 原生消费并暴露状态/小组件流，或 SDK 支持动态 RPC 目录后重评 |
| 2026-12-08 | 保持命令式 `addComposerPill`（配合单条全局 `watchStatuses` 订阅）与 `0.20.0+` 自管边距/滚动 Popover | 否决强迁 `addComposerPillItem`：`ComposerPillProps` 尚无单贡献动态多锚点能力，无法同时承载汇总胶囊与多个独立常驻胶囊 | 待 `addComposerPillItem` 支持单贡献渲染多枚独立锚点胶囊后重评 |
| 2026-12-30 | 一等支持 Pi RPC 字符串数组版 `setWidget`（`includeWidgets` 默认开启、`v4` 迁移），以 `(kind, key)` 隔离，合并为深模块 `StatusBridgeRuntime`（仅连续监听期缓存），抽 `shared/protocol.ts` 唯一常量源；`sessionReady` 严格只认真实会话 RPC 成功响应 | 否决继续忽略 `setWidget`（真实扩展广泛使用且 Pi RPC 已过滤 TUI 工厂）；否决将 `message_start` 等事件纳入 `sessionReady`（扩展 `session_start` 调 `pi.sendMessage` 会让 MCP 探测进程抢占首包）；否决在 `invalid` 配置时抛错掐断订阅 | 若 Pi RPC 协议新增需双向响应的组件类型再另行评估 |
| 2026-12-30 | 弹窗直连原生 `useSettings` 实现原位常驻/隐藏/撤销/已隐藏抽屉与 `openSettings` 直达（仅剩隐藏项保静音锚点，配置页用结构化数组防逗号 key 破坏）；新增 `reconnect` 显式重连 RPC（归属+断连+含 `nextTurnPending` 尽力空闲双检）；双阶段租约 + Session 引用核验的幽灵回收；常驻胶囊限首行 `36` 字符 | 否决新增服务端偏好写 RPC（破坏原生 `useSettings` 乐观锁与 ADR-0003）；否决逗号拼接现有 key 列表（破坏合法含逗号 key）；否决宣称 0.22.1 具备跨客户端原子不打断保证（SDK 无条件式 idle-only 执行接口）；否决常驻胶囊塞入整段多行正文撑爆胶囊栏 | 待 Paseo SDK 提供条件式 `idle-only` `send`/`reload` 或胶囊栏原生横滑后再重评 |
