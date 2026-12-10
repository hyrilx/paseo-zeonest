---
feature: build-workbench
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 工作台：构建 规格契约

## 领域术语与边界

### 核心术语

- **构建作用域（`WorkbenchScope`）**：请求入参 `{ workspaceId?: string; directory?: string }`，服务端统一解析为 `{ id, root }`。现行实现中工作区面板主键为 `<workspaceId>`，侧边栏独立页目录模式主键为 `"dir:" + sha256(realpath)`（`directory` 优先于 `workspaceId`，导致同一物理目录在双入口下运行历史/预设/产物分库而物理 `root` 写锁共享；已拍板确认后续 L1 任务按规范化项目路径统一归并存储主键）。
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
- 自动发现宿主 `PATH`、环境变量及常见版本管理器（`mise`、`nvm`、`fnm`、`Volta`、`asdf`、`PNPM_HOME`、`rustup`、多版本 Xcode）的真实二进制并校验版本兼容性。
- 提供 Android 模块/变体静态解析、SDK 自动定位、ADB 设备/模拟器管理与 APK 一键复装运行。
- 提供微批流式构建日志订阅、构建/同步终态原生通知与宿主端目录切换记忆。

### 非目标（Non-Goals）

- 不提供自由 Shell、PTY 或交互式终端输入（全程 `stdin: "ignore"`，仅接受受控 `argv`）。
- 不接管常驻开发服务器（过滤 `dev` / `watch` / `start` / `preview`）、真机代码签名、制品上传发布（过滤 `publish` / `deploy` / `sign` / `upload` / `release` 动词）或系统安装包封装（Tauri 强制 `--no-bundle` / `--bundles none`，Xcode 强制无签名模拟器或 macOS 构建）。
- 不调用 `shims`、`corepack`、`rustup` 等代理可执行文件触发隐式联网下载，不修改宿主全局 `PATH` 或用户项目源码。
- 不维护常驻 Gradle Daemon（固定 `--no-daemon -Dorg.gradle.native=false`），不支持 Windows 原生宿主执行（`win32` 显式拒绝），不注册 `defineSettings` 插件配置页。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`**：注册工作区面板 `build-workbench`（接收 `params: { runId? }` 并按运行态动态更新 `tab.setTitle`）、独立全屏页 `build-workbench-screen`、侧边栏顶部项 `build-workbench-sidebar`（收口于壳折叠卷轴区）、工作区/全局两条命令中心入口及 `onNotificationOpen`（目录模式跳转 `build-workbench-screen` 定位 `directory + runId`，工作区模式揭示面板并打开对应工作区；注册中途异常逆序回滚）。
- **`server/rpc.ts` + `server/index.ts`**：遵循 ADR-0002，`server/rpc.ts` 同步预注册 23 个 RPC（含历史保留未由前端调用的 `list` / `detail`）与 `runs` / `run` 两个 `defineSubscription`；`access()` 在异步解析目标目录前后双检 `stopped`、`activeWorkbench()` 实例一致性与 `store.accept()`。`server/index.ts` 启用后实例化 `Workbench`；teardown 时主动向全部活跃订阅推错闭合，并终止在途构建任务与工具探测进程（最多等待 `5500ms` 结算）。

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

- **三级响应式布局**：宽屏（`> 860px` 且非 `layout.compact`）为左导航栏 + 右控制面板 + 底部 `RunDock`；compact（`<= 860px`）切换顶栏三等宽页签并在非工作台页签补快捷执行/停止按钮；超窄屏（`<= 530px`）纵向堆叠选择器并收紧次要徽标。
- **零重渲染拖拽与渐进窗口**：Web 端底栏高度与左侧栏宽度分隔条使用 Pointer Capture + `requestAnimationFrame` 直改 DOM 样式（支持键盘方向键/Home/End 调节），松手后以 `320ms` 防抖写入 `tab.setState`。目标首批渲染 `100` 项、产物首批 `40` 项、日志按 `40` 行分块且默认仅挂载尾部 `240` 行（上滚暂停跟随，缓冲区淘汰保持阅读窗口）。
- **跨作用域防串台**：切换工作区或目录时通过组件 `key` 重建整树，并配合单飞队列与递增请求序号丢弃过期发现与目录浏览响应。

### 公开测试接缝（Test Seams）

- **服务端调度与多栈适配接缝**：通过 `Workbench` 公开方法及 `server/rpc.ts` 注册表在临时隔离文件系统与可控子进程 fixture 上驱动全链路发现、准备、构建、锁排队、产物入库与流式订阅，不直接耦合内部私有 `#plan` 或 `#jobs` 结构。
- **客户端实时与双模式界面接缝**：通过 `client/index.ts`、`BuildPanel` 与 `BuildScreen` 注入模拟 RPC / `useSubscription` 通道验证通知跳转、渐进窗口与防抖持久化（注：Web 端 `requestAnimationFrame` 直改 DOM 拖拽分支需在独立预览宿主真实浏览器验收）。

## 核心不变量

- **静态发现有界只读与零软链越界**：打开面板、刷新目标与命令预览不得启动任何项目子进程或创建 `.zeonest-build` 目录；目录扫描限制深度 `< 6`、`<= 512` 目录、`<= 8192` 条目，且 `resolveWithin` 与 `readBounded` 逐层 `lstat` / `O_NOFOLLOW` 拒绝符号链接越界与超限文件（验证：[workbench.test.ts](../tests/workbench.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **纯 `argv` 白名单与禁 Shell 执行**：所有子进程强制 `shell: false`；`parseArguments` 仅执行引号与反斜杠分词而不做 shell 变量/通配展开，`options.ts` 按技术栈与 `probe`/`build` 阶段白名单拦截越权或重定向参数（验证：[options.test.ts](../tests/options.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)）。
- **JS/Rust/Tauri 范围篡改四重拦截与单命令绑定**：npm/pnpm 在预览、验证、`install` 与脚本启动前四重校验 `.npmrc`、`pnpm-workspace.yaml` 与宿主环境变量（拒绝工作区外祖先归属、外部虚拟存储根、双锁冲突、运行时自动切换及 `node_modules/.bin` 同名二进制劫持，报错只报变量名不回显敏感值）；工具链通过 `0o700` 单二进制软链目录绑定且绝不调用 `shims` / `corepack` / `rustup`（验证：[execution-context.test.ts](../tests/execution-context.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)）。
- **确定性依赖准备与包内 CLI 二次核验**：存在依赖声明的 npm/pnpm 与项目 JS Tauri 构建在非 `clean` 运行中必须同记录前置原生 `install`，准备失败或停止立即阻断构建，绝不凭现有 `node_modules` 或锁文件时间戳跳过准备；Tauri 在 `install` 后必须二次核验已安装包内 CLI 入口与哈希（验证：[preparation.test.ts](../tests/preparation.test.ts)、[execution-context.test.ts](../tests/execution-context.test.ts)）。
- **CMake / Xcode 受管隔离与计划指纹复核**：CMake 构建前必须核对 File API `codemodel-v2` 依赖图完整性及全部输入清单全文哈希，并将传递写路径纳入冲突锁；Xcode 强制清空 `XCODE_XCCONFIG_FILE`、探测量限 `256 KiB` 且按平台执行无签名构建；`start` 与 `retry` 遇计划指纹漂移必须返回 `changed` 交由用户确认（验证：[cmake.test.ts](../tests/cmake.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[adapters-generality.test.ts](../tests/adapters-generality.test.ts)、[workbench.test.ts](../tests/workbench.test.ts)）。
- **Gradle 冷 Wrapper 保护、持久缓存标旧与参数脱敏**：工具验证期绝不执行冷 Gradle Wrapper，按 Wrapper 7.3–9.5.1 × JDK 兼容矩阵优选兼容 JDK（存在 JVM 覆盖证据回退 `unknown`，不覆盖用户已存选择）；任务探测强过滤发布/签名/设备任务并限 `256` 项，`GradleCache` v3 在文件变更后保留 `ws-*` 标为 `stale`（非结构性诊断参数免重探测），跨工作区 `shared-*` 严禁写入 `-P`/`-D` 原始参数（验证：[gradle-runtime.test.ts](../tests/gradle-runtime.test.ts)、[gradle-cache.test.ts](../tests/gradle-cache.test.ts)、[native-projects.test.ts](../tests/native-projects.test.ts)、[workbench-state.test.ts](../tests/workbench-state.test.ts)）。
- **Android 静态解析隔离、ADB 参数白名单与跨 Clean 产物复装**：Android 工作台静态解析 settings/build/catalog/约定插件与 Manifest 即时提供变体操作，仅对 Android 项目自动注入缺失 `ANDROID_HOME`（不污染纯 JVM Gradle）；设备序列号、AVD 列表包含性、包名与 Activity 均经正则校验；归档 APK 跨 `Clean` 与重启持久保留并支持直接 `adb` 复装运行（验证：[android-and-artifacts.test.ts](../tests/android-and-artifacts.test.ts)）。
- **分层队列限流与父子写锁互斥**：全局活跃队列上限 `12`、并发运行上限 `2`；任意两任务的冲突写锁路径存在父子目录包含关系（含跨工作区共享输出目录或同目录双入口）时必须串行排队（验证：[workbench.test.ts](../tests/workbench.test.ts)、[cmake.test.ts](../tests/cmake.test.ts)）。
- **POSIX 进程组连带终止与未退锁死保护**：停止运行中任务必须向负 PID 进程组发送 `SIGTERM`（1 秒未退升级 `SIGKILL`）并轮询至进程组彻底消失才释放写锁；5 秒仍存活则降级为 `interrupted` 并保持写锁拒绝重试，单运行日志环形限流 `256 KiB` 且显式标记截断（验证：[workbench.test.ts](../tests/workbench.test.ts)）。
- **同步预注册守卫与停用断流**：`server/rpc.ts` 同步预注册全部 23 个 RPC 与 2 个订阅，未启用、已停止或异步解析作用域期间发生停用/重载时必须立即拒绝调用，并在 teardown 时主动向所有活跃订阅流推错闭合（验证：[realtime.test.ts](../tests/realtime.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **零轮询微批日志窗口与终态通知精准路由**：客户端纯靠 `useSubscription` 消费 `35ms` 微批增量日志且在上滚暂停与缓冲区淘汰时保持当前阅读窗口；终态通知仅对 `success` / `failed` 触发（主动停止不通知，发送异常隔离），点击通知按工作区或目录模式精准定位目标运行记录（验证：[realtime.test.ts](../tests/realtime.test.ts)、[client-realtime.test.tsx](../tests/client-realtime.test.tsx)、[output-experience.test.ts](../tests/output-experience.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-22 | 全栈 `shell: false` + POSIX 负 PID 进程组托管 + Gradle `--no-daemon`，并在 `win32` 显式拒绝执行 | 否决自由 shell 字符串、常驻 Gradle Daemon 与仅杀直接子进程：shell 拼接有注入风险，常驻 Daemon 在多 JDK 切换与插件卸载时残留孤儿进程，仅杀外层 `npm`/`gradlew` 会导致孙编译进程脱管继续写盘 | 待实现 Windows Job Object 等价进程树终止与锁验证后再评估 `win32` 支持 |
| 2026-12-05 | 升级原生 `defineSubscription` / `useSubscription` 35ms 微批流式推送 + 终态通知（保留 `list`/`detail` RPC 兼容） | 否决早期客户端定时轮询 `list`/`detail`：空闲期产生持续 RPC 开销，高频编译日志延迟高且无后台完成提醒 | 下次 L1 协议清理时评估移除客户端已不再调用的 `list`/`detail` 一元 RPC |
| 2026-12-06 | Android 静态语法解析即时就绪 + `GradleCache` v3（持久保留、变更标 `stale`）+ 实体副本 `ArtifactStore` + 多版本管理器真实二进制直连 | 否决每次打开必先跑冷 Gradle Sync、构建一次即销毁探测缓存、仅原地引用构建目录（`Clean` 后基线包丢失）及强绑定 `mise` shim（非 `mise` 环境不可用且 shim 会隐式联网下载） | 后续可评估将仍寄生在 40 条运行历史中的 Xcode Scheme 探测迁入独立持久缓存并清理 `entrySchema.consumed` 遗留字段 |
| 2026-12-08 | 采用 Paseo `0.20.0` 面板与 Screen 原生 `params` schema（`{ directory?, runId? }`）及 `tab.setTitle` | 否决 `0.19.0` 时期的客户端内存 `focus-store.ts` 路由表：模块级内存单例在多窗口或面板延迟挂载时易丢焦点且与宿主路由生命周期脱节 | 无 |
| 2026-12-09 | Web 端双分隔条采用 Pointer Capture + rAF 直写 DOM 样式（`320ms` 防抖写 `tab.setState`），配合大列表/大日志渐进渲染与工作区/目录双入口 | 否决拖动期逐帧 `setState` 与全量日志挂载（百目标/千行日志下严重掉帧）；双入口现行分别以 `<workspaceId>` 与 `dir:<sha256(realpath)>` 隔离状态记录并共享物理 `root` 写锁防并发写冲突 | 已于 2026-12-10 拍板确认双入口同目录分库不符合预期，排期在后续 L1 任务中按规范化项目路径（`realpath`）统一归并运行历史、保存预设与产物归档主键 |
