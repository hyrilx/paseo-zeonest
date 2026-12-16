# 工作台：构建

在工作区发现构建目标、选择工具链，并查看独立的实时输出和可复用构建产物。

功能默认关闭。启用后，既可从 Paseo 工作区 tab 栏的「＋」或工作区 Command Center 打开（绑定当前工作区），也可从**侧边栏「工作台：构建」入口**或全局 Command Center 打开独立页面。同一物理目录在工作区面板与侧边栏独立页下自动共享构建历史、已保存预设、工具链选择与产物库（不同 Git worktree 彼此隔离），关闭或切换面板再重入时直接瞬时恢复当前目标、草稿参数、筛选条件、选中的运行记录及日志阅读位并在后台静默校验，不再白屏重载；在未进入面板时，也可通过侧边栏工作区行徽标、侧边栏入口右侧状态徽标与面板 Tab 动态标题实时感知构建进度与异常。

## 核心能力（0.6.0）

- **统一目录存储与双入口共享**：按规范化物理路径（`realpath`）统一工作区面板与侧边栏独立页的状态文件、产物库、Gradle/Xcode 探测缓存与实时订阅流，兼容自动懒迁移旧版本数据；单次运行保留触发来源容器，确保构建/同步终态通知精准回跳。
- **面板重入瞬时恢复与偏好记忆**：客户端会话内完整保活目标列表、工具链/预览缓存、产物库、运行记录、日志内容与阅读位及未提交草稿参数，切走 Tab 或离开独立页后再重入零 Loading 白屏并后台静默同步；工作区面板（`tab.setState`）与独立页（`screen-state.json`）跨刷新自动持久化选中目标、Android 选型、导航/详情页签、当前运行与分栏尺寸。
- **外部工作状态感知**：通过单条宿主级轻量实时订阅驱动侧边栏工作区行徽标（`WorkspaceRowBadge`）、侧边栏「工作台：构建」入口右侧状态胶囊及面板 Tab 动态标题——运行/排队/停止中实时常驻展示，构建失败/中断持续提醒直至进入对应面板或发起新任务，构建成功短暂展示 30 秒（进入面板即消），主动停止与空闲静默不占位。
- **侧边栏独立页面与目录选择器**：支持选择已有 Paseo 项目/工作区目录或浏览/输入本地系统路径（面包屑导航、主目录/上一级、隐藏目录开关、直接输入 `~/` 或绝对路径），每次选择在宿主端持久化保存（`PASEO_HOME/zeonest/build-workbench/screen-state.json`），重复进入时自动恢复上次路径。

- **Android Gradle 专享工作台**：自动静态解析 `settings.gradle(.kts)`、`build.gradle(.kts)`、`gradle/libs.versions.toml`、`includeBuild`/`buildSrc` 约定插件（支持预编译脚本插件与 `gradlePlugin` 类插件）及 `AndroidManifest.xml`，打开即展示 Android App/Library 模块、Flavor × BuildType 变体（Variant）、`applicationId`、启动 Activity 与 `compileSdk`。无需在数百个 Gradle 任务中大海捞针，直接选择 `Module`、`Variant`、`APK / AAB / AAR` 和运行设备，即可一键执行 **Build**、**Run**（构建并经 `adb` 自动安装与启动）、**Sync**、**Clean** 与 **Stop**（含动态计时与 `adb force-stop` 停止设备上的应用）。
- **自动识别 Android SDK 与设备/模拟器**：自动按 `local.properties` → `ANDROID_HOME` → `ANDROID_SDK_ROOT` → macOS/Linux 默认路径定位 Android SDK，构建时自动注入缺失的 `ANDROID_HOME`；列出已连接 ADB 设备与可用 AVD，支持直接启动 Android 模拟器。
- **Gradle / Android 持久 Sync 缓存与变更提示**：复杂工程（含 `settings.gradle.kts`、版本目录 `libs.versions.toml`、`includeBuild`、Gradle Wrapper 及深层多模块）的 Sync 结果按工作区持久化存储于 `PASEO_HOME/zeonest/build-workbench/gradle-tasks/`，跨构建、跨重启持续复用，不再「一次构建即销毁」。构建文件变更后保留上次结果供继续使用，同时明确标注「建议重新 Sync」；诊断/执行参数（`--offline`、`--stacktrace`、`--info`、`--rerun-tasks`、`--max-workers`）不再触发重探测。
- **跨适配器产物记忆与直接复用**：构建成功后自动识别并归档 Android APK/AAB/AAR（解析 `output-metadata.json`）以及 Cargo/CMake/Tauri/Xcode/npm/pnpm 产物至 `PASEO_HOME/zeonest/build-workbench/artifacts/`（单工作区自动保留最近 24 条未固定记录，固定项免淘汰）。即使后续多次重新编译或执行 `Clean`，历史 APK 依然完整保留，可在左侧「产物」标签或控制面板直接 **安装运行**、**仅安装**、**复制路径**、**打开所在目录**、**固定/取消固定** 或 **删除**。
- **统一快捷操作栏与无阻塞工具链**：将 Android 的快捷体验扩展至全部适配器——顶部工具链状态胶囊替代常驻占宽的工具列，兼容 JDK 自动优先排序并持久化版本验证缓存；Cargo/CMake/Gradle/Xcode 支持一键 Clean 与快捷选项芯片切换；运行中主按钮动态转为带实时计时的「停止」。
- **高流畅度交互与大项目性能优化**：底部运行区高度与桌面端左侧导航栏宽度间隔条均采用 `requestAnimationFrame` 直接驱动 DOM 样式实现 60fps 零 React 重渲染拖动，搭配 `tab.setState` 320ms 防抖；运行期 1 秒计时器、目标搜索筛选、配置名称输入态下沉至局部组件并全面 `React.memo` 隔离，隐藏工具链弹窗零挂载；目标列表（首批 100 项）、产物列表（首批 40 项）与大构建日志（按 40 行分块、尾部首批 240 行）支持渐进展开与日志筛选防抖；客户端缓存同快照工具链/命令预览，服务端消除重复 Android SDK 与目标全盘扫描。

## 数据访问与安全边界

- 发现与预览只读，不执行项目命令。主动执行 Sync、Configure、构建或安装后，项目工具可按项目配置下载依赖或准备环境；npm/pnpm 在有依赖声明时先执行原生 `install`。
- 构建以 daemon 用户权限运行，只在信任项目代码时启动；所有路径、模块、变体、设备序列号、AVD 与应用包名均经过严格校验，不使用 shell 拼接执行命令。
- 运行历史、持久工具检查缓存、Gradle Sync 缓存、Xcode Scheme 缓存与产物归档统一保存在 `PASEO_HOME/zeonest/build-workbench/`，不污染工作区 Git 目录。停止通过 POSIX 进程组终止子进程树。

## 适配范围

| 技术栈 | 发现、操作与产物 |
| --- | --- |
| Android | 自动解析 `settings.gradle(.kts)`、`build.gradle(.kts)` 与 `AndroidManifest.xml`，提供 Module / Variant / APK·AAB / 设备选择与 Build / Run / Sync / Clean / Stop；自动解析 `output-metadata.json` 并归档 APK/AAB 供后续直接安装复用。 |
| Gradle | 支持 Wrapper 或已安装 Gradle，持久化保存工作区 Sync 结果（构建文件变更时标为建议 Sync 而非销毁），支持 `clean` 与非结构性诊断选项自由切换；`includeBuild` 约定插件不再误列为重复根项目。 |
| Cargo | 识别 workspace 成员及路径依赖、Rust 工具链固定、profile/features/target；支持一键 Build / Clean，通过 `compiler-artifact` 自动记录并归档可执行产物。 |
| CMake | 支持 Configure (Sync) → File API 目标发现 → Build / Clean；多配置/工具链使用独立受管构建目录，自动记录 File API 产物。 |
| Tauri | 绑定前端目录、项目声明的 Tauri CLI 与 Cargo/rustc，保持 `--no-bundle`，支持 Debug/Release 与叠加配置。 |
| npm / pnpm | 按各自 workspace 规则确定安装根与脚本包，构建前执行原生依赖准备并校验范围覆盖，观察输出目录变化。 |
| Xcode | 从 workspace 或工程查询 scheme，支持多本地 Xcode 选择、无签名 iOS Simulator 构建与 Clean。 |

## 验证方式

1. 运行 `npm run check`（分端类型检查、README 目录同步、全量单元测试、打包集成测试与双端构建）及 `npm pack --dry-run --ignore-scripts`。
2. 在已授权的独立预览宿主（`~/.paseo-zeonest-preview`）更新到当前提交，使用真实多栈项目执行端到端与明暗/宽窄屏浏览器视觉验收。
