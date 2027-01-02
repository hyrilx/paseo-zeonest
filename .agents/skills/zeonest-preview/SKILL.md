---
name: zeonest-preview
description: 在 Zeonest 仓库使用独立预览宿主（~/.paseo-zeonest-preview）进行插件部署、端到端测试、可控故障自愈、真实业务操作验收或浏览器视觉核查时使用。统一通过 npm run preview 互斥队列自发完成多 Agent 排队轮转、租约续期与释放，并在安全硬红线内授权 Agent 自行处理预览宿主可控故障及真实执行对话、工作区变更与设置调整验收。
---

# Zeonest 独立预览宿主验收与互斥队列

本技能是仓库内所有独立预览宿主操作（端到端验收、可控故障自愈、浏览器视觉核查、故障复现）的**唯一规范入口**。宿主参数与完整命令细节以 [开发与验证：真实 Paseo 验收](../../../docs/development.md#真实-paseo-验收) 为准，并发调度架构见 [ADR-0006](../../../docs/adr/0006-preview-host-mutex-fifo-queue.md)。

## 授权范围与安全硬红线

已获长期授权在独立预览宿主上部署 `zeonest`、处理预览宿主可控故障并执行真实端到端与视觉验收，无需合入 `main` 或推送远端：

- **预览宿主目录**：`~/.paseo-zeonest-preview`（预期 `serverId`：`srv_ac1vmF5PAK5F`，Web UI：`http://127.0.0.1:6799`）
- **Zeonest 设置页**：`http://127.0.0.1:6799/settings/hosts/srv_ac1vmF5PAK5F/plugins/zeonest`
- **硬性红线（任何时候绝不逾越）**：
  - **日常宿主（`~/.paseo`）绝对零触碰**：始终不在授权范围内，绝不对其安装、更新、启停、重载插件，绝不修改其配置或 `pluginsEnabled`，亦绝不启动、重启或停止其 daemon；遇到任何预览宿主异常时**绝不回退到日常宿主**。
  - **严禁绕过互斥队列执行插件部署**：禁止裸跑 `paseo plugin update --home ~/.paseo-zeonest-preview`；所有插件更新、查询与日志读取统一经由 `npm run preview` 完成（工具会自动剥离 `PASEO_HOME`/`PASEO_HOST`、拒绝 `~/.paseo` 并核对 `serverId` 与本地 Git 源）。亦不得修改任意 daemon 的 `pluginsEnabled`，或借重启 daemon 绕过构建/部署直接加载未提交源码。
  - **身份或来源错配立即停止**：`serverId` 非 `srv_ac1vmF5PAK5F`、监听地址非 `127.0.0.1:6799`、或 `zeonest` 非本地 Git 源安装时，**立即停止、释放租约（若已持锁）并报告阻塞**，不得强改配置或覆写未知实例。
  - **本机文件系统与日常数据隔离**：预览宿主只隔离 Paseo 会话、工作区注册表与插件设置，不隔离同一操作系统用户的文件系统。凡涉及磁盘文件、Git 仓库、构建产物、Pi 配置或外部状态读写的验证，**必须限定在系统独立临时目录或预览宿主 `managed` 隔离工作区并使用样例数据**，严禁指向用户日常代码库、当前开发 worktree 本身或用户真实 `~/.pi/` 等日常配置。

## 预料内可控故障自愈授权

在**仅作用于独立预览宿主（`~/.paseo-zeonest-preview`）**、**持有有效互斥租约**且**变更前完成身份与本地 Git 来源核验**的前提下，Agent 获权自行诊断并修复预料之内的宿主可控运行态故障，无需因以下常规环境问题立即中止验收：

### 允许自行处理的典型可控故障

1. **预览 daemon 版本落后 / 更新后未重启**：例如 `npm run preview -- status --check-daemon` 返回的 `daemonVersion` 低于本机 `paseo --version`，或因 Paseo 升级后旧预览进程残留、最低宿主版本不匹配导致插件部署或加载失败。
2. **预览 daemon 离线 / 意外退出 / 未启动**：例如 `acquire --deploy` 在前置健康检查报错 `localDaemon=stopped` 或 `connectedDaemon=unreachable` 时，须先完成下方离线磁盘预检（确认既有预览实例身份与本地 Git 源完整、绝不初始化全新宿主目录），再按持锁恢复步骤拉起。
3. **插件更新或重载后卡滞 / worker 未切换**：先经 `npm run preview -- ls` 与 `npm run preview -- logs` 区分原因；确认属宿主瞬态卡滞而非本轮待测代码自身缺陷时，可对预览宿主执行插件重载或 daemon 重启（**禁止用反复重启掩盖本轮改动引入的代码崩溃或加载错误**）。
4. **Web UI 短暂断连或前端旧缓存未刷新**：重新连接、硬刷新页面或点击重试同步启动快照。

### 标准自愈步序与护栏

- **先持锁、再核验、后变更**：所有直接调用 `paseo` 的恢复命令**必须先持有互斥租约**（严禁在他人持锁验收期间重启或停止预览 daemon），并在**执行任何启动/重启/重载变更之前**完成核验（任一项缺失或不符**立即执行 `npm run preview -- release` 并上报阻塞**，绝不初始化全新宿主目录）：
  - **磁盘持久化配置预检**（凡涉及 `daemon restart`、`daemon start` 或离线拉起前必查，防止下次启动绑定已被修改的监听地址或非托管插件目录）：
    - `~/.paseo-zeonest-preview/server-id` 实际内容等于 `srv_ac1vmF5PAK5F`；
    - `~/.paseo-zeonest-preview/config.json` 存在，`daemon.listen === "127.0.0.1:6799"`，且 `plugins.zeonest.path` 位于 `~/.paseo-zeonest-preview/plugins/zeonest/` 内（未指向开发 worktree）；
    - `~/.paseo-zeonest-preview/plugins/sources.json` 中 `zeonest` 为 `kind="git"` 且 `remote` 以 `file://` 开头。
  - **运行态身份与来源复核**（在线场景 `daemon restart` / `plugin reload` 前以及重启/拉起后必查）：执行 `npm run preview -- status --check-daemon` 与 `npm run preview -- ls --json` 核对 `serverId`、`listen`、`daemonVersion` 与本地 Git 来源。
- **剥离全部环境覆写**：直接执行 `paseo daemon ...` / `paseo plugin reload ...` 恢复命令时，必须显式剥离 `PASEO_HOME`、`PASEO_HOST` 与 `PASEO_SERVER_ID`（防止外部环境变量覆写磁盘 `server-id`）并固定 `--home ~/.paseo-zeonest-preview`。
- **防止恢复耗时跨越租约到期**：本机 Paseo CLI 的 `daemon start` / `daemon restart` 默认 `--timeout` 为 `600s`（与默认租期相同），且直接调用与 `npm run preview -- status` **均不会自动续租**。每次执行恢复性变更（含 `stop`、`start`、`restart`、`reload`）或重试前，**必须先执行 `npm run preview -- renew` 并确认退出码为 `0`**，且为 `daemon restart` / `daemon start` 显式传入明显短于剩余租期的 `--timeout`（如 `--timeout 120`；`daemon stop` 传 `--timeout 15`），或改用自带后台心跳续期的 `npm run preview -- run --no-daemon-check -- <恢复命令>` 包裹（已持锁重入时仅在命令执行期间心跳续租且退出不释放原租约；未持锁调用则退出后自动释放，后续须另行 `acquire --deploy`）；**若 `renew` 失败（租约已过期或易主），立即停止所有直接操作并重新排队**。

```bash
# 场景 A：预览 daemon 运行中但版本落后 / 更新后未重启 / worker 异常
npm run preview -- acquire                     # 1) 先排队拿锁（遇退出码 75 原样重跑本命令）
npm run preview -- status --check-daemon       # 2) 持锁后复核运行态 serverId、listen 与 daemonVersion
npm run preview -- ls --json                   #    复核 zeonest 为本地 Git 源（若 daemon 僵死不可达，依下方磁盘预检）
#    重启前同步完成上方「磁盘持久化配置预检」（核对 server-id、config.json 的 daemon.listen/path 与 sources.json）
npm run preview -- renew                       # 3) restart 前强制续租（必须退出码 0；失锁立即停止）
env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID \
  paseo daemon restart --home ~/.paseo-zeonest-preview --timeout 120
npm run preview -- status --check-daemon       # 4) 核对 running、serverId、listen 与 daemonVersion
# 若 daemon restart（仅重启 worker）后 daemonVersion 仍落后于 `paseo --version`，执行完整停启以更新 supervisor：
npm run preview -- renew                       #    a) stop 前强制续租（必须退出码 0；失锁立即停止）
env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID \
  paseo daemon stop --home ~/.paseo-zeonest-preview --timeout 15
#    b) 确认 stop 成功退出后，在原租约内直接复用下方场景 B 的步骤 2～5（磁盘预检 → renew → daemon start --timeout 120 → 状态/来源复核 → deploy）
npm run preview -- ls --json                   # 5) 若仅需 restart 且已恢复健康，复核来源后部署当前提交
npm run preview -- deploy

# 场景 B：预览 daemon 离线 / 未启动
npm run preview -- acquire --no-daemon-check   # 1) 先占住互斥租约（遇退出码 75 必须原样重跑 --no-daemon-check，禁止加 --deploy/--ref）
# 2) 启动前完成上方「磁盘持久化配置预检」（任一项缺失或不符立即 `npm run preview -- release` 并上报阻塞）
npm run preview -- renew                       # 3) start 前强制续租（必须退出码 0；失锁立即停止）
env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID \
  paseo daemon start --home ~/.paseo-zeonest-preview --timeout 120
npm run preview -- status --check-daemon       # 4) 核对 running、serverId=srv_ac1vmF5PAK5F、listen=127.0.0.1:6799
npm run preview -- ls --json                   #    复核 zeonest 仍为本地 Git 源
npm run preview -- deploy                      # 5) 核验通过后再部署当前提交

# 场景 C：确认非代码缺陷引起的插件瞬态卡滞（持锁状态下）
npm run preview -- status --check-daemon       # 1) 变更前复核运行态身份
npm run preview -- ls --json                   #    复核本地 Git 源并自动续期
npm run preview -- renew                       # 2) 重载前确认仍持锁并续租（必须退出码 0）
env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID \
  paseo plugin reload zeonest --home ~/.paseo-zeonest-preview
npm run preview -- ls
```

- **有限重试，不可控即止**：同一故障最多执行 **1～2 次**标准恢复（每次重试前同样须先确认 `renew` 成功）；若仍未恢复（如 daemon 启动即崩溃、端口 `6799` 被其他进程占用、`serverId`/监听地址/插件来源错配、或需要升级/重装系统级 Paseo 应用二进制），**立即执行 `npm run preview -- release` 并如实向用户报告阻塞**。
- **严禁破坏性处置**：不得删除或重置 `~/.paseo-zeonest-preview` 整个数据目录，不得对未经核实归属的进程执行 `kill -9`，不得擅自修改系统级 Paseo 安装或全局 `PATH`。
- **透明留痕**：凡执行过可控故障自愈，必须在交付说明中简明记录故障现象、执行的恢复操作与恢复后的核验状态（如重启前后的 `daemonVersion`）。

## 真实业务操作验收授权（禁止以“保护环境”敷衍略过）

独立预览宿主专为承受真实端到端验证而隔离。**只要待验证内容涉及以下能力，Agent 获权且应当在预览宿主内真实执行操作并观察完整结果，严禁为了“避免变更 preview 环境”而草草略过或仅停留在静态/空态截图**：

1. **真实对话与会话交互**：允许在预览宿主中真实新建/切换对话会话与 Agent、发送真实提示词并等待响应、测试流式输出/中断/归档等完整对话链路（覆盖时间线渲染、输入框胶囊、Tab 自动命名、会话洞察、全文检索、会话笔记、Prompt 插入等）。优先采用短提示词与最小轮次以控制耗时与开销。
2. **工作区真实变更**：允许在预览宿主中真实创建、切换、重命名、归档测试工作区，并在其中执行真实的文件增删改、Git 暂存/提交/分支切换或构建任务，以端到端验证工作区面板、文件活动、Git/构建工作台等交互链路；**所有触及磁盘的工作区必须指向独立临时目录（如 `mktemp -d "${TMPDIR:-/tmp}/zeonest-e2e-XXXXXX"`）或预览宿主 `managed` 隔离工作区并使用样例数据**，严禁挂载或修改用户日常代码库与当前开发 worktree。
3. **预览宿主与插件设置真实调整**：允许在预览宿主内真实开启/关闭 Zeonest 子功能并保存、撤销、触发自重载、调整侧边栏常驻/排序/悬停展开、编辑/保存/恢复默认/重置子功能配置、制造并验证 revision 冲突或错误提示，以及按验收需要切换预览宿主自身的深浅主题与 UI 偏好。
4. **目标宿主与隔离工作区显式锚定**：上述真实操作优先直接在预览宿主 Web UI（`http://127.0.0.1:6799`）完成；若需通过命令行辅助创建/运行/清理测试会话或工作区，**必须剥离调用方宿主与会话环境并显式指定预览目录**：`env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID -u PASEO_WORKSPACE_ID -u PASEO_AGENT_ID paseo --home ~/.paseo-zeonest-preview ...`。通过 CLI 启动测试会话时，**必须先在预览宿主创建隔离测试工作区**（`workspace create --isolation managed` 或 `workspace create --isolation local --path <独立临时目录>`）并在 `paseo run` 中**显式传入 `--workspace <预览工作区ID>`**，严禁依赖默认 `cwd` 或继承的 `PASEO_WORKSPACE_ID`（防止找不到日常宿主工作区或误挂载当前开发 worktree）。同时**严禁调用默认指向当前日常宿主 `self` 的 Paseo MCP 工具**（如不带预览 `serverId` 的 `create_workspace` / `create_agent`），防止误操作日常宿主 `~/.paseo`。
5. **验收后适度清场（不留脏现场）**：真实操作验收完毕并取证后，在 `npm run preview -- release` 前，清理本轮新建的一次性测试会话（归档）、临时测试工作区（归档/移除）及系统临时目录，并按需还原临时调整的开关/配置（**尤其新增子功能须保持默认关闭**），为下一位排队 Agent 留出整洁基线；绝不得因顾虑留痕而跳过真实操作。仅当外部前置条件确实不可用（如无可用模型 Provider/配额或缺少真机设备）时，才如实标注该子项受阻而非假称通过。

## 多 Agent 互斥队列与自发轮转

### 1. 多轮交互验收（推荐）

先在任务 worktree 创建本地提交（见 [zeonest-git](../zeonest-git/SKILL.md)），再按以下三步执行：

```bash
# 1) 排队获取互斥租约并核对 serverId 后部署当前 HEAD（也可传入 --ref <完整SHA>）
npm run preview -- acquire --deploy

# 2) 持锁期间跨多轮执行浏览器验收与排查（默认租期 600s；deploy/renew/ls/logs 自动续期，status 不会续期）：
npm run preview -- deploy   # 同轮修复并更新本轮未推送提交后原地重部署
npm run preview -- renew    # 长时间交互排查或执行自愈变更前手动续期
npm run preview -- ls       # 核对运行态与 currentRevision
npm run preview -- logs     # 查看预览宿主插件日志
npm run preview -- status   # 只读查看当前持锁者与 FIFO 队列（不续租）

# 3) 验收完成或中途遇阻放弃后，必须立即释放租约以秒级轮转给下一位 Agent：
npm run preview -- release
```

### 2. 单命令原子包裹（脚本化复现 / 自动断言）

```bash
npm run preview -- run --deploy -- <自动化验证命令及参数...>
```

工具自动完成：FIFO 排队抢锁 → 后台心跳续期 → 可选部署 → 注入 `ZEONEST_PREVIEW_*` 环境变量执行命令 → 无论成败保证释放租约。

### 3. 排队等待与退出码 `75` 自发续排

- 若其他 Agent 正持有租约，`acquire` 自动进入 FIFO 队列阻塞等待（默认 180s），并在 `stderr` 输出队位与持锁者剩余租期。
- 若单次命令超过 `--wait-timeout` 或因工具超时收到 `SIGTERM`，CLI 会保留你的 FIFO 队位进入宽限态（默认 120s）并返回**退出码 `75`**（`status: "queued"`）。
- **遇到退出码 `75` 时的标准动作**：不要放弃、不要绕过锁、**绝不擅自使用 `release --force`**；**原样重新执行上一次的 `npm run preview -- acquire ...` 命令及全部原参数**，即可自动复用原 `owner` 身份原位续排，直至前序 Agent 释放或租期到期自动轮转（在线部署场景继续执行 `acquire --deploy`；**离线自愈场景必须继续执行 `acquire --no-daemon-check`，严禁附加 `--deploy` 或 `--ref`**，否则会在接棒前再次触发离线 daemon 检查而失败）。
- 排队中途放弃请运行 `npm run preview -- cancel`；`release --force` 仅限维护者明确确认持锁者已失联时的破窗恢复。

## UI 与浏览器视觉验收规范

1. **设计与动效前置核对**：涉及可见界面、布局、样式或交互改动时，应已在设计与编码前按 `interface-design`（仅在涉及动效/过渡时按需结合 `animate-expo` 的频率与目的门控，严禁安装 `react-native-reanimated`/`expo-*` 等宿主外原生依赖）完成视觉层级、密度与状态边界设计；预览阶段重点核查实际像素渲染是否兑现上述设计并严守 React Native、Paseo 原生组件、主题 token、compact 与 SDK 边界（冷备技能未链接且本机可用时先运行 `skill-link --sync`，无冷备技能环境按同等标准执行）。
2. **极端数据压测（`break-ui`）**：涉及列表、卡片、侧边栏、弹窗或数据展示的界面改动，结合 `break-ui` 在预览隔离数据或单测 fixtures 中构造真实极端场景（超长名称/路径/分支、单字符名、缺失可选字段、`0`/`1`/高计数、窄屏 `320–390px` compact 与宽屏、明暗主题），核查 flex 挤压、文本溢出、截断/换行与操作按钮遮挡；**严禁将开发期 Demo/Worst-case 切换控件打入正式插件产物**。
3. **真机浏览器核查**：使用 `agent-browser` CLI 或环境提供的 Paseo MCP `browser_*` 工具验收；截图存入系统临时目录（绝不提交到仓库）并**实际读取图片核查像素表现**，不能仅看源码或文本快照。
4. **必测矩阵**：
   - 宽屏（如 `1440x900`）与 compact 窄屏（如 `390x844`）布局、长文本换行与溢出；
   - 深色与浅色主题对比度、边框/层次与选中态；
   - 目标功能/外壳的核心真实交互路径（如开关保存与待生效提示、撤销与自重载、搜索/标签筛选、子配置页切换返回、侧边栏折叠卷轴区与 `Escape` 关闭，以及待验证内容涉及的真实对话、隔离工作区变更与设置调整）；
   - 加载、空态、冲突或错误反馈状态。
5. **收尾与交付记录**：
   - 验收完成后清理本轮临时测试会话/工作区/临时目录并按需还原开关基线（新增子功能保持默认关闭），然后（或遇阻中止时）第一时间执行 `npm run preview -- release`；
   - 交付说明如实记录：实际使用的 UI/UX 技能（或未链接原因）、预览宿主版本、部署验证的提交 SHA、视口与主题组合、实际执行的真实操作与已验证状态（含对话/工作区/设置链路）、执行过的可控故障自愈记录（如有）、临时截图路径、清场状态及未解决问题；未执行或受阻须明确说明，不得声称验收通过。
