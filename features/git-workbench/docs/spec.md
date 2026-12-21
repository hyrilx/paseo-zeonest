---
feature: git-workbench
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
---

# 工作台：Git 规格契约

## 领域术语与边界

### 核心术语

- **目标作用域（`GitTargetScope`）与双标签目录选择器**：贯穿全部业务 RPC 与订阅的 `{ workspaceId?: string; directory?: string }`：传入 `workspaceId` 时优先向宿主 `workspaces.ref(id).refresh()` 核验未归档权威快照（已归档、ID 不匹配或宿主明确返回空目录一律拒绝），仅当宿主返回 `null`（如 Paseo `0.22.1` 插件服务端未开启 `projectless_workspaces` 能力，查不到无项目 `managed` 工作区）时回退校验客户端面板为无项目未归档工作区提供的真实 `directory`；仅传 `directory`（侧边栏独立页）时展开 `~` 并经 `realpathSync` 核验真实目录。独立页目录选择器由服务端驱动，分「项目目录」（最近目录 + 聚合 `projects.list` 与未归档 `workspaces.list` 按真实路径去重，区分主工程与独立 worktree 并标注 `.git`）与「系统路径」（宿主路径手输、面包屑、隐藏目录开关与子目录 `.git` 探测）双标签。
- **四态工作区变更、三态多选与紧凑嵌套树（Compact Middle Packages）**：变更按 `conflicted`、`staged`、`unstaged`、`untracked` 分组并支持文件/目录/分组三态复选框批量操作；`buildNestedTree` 默认将无直接叶子的单子目录链合并为单节点（根文件平齐 `depth 0`，缩进 `11px`/层、`66px` 封顶），配合 `CompactFolderLabel`「可收缩弱化前缀 + 固定加粗末级目录名」防止 Web 单行尾部省略裁掉关键末级包名，统一复用于变更树、`/` 分支标签树与检视器文件树。
- **四态主检视器（`MainMode`）与块级补丁（Hunk Actions）**：主栏在 `working`（支持对已跟踪非冲突文件抽离单 `@@` 补丁经 `stdin` 执行 `stage` / `unstage` / `revert` / `revert-staged`，其中 `revert-staged` 双步反向 `git apply` 同步撤出暂存区与工作树）、`commit`（含合并提交 `-m --first-parent` 首父差异）、`compare`（`baseRef..targetRef`）与 `stash`（含 `^3` 未跟踪第 3 父提交回退提取）间切换。
- **进行中操作态（`OperationState`）**：探测 `gitDir` 下 `MERGE_HEAD`、`rebase-merge` / `rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD` 识别 `merging` / `rebasing` / `cherry-picking` / `reverting` / `none`，驱动继续、跳过（仅变基）、中止及冲突 `ours` / `theirs` / `mark-resolved` 解决。
- **窗口化多泳道拓扑图（Commit Graph）**：支持路径、作者、分支/引用、提交 Hash、说明关键字与仅主线 6 维组合筛选；基于当前窗口预索引提交哈希，父提交不在后续可见行时立即释放泳道并绘 `7px` 短淡出尾线（`hasExternalParent`）；客户端采用禁紫/薰衣草色系的 7 色高对比调色板、自适应列距（`14→12→10px`）及宽屏 `10` / compact `5` 泳道硬上限，溢出轨道折叠至最右边缘轨并以空心圆环+右分隔线标识。
- **只记写操作控制台（Git Console）与瞬态跳过钩子（`skipHooks`）**：Console 倒序置顶展示，仅记录 `execTracked` 写操作与远端同步指令（`rmSync` 清理未跟踪文件时合成等价 `git clean -fd --` 记录），后台只读查询不入列；警告态 `skipHooks` 仅作会话级瞬态保存（默认 `false` 不持久化，推送/拉取/合并弹窗默认继承并支持单次覆盖）。

### 职责范围（Scope）

- 在工作区面板与侧边栏独立页提供变更暂存/三态多选混合回退、分栏/统一词级 Diff 审阅、单块 Hunk 四态操作、分支与 Stash 管理、6 维筛选提交图、远程同步（Fetch / Pull / Push / `--force-with-lease`、提交并推送两阶段错误解耦）、非 Git 目录 `git init` 及宿主端目录切换记忆。

### 非目标（Non-Goals）

- 不托管 SSH / HTTPS / GPG 凭据，不弹出终端密码提示或交互式编辑器（如 `rebase -i`、编辑合并或变基说明）。
- 不提供无保护 `--force` 强推、远端配置增删改、远程分支删除或 Tag 增删推送；不注册 `defineSettings` 全局配置页（布局偏好随工作区 `tab.state` 隔离保存），不跨会话持久化 `skipHooks`。
- 不实现单行级（Line-level）暂存回退，不对 `untracked`、`conflicted` 或只读检视态启用 Hunk 写操作。
- 不接管 Submodule 递归管理、Git Worktree 增删、Git LFS 专有命令或 Git Blame；不将工作台定位为抵御恶意本地仓库的多租户安全沙箱，不设服务端跨请求仓库写锁队列。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`（`GitPanel` vs `GitScreen`）**：注册工作区面板 `git-workbench`（绑定 `useWorkspaceLayout` 支持 `paseo/file` 打开源文件，实时更新 `tab.setTitle` 与 `tab.state`）、独立全屏页 `git-workbench-screen`（完全解耦 `WorkspaceLayoutProvider` 独立运行并隐藏打开源文件入口；按 `params.directory` 直达 → `host.id` 内存热缓存 `lastHostDirectoryCache` 零闪烁回显 → `directoryStateRpc` 持久恢复三层优先级选定目录；首次或失效路径回退着陆页，且**非 Git 目录态顶栏必须保留目录选择器胶囊**防误选被困）、侧边栏项 `git-workbench-sidebar`、双命令中心入口及刷新 Action。
- **`server/rpc.ts` + `server/index.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/rpc.ts` 同步预注册全部 27 个 RPC 与 `watchRepoSub`（`zeonest.git-workbench.watch`）；`server/index.ts` 启用后激活 `GitService` 与 `DirectoryStore`。`access()` 在异步解析作用域前后双检 `stopped`、`activeGitService()` 实例一致性与 `service.accept()`；teardown 时主动关闭全部活跃订阅与 `FSWatcher`（已在途慢 `git` 子进程不强杀，最长运行至 20s/60s 超时自毁）。

### 状态、缓存与并发契约

| 组件 / 存储 | 位置或容量上限 | 一致性与边界语义 |
| --- | --- | --- |
| `DirectoryStore` (`screen-state.json`) | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/git-workbench/screen-state.json`，最近目录 `12` 条（读限 `512 KiB`） | 自管状态文件采用 `O_NOFOLLOW` 读与 `0o700` 目录 + `0o600` 同目录 `.tmp` 原子写，损坏静默回退；`lastDirectory` 被删标 `lastDirectoryValid: false`；项目聚合限扫 `10,000` 工作区，`allSettled` 容错去重；系统浏览单层限 `300` 项（`<= 150` 项时探测 `.git`） |
| 服务端有界内存缓存 | `headCommitCache <= 64`，40 位 SHA `commitDetailCache <= 32`，`consoleLogs <= 150` 条/目录（单条输出 `16 KiB`） | `repoCache` 每次核验 `gitDir` 存活（`initRepo` 显式清除）；`remotesCache` 比对 `.git/config` `mtimeMs` 自动失效；不可变 40 位提交切文件免重跑 `diff-tree` |
| `watchRepoSub` 实时订阅 | 非递归 `fs.watch` 监听 `gitDir`、`refs/heads`、`repoRoot` | 过滤 `*.lock` / `node_modules` / `.git` / `COMMIT_EDITMSG` / `ORIG_HEAD` / `gc.pid` 噪声；服务端 `500ms` 防抖 + 写后 `950ms` 回声抑制 + 传输层单槽 `pending` 背压合并 |
| 读写并发与本地信任边界 | 只读注入 `GIT_OPTIONAL_LOCKS=0`；客户端单实例 `busy` 写互斥；服务端无跨请求写队列 | 后台只读不抢 `.git/index.lock`；多端并发写直接依托 Git 原生 `index.lock`（退出码 128）快速失败；本地仓库属用户共享信任域，工作树维持词法路径校验 + `--` 隔离与 `git apply` 原生边界，不做额外未跟踪软链 `O_NOFOLLOW` 或补丁头二次解析 |

### 界面与交互约束

- **响应式断点、可调宽双边栏与弹窗零空载**：`layout.compact || width <= 860` 切顶部五分区页签；宽屏左侧工作区栏（`210px ~ min(560px, 52% 面板宽)`）与检视器侧边文件树（`160px ~ min(480px, 55% 主栏宽)`）均支持指针与键盘调宽，`mainWidth < 560` 自动切回 `unified` Diff 并将检视器文件树收为顶部折叠抽屉；`width <= 540` 收起目录胶囊副路径并以 `minWidth: 0` 单行截断防挤扁图标；快速切分支与目录选择器弹窗取消固定最小高度防留白，无弹窗打开时 `GitModals` 返回 `null` 零挂载。
- **长提交说明有界折叠**：检视器提交标题默认单行截断，长标题或含正文时展示「展开说明 / 收起说明」，展开态置于 `maxHeight: 136px` 有界滚动容器内，严禁无限撑高挤占下方 Diff 空间。
- **零重渲染分隔条与 RNW 内联尺寸红线**：Web 端三处分隔条采用 Pointer Capture + `requestAnimationFrame` 直改目标面板 DOM 样式（拖动全程零 React 重渲染、零宿主写入），松手后一次性同步 React 状态并 `320ms` 防抖写入 `tab.setState`（独立页无 `tab` 仅保会话内存态）；**松手后严禁清空 `target.style` 内联宽高属性**，以免抹除 React Native Web 自身依赖的内联尺寸样式。
- **大仓限流、全量内存检索与重渲染隔离**：日志每页 `60` 条（上限 `300`，`compare` `100` 条，筛选防抖 `260ms`）、本地/远程分支各 `400` 条、Tag `200` 条、计算 `%(upstream:track)` 活跃本地分支 `30` 条、`status -uall` 触发 `--numstat` 单组上限 `250` 文件、单 Hunk 首批 `180` 行、词级对比单行 `400` 字符；变更组与检视器文件树按 `120` 项、分支树与快速切分支弹窗按每组 `60` 项渐进展开（搜索始终匹配全量内存数据；未开启多选时目录跳过递归叶子收集；提交输入态下沉至独立 `CommitComposer`）。

### 公开测试接缝（Test Seams）

- **真实临时 Git 仓库服务端接缝**：在系统临时目录初始化真实仓库与 bare 远端，通过 `GitService`、`DirectoryStore` 与 `server/rpc.ts` 驱动空仓、块补丁、合并冲突、Stash `^3`、钩子跳过与停用守卫（不 mock `git` CLI 以捕获真实参数兼容问题）。
- **纯解析/图布局与客户端双入口接缝**：通过 `shared/{diff-parser,graph-layout,tree-utils}` 与 `server/git-parsers` 验证深层包折叠、引用清洗与泳道回收；通过 `client/index.ts`、`GitPanel` 与无 `WorkspaceLayoutProvider` 的 `GitScreen` 验证响应式切换、渐进列表、目录恢复与 `RefreshScope` 分域刷新（Web 端 rAF DOM 拖拽帧率与窄屏像素裁剪在独立预览宿主实测）。

## 核心不变量

- **未启用、已停止与跨异步换代双重守卫**：未启用、`server/index.ts` cleanup 后或异步解析作用域期间发生停用/重载换代时，全部 27 个 RPC 与 `watchRepoSub` 必须立即拒绝；`workspaceId` 与 `directory` 皆空时拒绝执行（验证：[git-service.test.ts](../tests/git-service.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **Git 子进程非交互隔离与超时输出硬边界**：所有 `git` 子进程强制 `shell: false`，注入 `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`、`LC_ALL=C`、`LANG=C`（继续变基/拣选/撤销强制 `-c core.editor=true`，无 `stdin` 时忽略输入流），设 20s 默认 / 60s 远端超时（`SIGTERM` → 1s `SIGKILL`）及输出上限（stdout `4 MiB`、Diff `1 MiB`、未跟踪读盘 `512 KiB` + 首 `8 KiB` 空字节二进制检测、stderr `256 KiB`）（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **引用防选项注入、符号引用过滤与无效提交筛选降级**：传入 `git` 的引用名与新建分支名严禁以 `-` 开头，拒绝控制字符、空白、`.lock`、`..`、`//`、`@{` 与非法修饰符（仅对锚定白名单 `stash@{n}`、`HEAD~n`/`HEAD^` 与 4～40 位十六进制 SHA 放行）；远程引用解析必须剔除 `refs/remotes/<remote>/HEAD` 符号引用并剥离 `refs/*` 装饰前缀；日志按提交 Hash 筛选须先经 `rev-parse --verify <rev>^{commit}` 核验，未命中平稳返回空列表而非报错（验证：[git-service.test.ts](../tests/git-service.test.ts)、[parsers-and-graph.test.ts](../tests/parsers-and-graph.test.ts)）。
- **工作区文件相对路径词法边界与 `--` 参数隔离**：文件相对路径限制 `1..2048` 字符，拒绝空字节 `\0`、控制字符、绝对路径、`.` 与 `..` 目录穿越，且传给 `git` 时一律置于 `--` 分隔符之后防止 `-` 前缀文件名选项注入（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **跨命令跳过客户端 Hook 分级矩阵与瞬态隔离**：开启 `noVerify` 时按子命令能力分级注入并在 Console 留痕——`commit`（含联动 `push`）、`push` 与 `merge`（`start`/`continue`）叠加 `-c core.hooksPath=<NUL|/dev/null>` 与 `--no-verify`；不支持 `--no-verify` 的 `pull`、`checkout`、`createBranch(checkout)`、`rebase`、`cherry-pick` 与 `revert` 统一前置 `-c core.hooksPath`；客户端 `skipHooks` 严禁跨会话持久化（验证：[git-service.test.ts](../tests/git-service.test.ts)、[client-panel.test.tsx](../tests/client-panel.test.tsx)）。
- **空仓回退兼容、单块 Hunk 四态无损补丁与混合批量回退**：非 Git 目录可识别并一键 `git init`；空仓（unborn HEAD）`log` 返回空数组且 `unstage` 探测无 `HEAD` 时自动改用 `git rm [-r] --cached --ignore-unmatch`；单 Hunk 四种模式（`stage` / `unstage` / `revert` / `revert-staged`）与混合批量回退（按 `items` 拆分已跟踪 `checkout --` 与未跟踪删除）不得误伤同文件相邻代码块（验证：[git-service.test.ts](../tests/git-service.test.ts)、[parsers-and-graph.test.ts](../tests/parsers-and-graph.test.ts)）。
- **合并提交首父差异、Stash `^3` 回退提取与提交图引用隔离**：合并提交详情与单文件 Diff 必须携带 `-m --first-parent` 防止返回空文件列表；Stash 检视在常规 `stash show -p` 无输出时自动回退提取 `<ref>^3` 未跟踪父提交差异；`log --all` 全分支查询必须前置 `--exclude=refs/stash` 避免内部暂存节点污染拓扑图（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **提交并推送两阶段错误解耦**：`commit({ push: true })` 在本地提交已成功但后续推送失败时，必须正常返回已生成的 `hash`、`pushed: false` 与 `pushMessage`，严禁抛异常掩盖已提交事实导致重复提交（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **单子目录链折叠与窗口外泳道即时释放**：`buildNestedTree` 默认折叠无直接叶子的单子目录链并保留真实分叉点；`computeCommitGraph` 在父提交不在当前窗口后续行时必须立即释放该泳道，严禁筛选或分页时僵尸轨道无限右移覆盖提交说明（验证：[parsers-and-graph.test.ts](../tests/parsers-and-graph.test.ts)）。
- **独立页无工作区布局依赖、无项目工作区兼容、目录记忆原子持久化与非 Git 态选择器保活**：`GitScreen` 不依赖 `PluginWorkspaceLayoutProvider` 即可独立运行；`resolveTargetDir` 在携带 `workspaceId` 时优先核验宿主快照且绝不因回退绕过已归档/异常工作区，仅在宿主返回 `null` 时接受客户端工作区面板为无项目未归档工作区提供的真实 `directory` 兜底（且工作区面板非 Git 空态文案仍按 `workspaceId` 保持工作区语义）；目录枚举兼容 `0.22.1` 无项目工作区（`projectKind: null` 归一化为 `undefined`、过滤空目录）并严格通过 RPC 输出 schema；`screen-state.json` 通过 `O_NOFOLLOW` 读与同目录 `.tmp` 原子写维护最近 `12` 条目录；上次目录失效或选定非 Git 目录时平稳降级，且非 Git 态顶栏必须保留目录选择器切换入口（验证：[directory-screen.test.ts](../tests/directory-screen.test.ts)、[client-panel.test.tsx](../tests/client-panel.test.tsx)）。
- **跨作用域整树重挂隔离与逆序幂等卸载**：切换 `host.id`、`workspaceId` 或 `activeDirectory` 时必须通过组件 `key` 整树卸载重挂，彻底隔离旧仓库表单草稿与在途慢请求响应，且客户端原生贡献 cleanup 逆序幂等释放（验证：[client-panel.test.tsx](../tests/client-panel.test.tsx)）。
- **分域精准刷新防查询风暴**：首次打开 `status` 返回即优先呈现工作区；提交图筛选输入仅防抖重查 `log`，工作区局部暂存/块操作仅按 `RefreshScope` 刷新 `status`、当前 Diff 与 Console，严禁触发分支、Stash 与提交图全量重查（验证：[client-panel.test.tsx](../tests/client-panel.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-08 | 全量 `shell: false` 非交互执行，只读附加 `GIT_OPTIONAL_LOCKS=0`，Console 倒序仅记录写操作与远端同步指令 | 否决模拟 PTY 捕获密码、默认持锁读与记录只读轮询：后台进程等待输入会卡死工作台，持锁读会撞碎用户终端 `git` 命令，高频只读日志会瞬间冲掉真实操作记录 | 无（宿主后台安全底线） |
| 2026-12-08 | 检视器变更文件采用可调宽侧边垂直嵌套目录树（窄主栏收为顶部抽屉），长提交说明限制在 `136px` 有界折叠区 | 否决首版横向文件胶囊条与无界展开提交正文：多文件提交横向翻阅困难且无法按目录定位，超长提交正文会直接挤没下方 Diff 审阅区 | 无 |
| 2026-12-09 | 默认启用 Compact Middle Packages 单子目录链折叠，配合 `CompactFolderLabel` 前缀收缩 + 末级目录固定加粗 | 否决纯逐层缩进与单 `<Text>` 尾部省略：深层 Kotlin/Java 包路径会产生 6～7 层阶梯挤出文件名，且 Web 单行尾部截断会恰把最关键的末级包名裁掉 | 无 |
| 2026-12-09 | 提交图采用默认流式时间倒序 `git log` + 窗口外父泳道即时释放 + 宽 10 / 窄 5 右边缘轨空心圆环折叠 | 否决 `--topo-order` 与仅截断 `laneCount` 不裁剪坐标：`--topo-order` 迫使 Git 遍历万级提交全图后才吐首屏；不释放窗口外父轨且不设 `overflow: hidden` 会画到提交标题上方 | 无 |
| 2026-12-09 | 引用拆为 4 路有界 `for-each-ref`（前 30 活跃本地分支算 `%(upstream:track)`），`status` 保留 `-uall` 配合 `<= 250` 按需 `--numstat` | 否决单次全引用 `upstream:track`（千分支仓图遍历达秒级），亦否决将 `status -uall` 改为 `-unormal`（后者仅列出顶层未跟踪目录，导致新建深层文件无法展开预览与单选暂存） | 无 |
| 2026-12-09 | Web 端三处分隔条采用 Pointer Capture + rAF 直改 DOM（松手不清空内联 `style`）+ `320ms` 防抖写 `tab.setState` + 隐藏 Modal 零挂载 | 否决 `pointermove` 逐像素 `setState`/`tab.setState`、常驻挂载 10 个隐藏 Modal，以及松手清空 `target.style`（RNW 自身通过内联 `style` 承载宽高，清空会抹掉刚提交的新尺寸） | 无 |
| 2026-12-09 | 通过 `-c core.hooksPath=<NUL\|/dev/null>`（兼容时叠加 `--no-verify`）跨命令跳过客户端 Hook，开关仅保会话瞬态并支持弹窗单次覆盖 | 否决仅传 `--no-verify`（`pull`/`checkout`/`rebase`/`cherry-pick`/`revert` 不支持该参数但仍触发钩子），亦否决将 `skipHooks` 持久化至 `tab.state`（易导致跨会话长期静默漏检） | 无 |
| 2026-12-09 | 侧边栏独立页通过服务端 `DirectoryStore`（双标签项目聚合/系统浏览 + `screen-state.json`）共用 `GitTargetScope` RPC，非 Git 态保留顶栏选择器 | 否决前端本地文件选择器或 `localStorage`（无法浏览/校验远程 daemon 宿主文件系统），亦否决非 Git 空态卸载顶栏（会导致误选普通目录后被困在初始化页无法切走） | 若后续需跨入口同步分栏宽度与审阅偏好，再评估为独立页补宿主侧布局记忆 |
| 2026-12-10 | 保持服务端无跨请求写互斥队列，工作树路径维持词法边界 + `--` 分隔与 `git apply` 原生工作树校验 | 否决服务端 `repoRoot` 写锁队列与额外未跟踪软链 `O_NOFOLLOW` / 补丁头二次解析：外部终端与 Agent 仍会并发写同一仓，服务端排队会让慢远端/慢 Hook 挂起后续快速请求，不如单面板 `busy` + Git 原生 `index.lock`（退出码 128）快速失败透明；插件与用户选定本地仓共享信任域，仅对自有 `screen-state.json` 施加 `O_NOFOLLOW` 加固 | 无（已拍板定案） |
| 2026-12-21 | `GitPanel` 通过 `useWorkspace` 仅为 `0.22.1` 无项目未归档工作区补充透传 `directory` 兜底，服务端 `resolveTargetDir` 改为 `workspaceId` 优先反查、仅当宿主返回 `null` 时回退 `directory`；独立页「项目目录」列表继续受限于 `0.22.1` 插件服务端未开启 `CLIENT_CAPS.projectlessWorkspaces`（无项目目录可通过「系统路径」浏览） | 否决服务端继续无条件 `directory` 优先于 `workspaceId`（会绕过宿主已归档工作区校验），亦否决客户端私连 daemon WS 伪造 capability | 待上游 Paseo 插件服务端默认开启 `projectless_workspaces` 后重评是否仍需客户端兜底透传 |
