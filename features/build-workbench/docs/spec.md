---
feature: build-workbench
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
---

# 工作台：构建 规格契约

## 领域术语与边界

### 核心术语

- **构建作用域（`WorkbenchScope`）**：请求入参 `{ workspaceId?: string; directory?: string }`，服务端统一解析为 `{ id, root, workspaceId?, directory?, legacyIds? }`：传入 `workspaceId` 时优先向宿主 `workspaces.ref(id).refresh()` 核验权威快照（已归档、ID 不匹配或宿主明确返回空目录一律拒绝），仅当宿主返回 `null`（如 Paseo `0.22.1` 插件服务端默认未开启 `projectless_workspaces` 能力，查不到无项目 `managed` 工作区）时回退校验客户端提供的 `directory` 真实目录，并继续保留 `workspaceId` 来源容器与别名映射；仅传 `directory`（侧边栏独立页）时走 `resolveDirectoryPath` 并以 `directory` 作为来源容器。主键 `id` 统一为规范化物理路径 `realpath`（即 `id === root`），同一物理目录在工作区面板与侧边栏独立页下完全共享主状态 JSON、`ArtifactStore`、`GradleCache` 私有 `ws-*`、`XcodeCache`、`tool-checks` 键与 `watchRuns`/`watchRun` 订阅流，不同 Git worktree 因 `realpath` 不同天然隔离；单次运行记录保留触发来源容器（`origin: { workspaceId?, directory? }`）供终态通知精准回跳（严禁将主键 `id` 回退当成 `workspaceId`）；读取时对旧版 `<sha256(workspaceId)>.json` 与 `<sha256("dir:" + sha256(realpath))>.json` 及旧产物/Gradle 缓存目录执行兼容懒迁移（保留预设去重、固定产物、重写 `storedPath` 与坏文件防覆写保护）。
- **目标与双阶发现（`Target`）**：由 8 类适配器（`android`、`gradle`、`cargo`、`cmake`、`tauri`、`npm`、`pnpm`、`xcode`）、工作区内相对路径 `project` 与目标名 `name` 唯一标识（`JSON.stringify([adapter, project, name])`）。
  - **只读静态发现**：零子进程扫描，直接产出 `android`、`cargo`、`tauri`、`npm`、`pnpm` 可执行目标，以及 `gradle`、`cmake`、`xcode` 的 `operation: "probe"` 探测入口。
  - **显式主动准备**：由用户触发 Gradle Sync（`tasks --all`）、CMake Configure（写入 File API query）或 Xcode Scheme 枚举（`xcodebuild -list -json`）。
- **工具链签名（`Tool.signature`）**：对所选工具及绑定二进制的 `realpath:ino:size:mtimeNs:ctimeNs`、版本约束与构建上下文计算 64 位 SHA-256，驱动工具验证缓存、CMake 构建目录隔离及原生探测上下文校验。
- **计划指纹（`Plan.fingerprint`）**：覆盖工作区根、目标、动作（`build` / `sync` / `run` / `clean` / `probe`）、清单 `stamp`、工具签名、展开后 `command`（含前置依赖准备）与 `locks` 的哈希；提交或重试时指纹漂移则返回 `{ kind: "changed" }` 要求二次确认。
- **层次化冲突写锁（`locks`）**：默认锁定 `[w.root, cargo.targetDir?, cargo.buildDir?, ...cmake.sharedWrites]`（仅 `artifact-install` 单独锁 `adb-lock/<deviceSerial>`）；任意两任务锁路径存在父子包含关系即串行排队。
- **双层产物模型**：
  - **单次快照产物（`Artifact`）**：构建前后对 `outputs`（上限 160 项、深度 8）做元数据快照比对，标记 `new` / `changed` / `existing` / `missing` / `removed`。
  - **持久记忆产物（`RememberedArtifact`）**：构建成功后提取 APK/AAB/AAR、二进制与分发包并归档实体副本至宿主数据目录，跨 `Clean` 与重启直接复用。

### 职责范围（Scope）

- 在工作区面板与侧边栏独立页面发现并执行 8 类构建系统目标，按优先级裁剪工作区目标上限至 `512` 项（`android` > `probe` > 定向筛选 Gradle 任务 > 具名构建任务/Xcode scheme > 常规目标）。
- 自动发现宿主 daemon `PATH`、环境变量、非登录系统标准路径（Homebrew keg-only、`/Applications/CMake.app`、Android Studio JBR、`~/.jdks`、SDKMAN、`/usr/lib/jvm`，支持目录软链扫描）及版本管理器（`mise`、`nvm`、`fnm`、`Volta`、`asdf`、`PNPM_HOME`、`rustup`、多版本 Xcode）的真实二进制并校验版本兼容性（兼容非 `mise` 宿主解析 `mise.toml` 浮点别名与厂商前缀主版本）。
- 提供 Android 模块/变体静态解析（App `APK`/`AAB`、普通 Library `AAR`、KMP Android Library 单变体 `androidMain`）、SDK 自动定位、ADB 设备/模拟器管理与归档 APK 跨 `Clean` 一键复装运行。
- 提供微批流式构建日志订阅、构建/同步终态原生通知、宿主端目录切换与界面偏好记忆、面板重入会话态瞬时恢复，以及无需进入面板即可感知的工作区行徽标、侧边栏入口状态徽标与动态 Tab 标题。

### 非目标（Non-Goals）

- 不提供自由 Shell、PTY 或交互式终端输入（全程 `stdin: "ignore"`，仅接受受控 `argv`）；不自建跨包任务依赖调度图（DAG）或失败自动重试（单次运行仅绑定单一子包/模块目标，聚合编排交由项目原生脚本或构建工具）。
- 不接管常驻开发服务器（过滤 `dev` / `watch` / `start` / `preview`）、真机代码签名、制品上传发布（过滤 `publish` / `deploy` / `sign` / `upload` / `release` 动词）或系统安装包封装（Tauri 强制 `--no-bundle` / `--bundles none`，Xcode 强制无签名模拟器或 macOS 构建）。
- 不调用 `shims`、`corepack`、`rustup` 等代理可执行文件触发隐式联网下载，不修改宿主全局 `PATH` 或用户项目源码。
- 不维护常驻 Gradle Daemon（固定 `--no-daemon -Dorg.gradle.native=false`），不支持 Windows 原生宿主执行（`win32` 显式拒绝），不注册 `defineSettings` 插件配置页，不注册工作区顶栏按钮，不修改壳 `shell/`。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`**：注册工作区面板 `build-workbench`（`params: z.object({ runId: z.string().optional() })` **必须兼容空对象 `{}`** 以保持工作区标签栏「＋」新建菜单启动器可见，并按运行态动态更新 `tab.setTitle`）、独立全屏页 `build-workbench-screen`、侧边栏顶部项 `build-workbench-sidebar`（收口于壳折叠卷轴区，`trailing` 展示全局活跃/异常摘要）、侧边栏工作区行徽标 `build-workbench-status`（`addWorkspaceRowBadgeItem` + `WorkspaceRowBadge`）、工作区/全局两条命令中心入口及 `onNotificationOpen`（目录模式跳转 `build-workbench-screen` 定位 `directory + runId`，工作区模式揭示面板并打开对应工作区）。客户端按宿主仅建立 1 条 `watchStatus` 单飞长连接驱动全部外部状态指示器；cleanup 时逆序注销全部注册并清空客户端会话缓存与状态 store。
- **`server/rpc.ts` + `server/index.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册 22 个 RPC（已移除客户端不再调用的历史 `list`/`detail` 一元 RPC，新增 `saveScreenPrefs` 持久化独立页按目录轻量偏好）与 `runs` / `run` / `status` 三个 `defineSubscription`；`access()` 在异步解析目标目录前后双检 `stopped`、`activeWorkbench()` 实例一致性与 `store.accept()`。`server/index.ts` 启用后实例化 `Workbench`；teardown 时主动向全部活跃订阅推错闭合，并终止在途构建任务与工具探测进程（最多等待 `5500ms` 结算）。

### 状态与持久化契约

宿主数据根目录为 `<DATA> = ${PASEO_HOME || "~/.paseo"}/zeonest/build-workbench/`（`0o700` 目录，所有 JSON 均以同目录 `0o600` `.tmp` 临时文件 `rename` 原子替换）：

| 存储位置 | 版本 / 上限 | 淘汰、隔离与恢复语义 |
| --- | --- | --- |
| `<DATA>/<sha256(realpath)>.json` | 预设 `<= 24`，历史 `40` 条，单运行日志 `<= 1024` 块 / `256 KiB` | 文件损坏直接抛错防静默覆写用户预设；重启加载时将残留 `live` 任务统一订正为 `"interrupted"`；懒迁移合并旧 `<sha256(workspaceId)>.json` 与 `<sha256("dir:" + sha256(realpath))>.json` |
| `<DATA>/gradle-tasks/{ws,shared}-<sha256>.json` | `version: 3`，单文件 `<= 16` 条 / `4 MiB` | 构建文件变更后 `ws-*` 保留旧结果标为 `stale: true`；跨工作区 `shared-*` 仅存确定性干净构建且禁写 `-P`/`-D` 参数；兼容读迁旧 `ws-*` 缓存 |
| `<DATA>/xcode-schemes/<sha256(realpath)>.json` | `version: 1`，单文件 `<= 16` 条 / `1 MiB` | 独立于 40 条运行历史持久化已探测 Scheme；`volatile` 工程仅当前会话有效，构建文件变更时按 `stamp` 失效；不再依赖 `entrySchema.consumed` |
| `<DATA>/artifacts/<sha256(realpath)>/` | `version: 1`，未固定 `24` 条，总计 `80` 条，单文件 `<= 256 MiB` | `pinned: true` 免淘汰；淘汰或删除时同步物理清理 `files/<id>/`；懒迁移旧目录时复制/迁移实体文件并重写或相对解析 `storedPath` |
| `<DATA>/tool-checks.json` | `version: 1`，FIFO `256` 条 | 按规范化路径与工具签名缓存成功版本号与失败 `checkError`，缺失或损坏静默回退空缓存 |
| `<DATA>/screen-state.json` | `version: 1`，最近目录 `12` 条、目录偏好 `24` 条（读限 `512 KiB`） | `O_NOFOLLOW` 读取；缺失或损坏回退空列表，路径失效保留记录并标记 `lastDirectoryValid: false`；`preferences` 存各目录轻量选型与分栏偏好 |
| `<workspaceRoot>/.zeonest-build/{cmake,xcode}/` | 按工具与配置哈希 `<hash20>` 隔离 | 仅在用户主动触发 CMake Configure 或 Xcode Build 时创建，发现与预览阶段绝不写入工作区 |

### 界面与交互约束

- **三级响应式布局与唯一工具链入口**：宽屏（`> 860px` 且非 `layout.compact`）为左导航栏（`目标` / `产物` / `配置`）+ 右控制面板 + 底部左右分栏 `RunDock`（右上角工具链状态胶囊为唯一常驻工具入口，后台无感自动验证；禁用面板内高行高原生 `SettingsSelect`）；compact（`<= 860px`）切换顶栏三等宽页签并在非工作台页签补快捷执行/停止按钮；超窄屏（`<= 530px`）纵向堆叠选择器并收紧次要徽标。
- **零闪烁阻塞反馈与统一选项流转**：严格拆分仅禁用按钮的瞬态 `blocked` 与仅对持久阻塞渲染的 `blockingNotice`（切换目标/刷新/自动校验期严禁闪现顶栏告警横幅），同目标 `tools` 与 `preview` 采用 stale-while-revalidate 保留上一帧；全适配器共用统一选项卡片（前 4 项快捷芯片，`> 4` 项末尾显 `更多 (+N)`，`npm`/`pnpm` 零预置选项并隐藏入口，默认折叠 `附加产物路径` 与 `命令预览` 且折叠不丢草稿）。
- **面板重入零重载恢复与跨刷新持久化**：客户端在模块级有界 LRU 会话缓存（按 `(hostId, scopeKey)` 最多 `16` 个作用域）中保活已拉取数据（目标、工具链、预览、产物、设备、运行列表与最近日志/阅读位）及完整交互态（选型、草稿参数、导航/详情页签、搜索筛选、日志筛选与暂停阅读位），面板或独立页卸载重入时瞬时还原上一帧无 `<Loading />` 白屏，并在后台静默校验刷新（阻塞弹窗与过期瞬态错误不跨重入保留）。跨页面刷新通过工作区 `tab.setState`（`320ms` 防抖去重）与独立页 `saveScreenPrefs`（`320ms` 防抖去重）持久化轻量结构化偏好（`selection` / `android` / `dockHeight` / `sidebarWidth` / `nav` / `detailTab` / `runId`），不把未提交草稿或大日志写入持久存储。
- **外部工作状态指示与终态消退**：每宿主仅 1 条 `watchStatus` 订阅驱动工作区行徽标（按 `workspaceId` 与规范化目录双匹配）与侧边栏入口 `trailing` 徽标；活跃态（`stopping` / `running` / `queued`）常驻显示，失败/中断（`failed` / `interrupted`）持续显示直至进入该作用域面板或发起新任务，成功（`success`）短暂显示 `30s`（进入面板即消），主动停止（`stopped`）与空闲静默不占位。
- **零重渲染拖拽、局部计时与渐进窗口**：Web 端底栏高度与左侧栏宽度分隔条采用 Pointer Capture + `requestAnimationFrame` 直改 DOM（垂直分隔条按 `secondaryOffset = 7` 同步驱动上下左栏宽度），关闭态 Modal 零挂载，运行计时隔离于叶子 `memo` 组件；写入 `tab.setState` 必须经 `tabRef` + `320ms` 防抖与序列化相等性比对防 React #185 循环重渲染。当前作用域探测/Sync 新近成功时自动刷新目标列表一次并保留草稿；目标首批 `100` 项、产物首批 `40` 项、日志 `40` 行分块默认挂载尾部 `240` 行；切换 `host.id`/`workspaceId`/`directory` 通过组件 `key` 整树重挂配合单飞序号丢弃过期响应。

### 公开测试接缝（Test Seams）

- **服务端调度、存储迁移与外部状态接缝**：通过 `Workbench` 公开方法及 `server/rpc.ts` 注册表在临时隔离文件系统与可控子进程 fixture 上驱动全链路发现、准备、构建、锁排队、产物入库、realpath 归并懒迁移、Xcode Scheme 独立缓存与 `watchRuns` / `watchRun` / `watchStatus` 三条订阅流，不直接耦合内部私有结构。
- **客户端状态保活与外部徽标接缝**：通过 `client/index.ts`、`BuildPanel`、`BuildScreen`、工作区行徽标及侧边栏项注入模拟 RPC / `useSubscription` / `client.subscribe` 验证重入零重载恢复、外部状态优先级与 30s 消退、通知跳转、零闪烁校验与防抖持久化（Web 端 rAF 直改 DOM 拖拽与真实侧边栏行徽标渲染需在独立预览宿主实测）。

## 核心不变量

- **静态发现有界只读与零软链越界**：打开面板、刷新目标与命令预览不得启动任何项目子进程或创建 `.zeonest-build` 目录；目录扫描限制深度 `< 6`、`<= 512` 目录、`<= 8192` 条目，且 `resolveWithin` 与 `readBounded` 逐层 `lstat` / `O_NOFOLLOW` 拒绝符号链接越界与超限文件（验证：[workbench.test.ts](../tests/workbench.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **纯 `argv` 白名单与禁 Shell 执行**：所有子进程强制 `shell: false`；`parseArguments` 仅执行引号与反斜杠分词而不做 shell 变量/通配展开，`options.ts` 按技术栈与 `probe`/`build` 阶段白名单拦截越权或重定向参数（验证：[options.test.ts](../tests/options.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)）。
- **规范化 `realpath` 统一主键、懒迁移保真、无项目工作区兼容与通知来源保真**：工作区面板与侧边栏指向同一物理目录时解析出相同 `realpath` 主键并共享状态/历史/产物/缓存/订阅流，不同 Git worktree 天然隔离；`resolveTarget` 在携带 `workspaceId` 时优先核验宿主快照且绝不因回退绕过已归档/异常工作区，仅在宿主返回 `null` 时接受客户端工作区面板为无项目未归档工作区提供的真实 `directory` 兜底并保持 `workspaceId` 来源容器与行徽标别名（且未经宿主核验的 `workspaceId` 绝不参与破坏性旧状态/产物迁移）；目录枚举兼容 `0.22.1` 无项目工作区（`projectKind: null` 归一化为 `undefined`、过滤空目录）并严格通过 RPC 输出 schema；懒迁移旧哈希状态与产物目录保留预设去重、固定产物、重写 `storedPath` 且不覆写坏文件；终态通知只读取运行来源容器（`workspaceId` vs `directory`），绝不将 `realpath` 主键误作 `workspaceId`（验证：[directory-screen.test.ts](../tests/directory-screen.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)、[workbench.test.ts](../tests/workbench.test.ts)）。
- **JS / Cargo / Tauri 归属边界、合法配置放行与单命令绑定**：所选 JS 包或 Cargo crate 归属工作区外父 workspace 时必须拒绝并提示打开父目录；npm/pnpm 四重校验拦截目标改写与外部 `lockfileDir` 越界（放行合法全局配置，报错不回显敏感值）；Tauri 强制绑定唯一应用与前端目录并按 CLI 主版本适配 `--bundles none` / `--no-bundle`；辅助工具通过 `0o700` 单命令软链绑定，绝不调用 `shims` / `corepack` / `rustup`（验证：[execution-context.test.ts](../tests/execution-context.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)）。
- **确定性依赖准备、失效工具禁静默降级与原快照重试**：有依赖声明的 npm/pnpm 与 JS Tauri 非 `clean` 构建必须同记录前置原生 `install`；用户已选工具失效、版本不匹配或无法解析显式 `mise` 约束时必须阻断并按工具签名持久化 `checkError`；`retry` 严格采用原运行记录配置快照，遇计划指纹漂移返回 `changed` 二次确认（验证：[preparation.test.ts](../tests/preparation.test.ts)、[execution-context.test.ts](../tests/execution-context.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)）。
- **CMake / Xcode 隔离与 Xcode Scheme 独立持久缓存**：CMake 禁强选 Ninja 或默认 `Debug` 并锁定 File API 传递写路径；Xcode 按 `project.pbxproj` 区分 `macos` / `ios` / `multiplatform` 且继续拦截 `iphoneos` 真机签名，Scheme 探测结果写入独立持久缓存不随 40 条运行历史淘汰（`volatile` 工程仅当前会话有效），已彻底移除 `consumed` 遗留字段（验证：[cmake.test.ts](../tests/cmake.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)）。
- **Gradle 冷 Wrapper 保护、流式探测防截断与缓存标旧脱敏**：工具验证期绝不执行冷 Gradle Wrapper，按 Wrapper × JDK 矩阵优选兼容 JDK；`tasks --all` 逐行流式解析（与 `256 KiB` 滚动日志解耦），任务限 `256` 项并过滤发布/签名/设备任务，`GradleCache` v3 在声明变更后保留 `ws-*` 标为 `stale`，跨工作区 `shared-*` 禁写 `-P`/`-D` 原始参数（验证：[gradle-runtime.test.ts](../tests/gradle-runtime.test.ts)、[gradle-cache.test.ts](../tests/gradle-cache.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[workbench-state.test.ts](../tests/workbench-state.test.ts)）。
- **Android 静态解析通用防误判、ADB 白名单与跨 Clean 产物复装**：静态解析排除 `apply false` 与 `build-logic`，区分 App / Library / KMP 单变体，仅对 Android 自动注入缺失 `ANDROID_HOME`；ADB 参数全量白名单校验，归档实体副本跨 `Clean` 与重启持久可复装（验证：[android-and-artifacts.test.ts](../tests/android-and-artifacts.test.ts)）。
- **分层队列限流、父子写锁互斥与 POSIX 进程组终止**：全局活跃队列上限 `12`、并发上限 `2`，父子目录冲突写锁必须串行排队；停止任务向负 PID 进程组发送 `SIGTERM`（1s 升级 `SIGKILL`），5s 仍存活降级 `interrupted` 并保持写锁，单运行日志环形限流 `256 KiB`（验证：[workbench.test.ts](../tests/workbench.test.ts)、[cmake.test.ts](../tests/cmake.test.ts)）。
- **同步预注册守卫与停用断流**：`server/rpc.ts` 同步预注册全部 22 个 RPC 与 3 个订阅（不再暴露 `list`/`detail`），未启用、已停止或异步解析期间发生停用/重载时立即拒绝调用，并在 teardown 时主动向所有活跃订阅推错闭合（验证：[realtime.test.ts](../tests/realtime.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **零轮询微批日志、重入零白屏恢复与外部状态消退**：客户端纯靠 `useSubscription` 消费 `35ms` 微批增量日志并保持阅读窗口，面板/独立页重入瞬时恢复会话缓存与交互草稿而不触发 `<Loading />` 重载；每宿主仅 1 条 `watchStatus` 驱动工作区行徽标与侧边栏 `trailing` 徽标，严格遵循活跃常驻、失败/中断进面板消、成功 30s 或进面板消、停止/空闲静默，且不引发 `tab.setState` 循环重渲染（验证：[realtime.test.ts](../tests/realtime.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)、[output-experience.test.ts](../tests/output-experience.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-22 | 全栈 `shell: false` + POSIX 负 PID 进程组托管 + Gradle `--no-daemon`，并在 `win32` 显式拒绝执行 | 否决自由 shell 字符串、常驻 Gradle Daemon 与仅杀直接子进程：存在注入、孤儿进程与孙进程脱管写盘风险 | 待实现 Windows Job Object 等价进程树终止与锁验证后再评估 `win32` |
| 2026-12-06 | Android 静态解析即时就绪 + `GradleCache` v3 + 实体副本 `ArtifactStore` + 多版本管理器真实二进制直连 + 单一工具链胶囊与零闪烁阻塞条 | 否决冷 Gradle Sync、日志与探测共缓冲截断、常驻右栏工具列、瞬态闪黄条及强绑定 `mise` shim | 无 |
| 2026-12-08 | 采用 Paseo `0.20.0` 面板与 Screen 原生 `params` schema（兼容 `{}` 启动器）及 `tab.setTitle` | 否决 `0.19.0` 模块级内存 `focus-store.ts` 路由表：多窗口/延迟挂载易丢焦点且与宿主路由生命周期脱节 | 无 |
| 2026-12-16 | 按规范化 `realpath` 统一 `WorkbenchScope` 主键并懒迁移旧文件、移除外部 `list`/`detail` RPC、Xcode Scheme 迁入独立持久缓存并删除 `consumed` | 否决继续双入口五维分库、保留死 RPC/死字段及把 Xcode Scheme 寄生在 40 条运行历史中：跨入口数据割裂且 Scheme 易被历史滚动淘汰 | 无 |
| 2026-12-16 | 客户端模块级有界 LRU 会话缓存（瞬时恢复全量数据与交互态）+ 轻量持久化（`tab.setState` 与 `screen-state.json` `preferences`）；外部状态采用单条 `watchStatus` 驱动工作区行徽标 + 侧边栏 `trailing` + Tab 标题，不注册顶栏按钮且不改壳 | 否决把未提交草稿/大日志写盘、否决每工作区各自订阅 `watchRuns`（N 工作区放大订阅与负载）、否决为折叠态外部汇总修改 `shell/`（保持 L1 边界与轻量外部呈现） | 若后续用户明确需要在折叠收起态感知非工作区目录构建，再单独评估 L2 壳层能力 |
| 2026-12-21 | `BuildPanel` 通过 `useWorkspace` 仅为 `0.22.1` 无项目未归档工作区补充透传 `directory` 兜底，服务端 `resolveTarget` 改为 `workspaceId` 优先反查、仅当宿主返回 `null` 时回退 `directory` 并保留 `workspaceId` 来源；独立页「项目目录」列表继续以宿主 `projects.list` + `workspaces.list` 为准（受限于 `0.22.1` 插件服务端未开启 `CLIENT_CAPS.projectlessWorkspaces`，无项目目录可通过「系统路径」浏览） | 否决对普通有项目工作区无条件传 `directory` 或服务端 `directory` 优先于 `workspaceId`（会绕过宿主已归档工作区校验并篡改通知跳转为独立页）；亦否决在客户端私连底层 daemon WS 伪造 capability | 待上游 Paseo 插件服务端默认开启 `projectless_workspaces` 后重评是否仍需客户端兜底透传 |
