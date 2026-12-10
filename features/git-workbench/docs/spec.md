---
feature: git-workbench
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 工作台：Git 规格契约

## 领域术语与边界

### 核心术语

- **目标作用域（`GitTargetScope`）**：贯穿全部 RPC 与仓库订阅的 `{ workspaceId?: string; directory?: string }`。工作区面板固定传 `{ workspaceId }`（服务端反查未归档工作区真实目录），侧边栏独立页面传 `{ directory }`（服务端展开 `~` 并经 `realpathSync` 校验为真实目录，`directory` 优先于 `workspaceId`）。
- **四态工作区变更与紧凑嵌套树（Compact Middle Packages）**：工作区变更按 `conflicted`、`staged`、`unstaged`、`untracked` 四组解析；目录树默认将无直接叶子的单子目录链自动折叠为单节点（保留末级目录名加粗防截断，缩进 `11px`/层、`66px` 封顶），统一复用于变更树、`/` 分支标签树与检视器文件树。
- **四态主检视器（`MainMode`）与块级补丁（Hunk Actions）**：主栏在 `working`（工作区选中文件 Diff，支持对已跟踪非冲突文件重构单 `@@` 补丁执行 `stage` / `unstage` / `revert` / `revert-staged`）、`commit`（历史提交检视）、`compare`（`baseRef..targetRef` 比较）与 `stash`（含 `^3` 未跟踪父提交回退提取）间切换。
- **进行中操作态（`OperationState`）**：探测 `gitDir` 下 `MERGE_HEAD`、`rebase-merge` / `rebase-apply`、`CHERRY_PICK_HEAD`、`REVERT_HEAD` 识别 `merging` / `rebasing` / `cherry-picking` / `reverting` / `none`，驱动继续、跳过（仅变基）、中止及冲突 `ours` / `theirs` / `mark-resolved` 快捷解决。
- **窗口化多泳道拓扑图（Commit Graph）**：基于当前分页窗口计算拓扑轨道，父提交位于窗口外时立即释放该泳道并绘制短尾线；客户端按宽屏 `10` / compact `5` 泳道硬上限折叠溢出轨道。
- **只记写操作控制台（Git Console）与跳过客户端钩子（`skipHooks`）**：Console 仅记录写操作/变更指令（含未跟踪文件物理删除时的等价 `git clean` 记录），只读查询不刷屏；会话级 `skipHooks`（默认 `false` 不持久化）向写操作透传 `noVerify: true`。

### 职责范围（Scope）

- 在工作区面板与侧边栏独立页面提供可视化变更暂存/混合回退、分栏/统一词级差异审阅、逐块 Hunk 操作、分支与 Stash 管理、多维筛选提交图、远程同步（Fetch / Pull / Push / `--force-with-lease`）、非 Git 目录初始化（`git init`）及宿主端目录切换记忆。

### 非目标（Non-Goals）

- 不托管 SSH / HTTPS / GPG 凭据，不弹出任何终端密码提示或交互式编辑器（如 `rebase -i`、编辑合并或变基提交说明）。
- 不提供无保护 `--force` 强推、远端配置增删改（`git remote add/set-url`）、远程分支删除或 Tag 增删推送。
- 不实现单行级（Line-level）暂存回退，不对 `untracked`、`conflicted` 或只读检视态启用 Hunk 写操作。
- 不接管 Submodule 递归管理、Git Worktree 增删、Git LFS 专有命令或 Git Blame，不注册 `defineSettings` 插件配置页。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/index.ts`**：注册工作区面板 `git-workbench`（动态更新 `tab.setTitle` 反映分支与变更数）、独立全屏页 `git-workbench-screen`、侧边栏顶部项 `git-workbench-sidebar`（收口于壳折叠卷轴区）及工作区/全局两条命令中心入口。
- **`server/rpc.ts` + `server/index.ts`**：遵循 ADR-0002，`server/rpc.ts` 同步预注册全部 27 个 RPC 与 `watchRepoSub`（`zeonest.git-workbench.watch`）；`server/index.ts` 启用后激活 `GitService` 与 `DirectoryStore`。`access()` 在异步解析作用域前后双检 `stopped`、`activeGitService()` 实例一致性与 `service.accept()`；teardown 时主动触发全部活跃订阅的 `closeOnStop` 并关闭 `FSWatcher`（注：已在运行中的慢 `git` 子进程不发信号强停，最多运行至 20s/60s 超时自毁）。

### 状态、缓存与并发契约

| 组件 / 存储 | 位置或容量上限 | 一致性与边界语义 |
| --- | --- | --- |
| `DirectoryStore` (`screen-state.json`) | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/git-workbench/screen-state.json`，最近目录 `12` 条（读限 `512 KiB`） | `O_NOFOLLOW` 防软链读取，缺失/损坏静默回退空列表；上次路径被删标记 `lastDirectoryValid: false`；`0o700` 目录 + 同目录 `0o600` `.tmp` 原子写入；目录浏览限 `300` 项（子目录 `<= 150` 时探测 `.git`） |
| 服务端有界内存缓存 | `headCommitCache <= 64`，40 位 SHA `commitDetailCache <= 32`，`consoleLogs <= 150` 条/目录（单条输出 `16 KiB`） | `repoCache` 每次核验 `gitDir` 存在性（`initRepo` 显式清除）；`remotesCache` 比对 `.git/config` `mtimeMs` 自动失效 |
| `watchRepoSub` 实时订阅 | 非递归 `fs.watch` 监听 `gitDir`、`refs/heads`、`repoRoot` | 过滤 `*.lock` / `node_modules` / `.git` / `COMMIT_EDITMSG` / `gc.pid` 噪声；服务端 `500ms` 防抖 + 写后 `950ms` 回声静默 + 传输层单槽 `pending` 背压合并 |
| 读写并发语义 | 只读注入 `GIT_OPTIONAL_LOCKS=0`；客户端单实例 `busy` 写互斥 | 后台只读刷新不抢 `.git/index.lock`；服务端不设跨实例仓库级写队列，多端并发写冲突直接由 Git 原生 `index.lock`（退出码 128）快速失败 |

### 界面与交互约束

- **响应式切换与零重渲染分隔条**：`layout.compact || width <= 860` 切换顶部五分区页签，`mainWidth < 560` 自动切回 `unified` Diff 并将检视器文件树收为顶部折叠抽屉。Web 端底栏高度与两处侧栏宽度分隔条采用 Pointer Capture + `requestAnimationFrame` 直改 DOM 样式，松手后落盘并以 `320ms` 防抖写入工作区面板 `tab.setState`（独立页无 `tab` 仅保会话内存态）。
- **大仓限流与渐进展开**：日志每页 `60` 条（`compare` `100` 条，筛选防抖 `260ms`）、本地/远程分支各 `400` 条、Tag `200` 条、计算 `%(upstream:track)` 活跃本地分支 `30` 条、`status` 触发 `--numstat` 单组上限 `250` 文件、单 Hunk 初始渲染 `180` 行、词级对比单行上限 `400` 字符、变更组与检视器文件树渐进展开步长 `120` 项。

### 公开测试接缝（Test Seams）

- **真实临时 Git 仓库服务端接缝**：在系统临时目录初始化真实 Git 仓库，通过 `GitService`、`DirectoryStore` 与 `server/rpc.ts` 处理器驱动暂存、块补丁、分支合并冲突、Stash、钩子跳过与未启用守卫（不 mock `git` CLI 输出以捕获真实参数兼容问题）。
- **纯解析/图布局与客户端双入口接缝**：通过 `shared/{diff-parser,graph-layout,tree-utils}` 验证高密度边界输入，通过 `client/index.ts`、`GitPanel` 与 `GitScreen` 验证响应式切换、渐进列表与 `RefreshScope` 分域刷新（Web 端 rAF DOM 分隔条拖拽需在独立预览宿主浏览器实测）。

## 核心不变量

- **未启用、已停止与跨异步换代双重守卫**：未启用、`server/index.ts` cleanup 后或异步解析作用域期间发生停用/重载换代时，所有 27 个 RPC 与 `watchRepoSub` 必须立即拒绝并抛出未启用/已停止错误；`workspaceId` 与 `directory` 皆空时拒绝执行（验证：[git-service.test.ts](../tests/git-service.test.ts)、[directory-screen.test.ts](../tests/directory-screen.test.ts)）。
- **Git 子进程非交互隔离与超时输出硬边界**：所有 `git` 子进程强制 `shell: false`，固定注入 `GIT_TERMINAL_PROMPT=0`、`GCM_INTERACTIVE=never`、`LC_ALL=C`、`LANG=C`（继续变基/拣选/撤销强制 `-c core.editor=true`，无 `stdin` 时忽略输入流），设 20s 默认 / 60s 远端超时（`SIGTERM` → 1s `SIGKILL`）及输出上限（stdout `4 MiB`、Diff `1 MiB`、未跟踪读盘 `512 KiB`、stderr `256 KiB`）（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **引用与分支名防选项注入**：所有传入 `git` 位置参数的引用名（branch / tag / remote / revision）与新建分支名严禁以 `-` 开头，拒绝 ASCII 控制字符、空白、`.lock` 结尾、`..`、`//`、`@{` 与非法修饰符（仅对锚定白名单 `stash@{n}`、`HEAD~n` 与 4～40 位十六进制 SHA 放行）（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **工作区文件相对路径边界与 `--` 参数隔离**：文件相对路径限制 `1..2048` 字符，拒绝空字节 `\0`、控制字符、绝对路径与 `..` 目录穿越，且传给 `git` 子进程时一律置于 `--` 分隔符之后，防止以 `-` 开头的文件名被解析为命令行选项（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **跨命令跳过客户端 Hook 分级矩阵**：开启 `noVerify` 时按子命令能力分级注入跳过策略并在 Console 留痕——`commit`（含联动 `push`）、`push` 与 `merge`（`start`/`continue`）叠加 `-c core.hooksPath=<NUL|/dev/null>` 与 `--no-verify`；不支持 `--no-verify` 的 `pull`、`checkout`、`createBranch(checkout)`、`rebase`、`cherry-pick` 与 `revert` 统一前置 `-c core.hooksPath`（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **空仓兼容与单块 Hunk 补丁无损操作**：非 Git 目录可识别并一键 `git init`；空仓（unborn HEAD）暂存/取消暂存、单 Hunk 四种补丁模式（`stage` / `unstage` / `revert` / `revert-staged`）及混合批量回退（tracked + untracked）不得误改同一文件相邻代码块（验证：[git-service.test.ts](../tests/git-service.test.ts)、[parsers-and-graph.test.ts](../tests/parsers-and-graph.test.ts)）。
- **Stash 未跟踪父提交提取与提交图引用隔离**：Stash 检视在常规 `stash show -p` 无输出时必须自动回退提取 `^3` 未跟踪父提交差异，且 `log --all` 全分支历史查询必须显式排除 `refs/stash` 避免污染提交图（验证：[git-service.test.ts](../tests/git-service.test.ts)）。
- **单子目录链折叠与窗口外泳道即时释放**：嵌套树对无直接叶子的单子目录链自动折叠；多泳道提交图在父提交不在当前加载窗口内时必须立即释放该泳道，严禁悬空轨道随分页累积无限右移（验证：[parsers-and-graph.test.ts](../tests/parsers-and-graph.test.ts)）。
- **独立页目录记忆原子持久化与失效平稳降级**：`screen-state.json` 通过 `O_NOFOLLOW` 读取与同目录临时文件原子写入维护最近 `12` 条目录并支持隐藏目录过滤与 `.git` 标记探测；上次目录已删除或处于非 Git 目录时平稳降级并保留目录选择器切换入口（验证：[directory-screen.test.ts](../tests/directory-screen.test.ts)、[client-panel.test.tsx](../tests/client-panel.test.tsx)）。
- **跨作用域整树重挂隔离**：切换 `host.id`、`workspaceId` 或 `activeDirectory` 时必须通过组件 `key` 整树卸载重挂，彻底隔离旧仓库表单草稿与在途慢请求响应，且客户端原生贡献 cleanup 逆序幂等释放（验证：[client-panel.test.tsx](../tests/client-panel.test.tsx)）。
- **分域精准刷新防查询风暴**：筛选条件输入或工作区局部暂存/块操作必须按 `RefreshScope` 分域刷新对应状态与 Diff，严禁每次局部暂存触发分支、Stash 与提交图全量重查（验证：[client-panel.test.tsx](../tests/client-panel.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-08 | 全量 `shell: false` + `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never` / `-c core.editor=true` 非交互执行，只读附加 `GIT_OPTIONAL_LOCKS=0` | 否决在插件内模拟 PTY 捕获密码提示或默认持锁读：后台进程挂起等待输入会卡死工作台，且后台状态刷新若持锁会频繁撞碎用户在终端执行的 `git` 命令 | 无（宿主后台安全底线） |
| 2026-12-09 | 提交图采用默认流式时间倒序 `git log` + 客户端窗口外即时释放泳道与宽 10 / 窄 5 泳道上限裁剪 | 否决 `--topo-order` 与全仓泳道保留：`--topo-order` 迫使 Git 遍历万级提交完整 DAG 后才吐出首屏 60 条导致大仓卡顿；不释放窗口外父轨道且不限上限会在密集分支仓挤没提交标题 | 无 |
| 2026-12-09 | 引用查询拆分为 4 路有界 `for-each-ref`，仅对前 30 个活跃本地分支计算 `%(upstream:track)` | 否决单次全分支带 `%(upstream:track)` 查询：在近千分支仓库中逐分支计算 ahead/behind 图遍历耗时达秒级 | 无 |
| 2026-12-09 | Web 端三处分隔条采用 Pointer Capture + rAF 直驱 DOM 样式，松手同步状态并 `320ms` 防抖写 `tab.setState` | 否决 `onPointerMove` 逐帧 `setState`：拖动中高频触发三栏大列表与 Diff 整树重渲染会导致明显掉帧 | 无 |
| 2026-12-09 | 侧边栏独立页通过宿主端 `screen-state.json` 记忆目录，与工作区面板共用同一套 `GitTargetScope` RPC | 否决仅支持已登记 Paseo 工作区或用前端 `localStorage` 存路径：非项目临时仓库需直接打开，且前端存储无法在服务端做 `O_NOFOLLOW` 与真实目录核验 | 若后续需要跨入口同步分栏宽度与 Diff 视图偏好，再评估为独立页补宿主侧布局记忆 |
| 2026-12-09 | 通过 `-c core.hooksPath=<NUL\|/dev/null>`（兼容时叠加 `--no-verify`）实现跨命令跳过客户端 Hook | 否决仅传 `--no-verify`：`pull`、`checkout`、`rebase`、`cherry-pick`、`revert` 等子命令不支持 `--no-verify` 参数但仍会触发客户端钩子 | 无 |
| 2026-12-10 | 保持服务端无跨请求写互斥队列，工作区路径维持词法边界 + `--` 分隔与 `git apply` 原生工作树校验 | 否决新增服务端 `repoRoot` 写锁队列与额外未跟踪软链 `O_NOFOLLOW` / 补丁头二次解析加固：只读已启用 `GIT_OPTIONAL_LOCKS=0`，并发写直接依托单面板 `busy` 锁与 Git 原生 `.git/index.lock` 快速失败更轻量透明；工作台以信任本地仓库为前提，不叠加冗余沙箱层 | 无（已拍板定案） |
