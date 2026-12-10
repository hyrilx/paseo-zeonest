---
feature: pi-status-bridge
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# Pi 状态桥接 规格契约

## 领域术语与边界

### 核心术语

- **预加载观察器（Preload Observer）**：内嵌于 `server/preload-source.ts`、以内容寻址原子发布至 `~/.zeonest/pi-status-bridge/observer-<sha256前16位>.mjs` 的纯 Node 内建 ESM 脚本，借由 `agent.open.before` 追加 `NODE_OPTIONS --import` 在 Pi 接管 `stdout` 前挂载。
- **单桥接回环通道与会话隔离令牌**：整个桥接实例惰性绑定单个 `127.0.0.1:0` 随机端口 `/snapshot` 端点；各交互式 Pi 会话分配独立 256-bit 随机 bearer token（重开/关闭/归档即轮换或失效）与单调递增 `sequence`（初始 `-1`），实现多会话隔离与防乱序复活。
- **首部路由快跳（Header-Only Fast-Skip）**：完整 RPC 行解析缓冲上限为 `1,048,576` 字符；超限行仅复制前 `4,096` 字符进入跳过态，在顶层 `depth === 1` 截断闭合解析路由字段，从而透传无关超长工具/图片输出、保留超长 `get_state` 握手并识别超长 `setStatus` 告警。
- **会话级汇总与常驻分流**：每个会话的未常驻状态与桥接告警默认聚合为单枚「`Pi 状态 · N`」胶囊；经 `pinnedKeys` 指定的少量状态以独立胶囊展示规范化正文，与 `hiddenKeys` 重叠时隐藏严格优先。

### 职责范围（Scope）

- 无侵入捕获内置 `provider === "pi"` 交互式会话（含 `workspaceId`）中 Pi 插件发布的原生 `ctx.ui.setStatus(key, text)`，经本地回环 HTTP 上报服务端内存，再通过原生 `defineSubscription` 实时推送到客户端输入框胶囊与 Popover。
- 提供 host 级显示与展开配置（`pi-status-bridge-preferences`），支持隐藏、常驻，以及将特定 key 显式映射至可信 Pi 插件 `/命令` 并在双重校验后执行。

### 非目标（Non-Goals）

- 不修改 `agents.providers.pi.command`、不启动外部包装器子进程、不安装额外 Pi 扩展、不修改 daemon 配置或重启 daemon。
- 不拦截非 `pi` provider（含自定义 `extends: pi` profile、ACP、Pi TUI）、`purpose: "history"` 或无 `workspaceId` 的会话。
- 不桥接 `setFooter`、`setWidget`、`ctx.ui.custom()` 或终端快捷键；普通 `select/confirm/input/editor` 与通知交由 Paseo 内置 Pi provider 处理。
- 不从会话历史恢复状态，不主动取消/排队/中断运行中的 agent，不提供任意命令执行 RPC 或 shell 插值；本机制为本地可信插件隔离，非抵御同机同用户恶意进程的安全沙箱。

## 运行端与宿主契约

### 分端入口与生命周期

- **服务端三入口切分**（衔接 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) 与 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)）：
  - `server/settings.ts` + `server/configuration.ts`（关闭态常驻）：注册 `pi-status-bridge-preferences`，以惰性上游挂载封装 `settings.subscribe`（仅当存在订阅者时挂载，归零即解绑）。
  - `server/rpc.ts`（同步预注册）：同步声明 `zeonest.pi-status-bridge.list`、`zeonest.pi-status-bridge.expand` 与实时订阅 `zeonest.pi-status-bridge.watch`；未启用、启动失败或停止后立即同步抛错拒绝，零业务 IO。`watch` 建连即推初态，后续按 `50ms` 防抖合批与 `JSON.stringify` 去重推送，并同步响应 `bridge.subscribe` 与 `settings.subscribe`；`signal` 中止、异步 `push` 异常或功能停止时经幂等 `finish()` 释放定时器并主动结束活跃订阅。
  - `server/index.ts`（启用后激活）：创建 `Bridge` 与按 `agentId` 互斥的 `busy` 锁，挂接 `agent.open.before`、`agent.close.after`、`agent.archive.after`，通过 `server/activation.ts` 激活单实例；任一步失败回滚全部句柄。cleanup 逆序解绑、关闭 HTTP 监听、清空令牌与状态并通知活跃订阅断开，绝不杀死运行中的 Pi 进程。
- **`agent.open.before` 与预加载隔离协议**：
  - 必须返回包含新 `env` 的完整请求副本（Paseo 对入参做深拷贝，原地修改而不返回会静默失效）；`NODE_OPTIONS` 继承优先级为 `request.env.NODE_OPTIONS` > `providers.pi.env.NODE_OPTIONS` > `process.env.NODE_OPTIONS`；准备或 hook 异常时仅移除该会话并写脱敏日志，绝不阻断 Pi 启动。
  - 预加载脚本在用户代码前核验 `ZEONEST_PI_STATUS_PRELOAD === import.meta.url`，立即按 `ZEONEST_PI_STATUS_BASE_NODE_OPTIONS` 恢复原 `NODE_OPTIONS` 并删除全部 4 个 `ZEONEST_PI_STATUS_*` 通道变量，确保子进程/嵌套 Pi/worker 不继承；仅在主线程且 `--mode rpc|rpc-ui` 时挂载。
  - **首个 `get_state` 成功响应前缓发**：启动期状态先在内存收集，待收到 `{ type: "response", command: "get_state", success: true }` 后才开启 HTTP 上报，彻底隔离仅请求 `get_commands` 的 MCP 探测进程。
  - **`stdout.write` 透传与非阻滞传输**：`Reflect.apply(originalWrite, this, args)` 完整保留 receiver、参数/回调引用、编码、同步异常与背压布尔返回值，随后经 `StringDecoder('utf8')` 仅解析成功写出数据；`200ms` 定时合批（`unref`）+ 每 `5s` 心跳 + `2s` 请求超时（`agent: false`、`socket.unref()`）；退避失败满 `16s` 或收 `403/410` 立即停传。
- **客户端入口（`client/index.ts` + `client/runtime.tsx` + `client/store.ts`）**：维护单条全局 `watchStatuses` 订阅与命令式 `addComposerPill` 注册表；`store.ts` 按首次出现顺序原位更新行（新增或移除重现追加末尾），正文变更不重建胶囊或弹层；订阅异常断开时按 `generation` 隐藏已知会话旧状态并展示「状态桥接」告警，非终态错误执行 `1s→30s`（上限 `8` 次）受控指数退避重连，终态错误（停用/停止）不重连；cleanup 中止 `AbortController`、取消定时器并移除全部胶囊。

### 状态、协议边界与安全约束

| 边界项 | 精确约束 |
| --- | --- |
| 观察器原子发布 | 目录 `0o700` + `lstat` 禁软链；`wx`/`0o600` 临时文件 + `link()` 原子发布 + `lstat` 核验普通文件 + 全文字节比对（被篡改直接报错拒不覆写）+ `realpath` 返回 |
| HTTP 接入与限流 | 仅监听 `127.0.0.1:0`，仅接受 `POST /snapshot`、无 `Origin` 头、合法 Bearer token（读体前后双检）；body 上限 `524,288` 字节（超限 `413`），超时 `5s` |
| 状态与租约上限 | 每会话 `<= 128` 项、`key <= 256` 字符、`text <= 65,536` 字符、序列化总载荷 `<= 500,000` 字节（超限跳过并告警，绝不截断充当全文）；`LEASE_MS = 16,000ms` 断流隐藏旧状态并告警；剥离 ANSI OSC/CSI 与控制字符保留 `\t`/`\n` |
| 配置与迁移 | `pi-status-bridge-preferences`（`scope: "host"`, `version: 3`），`{}` 解析为三空数组；`v1`/`v2` 自动迁移保留 `hiddenKeys`/`actions`、`pinnedKeys` 置 `[]` 并丢弃 v1 `labelLength`；三列表各上限 `128` 项，`actions` 禁止重复 key，命令须匹配单行 `/命令` 正则（`<= 2,048` 字符，支持 `/cmd:1` 重名后缀） |
| `/命令` 展开校验 | 严格按「核对快照与命令一致 → `refresh`（校验 `pi`/工作区/未归档/`idle`/无 `activeTurn`/无待批权限）→ `commands()`（匹配命令名且 `kind !== "skill"`）→ 二次 `refresh` → `send`」执行；客户端 Popover 跨条目串行动作锁 + 服务端按 `agentId` 的 `busy` 锁防并发；`0.20.0` `AgentSlashCommandSchema` 仍仅区分 `command`/`skill`，无法分辨扩展命令与提示词模板，须由用户仅映射可信插件命令 |

### 界面与交互约束

- **Popover 画布适配（Paseo `0.20.0`）**：`client/details.tsx` 外层采用 `flex: 1, minHeight: 0`（桌面宽 `400px`、compact 自适应），不绘制不透明背景色以继承宿主画布，固定发丝线顶栏与内部 `<ScrollView>`（来自 `@getpaseo/plugin/client/ui`）承载正文，文本可选无截断，动作按钮高度 `>= 44px`，状态变更走 `accessibilityLiveRegion="polite"`。
- **配置页**：`client/settings-page.tsx` 复用 `kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`），支持逗号/换行输入 key 列表、动态展开映射表、草稿校验、远端 revision 冲突保护与非破坏性恢复默认。

### 公开测试接缝（Test Seams）

- **桥接协议与状态机接缝**：经 `Bridge` 与 `shared/{settings,text}` 验证鉴权、`Origin`、单调序号、16s 租约、订阅去重、配置迁移与 ANSI 清洗。
- **服务端契约与真实 Node 预加载接缝**：经 `server/{settings,rpc,index,preload,actions}` 验证同步预注册、原子发布与防软链、`agent.open.before` 返回副本语义及 `/命令` 双重校验；经 `tests/preload.test.ts` 拉起真实 Node 子进程（及可选本机真实 Pi CLI 扩展夹具）验证 `stdout.write` 透传、分片 UTF-8、超长行首部快跳、子进程/worker/MCP 探测隔离。
- **客户端订阅与 UI 接缝**：经 `startPiStatusBridge`、`PiStatusDetails` 与 `PiStatusBridgeSettings` 验证单全局订阅、原位更新、退避重连、跨条目动作锁与 `kit/client` 冲突保护（真实宿主宽屏/compact 与明暗视觉由独立预览宿主验收）。

## 核心不变量

- **同步预注册与停用零副作用守卫**：`listStatuses`、`watchStatuses`、`expandStatus` 必须在 `server/rpc.ts` 同步声明；未启用、启动失败或停止后同步拒绝调用与订阅；`watchStatuses` 遇 `signal` 中止、异步 `push` 失败或插件停用时必须主动结束并零泄漏解绑；`server/settings.ts` 关闭态保持配置可用（验证：[server.test.ts](../tests/server.test.ts)）。
- **`agent.open.before` 返回副本与非目标零侵入**：仅对内置 `pi` 的交互式含工作区会话返回携带新 `env` 的完整请求副本并按优先级保留既有 `NODE_OPTIONS`；准备失败、信号中止或非目标会话不得阻断 Pi 打开（验证：[server.test.ts](../tests/server.test.ts)、[preload.test.ts](../tests/preload.test.ts)）。
- **观察器内容寻址原子发布与防篡改/防软链**：并发准备 `~/.zeonest/pi-status-bridge/observer-<hash>.mjs` 必须幂等且 `0o700`/`0o600` 隔离，拒绝软链目录、软链文件及内容不匹配的同名文件，绝不静默覆写（验证：[server.test.ts](../tests/server.test.ts)）。
- **回环鉴权、防跨站、防乱序与 16 秒断流隐藏**：HTTP 摄入拒绝未知/轮换后旧令牌与含 `Origin` 头请求（`403`）、畸形或超 `65,536` 字符状态（`400`）；仅接受严格递增 `sequence` 防迟到包复活已清除状态；重开/关闭会话立即失效旧令牌；超过 `16s` 未收到快照必须隐藏旧状态并展示明确告警；心跳无内容变化不重复通知订阅者（验证：[bridge.test.ts](../tests/bridge.test.ts)）。
- **预加载通道剥离、MCP 探测隔离与 `stdout.write` 无损透传**：用户代码执行前必须剥离 `ZEONEST_PI_STATUS_*` 并恢复原 `NODE_OPTIONS`，使子进程、嵌套 Pi、worker 与非 RPC 进程不继承通道；首个 `get_state` 成功响应前缓发以隔离 MCP `get_commands` 探测；`process.stdout.write` 必须原样保留 receiver、重载参数/回调引用、异常、编码与背压返回值，且 HTTP/心跳 `unref` 绝不阻滞进程退出（验证：[preload.test.ts](../tests/preload.test.ts)）。
- **超长 RPC 首部快跳与按 key 精准恢复**：超过 `1,048,576` 字符的无关 RPC（含嵌套伪造字段）直接透传零粘滞告警；超长 `get_state` 仍可完成握手；超长 `setStatus` 在前 `4,096` 字符内识别 `statusKey` 时隐藏旧文本并告警，对应 key 后续有效更新或清除后必须原位撤销该告警（验证：[preload.test.ts](../tests/preload.test.ts)）。
- **`/命令` 展开双重校验与状态约束**：仅当状态与命令仍与快照一致、目标为同工作区空闲且未归档的 Pi 会话、命令存在于 `commands()` 且非 `skill`、且命令查询后二次 `refresh()` 仍空闲无待批权限时才执行 `agent.send()`（验证：[server.test.ts](../tests/server.test.ts)）。
- **配置 v1/v2→v3 兼容迁移与隐藏优先**：`pi-status-bridge-preferences` 自动迁移 v1/v2 并丢弃 `labelLength`、`pinnedKeys` 默认空；`hiddenKeys` 严格优先于 `pinnedKeys`；`actions` 拒绝非法命令格式与重复 key；配置页复用 `kit/client` 保障草稿校验、revision 冲突保护与非破坏性恢复默认（验证：[bridge.test.ts](../tests/bridge.test.ts)、[ui.test.tsx](../tests/ui.test.tsx)）。
- **单全局订阅原位刷新、断流告警与 0.20.0 弹层约束**：客户端保持单条全局订阅，按首次出现顺序原位更新条目，正文变化不重建胶囊与弹层，`pinnedKeys` 独立进出汇总且多会话隔离；订阅断开隐藏旧状态并按终态/可恢复分流重连，cleanup 幂等防迟到回调；弹层自管边距与内部 `<ScrollView>`、无不透明底板且跨条目串行执行复制/展开动作（验证：[ui.test.tsx](../tests/ui.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-16 | 通过 `agent.open.before` 返回新环境副本注入 `NODE_OPTIONS --import` 预加载观察器 + 单个回环随机端口/每会话独立令牌 | 否决外部包装器并修改 `agents.providers.pi.command`（侵入全局 Pi 配置、多进程且难回滚）；否决加载额外 Pi 扩展劫持 `ctx.ui.setStatus`（受加载顺序与 `/reload` 影响易漏首条状态）；否决原地修改入参 `request.env` 不返回（宿主深拷贝导致静默失效） | 待 Paseo 内置 Pi provider 原生透传 `setStatus` 或 Pi 提供进程外状态订阅协议后重评 |
| 2026-11-16 | 超长 RPC 行仅保留前 `4,096` 字符解析顶层路由字段并按 key 撤销告警 | 否决放大行缓冲（大工具结果/图片导致内存暴涨）与所有超 `1 MiB` 行一刀切报永久告警（造成无关输出误报并阻塞超长 `get_state` 握手） | 若 Pi 变更 JSON 输出顺序使路由字段移出前 `4,096` 字符则重评 |
| 2026-11-16 | 收口为「每会话单枚汇总胶囊 + `pinnedKeys` 少数常驻」，移除 `labelLength` 字符截断配置 | 否决「每 key 一枚胶囊」（Paseo 胶囊区不换行、不横滑，多状态挤压不可读）；否决插件侧按字符数截断（与宿主宽度省略叠层误导用户） | 待 Paseo 胶囊区原生支持横滑或折叠菜单后重评默认常驻策略 |
| 2026-12-04 | 配置页迁移至 `kit/client` 并移除重复顶层标题 | 否决维护手写草稿状态机与两张冗余动作卡片（样板重复且缺失非破坏性恢复默认） | 无（遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md)） |
| 2026-12-05 | 以 `server/rpc.ts` 同步预注册的 `defineSubscription`（`watch`）替换 1 秒 `listStatuses` 轮询 | 否决继续 1s 轮询（空闲持续 IPC 且响应滞后）；同时保留 `listStatuses` RPC 兼容快照诊断 | 若 Paseo 后续提供按会话过滤的订阅原语可评估扩展参数 |
| 2026-12-08 | 适配 `0.20.0` 原始有界 Popover 画布并维持命令式 `addComposerPill` | 否决迁至 `addComposerPillItem`：本功能仅维护单条全局订阅（无 `agents.list` 目录订阅，迁为每 tab 组件反易放大连接），且单会话需并行渲染汇总与多个 `pinnedKeys` 胶囊，而 `0.20.0` `ComposerPillProps` 无多实例 `id` 与独立锚点 `openPopover` 语义；`addComposerPill` 在 `0.20.0` 未弃用 | 待 Paseo 弃用 `addComposerPill` 或为声明式胶囊提供多实例独立锚点能力后重评 |
