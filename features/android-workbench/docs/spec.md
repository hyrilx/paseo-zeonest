---
feature: android-workbench
status: active
sdkBaseline: 0.22.1
updated: 2026-12-20
---

# 工作台：Android 规格契约

## 领域术语与边界

### 核心术语

- **工具链探测（`ToolEnvironment`）**：服务端按「配置页显式路径 > 环境变量（`ANDROID_HOME` / `ANDROID_SDK_ROOT` / `SCRCPY_SERVER_PATH`）> 宿主 `PATH` 与非登录系统标准路径（`~/Library/Android/sdk`、`~/Android/Sdk`、`/opt/homebrew/bin`、`/usr/local/bin`）」顺序解析 `adb`、`emulator`、`scrcpy` 与配套 `scrcpy-server` JAR，并读取版本信息。
- **Android 设备目标（`AndroidDevice`）**：由 `adb devices -l` 识别的设备序列号（`serial`，支持 USB、模拟器 `emulator-*` 与无线 `host:port`），在线态自动探测 Android 版本、API Level、ABI、屏幕分辨率、电量百分比与模拟器 AVD 名称。
- **Logcat 查询与样式（`LogcatQuery` / `LogcatStyle`）**：兼容 Android Studio 结构化查询语法（`package:`、`tag:`、`level:`、`pid:`、`message:`、`line~:`、`-` 取反、引号与正则/大小写开关）及页内高亮查找；样式支持标准/紧凑/自定义密度、字段列开关（时间/PID-TID/Package/Tag/级别/行号）、字号（`10–18px`）、行距、自动折行、Tag 哈希着色与 3 套配色方案（`android-studio` / `high-contrast` / `minimal`），调整即时生效不重启日志流。
- **设备文件作用域（`ExplorerScope`）**：支持直接浏览设备文件系统（`/sdcard`、`/data/local/tmp` 等）及通过 `adb shell run-as <debuggablePackage>` 切换至可调试应用私有沙箱目录；上传/下载同时支持**浏览器字节通道**（base64 JSON RPC）与**宿主磁盘路径通道**，页内预览支持文本/代码/JSON 美化/XML、图片与二进制十六进制转储。
- **双引擎内嵌投屏（`MirrorSession`）**：
  - **`scrcpy` 引擎**：推送宿主 `scrcpy-server` 至 `/data/local/tmp/zeonest-scrcpy-server.jar`，经 `adb forward` 建立独立视频与控制 TCP 通道（兼容 scrcpy v2.x/v3.x/v4.x 协议帧头与旋转会话包），将 H.264 配置包与视频帧封装为二进制 `Uint8Array` 经 `defineSubscription` 推至客户端 `<HtmlFrame>` WebCodecs `VideoDecoder` 渲染，并将触控/滚轮/按键/文本/剪贴板/电源/旋转控制包低延迟写入控制 Socket。
  - **`screencap` 回退引擎**：当宿主未安装 `scrcpy`、`scrcpy-server` 握手失败、用户手动切换或客户端不支持 WebCodecs H.264 时，自动降级为 `adb exec-out screencap -p` 连续 PNG 帧流与 `adb shell input` 操控。

### 职责范围（Scope）

- 在侧边栏新增与插件名一致、标题为「工作台：Android」的顶部入口并注册全局命令中心直达独立全页工作台，支持多设备切换、无线 ADB 连接/断开与本地 AVD 模拟器一键启动。
- 提供实时微批 Logcat 查看、Android Studio 风格筛选与页内高亮搜索、预设保存、样式实时调整与日志导出。
- 提供设备文件树浏览、`run-as` 应用沙箱浏览、浏览器/宿主双通道上传下载、目录创建/重命名/删除及多格式页内预览。
- 提供内嵌 `scrcpy-server`（自动回退 `screencap`）实时投屏与操控（宽屏支持右侧停靠栏与 Logcat/文件浏览器并排）、硬件导航键、PNG 截图导出及一键拉起外部 `scrcpy` 原生窗口。

### 非目标（Non-Goals）

- 不提供交互式自由 `adb shell` PTY 终端、APK 构建/签名或 Gradle 编排（由 `build-workbench` 负责）。
- 不内嵌或自动下载 `adb` / `scrcpy` / `scrcpy-server` 二进制，不修改宿主 `PATH` 或自动提权 `adb root`。
- 不在预览器中提供直接覆写修改设备文件正文，不支持 Windows 原生宿主执行（`win32` 显式拒绝）。
- 不注册工作区面板（`addWorkspacePanel`），不跨功能导入 `build-workbench` 或壳私有源码。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`**：注册独立全页 `android-workbench-screen`、侧边栏顶部项 `android-workbench-sidebar`（显示标签与页面标题统一为 `工作台：Android`，与插件名及 `工作台：构建`/`工作台：Git` 系列保持一致，由壳透明收口于折叠卷轴区）与全局命令中心入口 `android-workbench-open`；异常时逆序回滚 cleanup，通过 `client.openSettings("android-workbench-settings")` 透传跳转自身配置页。
- **`client/settings.tsx` + `server/settings.ts`**：无论功能是否启用均可访问；使用 Paseo 原生 `defineSettings`（`id: "android-workbench-preferences"`、`scope: "host"`、`version: 1`，`{}` 解析完整默认值）与 `kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`）配置工具路径覆盖、外部 `scrcpy` 附加参数与投屏默认参数；`server/settings.ts` 同步注册只读 `probe-tools` RPC 供配置页实时诊断。
- **`server/rpc.ts` + `server/index.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册全部 22 个业务 RPC 与 2 条实时订阅（`logcat`、`mirror`），经 `activation.ts` 世代守卫拒绝未启用/启动失败/停用态调用；`server/index.ts` 激活 `AndroidWorkbenchService`，teardown 时主动终止所有受管 `logcat` / `scrcpy-server` / `screencap` 子进程、移除 `adb forward` 转发并闭合订阅流（外部脱离启动的 `scrcpy` 桌面窗口与模拟器进程独立运行，teardown 不强杀）。
  - **设备与偏好 RPC**：`list-devices`、`connect-wireless`、`disconnect-wireless`、`launch-emulator`、`get-state`、`update-state`、`probe-tools`（配置页独立注册）。
  - **Logcat 契约**：`logcat`（`defineSubscription` 40ms 微批流）、`clear-logcat`、`list-processes`。
  - **文件浏览器契约**：`explorer-list`、`explorer-list-debuggable`、`explorer-preview`、`explorer-upload-bytes`、`explorer-upload-host`、`explorer-download-bytes`、`explorer-download-host`、`explorer-mkdir`、`explorer-rename`、`explorer-delete`、`host-browse`。
  - **投屏与 scrcpy 契约**：`mirror`（`defineSubscription` 顶层 `Uint8Array` 二进制帧流）、`mirror-input`、`screenshot`、`launch-scrcpy`。

### 状态与持久化契约

| 位置 | 上限与安全语义 | 说明 |
| --- | --- | --- |
| 原生 Settings `android-workbench-preferences` | `version: 1`，`{}` 返回完整默认配置 | 存 `adbPath`、`scrcpyPath`、`scrcpyServerPath`、`scrcpyExtraArgs`、默认投屏最大边长/帧率/码率/引擎 |
| `${PASEO_HOME \|\| "~/.paseo"}/zeonest/android-workbench/state.json` | 读限 `256 KiB`，`O_NOFOLLOW` + `0o700` 目录 + `0o600` `.tmp` 原子替换 | 存 Logcat 样式配置、保存的筛选预设（上限 `24` 条）、最近设备序列号、文件浏览器书签/隐藏文件偏好与侧边投屏停靠开关；损坏静默回退默认态 |
| 临时传输目录（`os.tmpdir()/zeonest-android-*`） | 浏览器上传/下载单文件限 `32 MiB`，文本预览限 `1 MiB`，图片预览限 `8 MiB`，十六进制预览限 `64 KiB` | 浏览器通道经受控临时文件与 `adb push/pull` 交换，`run-as` 推送经 `/data/local/tmp/zeonest-push-*` 中转，`finally` 清理双端临时文件 |

### 界面与交互约束

- **三级响应式与右侧可停靠投屏栏**：宽屏（`> 1060px` 且非 `layout.compact`）支持主区域切换「Logcat / 文件浏览器 / 设备投屏」，并在 Logcat 或文件浏览器视图一键展开右侧 `340px` 停靠投屏栏（模拟 Android Studio Running Devices）；`<= 860px` 或 `layout.compact` 自动切换紧凑工具栏与弹窗预览，无弹窗打开时零挂载。
- **高频日志零卡顿与投屏零外部网络**：Logcat 服务端按 `40ms` 微批合批（单批上限 `200` 条），客户端环形缓冲 `10,000` 条并按 `320` 条尾部渐进挂载（上滚暂停追尾并显示「回到底部」）；内嵌投屏经 Paseo 原生顶层 `Uint8Array` 二进制订阅流进入 `<HtmlFrame>`（无 `connectDomains` 外链需求，远程 daemon 同样可用；PNG 帧具备最新帧背压合并），WebCodecs 解码不可用时自动降级 `screencap`。

### 公开测试接缝（Test Seams）

- **纯协议与解析接缝**：通过 `shared/logcat`、`shared/mirror-protocol` 与 `server/scrcpy-protocol` 验证 Logcat 多格式解析、结构化查询与高亮切分、二进制信封编解码、SPS AVC profile 解析与 scrcpy v2/v3/v4 视频/控制包字节级对齐。
- **服务端可控二进制与本地 TCP 集成接缝**：通过 `probeTools`、`AndroidWorkbenchService`、`MirrorSessionManager` 与 `server/{rpc,settings,index}` 注入伪造 `adb`/`emulator`/`scrcpy` 脚本与本地 TCP mock scrcpy-server，验证全链路行为与生命周期守卫。
- **客户端组件与交互接缝**：通过 `client/index.ts`、`AndroidWorkbenchScreen` 与 `AndroidWorkbenchSettings` 注入模拟 RPC/订阅/Settings 验证侧边栏「工作台：Android」入口、三标签切换、实时日志、文件预览、投屏操控与配置诊断（真实浏览器像素与明暗/compact 适配在独立预览宿主实测）。

## 核心不变量

- **同步预注册守卫与换代拒绝**：未启用、启动失败或执行 cleanup 后，`server/rpc.ts` 全部业务 RPC 与 `logcat` / `mirror` 订阅必须立即拒绝调用且零副作用，旧 RPC 句柄在重新激活后亦不可复活；配置页 `probe-tools` 在未启用态仍保持只读可用（验证：[feature.test.ts](../tests/feature.test.ts)）。
- **无 Shell 参数隔离、输入白名单与系统根目录防误删**：所有 `adb`、`emulator`、`scrcpy` 子进程强制 `shell: false`；序列号、AVD 名、包名、无线地址与 `scrcpyExtraArgs` 均经严格校验，远程路径经 POSIX 单引号转义防注入，`run-as` 路径禁止 `..` 越出沙箱，删除/重命名显式拦截 `/`、`/sdcard`、`/system`、`/data` 等受保护根目录（验证：[tooling.test.ts](../tests/tooling.test.ts)、[logcat-explorer.test.ts](../tests/logcat-explorer.test.ts)）。
- **状态文件防软链原子写与文件预览/传输体积护栏**：`state.json` 读写拒绝符号链接并采用 `0o600` 临时文件原子替换，损坏静默回退默认态；预览与传输严格受文本 `1 MiB` / 图片 `8 MiB` / 十六进制 `64 KiB` / 浏览器直传 `32 MiB` 上限约束并在 `finally` 清理临时文件（验证：[tooling.test.ts](../tests/tooling.test.ts)、[logcat-explorer.test.ts](../tests/logcat-explorer.test.ts)）。
- **Logcat 多格式解析、查询语法与样式纯前端实时生效**：支持 `threadtime,uid` / `threadtime` / `epoch` / `brief` 行解析、结构化查询（`package:` / `tag:` / `level:` / `pid:` / `message:` / 正则 / 取反 / 引号）与样式密度/配色调整，样式与筛选变更均纯客户端即时生效不重启服务端 `adb logcat`（验证：[shared.test.ts](../tests/shared.test.ts)、[logcat-explorer.test.ts](../tests/logcat-explorer.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **双引擎投屏协议字节对齐与自动降级**：`scrcpy` 控制包序列化与 v2/v3/v4 分片视频解复用严格符合上游二进制布局；当宿主未装 `scrcpy-server`、握手失败或浏览器不支持 WebCodecs 时，自动无缝降级为 `adb screencap` + `adb shell input` 并保持完整操控能力（验证：[shared.test.ts](../tests/shared.test.ts)、[mirror.test.ts](../tests/mirror.test.ts)、[client.test.tsx](../tests/client.test.tsx)）。
- **侧边栏标题与工作台系列一致性**：侧边栏顶部项展示标签、页面标题、页顶品牌徽章与命令中心标题均与 `feature.json` 名称保持一致为 `工作台：Android`（对齐 `工作台：构建`、`工作台：Git`），点击直达 `android-workbench-screen`，不注册工作区面板（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-12 | 仅注册侧边栏独立页（标题统一为 `工作台：Android`）与全局命令入口，不占工作区面板位 | 否决双入口注册工作区面板及独立英文侧边栏标题 `Android Development`：Android 设备属宿主全局资源，同时侧边栏标题需与插件名及工作台系列（`工作台：构建`、`工作台：Git`）保持一致 | 若后续需要把 Logcat 并排固定在代码工作区 Tab 旁再评估增开面板 |
| 2026-12-12 | 内嵌投屏采用 Paseo 顶层 `Uint8Array` 二进制订阅流 + `<HtmlFrame>` WebCodecs 解码，优先对接宿主 `scrcpy-server` 并自动回退 `adb screencap` | 否决在服务端开 localhost WebSocket 端口直连客户端：Paseo `<HtmlFrame>` 默认 CSP 封杀本机 HTTP/WS，且远程 daemon 无法直连宿主回环端口 | 待 Paseo 原生提供流式媒体组件或受控插件隧道后再评估 |
| 2026-12-12 | 浏览器文件上传/下载与截图使用 JSON base64 RPC，投屏视频流使用顶层 `Uint8Array` 二进制订阅 | 否决在 JSON RPC 对象内嵌套 `Uint8Array`：Paseo `0.20.0`～`0.22.1` 仅对顶层 `Uint8Array` 走二进制帧，对象内嵌会被 JSON 序列化破坏 | 待 Paseo SDK 支持结构化 multipart/二进制字段后重评 |
| 2026-12-12 | 配置页复用 `kit/client` 管工具路径与投屏默认参数，工作台运行时偏好（Logcat 样式/预设/书签/侧边投屏停靠）存宿主 `state.json` | 否决把高频调整的 Logcat 配色/字号塞进原生 Settings 表单（每次微调需走 revision 保存流，破坏工具栏即时调色体验） | 无 |
