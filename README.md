# Zeonest

Zeonest 取自 Zeolite（沸石）+ Nest（巢），意为「沸石之巢」：借沸石的多孔结构，形容一个壳容纳多种功能。

这是个人维护的静态聚合 Paseo 扩展合集，插件 ID 为 `zeonest`，涵盖开发工作台、效率工具、对话展示、观测分析与配置服务等扩展能力。子功能统一分发、按需开启，壳提供按领域分组的功能集管理、侧边栏折叠卷轴区收口和统一配置入口。

## 子功能

<!-- zeonest:features:start -->

当前包含 **17** 个子功能，默认均关闭；点击名称查看使用说明。

| 名称 / ID | 描述 | 版本 | 标签 | 作者 |
| --- | --- | --- | --- | --- |
| [Agy 步骤任务列表](features/agy-steps/README.md)<br><code>agy-steps</code> | 在 Antigravity 会话输入框上方展示任务进度胶囊与步骤清单浮层，实时同步步骤状态并可选折叠时间线中的步骤更新。 | 0.1.0 | <code>对话展示</code> <code>Antigravity</code> <code>输入框胶囊</code> | hyrilx |
| [工作台：Android](features/android-workbench/README.md)<br><code>android-workbench</code> | 在侧边栏提供 Android 调试工作台，集成实时 Logcat 筛选调色、设备文件浏览预览传输与内嵌投屏及 scrcpy 启动。 | 0.1.1 | <code>开发构建</code> <code>通用</code> <code>侧边栏</code> | hyrilx |
| [问答选项回顾](features/ask-user-question/README.md)<br><code>ask-user-question</code> | 在聊天时间线中将 Pi（rpiv、pi-goal-x）与 Antigravity 问答记录展开为完整题目、候选选项、预览说明与已选答案，便于随时回看。 | 0.2.0 | <code>对话展示</code> <code>通用</code> <code>时间线</code> | hyrilx |
| [Billion Context](features/billion-context/README.md)<br><code>billion-context</code> | 在侧边栏原生页查看压缩总览、检索会话并管理本地托管 Bili 服务，自动绑定 Pi 会话，一键打开完整 Web 面板。 | 0.6.0 | <code>配置与服务</code> <code>Pi</code> <code>侧边栏</code> | hyrilx |
| [工作台：构建](features/build-workbench/README.md)<br><code>build-workbench</code> | 在工作区或侧边栏发现并构建 Android、Gradle、Cargo、CMake、Tauri、npm/pnpm 与 Xcode 项目，支持目录记忆与产物复用。 | 0.6.0 | <code>开发构建</code> <code>通用</code> <code>工作区面板</code> | hyrilx |
| [历史对话展开](features/chat-history/README.md)<br><code>chat-history</code> | 将分叉对话消息中的前序历史摘要解析为可折叠的对话视图，按角色区分排版并支持 Markdown 渲染与分页阅读。 | 0.1.3 | <code>对话展示</code> <code>通用</code> <code>时间线</code> | hyrilx |
| [工作台：驾驶舱](features/cockpit-workbench/README.md)<br><code>cockpit-workbench</code> | 以原生侧栏分诊视图与右侧决策简报融合 Paseo 主画布，统筹本地 Agent 注意力分诊、就地审批、卡滞告警与批量编排。 | 0.1.0 | <code>效率工具</code> <code>通用</code> <code>侧边栏</code> | hyrilx |
| [会话笔记](features/conversation-notes/README.md)<br><code>conversation-notes</code> | 在对话旁浮窗、工作区侧栏或笔记中心记录 Markdown 与待办，集中管理全局与会话笔记，支持全文搜索、置顶与实时同步。 | 0.3.0 | <code>效率工具</code> <code>通用</code> <code>侧边栏</code> | hyrilx |
| [自定义用量监控](features/custom-usage-monitor/README.md)<br><code>custom-usage-monitor</code> | 配置多个自定义网关的接口、密钥、用量公式与重置规则，直接接入 Paseo 原生用量面板展示。 | 0.1.0 | <code>观测分析</code> <code>通用</code> | hyrilx |
| [文件活动](features/file-activity/README.md)<br><code>file-activity</code> | 在工作区面板自动跟随当前会话，按时间线或按文件汇总 Agent 的文件增删改查与代码差异，并一键定位打开源文件。 | 0.2.0 | <code>观测分析</code> <code>通用</code> <code>工作区面板</code> | hyrilx |
| [完整搜索](features/full-search/README.md)<br><code>full-search</code> | 在侧边栏全页检索全部活跃与已归档对话的元数据、正文、思考与工具调用，支持范围加速、高级查询语法、排序筛选分组及一键跳转。 | 0.2.0 | <code>效率工具</code> <code>通用</code> <code>侧边栏</code> | hyrilx |
| [工作台：Git](features/git-workbench/README.md)<br><code>git-workbench</code> | 在工作区面板或侧边栏可视化管理 Git 变更、差异审阅、分支提交图与暂存，支持目录切换记忆及提交、同步、合并、回退与比较。 | 0.2.0 | <code>开发构建</code> <code>通用</code> <code>工作区面板</code> | hyrilx |
| [Pi 设置](features/pi-settings/README.md)<br><code>pi-settings</code> | 在侧边栏图形化管理全局与项目级 Pi 配置，覆盖模型、认证、技能、插件与 MCP 服务器，支持保存前 diff 审阅。 | 0.2.2 | <code>配置与服务</code> <code>Pi</code> <code>侧边栏</code> | hyrilx |
| [Pi 状态桥接](features/pi-status-bridge/README.md)<br><code>pi-status-bridge</code> | 将 Pi 插件在会话中发布的状态与小组件汇总到输入框上方胶囊，支持全文查看、原位常驻隐藏、空闲重连及调用展开命令。 | 0.4.0 | <code>对话展示</code> <code>Pi</code> <code>输入框胶囊</code> | hyrilx |
| [Prompt 管理器](features/prompt-manager/README.md)<br><code>prompt-manager</code> | 在侧边栏管理带动态占位符的 Prompt 模板，通过命令中心弹窗交互式填充变量，一键插入当前对话框或复制到剪贴板。 | 0.3.0 | <code>效率工具</code> <code>通用</code> <code>侧边栏</code> | hyrilx |
| [会话洞察](features/session-stats/README.md)<br><code>session-stats</code> | 在输入框胶囊与底部行呈现会话状态和预警，展开浮层或侧栏总览、时间轴与上下文页签，洞察耗时、缓存与上下文演变。 | 0.7.1 | <code>观测分析</code> <code>通用</code> <code>输入框胶囊</code> | hyrilx |
| [Tab 自动命名](features/tab-auto-naming/README.md)<br><code>tab-auto-naming</code> | 根据对话内容自动为会话 Tab 命名，支持宿主模型与自定义 API 双引擎，可配置时机、字数与附加提示词。 | 0.1.0 | <code>效率工具</code> <code>通用</code> | hyrilx |

<!-- zeonest:features:end -->

## 安装与使用

需要 Paseo 客户端与 daemon 0.22.1+。

插件服务端以 daemon 用户权限运行，可访问文件、进程、凭据和网络。在目标宿主的 **Settings → Plugins** 安装本目录，或运行：

```bash
paseo plugin install /absolute/path/to/paseo-zeonest
paseo plugin ls zeonest
```

源码目录和 Git 安装会安装锁定依赖并构建，详见[安装与打包流程](docs/development.md#源码安装与预构建包)。

### 管理功能

点击 Zeonest 配置按钮，或在 Command Center 搜索「Zeonest：管理功能集」。页面顶部常驻展示插件运行与加载状态：默认显示正常运行状态；保存开关产生待生效变更后转为警告状态，可一键「撤销」恢复当前运行态或点击「重新加载」使变更生效；单个子功能启动异常时会精准标注到对应卡片，不影响其他健康功能运行；遇到短暂连接故障时可点击「重试」重新同步运行态。

「重新加载」由服务端调用目标宿主的 Paseo CLI（执行前会核对目标 daemon 的 `workerPid`，并兼容常见安装路径探测）；若失败或超时，横幅会展示明确错误并允许重试。也可使用宿主插件菜单的「重新加载」，或运行：

```bash
paseo plugin reload zeonest
paseo plugin logs zeonest
```

插件菜单只提供一个「功能集」配置入口。页面以顶部常驻「插件状态」条搭配双分段页签，将「功能配置」与「插件配置 · 侧边栏」清晰隔离：功能区默认按五大领域分组展示（支持一键切换平铺双列），每张卡片带领域图标锚点、语义状态点、未启用视觉降权及对齐 Paseo 原生风格的主题自适应开关；支持按名称、ID、说明、标签或作者搜索（带一键清除）、分段状态筛选（全部 / 运行中 / 未启用 / 待生效 / 异常），以及默认折叠的「生态 / 领域 / 入口」分组标签筛选面板（选中标签常驻回显且可点击卡片标签直接切换）。点击卡片中的「配置」从配置页顶开始并展示该功能的当前运行状态与版本；返回功能集时恢复搜索、状态/标签筛选、分组/平铺视图、当前页签及列表滚动位置。功能关闭后仍可配置。各宿主设置独立，同一宿主的客户端共享设置。

所有已启用子功能通过 `addSidebarHeaderItem` 注册的侧边栏顶部入口，默认由壳统一收进侧边栏顶部底端的折叠卷轴区（带单色 Zeonest 图标，显示「Zeonest · N」或「Zeonest · 当前激活项」），鼠标悬停或点击即可在不推动工作区列表的前提下以浮层展开（悬停刚展开时点击会转为常驻展开而不误收回），支持 `Escape` 关闭与窗口尺寸自适应；在「功能集」页的「插件配置 · 侧边栏」独立页签中，可随时调整展示顺序、勾选常驻外部项目以及切换悬停自动展开，改动立即生效，无需重载插件。

修改源码后先运行 `npm run build`，再重载插件。

## 开发

需要 Node.js 22+ 和 npm，Paseo SDK 固定为 `@getpaseo/plugin@0.22.1`。

```bash
npm ci --ignore-scripts
npm run hooks:install
npm run check
npm pack --dry-run --ignore-scripts
```

`hooks:install` 启用本仓库的 pre-commit hook，提交时按暂存区的功能元数据更新并暂存 README 功能目录。详见[提交 hook 说明](docs/development.md#readme-功能目录与提交-hook)。

### 新增子功能

```bash
npm run feature:new -- prompt-tools \
  --name "提示词工具" \
  --description "在侧边栏管理个人常用提示词模板，支持快速检索与一键插入当前对话框。" \
  --author "你的名字" \
  --runtime both --settings --rpc \
  --tag 效率工具 --tag 通用 --tag 侧边栏
```

在仓库根目录的 `.author` 中写一行作者名，即可省略 `--author`。脚手架优先使用 `.author` 去掉首尾空白后的内容；文件不存在或为空时才使用 `--author`。`.author` 不提交到 Git。

脚手架在 `features/prompt-tools/` 创建贡献入口、README、`docs/spec.md` 契约骨架、基础测试和可选配置页 / 同步 RPC 模板，功能元数据在 `feature.json` 中维护。单端功能用 `--runtime client` 或 `--runtime server`，无配置页省略 `--settings`，无业务 RPC 省略 `--rpc`。实现业务与测试后运行 `npm run check`。

子功能使用 Paseo 原生 context 和 cleanup，代码与测试集中在 `features/<id>/`。配置页可选复用 `kit/client` 提供的无状态草稿与动作条积木以统一保存/放弃/恢复默认/重新读取交互。构建自动扫描并完成静态组合，接入规则见[子功能规范](docs/features.md)。

### 常用命令

```bash
npm run docs:features             # 更新 README 功能目录，随功能提交
npm run docs:features -- --check  # 仅检查目录是否同步
npm run docs:check                # 校验 ADR 索引、子功能 spec.md 契约结构与文档相对链接
npm run build                     # 运行端类型/源码边界校验、双端构建与产物检查（不修改 README）
npm run typecheck                 # 分端（shared/client/server）、内存静态接线与测试类型检查
npm test                          # 递归运行单元测试（不含耗时打包测试），支持过滤：npm test -- ui
npm run test:package              # 单独运行源码准备与预构建包集成测试
npm run bundle:check              # 检查已构建产物的原生入口图和 external
npm run check                     # 全量校验：typecheck + README 同步 + 文档契约校验 + 全量测试 + 打包测试 + 构建
```

## 源码导航

| 路径 | 用途 |
| --- | --- |
| `features/<id>/` | 单个功能的源码、元信息、README、测试与 fixtures |
| `shell/{client,server,shared}/` | 壳的实现与内部 helper（子功能不得依赖） |
| `kit/client/` | 可选的纯客户端无状态配置页积木（`useDraftSettings` / `SettingsActionBar`） |
| `index.client.tsx`、`index.server.ts` | 双端原生入口 |
| `client/bundle.js`、`server/bundle.js` | 构建生成的双端 bundle |
| `tools/` | 扫描、脚手架、构建与验证工具 |
| `tests/` | 壳、积木、工具与打包集成测试 |
| `docs/adr/` | 仓库级架构决策记录（壳、配置积木、工具链与 SDK 边界） |
| `.agents/` | 仓库原生开发技能（`skills/zeonest-*`）与上游技能内化溯源账本（`UPSTREAM.md`） |

进一步阅读：[架构](docs/architecture.md)、[架构决策记录](docs/adr/README.md)、[子功能接入](docs/features.md)、[开发与验证](docs/development.md)、[代理开发约定](AGENTS.md)。
