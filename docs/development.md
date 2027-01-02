# 开发与验证

## 环境与依赖

要求 Node.js 22+、npm 和 Paseo 0.22.1+。执行 `npm ci --ignore-scripts` 安装锁定开发依赖。SDK 固定为 `@getpaseo/plugin@0.22.1`，不能用在线文档里的新 API 替代该版本类型。

宿主提供 SDK、React、React Native、TanStack Query 与 Zod，保持 external。可静态打包的普通第三方库与开发工具一并维护在根 `devDependencies` 与 `package-lock.json` 中，构建时由 esbuild 静态打入对应端 bundle，不保留悬空的 npm 导入，因此预构建包无需 `node_modules`。若未来确需无法打包的原生模块、外部运行资源或独立安装步骤，须另行决定和验证，不暗中改变安装模型。

类型检查按运行端严格隔离（由 `tools/typecheck.mjs` 驱动）：
- `shared`：不含 Node 与 React 全局类型，仅提供最小跨端标准 JS 运行时类型。
- `client`（含 `kit/client` 与内存客户端组合入口）：仅含 React 类型与跨端标准类型，禁止 Node 全局类型（如 `process`、`Buffer`）。
- `server`（含内存服务端组合入口）：仅含 Node 类型，禁止 React/JSX 全局类型。
- `tests`（`tsconfig.tests.json`）：覆盖根测试与递归功能测试，排除 fixtures。

## 命令

| 命令 | 目的 |
| --- | --- |
| `npm run feature:new -- --help` | 查看单目录功能脚手架参数（支持 `--settings`、`--rpc`） |
| `npm run hooks:install` | 每次克隆后启用本仓库的 pre-commit hook，不改全局配置 |
| `npm run docs:features` | 从 `feature.json` 更新 README 的功能目录生成区 |
| `npm run docs:features -- --check` | 仅检查 README 功能目录是否同步，过期时失败且不写入 |
| `npm run docs:check` | 校验 `docs/adr/` 索引、`features/<id>/docs/spec.md` 结构/测试链接与文档相对链接，阻断主干遗留临时计划 |
| `npm run typecheck` | 运行分端（shared/client/server）、内存组合入口和测试的 TypeScript 检查 |
| `npm test` | 递归运行单元测试（默认跳过耗时打包测试）；支持过滤参数如 `npm test -- ui` 或 `npm test -- tests/shell.test.ts` |
| `npm run test:package` | 单独运行干净源码准备、打包与无依赖预构建包集成测试 |
| `npm run build` | 运行端类型/源码边界/配置页 ID 唯一性校验，输出双端 bundle，检查原生入口图与 external（不修改 README） |
| `npm run bundle:check` | 仅检查已构建的产物 |
| `npm run preview -- --help` | 独立预览宿主互斥排队调度、宿主身份核对、部署、日志与单命令包裹 |
| `npm run check` | 全量校验：`typecheck` + `docs:features -- --check` + `docs:check` + `test` + `test:package` + `build` |
| `npm pack --dry-run --ignore-scripts` | 已构建后审查包内容，不发布 |

构建按功能 ID 稳定排序，校验目录/ID 匹配、六项元信息、`README.md` 存在、SemVer、标签、入口冲突、配置页 `id` 唯一性及至少一个业务入口。没有需人工维护的接线清单。`client/` 和 `server/` 是保留输出目录，构建时会删除重建；不在里面放手写文件。

### README 功能目录与提交 hook

`features/<id>/feature.json` 是六项展示元信息的唯一来源。生成器复用构建扫描与校验，在 README 的 `zeonest:features:start` / `zeonest:features:end` HTML 注释之间生成按 ID 排序的表格，包含名称、ID、描述、版本、标签和作者，并链接到功能 README；只替换生成区。生成结果随源码提交，供仓库页面直接展示，不是运行期接线清单。

每次克隆后运行 `npm run hooks:install`，将本仓库 `core.hooksPath` 设为 `.githooks`。命令会替换本仓库已有的 hooksPath；已有自定义 hook 时先合并。仓库不会通过 npm 生命周期脚本或安装插件自动配置 Git hook。

`pre-commit` 在暂存的功能元数据或 README 变更时运行：将 Git 暂存区检出到临时目录，使用同一生成器更新暂存的 README，并将生成区同步到工作区。未暂存的功能不进入表格；README 手写部分保持各自在暂存区和工作区中的内容。无效元信息或生成区标记会阻止提交，临时目录会清理。

也可手动运行 `npm run docs:features` 后提交 README；`npm run check` 会运行 `npm run docs:features -- --check` 确保目录同步，而 `npm run build` 保持纯构建不改写工作区文档。

源码边界检查覆盖静态 import/export、type-only、import 类型查询、类型引用和传递依赖。运行源码不得导入测试/fixtures、仓库根开发工具、根模块、其他功能或壳内部实现；`kit/client/` 仅允许被客户端源码按需导入且自身不得依赖壳、功能或 Node。本端的业务 `tools/` 子目录是普通运行源码，不按目录名拒绝。shared 不引入任何端专用依赖。第三方声明与运行实现均检查，拒绝非静态模块加载及运行源码软链接。

本地 `.svg` 静态导入使用既有 esbuild 文本 loader，源级检查仍校验词法/真实路径归属，不泛化放行未知或缺失的导入。

产物检查只允许原生入口及本端 `bundle.js` 两个模块出现在宿主的本地输入图中。所有本地实现均已打入 bundle，不留下 features/shell/kit/tests 路径导入。宿主库不打包第二份；服务端 Node 内建模块可 external。

## 源码安装与预构建包

Paseo 0.22.1 支持 manifest `build` 的 argv 数组，准备命令与目录归属以固定版本源码为准：

- [manifest](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/server/src/server/plugins/manifest.ts)
- [准备命令执行](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/server/src/server/plugins/preparation-build.ts)
- [宿主编译器](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/server/src/server/plugins/compiler-build.ts)
- [宿主模块](https://github.com/getpaseo/paseo/blob/v0.22.1/packages/server/src/server/plugins/plugin-sdk-specifiers.ts)

仓库的 manifest 声明：

```json
{ "build": [["node", "tools/prepare.mjs"]] }
```

同一个小入口处理两种明确的内容：

1. **本地/Git 源码目录**存在 `shell/`：执行 `npm ci --include=dev --ignore-scripts`，再 `npm run build`。因此 Git 不需要提交产物，也不依赖宿主获取源码时可能跳过的 npm 生命周期脚本。明确包含 dev 是因为构建工具与所有待内联库都在 `devDependencies` 中。
2. **预构建包**不含 `shell/`：只校验两个入口与两个 bundle 存在，不安装依赖、不调用缺失的源码工具。该入口自身仅使用 Node 内建模块，随运行包分发。当前预构建包无 `dependencies`，无需 `node_modules`。

`npm pack` 的 prepack 也使用这个准备入口。使用 `--ignore-scripts` 做 dry-run 时必须先 build/check，不能把旧产物当成新版本。

运行包白名单为 manifest、README、OVERVIEW、插件图标（`assets/icon.png`）、两个固定入口、两个 bundle 及其原生类型声明，以及 `tools/prepare.mjs`。不包含 `shell/`、`kit/`、`features/` 手写源码、原始 SVG（`assets/icon.svg`）、测试、fixtures、其余开发工具、skills 或 docs。

## 自动化覆盖

根 `tests/` 承载壳（`shell.test.ts`、`ui.test.ts`、`reload.test.ts`）、配置积木（`kit.test.ts`）、工具与边界（`tooling.test.ts`、`readme.test.ts`、`docs-check.test.ts`、`preview.test.ts`）以及干净源码准备与预构建包集成测试（`package.test.ts`）；功能自有测试放在 `features/<id>/tests/`。

覆盖默认关闭、未知 ID、待生效状态与撤销、固定服务端快照、客户端重试与单功能启动错误隔离、透明 `openSettings` 子配置直达、原生 `Modal` 浮层侧边栏折叠卷轴区与实时排序/常驻、两端异步关闭、清理顺序/幂等与失败、配置积木草稿/校验/冲突/恢复默认/重新读取，以及空功能集、脚手架（含 `--settings` / `--rpc`）、元信息/README/配置 ID 冲突、分端类型隔离、源码边界、打包集成测试与多 Agent 独立预览宿主互斥租约/FIFO 队列轮转。

## 独立子 Agent 审查闭环

在确定性 `npm run check` 与真实宿主预览验收之间，仓库对 **L1 / L2 任务与非 L0 疑难修复** 引入基于宿主 `paseo-advisor`（`/skill:paseo-advisor`）的零人工介入独立审查闭环（完整规范见 [.agents/skills/zeonest-review/SKILL.md](../.agents/skills/zeonest-review/SKILL.md)，架构取舍见 [ADR-0007](adr/0007-subagent-review-and-discretionary-convergence.md)）：

- **分级卡点与时序**：L0 微改免审；L2 与重型 L1 在契约/ADR 草案落盘后、大规模编码前执行 1 轮方案前审；所有 L1/L2 与非 L0 排障严格按 `npm run check 全绿 → 独立审查与修复复测 → git commit → npm run preview 排队验收` 推进，不在持有预览互斥锁期间空等审查推理，也严禁共享 worktree 的只读审查子 Agent 执行 `npm run build`、`npm run check`、`npm run docs:features`、`npm run preview` 或写文件。
- **有据自由裁量与防死循环收敛**：优先跨底层模型家族选取高推理审查 Profile；主 Agent 保有最终裁量权（`采纳修复` / `有据驳回` / `延后登记` / `升级确认`），驳回 `P0`/`P1` 须在提交正文与交付报告的 `Review` 账本写明一句源码或 `spec.md`/`ADR` 反证；以「无未决有效 `P0`/`P1`」而非「0 条评论」为收敛出口，仅在 `P0` 或非平凡 `P1` 修复后复用同一 Advisor 会话做严格定界的增量复审（常规 ≤2 轮、硬上限 3 轮，拒绝虚构场景与过度防御牛角尖问题，退出必 `archive_agent`）。

## 真实 Paseo 验收

> 本文节为 Zeonest 仓库内端到端与视觉验收的**唯一权威参考**；独立验收技能见 [.agents/skills/zeonest-preview/SKILL.md](../.agents/skills/zeonest-preview/SKILL.md)（`zeonest-shell`、`zeonest-feature`、`zeonest-git`、`zeonest-diagnose` 统一委托该技能执行）。架构决策见 [ADR-0006](adr/0006-preview-host-mutex-fifo-queue.md)。

### 独立预览宿主与多 Agent 互斥队列（已获长期授权）

worktree 开发模式下，已获长期授权在独立预览宿主上更新 `zeonest` 并在浏览器内完成端到端测试与视觉验收，无需合入 `main`、推送远端或触碰日常宿主：

- 预览宿主目录（`--home`）：`~/.paseo-zeonest-preview`（`$HOME/.paseo-zeonest-preview`）
- 监听地址与 Web UI：`http://127.0.0.1:6799`（Zeonest 设置页：`http://127.0.0.1:6799/settings/hosts/srv_ac1vmF5PAK5F/plugins/zeonest`）
- 预期 `serverId`：`srv_ac1vmF5PAK5F`
- 插件来源：本地 Git 仓库 `git:file:///Users/hyrilx/02-dev/paseo-zeonest`（Paseo 按 `--ref` 检出到预览宿主自身目录并独立构建，不绑定任务 worktree 路径）
- 互斥队列状态目录：`~/.paseo-zeonest-preview/zeonest-preview-queue/`（跨全部 worktree 共享，由 [tools/preview.mjs](../tools/preview.mjs) 以 POSIX 原子目录锁维护）

为避免多个并行 Agent 同时更新预览宿主或在同一页面互相踩踏，**所有预览宿主更新、验收与诊断必须统一经由 `npm run preview` 完成，禁止绕过队列直接执行裸 `paseo plugin update --home ~/.paseo-zeonest-preview`**。工具自动剥离继承的 `PASEO_HOME`/`PASEO_HOST`、拒绝日常宿主 `~/.paseo`、核对 `serverId` 与本地 Git 来源，并按 `PASEO_AGENT_ID` / `PI_SESSION_ID` / worktree 路径稳定识别当前调用方身份。

#### 多轮交互验收（推荐）

每轮在任务 worktree 完成本地提交后执行：

```bash
# 1. 排队获取互斥租约并核对 serverId 后部署当前 HEAD（或附加 --ref <完整SHA>）
npm run preview -- acquire --deploy

# 2. 持锁期间可跨多轮打开 http://127.0.0.1:6799 进行浏览器与像素验收：
#    - 同轮修复并重新提交后原地重部署（自动续期）
npm run preview -- deploy
#    - 长时间验收按需续期（默认租期 600s；deploy/ls/logs 也会自动续期）
npm run preview -- renew
#    - 查看运行态、日志或当前排队情况
npm run preview -- ls
npm run preview -- logs
npm run preview -- status

# 3. 验收完成（或中途遇阻放弃）后必须立即释放，秒级轮转给下一位排队 Agent：
npm run preview -- release
```

#### 单命令原子包裹验收

适用于脚本化端到端复现或自动断言（自动排队拿锁 → 后台心跳续期 → 可选部署 → 执行命令 → 无论成败自动释放）：

```bash
npm run preview -- run --deploy -- <自动化验证命令及参数...>
```

#### 自发队列轮转规则

- **遇到占用时自动排队**：若其他 Agent 正持有租约，`acquire` 会自动进入 FIFO 队列阻塞等待（默认 180s）并向 stderr 打印当前队位与持锁者剩余租期。
- **退出码 `75` 原位续排**：若单次命令达到 `--wait-timeout` 或因工具超时收到 `SIGTERM`，CLI 会将你的队位转入宽限态（默认保留 120s）并返回退出码 `75`（`status: "queued"`）。此时**不要强抢、不要改用 `--force`**，原样重新执行上一次的 `npm run preview -- acquire ...` 命令及原参数即可原位继续等待，直到前序 Agent 释放或租期到期自动接棒（离线自愈场景须继续执行 `acquire --no-daemon-check`，严禁附加 `--deploy` 或 `--ref`）。
- **防死锁与交接窗口**：若前序 Agent 异常中断未释放，租约到期（默认 600s）自动回收；若锁已空闲而队首仍处于宽限态未回来认领，超过交接窗口（默认 30s）后自动跳过并轮转给下一位。排队中途放弃请运行 `npm run preview -- cancel`；`release --force` 仅限维护者确认持锁者已失联时的破窗恢复。

### 安全边界与自治放权

- **可控故障自愈（仅限独立预览宿主）**：在持有预览互斥租约的前提下，遇到预料之内的预览宿主可控运行态故障（如预览 daemon 版本落后于本机 CLI / 更新后未重启、预览 daemon 意外离线未启动、或确认非代码缺陷引起的插件 worker 瞬态卡滞），允许按 [.agents/skills/zeonest-preview/SKILL.md](../.agents/skills/zeonest-preview/SKILL.md) 执行标准恢复：**变更前先核验身份与本地 Git 插件来源**（在线复核 `status --check-daemon` + `ls --json`；凡执行 `daemon restart` / `start` 或离线拉起前均须核对磁盘 `server-id` 内容、`config.json` 的 `daemon.listen` 与 `plugins.zeonest.path`、`plugins/sources.json` 的 Git 源），**每次恢复命令（含 `stop` 与 `start` 各自）前确认 `npm run preview -- renew` 成功**（失锁立即停止；完整停启须确认 `stop` 成功后再在原租约内重复磁盘预检、`renew` 与 `start`），显式剥离 `PASEO_HOME`/`PASEO_HOST`/`PASEO_SERVER_ID` 并固定 `--home ~/.paseo-zeonest-preview`，且为 `daemon restart`/`start` 传入短于剩余租期的 `--timeout`（如 `120`）或以 `preview run` 心跳包裹；恢复后核验 `serverId`、`listen`、`daemonVersion` 与插件来源再部署。有限次（1～2 次）恢复仍失败时立即释放租约并上报阻塞。
- **硬性阻断条件**：`serverId` 或监听地址不匹配、`zeonest` 未按本地 Git 源安装、目录未初始化、端口冲突或需要变更系统级 Paseo 安装时，**必须立即停止、释放租约并报告阻塞**，绝不强改配置、删库重置或回退到日常宿主。
- **真实操作验收授权与本机隔离**：预览宿主内部状态（测试对话与 Agent 会话、预览宿主内工作区创建/切换/变更/归档、Zeonest 功能开关/配置修改与自重载、预览宿主主题与 UI 偏好）已获授权按待验证内容真实执行，**不得以“避免变更预览环境”为由略过实际验收**。优先直接在预览 Web UI 执行；若用 CLI 辅助操作，必须剥离宿主与会话环境变量并显式锚定目标（`env -u PASEO_HOME -u PASEO_HOST -u PASEO_SERVER_ID -u PASEO_WORKSPACE_ID -u PASEO_AGENT_ID paseo --home ~/.paseo-zeonest-preview ...`），运行会话前须先创建预览隔离工作区并显式传 `--workspace <ID>`（不依赖默认 `cwd` 或继承工作区），严禁误用默认指向日常宿主的 MCP `self`。同时预览宿主不隔离本机操作系统文件系统，涉及磁盘文件、Git 仓库、Pi 配置或外部状态读写的测试工作区必须限定在独立临时目录或预览宿主 `managed` 隔离目录与样例数据内，不得改动用户日常数据；验收后清理本轮临时测试会话/工作区/临时目录并按需还原开关基线（新增功能保持默认关闭）。
- **日常宿主红线**：日常宿主（`~/.paseo`）始终不在许可范围内，未经额外授权绝不对其安装、更新、启用、禁用或重载插件，不修改其配置或 `pluginsEnabled`，亦不启动、重启或停止其 daemon；且不得修改任何 daemon 的 `pluginsEnabled`，或借重启 daemon 绕过构建/部署直接加载未提交源码。

### UI 与浏览器验收规范

1. **UX/UI 技能分阶段选用**（若当前 worktree 尚未链接冷备技能且本机可用，按 [.agents/skills/zeonest-git/SKILL.md](../.agents/skills/zeonest-git/SKILL.md) 执行 `skill-link --sync`；无冷备技能的环境按需选用上下文同类技能或直接执行同等边界标准）：

   | 阶段 | 触发条件 | 推荐技能 | 职责与 Zeonest 硬边界 |
   | --- | --- | --- | --- |
   | 上游界面设计与编码前 | 涉及可见界面、布局、样式或交互改动 | `interface-design` | 指导使用意图、视觉层级、信息密度、比例与多态（默认/空态/加载/错误/冲突）；严格遵守 React Native、Paseo 原生组件、主题 token、compact 与锁定 SDK `0.22.1` 边界，不照搬 Web/DOM 模板、不引入新依赖 |
   | 动效与交互过渡（按需） | 明确涉及动画、转场、按压/展开动效或手势过渡 | `animate-expo` | 仅借用其动效决策门控与原则（高频 Tab/开关切换不做动画、明确动效目的、优先 `transform`/`opacity`、尊重 reduced motion）；**严禁安装 `react-native-reanimated`、`expo-router`、`expo-haptics` 等宿主外原生包** |
   | 极端数据压测 | UI 接缝测试与预览视觉核查阶段 | `break-ui` | 构造真实极端数据（超长名称/路径/分支、单字符名、缺失可选字段、`0`/`1`/高计数、窄屏 `320–390px` compact 与宽屏、明暗主题）暴露溢出、挤压、截断与遮挡；**开发期 Demo/Worst-case 切换控件严禁打入正式插件产物**（仅置 `tests/` 或临时预览数据） |
   | 真机像素验收 | 独立预览宿主浏览器核查 | `agent-browser` / Paseo MCP `browser_*` | 截图存入临时目录（不提交到仓库）并实际读取图片核查像素表现，不能仅看源码或文本快照 |

2. 验收需覆盖：
   - 宽屏与 compact（如 390px 窄屏）布局、明暗主题对比度与长文本换行；
   - 搜索（含按 ID / 清除按钮 / 标签点击）、状态筛选、侧边栏折叠区管理展开/排序/常驻；
   - 开关保存与待生效提示、撤销变更、自重载按钮仅影响预览宿主；
   - 子功能配置页切换（含状态徽标）、返回滚动与筛选恢复；
   - 侧边栏折叠卷轴区悬停/点击展开、浮层定位不遮挡/不推挤、`Escape` 关闭与选中态提示；
   - 待验证功能涉及的真实端到端操作（真实对话/会话交互、隔离工作区变更、设置保存/冲突/重载等），不得因顾虑变更预览环境而跳过；
   - 加载、空结果、冲突或启动错误提示。
3. 验收收尾时清理本轮临时测试会话/工作区/临时目录并还原必要基线后再执行 `npm run preview -- release`；交付时如实记录实际使用的 UI/UX 技能（或未链接原因）、预览宿主版本、已更新的提交 SHA、视口与主题组合、实际执行的真实操作与已验证状态、执行过的可控故障自愈记录（如有）、截图路径、清场状态及未解决问题；若受阻须如实说明，不得声称视觉或端到端验收通过。

## 发布与维护

保持 `private: true`，此次不发布。插件整体版本和功能展示版本分别维护。引入新 SDK API 前必须同步依赖、manifest 最低版本、自动化与真实宿主验证记录。
