# 工作台：Android（`android-workbench`）

在 Paseo 侧边栏提供面向 Android 开发的独立调试工作台（侧边栏入口标题为 **Android Development**），交互与能力参考 Android Studio 的 **Logcat**、**Device Explorer** 与 **Running Devices**。

## 入口与启用

- 功能默认关闭。在 Zeonest「功能集」中开启 **工作台：Android** 并重载插件后生效。
- 启用后可从侧边栏折叠卷轴区点击 **Android Development**，或在全局 Command Center 搜索「Android Development / 工作台：Android」进入页面。
- 顶部设备栏支持在多台 USB / 模拟器 / 无线 ADB 设备间快速切换，支持 `adb connect` 连接无线调试设备，并可在检测到 Android SDK Emulator 时一键启动本地 AVD。

## 核心能力

### 1. ADB Logcat
- **实时微批日志流**：通过 Paseo 原生实时订阅流式输出设备日志，自动解析 `threadtime,uid` / `threadtime` / `epoch` 格式并定期关联运行中进程包名（`ps`）。
- **Android Studio 风格筛选**：支持结构化查询语法 `package:`、`tag:`、`level:`、`pid:`、`message:`、`line~:`、`-` 排除、引号、大小写/正则开关，以及按级别（`V`/`D`/`I`/`W`/`E`/`A`）、进程包名、缓冲区（`main`/`system`/`crash`/`events`）筛选和命名筛选预设保存。
- **页内搜索与高亮**：内置查找条，支持高亮匹配文本、上一条/下一条跳转与正则搜索。
- **实时样式定制**：支持 `Standard`（标准）、`Compact`（紧凑）、`Custom`（自定义）视图密度，切换 `Android Studio 经典` / `高对比度` / `极简柔和` 三套配色方案，调整字号（`10–18px`）、行距、时间戳格式、PID-TID/包名/Tag/级别徽标/行号显示开关、Tag 哈希着色及自动折行；所有样式即时生效且持久化保存。
- **常用控制**：暂停/继续（带未读缓冲计数）、清空设备 Logcat 缓冲（`adb logcat -c`）、滚离自动暂停与「回到底部」、单行详情展开与一键按 Tag/包名快速筛选、导出 `.log` 文件或复制到剪贴板。

### 2. 设备文件浏览器（Device Explorer）
- **目录导航与 `run-as` 应用沙箱**：支持面包屑、直接路径跳转、常用书签（`/sdcard`、`/sdcard/Download`、`/sdcard/DCIM`、`/data/local/tmp`）、隐藏文件开关，以及一键切换至可调试第三方应用的 `run-as <package>` 私有目录。
- **双通道上传与下载**：
  - **浏览器通道**：Web/Electron 端直接调用系统文件选择器上传到设备（单文件上限 `32 MiB`）或触发浏览器保存下载。
  - **宿主路径通道**：通过宿主目录选择器直接从 Paseo daemon 宿主机磁盘推送（`adb push`）或导出设备文件到宿主机目录（适合远程 daemon 或大文件）。
- **多格式页内预览**：支持文本/代码/XML/JSON（含一键 JSON 美化与复制，上限 `1 MiB`）、图片（PNG/JPEG/WebP/GIF/SVG，上限 `8 MiB`）及二进制文件十六进制 + ASCII 转储预览（前 `64 KiB`）。
- **文件管理**：支持新建文件夹、重命名与带二次确认的删除（内置受保护系统根目录防误删保护）。

### 3. 设备投屏与 scrcpy 集成（Running Devices）
- **双引擎内嵌投屏与操控**：
  - 当宿主机已安装 `scrcpy`（含配套 `scrcpy-server`）时，优先推送并对接宿主 `scrcpy-server` 协议，通过 Paseo 原生二进制订阅流 + `<HtmlFrame>` WebCodecs `VideoDecoder` 低延迟解码 H.264 画面，并直接向控制 Socket 注入点击、拖动、滚轮滚动、键盘输入与剪贴板粘贴。
  - 当宿主机未安装 `scrcpy`、`scrcpy-server` 启动失败或客户端不支持 WebCodecs 时，自动无缝降级为 `adb exec-out screencap -p` 连续画面流 + `adb shell input` 点击/滑动/按键操控。
- **宽屏侧边停靠模式**：宽屏（`> 1060px`）下可在 Logcat 或文件浏览器视图点击顶栏「侧边投屏」，将设备实时画面停靠于页面右侧并排调试。
- **硬件控制条与外部 scrcpy**：提供返回、主页、最近任务、电源、音量 +/-、旋转屏幕、展开通知栏、文本/剪贴板输入、PNG 截图导出，以及在检测到宿主 `scrcpy` 时一键拉起独立原生 `scrcpy` 桌面窗口。

## 配置与数据存储

- **配置页（功能关闭时同样可用）**：可在 Zeonest 功能集卡片点击「配置」或从工作台右上角设置图标直达，支持实时探测宿主 `adb`、`scrcpy`、`scrcpy-server`、`emulator` 路径与版本，并覆盖自定义路径、外部 `scrcpy` 附加参数（默认 `--stay-awake`）以及默认投屏引擎/分辨率/帧率/码率。
- **本机访问与数据落盘**：
  - 原生配置存于宿主设置文档 `android-workbench-preferences`（版本 1）。
  - Logcat 样式、筛选预设、最近设备、文件浏览器偏好与侧边投屏停靠状态持久化于 `${PASEO_HOME:-~/.paseo}/zeonest/android-workbench/state.json`（`0o600` 原子写入，拒绝符号链接）。
  - 仅在用户主动操作时执行本地 `adb`、`emulator`、`scrcpy` 子进程（全程 `shell: false`），不访问外部网络，不支持 Windows 原生宿主。

## 验证

```bash
npm test -- features/android-workbench/tests
npm run check
npm pack --dry-run --ignore-scripts
```
