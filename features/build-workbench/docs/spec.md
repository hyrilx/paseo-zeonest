---
feature: build-workbench
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 工作台：构建 规格契约

## 领域术语与边界

### 核心术语

- **构建作用域（`WorkbenchScope`）**：请求入参 `{ workspaceId?: string; directory?: string }`，服务端统一解析为 `{ id, root, workspaceId?, directory? }`（`directory` 优先）。现行实现中工作区面板 `id` 为 `<workspaceId>`，侧边栏独立页 `id` 为 `"dir:" + sha256(realpath)`，导致同一物理目录在双入口下主状态 JSON、`ArtifactStore`、`GradleCache` 私有 `ws-*`、`tool-checks` 键前缀及内存 `watchRuns`/`watchRun` 订阅流五维分裂而物理 `root` 写锁共享。**已拍板排期 L1 按规范化物理路径（`realpath`）统一归并存储与订阅主键**，归并须遵守：① 同物理目录跨工作区面板/侧边栏共享，不同 Git worktree 因 `realpath` 不同保持天然隔离；② 单次运行记录保留触发来源容器（`workspaceId` vs `directory`）供终态通知精准回跳（严禁将新主键回退当成 `workspaceId`）；③ 重定位 `ArtifactStore` 目录时同步重写或相对化 `index.json` 内的 `storedPath`；④ 兼容懒迁移单向哈希旧文件 `<sha256(workspaceId)>.json` 与 `<sha256("dir:" + sha256(realpath))>.json`（保留预设去重、固定产物与坏文件防覆写保护）。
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
- 提供微批流式构建日志订阅、构建/同步终态原生通知与宿主端目录切换记忆。

### 非目标（Non-Goals）

- 不提供自由 Shell、PTY 或交互式终端输入（全程 `stdin: "ignore"`，仅接受受控 `argv`）；不自建跨包任务依赖调度图（DAG）或失败自动重试（单次运行仅绑定单一子包/模块目标，聚合编排交由项目原生脚本或构建工具）。
- 不接管常驻开发服务器（过滤 `dev` / `watch` / `start` / `preview`）、真机代码签名、制品上传发布（过滤 `publish` / `deploy` / `sign` / `upload` / `release` 动词）或系统安装包封装（Tauri 强制 `--no-bundle` / `--bundles none`，Xcode 强制无签名模拟器或 macOS 构建）。
- 不调用 `shims`、`corepack`、`rustup` 等代理可执行文件触发隐式联网下载，不修改宿主全局 `PATH` 或用户项目源码。
- 不维护常驻 Gradle Daemon（固定 `--no-daemon -Dorg.gradle.native=false`），不支持 Windows 原生宿主执行（`win32` 显式拒绝），不注册 `defineSettings` 插件配置页。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`**：注册工作区面板 `build-workbench`（`params: z.object({ runId: z.string().optional() })` **必须兼容空对象 `{}`** 以保持工作区标签栏「＋」新建菜单启动器可见，并按运行态动态更新 `tab.setTitle`）、独立全屏页 `build-workbench-screen`、侧边栏顶部项 `build-workbench-sidebar`（收口于壳折叠卷轴区）、工作区/全局两条命令中心入口及 `onNotificationOpen`（目录模式跳转 `build-workbench-screen` 定位 `directory + runId`，工作区模式揭示面板并打开对应工作区；注册中途异常逆序回滚）。
- **`server/rpc.ts` + `server/index.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册 23 个 RPC（含历史保留未由前端调用的 `list` / `detail`）与 `runs` / `run` 两个 `defineSubscription`；`access()` 在异步解析目标目录前后双检 `stopped`、`activeWorkbench()` 实例一致性与 `store.accept()`。`server/index.ts` 启用后实例化 `Workbench`；teardown 时主动向全部活跃订阅推错闭合，并终止在途构建任务与工具探测进程（最多等待 `5500ms` 结算）。

### 状态与持久化契约

宿主数据根目录为 `<DATA> = ${PASEO_HOME || "~/.paseo"}/zeonest/build-workbench/`（`0o700` 目录，所有 JSON 均以同目录 `0o600` `.tmp` 临时文件 `rename` 原子替换）：

| 存储位置 | 版本 / 上限 | 淘汰、隔离与恢复语义 |
| --- | --- | --- |
| `<DATA>/<sha256(scope.id)>.json` | 预设 `<= 24`，历史 `40` 条，单运行日志 `<= 1024` 块 / `256 KiB` | 文件损坏直接抛错防静默覆写用户预设；重启加载时将残留 `live` 任务统一订正为 `"interrupted"` |
| `<DATA>/gradle-tasks/{ws,shared}-<sha256>.json` | `version: 3`，单文件 `<= 16` 条 / `4 MiB` | 构建文件变更后 `ws-*` 保留旧结果标为 `stale: true`；跨工作区 `shared-*` 仅存确定性干净构建且禁写 `-P`/`-D` 参数 |
| `<DATA>/artifacts/<sha256(scope.id)>/` | `version: 1`，未固定 `24` 条，总计 `80` 条，单文件 `<= 256 MiB` | `pinned: true` 免淘汰；淘汰或删除时同步物理清理 `files/<id>/`，读取时动态核验实体与源路径存在性 |
| `<DATA>/tool-checks.json` | `version: 1`，FIFO `256` 条 | 按工具签名缓存成功版本号与失败 `checkError`，缺失或损坏静默回退空缓存 |
| `<DATA>/screen-state.json` | `version: 1`，最近目录 `12` 条（读限 `512 KiB`） | `O_NOFOLLOW` 读取；缺失或损坏回退空列表，路径失效保留记录并标记 `lastDirectoryValid: false` |
| `<workspaceRoot>/.zeonest-build/{cmake,xcode}/` | 按工具与配置哈希 `<hash20>` 隔离 | 仅在用户主动触发 CMake Configure 或 Xcode Build 时创建，发现与预览阶段绝不写入工作区 |

### 界面与交互约束

- **三级响应式布局与唯一工具链入口**：宽屏（`> 860px` 且非 `layout.compact`）为左导航栏（`目标` / `已保存` / `产物`）+ 右控制面板 + 底部左右分栏 `RunDock`（右上角工具链状态胶囊为唯一常驻工具入口，后台无感自动验证；禁用面板内高行高原生 `SettingsSelect`）；compact（`<= 860px`）切换顶栏三等宽页签并在非工作台页签补快捷执行/停止按钮；超窄屏（`<= 530px`）纵向堆叠选择器并收紧次要徽标。
- **零闪烁阻塞反馈与统一选项流转**：严格拆分仅禁用按钮的瞬态 `blocked` 与仅对持久阻塞渲染的 `blockingNotice`（切换目标/刷新/自动校验期严禁闪现顶栏告警横幅），同目标 `tools` 与 `preview` 采用 stale-while-revalidate 保留上一帧；全适配器共用统一选项卡片（前 4 项快捷芯片，`> 4` 项末尾显 `更多 (+N)`，`npm`/`pnpm` 零预置选项并隐藏入口，默认折叠 `附加产物路径` 与 `命令预览` 且折叠不丢草稿）。
- **零重渲染拖拽、局部计时与宿主 `tab.setState` 防死循环**：Web 端底栏高度与左侧栏宽度分隔条采用 Pointer Capture + `requestAnimationFrame` 直改 DOM（垂直分隔条须按 `secondaryOffset = 6` 同步驱动上下左栏宽度防 `7px` 错位），关闭态 Modal 零挂载，运行计时隔离于叶子 `memo` 组件（禁顶层秒级定时器）；写入 `tab.setState` 必须经 `tabRef` + `320ms` 防抖与序列化相等性比对，严防宿主每次 `setState` 生成新 `tab` 引用触发 React #185 无限重渲染。
- **单次探测自动刷新、渐进窗口与跨作用域防串台**：当前作用域探测/Sync 新近成功时自动刷新目标列表一次并保留草稿（「查看新目标」仅定位列表，绝不自动选目标或启动构建）；新运行自动切至「输出」，手动切换历史保留当前「输出/产物」页签及各运行滚动/折叠状态。目标首批 `100` 项、产物首批 `40` 项、日志 `40` 行分块默认挂载尾部 `240` 行；切换 `host.id`/`workspaceId`/`directory` 通过组件 `key` 整树重挂配合单飞序号丢弃过期响应。

### 公开测试接缝（Test Seams）

- **服务端调度与多栈适配接缝**：通过 `Workbench` 公开方法及 `server/rpc.ts` 注册表在临时隔离文件系统与可控子进程 fixture 上驱动全链路发现、准备、构建、锁排队、产物入库与流式订阅，不直接耦合内部私有 `#plan` 或 `#jobs` 结构。
- **客户端实时与双模式界面接缝**：通过 `client/index.ts`、`BuildPanel` 与 `BuildScreen` 注入模拟 RPC / `useSubscription` 通道验证通知跳转、零闪烁校验、渐进窗口与防抖持久化（注：Web 端 `requestAnimationFrame` 直改 DOM 拖拽分支需在独立预览宿主真实浏览器验收）。

## 核心不变量

- **静态发现有界只读与零软链越界**：打开面板、刷新目标与命令预览不得启动任何项目子进程或创建 `.zeonest-build` 目录；目录扫描限制深度 `< 6`、`<= 512` 目录、`<= 8192` 条目，且 `resolveWithin` 与 `readBounded` 逐层 `lstat` / `O_NOFOLLOW` 拒绝符号链接越界与超限文件（验证：[workbench.test.ts](../tests/workbench.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **纯 `argv` 白名单与禁 Shell 执行**：所有子进程强制 `shell: false`；`parseArguments` 仅执行引号与反斜杠分词而不做 shell 变量/通配展开，`options.ts` 按技术栈与 `probe`/`build` 阶段白名单拦截越权或重定向参数（验证：[options.test.ts](../tests/options.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)）。
- **JS / Cargo / Tauri 归属边界、合法配置放行与单命令绑定**：所选 JS 包或 Cargo crate 归属工作区外父 workspace（含展开 `.cargo/config(.toml)` `include` 链后的共享目录或 `RUSTC` 编译器冲突）时必须拒绝并提示打开父目录；npm/pnpm 四重校验拦截目标改写与外部 `lockfileDir` / 虚拟存储越界（同时放行用户 `~/.npmrc` 全局 `prefix`、`sharedWorkspaceLockfile` 等不改范围的合法配置，报错只报键名不回显敏感值）；Tauri 强制绑定唯一应用与前端目录（清洗 `TAURI_APP_PATH` / `TAURI_FRONTEND_PATH`、解析 pnpm `catalog:`、按 CLI 主版本适配 v1 `--bundles none` / `distDir` 与 v2 `--no-bundle` / `frontendDist`，且钩子优先解析包内 `.bin`）；辅助工具通过 `0o700` 单命令软链绑定，绝不调用 `shims` / `corepack` / `rustup` 或整目录前置 `PATH`（验证：[execution-context.test.ts](../tests/execution-context.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)）。
- **确定性依赖准备、失效工具禁静默降级与原快照重试**：有依赖声明的 npm/pnpm 与 JS Tauri 非 `clean` 构建必须同记录前置原生 `install`（准备失败或停止立即阻断，重启或再次运行均不凭残留 `node_modules` 跳过），Tauri 安装后二次核验包内 CLI 入口与哈希；用户已选工具失效、版本不匹配或无法解析显式 `mise` 约束时必须阻断并按工具签名持久化 `checkError`（严禁静默回退 `PATH`）；`retry` 严格采用原运行记录配置快照（含 `adb` 归档产物复装），遇计划指纹漂移返回 `changed` 二次确认（验证：[preparation.test.ts](../tests/preparation.test.ts)、[execution-context.test.ts](../tests/execution-context.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)）。
- **CMake / Xcode 原生默认尊重与受管隔离**：CMake 禁替项目强选 Ninja 生成器或默认 `Debug` 配置，构建前核对 File API `codemodel-v2` 依赖图及工作区内外部全部 `cmakeInputs` 哈希并将传递写路径纳入冲突锁（工作区外产物仅加锁不开放浏览）；Xcode 按 `project.pbxproj`（读限 `16 MiB`）识别 `macos` / `ios` / `multiplatform` 平台（macOS/多平台不强求安装 iPhone Simulator SDK，configuration 留空沿用 scheme 默认，清空 `XCODE_XCCONFIG_FILE`，探测缓冲限 `256 KiB` 并继续拦截 `iphoneos` 真机签名）（验证：[cmake.test.ts](../tests/cmake.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)）。
- **Gradle 冷 Wrapper 保护、流式探测防截断与缓存标旧脱敏**：工具验证期绝不执行冷 Gradle Wrapper，按 Wrapper × JDK 矩阵（Android AGP 8+/Gradle 8+ 提升至 JDK 17+，不影响纯 JVM Gradle 8 兼容 JDK 8；存在 JVM 覆盖证据回退 `unknown`）优选兼容 JDK 且不覆盖用户已存选择；`tasks --all` 逐行流式解析（与 `256 KiB` 滚动日志解耦，探测失败或取消绝不覆写既有有效缓存），任务限 `256` 项并过滤发布/签名/设备任务，`GradleCache` v3 在声明变更后保留 `ws-*` 标为 `stale`（非结构性参数免重探测），跨工作区 `shared-*` 禁写 `-P`/`-D` 原始参数（验证：[gradle-runtime.test.ts](../tests/gradle-runtime.test.ts)、[gradle-cache.test.ts](../tests/gradle-cache.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[workbench-state.test.ts](../tests/workbench-state.test.ts)）。
- **Android 静态解析通用防误判、ADB 白名单与跨 Clean 产物复装**：静态解析排除 `apply false` 与 `build-logic` 构建脚本自身文件名，通用映射 `libs.versions.toml` `[plugins]` 别名，区分 App（`APK`/`AAB`）、普通 Library（`AAR`）与 KMP Library 单变体 `androidMain`（非截断 Sync 后以真实变体替换静态猜测），相对 Activity 按 `namespace ?? manifestPackage ?? applicationId` 拼接并剥离前置自闭合标签，且仅对 Android 项目自动注入缺失 `ANDROID_HOME`；ADB 参数全量白名单校验，归档实体副本跨 `Clean` 与重启持久可复装（验证：[android-and-artifacts.test.ts](../tests/android-and-artifacts.test.ts)）。
- **分层队列限流与父子写锁互斥**：全局活跃队列上限 `12`、并发运行上限 `2`；任意两任务的冲突写锁路径存在父子目录包含关系（含跨工作区共享输出目录或同目录双入口）时必须串行排队（验证：[workbench.test.ts](../tests/workbench.test.ts)、[cmake.test.ts](../tests/cmake.test.ts)）。
- **POSIX 进程组连带终止与未退锁死保护**：停止运行中任务必须向负 PID 进程组发送 `SIGTERM`（1 秒未退升级 `SIGKILL`）并轮询至进程组彻底消失才释放写锁；5 秒仍存活则降级为 `interrupted` 并保持写锁拒绝重试，单运行日志环形限流 `256 KiB` 且显式标记截断（验证：[workbench.test.ts](../tests/workbench.test.ts)）。
- **同步预注册守卫与停用断流**：`server/rpc.ts` 同步预注册全部 23 个 RPC 与 2 个订阅，未启用、已停止或异步解析作用域期间发生停用/重载时必须立即拒绝调用，并在 teardown 时主动向所有活跃订阅流推错闭合（验证：[realtime.test.ts](../tests/realtime.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **零轮询微批日志窗口与终态通知精准路由**：客户端纯靠 `useSubscription` 消费 `35ms` 微批增量日志且在上滚暂停与缓冲区淘汰时保持当前阅读窗口；终态通知仅对 `success` / `failed` 触发（主动停止不通知，发送异常隔离），点击通知按工作区或目录模式精准定位目标运行记录（验证：[realtime.test.ts](../tests/realtime.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)、[output-experience.test.ts](../tests/output-experience.test.ts)）。
- **客户端瞬态零闪烁、工具失败态持久与防抖稳定性**：目标切换、工具查找与刷新等瞬态加载不得触发顶栏阻塞告警横幅跳动，工具检查失败结果在点击刷新后保持「检查失败」徽标与干净原因而不回退「版本待检查」，隐藏弹窗零挂载且 `tab.setState` 防抖去重写入不引发循环重渲染；运行进入终态前服务端强制冲刷微批缓冲，客户端对终态自然闭合不误报断连（验证：[client-realtime.test.tsx](../tests/client-realtime.test.tsx)、[realtime.test.ts](../tests/realtime.test.ts)、[output-experience.test.ts](../tests/output-experience.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-22 | 全栈 `shell: false` + POSIX 负 PID 进程组托管 + Gradle `--no-daemon`，并在 `win32` 显式拒绝执行 | 否决自由 shell 字符串、常驻 Gradle Daemon 与仅杀直接子进程：shell 拼接有注入风险，常驻 Daemon 在多 JDK 切换与插件卸载时残留孤儿进程，仅杀外层 `npm`/`gradlew` 会导致孙编译进程脱管继续写盘 | 待实现 Windows Job Object 等价进程树终止与锁验证后再评估 `win32` 支持 |
| 2026-12-05 | 升级原生 `defineSubscription` / `useSubscription` 35ms 微批流式推送 + 终态冲刷与原生通知（保留 `list`/`detail` RPC 兼容） | 否决早期客户端定时轮询 `list`/`detail`：空闲期产生持续 RPC 开销，高频编译日志延迟高且无后台完成提醒 | 下次 L1 协议清理时评估移除客户端已不再调用的 `list`/`detail` 一元 RPC |
| 2026-12-06 | Android 静态解析即时就绪 + `GradleCache` v3（逐行流式探测、变更标 `stale`）+ 实体副本 `ArtifactStore` + 多版本管理器真实二进制直连 + 单一工具链胶囊与零闪烁阻塞条 | 否决每次打开先跑冷 Gradle Sync、810 KB `tasks --all` 共用 256 KiB 日志缓冲截断、占宽 26% 的常驻右栏工具列、面板内高行高 `SettingsSelect`、瞬态加载闪黄条、强求 Xcode macOS 工程装 8 GB iOS Simulator SDK 及强绑定 `mise` shim | 后续可评估将仍寄生在 40 条运行历史中的 Xcode Scheme 探测迁入独立持久缓存并清理 `entrySchema.consumed` 遗留字段 |
| 2026-12-08 | 采用 Paseo `0.20.0` 面板与 Screen 原生 `params` schema（兼容 `{}` 启动器与 `{ directory?, runId? }`）及 `tab.setTitle` | 否决 `0.19.0` 时期的客户端内存 `focus-store.ts` 路由表：模块级内存单例在多窗口或面板延迟挂载时易丢焦点且与宿主路由生命周期脱节 | 无 |
| 2026-12-09 | Web 端双分隔条采用 Pointer Capture + rAF 直写 DOM 样式（`secondaryOffset = 6` 对齐上下分栏，`tabRef` + `320ms` 防抖相等性去重写 `tab.setState`），配合大列表/大日志渐进渲染与双入口 | 否决拖动期逐帧 `setState` 与直写 `tab.setState`（宿主每次返回新 `tab` 引用曾引发 React #185 死循环）；双入口现行以 `<workspaceId>` 与 `dir:<sha256(realpath)>` 分库而物理 `root` 写锁共享 | 已于 2026-12-10 拍板在后续 L1 任务按规范化 `realpath` 统一归并状态/产物/订阅主键（保持不同 Git worktree 隔离、保留当次运行容器供通知回跳、重写 `ArtifactStore` `storedPath` 并懒迁移旧哈希文件） |
