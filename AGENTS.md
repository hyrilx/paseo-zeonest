# Zeonest 开发约定

这是静态聚合的 Paseo 插件，ID 为 `zeonest`，不是插件市场、动态加载器或通用业务框架。

## 开始之前

1. 先读 [README](README.md)、[架构](docs/architecture.md) 和 [架构决策索引](docs/adr/README.md)；修改具体子功能前必读其 `features/<id>/docs/spec.md`。
2. 新增或修改子功能时读 [子功能规范](docs/features.md) 和 `.agents/skills/zeonest-feature/SKILL.md`。
3. 修改壳、`kit/client` 或构建/校验工具时读 `.agents/skills/zeonest-shell/SKILL.md`。
4. **上游契约与疑难排障门禁**：所有子功能均须维护 `features/<id>/docs/spec.md`（编码前先读、契约变更先更，由 `npm run docs:check` 强制校验）。新增/重构子功能、变更配置/状态/RPC 契约（L1）或修改壳/工具链/升级 SDK（L2）时，编码前必须加载 `.agents/skills/zeonest-spec/SKILL.md` 完成设计树拷问并落盘/更新 `features/<id>/docs/spec.md` 或 `docs/adr/`（其中 L2 与高复杂度 L1 在大规模写码前须按 `.agents/skills/zeonest-review/SKILL.md` 跑 1 轮方案前审）；L0 微改免拷问但须先核对既有不变量。排查棘手 Bug、竞态、性能退化或做存量模块深化体检时加载 `.agents/skills/zeonest-diagnose/SKILL.md`。
5. Paseo API 以本仓库锁定的 `@getpaseo/plugin@0.22.1` 类型和对应宿主版本为准。在线文档可能比已发布 SDK 更新；使用新 API 必须同步更新依赖、manifest 最低版本和验证记录。
6. **代码探索与依赖分析**：从阅读文档转入探索源码、定位符号/调用链、排查引用或评估改动影响面之前，若当前上下文提供 CodeGraph 相关技能或工具，**应先使用它们而不是直接大范围 `grep` 或逐文件通读**；若当前工作目录尚无本地索引（如非 Paseo 创建的 worktree 或初始化未完成），应主动自行初始化（保持受版本控制的 `.codegraph/.gitignore` 不变，不提交本地索引数据）。仅在当前上下文无相关设施、工具不可用，或已定位到待编辑文件需要核对完整实现时，再直接读取源码文件。
7. **UX/UI 技能分阶段选用**：涉及可见界面、布局、样式或交互改动时，按阶段加载对应冷备技能（若当前 worktree 未链接且本机可用，按 `.agents/skills/zeonest-git/SKILL.md` 运行 `skill-link --sync`；无冷备技能的环境选用上下文同类技能或执行同等标准，并在交付说明如实记录）：设计与编码前加载 `interface-design` 收口视觉层级、密度、比例与多态；仅当涉及动效、转场或手势过渡时按需补充 `animate-expo`（仅借用其动效门控与原则，严禁引入未由宿主提供的原生 Expo/Reanimated 依赖）；编写 UI 接缝测试与预览验收阶段结合 `break-ui` 做真实极端数据压测（开发期切换控件严禁打入正式产物），真机像素验收统一按 `.agents/skills/zeonest-preview/SKILL.md` 执行。所有实现严格遵守 React Native、Paseo 原生组件、主题 token、compact 与锁定 SDK `0.22.1` 边界。

## 边界

- 壳只负责展示元信息、保存开关与侧边栏折叠区偏好、组合原生贡献、路由配置入口以及将子功能的侧边栏顶部项透明收口到折叠卷轴区。
- 不增加子功能基类、容器上下文、统一业务配置 schema、事件总线、权限抽象或生命周期 SDK。
- 子功能直接接收原生 `PluginClientContext` / `PluginServerContext`（客户端对 `addSidebarHeaderItem` 透明聚合、对 `openSettings(<子功能配置ID>)` 透明跳转），返回 Paseo 原生 cleanup。
- 服务端业务 RPC 与订阅（`defineSubscription`）在可选 `server/rpc.ts(x)` 中同步声明，功能内部拒绝未启用或已停止时的业务调用；业务 hooks/监听仍在 `server/index.ts(x)`。0.22.1 的 RPC/订阅名称目录仍不接受异步开关读取后的迟到注册。
- 启停通过整个插件重载生效。不实现热注入、依赖解析、远程发现或独立子功能分发。
- 手写功能全部放在 `features/<id>/`（六项 `feature.json`、`README.md`、`docs/spec.md`、`client/server/shared`、`tests/fixtures`），壳放在 `shell/{client,server,shared}`，可选纯客户端配置页 UI 积木放在 `kit/client/`。无需求的可选目录不强制创建。
- 每个源码归属内保持本端/shared 边界，包含 type-only、全局类型与传递依赖；shared 不引入 Node、React 或端专用 SDK/类型。功能不得依赖其他功能或壳内部 helper；`kit/client/` 仅限客户端按需导入且不得依赖壳、功能或 Node。运行代码不得依赖测试/fixtures 或仓库根 `tools/`；运行端内部的业务 `tools/` 子目录不受此目录名限制。
- 根目录只保留两个固定原生入口，各自只重导出本端 bundle。根 `client/`、`server/` 是构建独占的可删除输出，不放手写代码，不提交产物。宿主库保持 external，可静态打包的第三方库置于 `devDependencies` 随本端打入 bundle，不通过 alias/软链接/伪装依赖绕过 0.22.1 的运行目录检查。
- 配置 UI 使用 React Native 和 Paseo 原生 Settings 组件，颜色取自主题，适配 compact。使用原生 `useSettings` 的子功能推荐复用可选 `kit/client`（`useDraftSettings` + `SettingsActionBar`）统一保存/放弃/恢复默认/重新读取与冲突反馈，亦完全保留原生自由实现权。
- 子功能配置属于子功能。壳不得读取、解释、合并或重置它；功能关闭时配置入口仍然可用。
- 子功能内部结构和实现方法自主。接入文件是静态组合约定，不是新的运行时接口。

## 修改与验证

- 统一 `npm run build` 自动扫描和校验功能（含 `README.md` 存在、`settings.id` 唯一性，以及 `feature.json` 简介格式/长度与三维度受控标签 `[领域, 生态, 入口?]` 强校验），使用内存中的静态 imports/元信息/原生贡献表直接输出双端 bundle，不改写 `README.md`。不得再创建需同步提交的接线清单。新增或大幅改造子功能时，如现有受控标签词表（`tools/features.mjs` 的 `FEATURE_TAG_TAXONOMY`）确实无法准确描述该功能，不得硬凑不贴切的旧标签，应主动向用户提出扩充/更新词表建议，经确认后再同步更新词表与 `docs/features.md`。
- 正常新增功能仅改 `features/<id>/`；新增第三方依赖等合理例外才改根配置。脚手架不得改壳或根入口，测试递归发现功能 tests，根 tests 仅承载壳/积木/工具/打包集成测试。
- 源码/Git 安装依赖 manifest 的显式准备命令，不只依赖 npm 生命周期脚本；预构建包的准备入口必须只使用随包携带的文件，不安装开发依赖或调用缺失工具。
- 不提交演示功能、真实凭据或个人运行数据。新增子功能默认关闭。
- 运行 `npm run check`（分端类型/README 同步/ADR 与 `spec.md` 契约及文档链接校验/全量单测/打包集成测试/双端构建与边界）和 `npm pack --dry-run --ignore-scripts`；开发期临时计划 `_plan.md` 在合入 `main` 前必须消化进 `spec.md` 或 `docs/adr/` 并删除。若当前环境具备 LSP 工具须主动检查变更源码，否则以 `npm run typecheck` 为准并在交付说明中注明环境无独立 LSP 工具。
- **独立子 Agent 审查闭环**：L1、L2 及非 L0 疑难修复在 `npm run check` 全绿后、`git commit` 与获取 `npm run preview` 预览锁前，必须加载 `.agents/skills/zeonest-review/SKILL.md` 自主调用宿主 `paseo-advisor`（`/skill:paseo-advisor`）执行只读独立审查与修复循环（L0 微改免审）。主 Agent 保留最终裁量权（可采纳修复、凭源码/契约依据驳回或延后存量无关项），以「无未决有效 `P0`/`P1`」同会话增量复审收敛（常规 ≤2 轮、硬上限 3 轮，不为 `P2` 或虚构/过度防御牛角尖问题纠缠，结束必 `archive_agent`），并在提交正文与交付说明输出精简 `Review` 裁决账本。
- UI 与端到端验收已获长期授权在独立预览宿主（`~/.paseo-zeonest-preview`、`127.0.0.1:6799`、`srv_ac1vmF5PAK5F`）执行：必须加载 `.agents/skills/zeonest-preview/SKILL.md` 并统一通过 `npm run preview` 互斥队列（`acquire --deploy` → 验收 → `release`，遇退出码 `75` 原样重跑续排，禁止裸跑 `paseo plugin update`）完成宽屏、compact、明暗主题、出错状态及功能端到端验证（详见 [开发与验证](docs/development.md#真实-paseo-验收)）。在持锁、变更前核验身份与本地 Git 源并保持租约有效的前提下，授权 Agent 自行处理预览宿主预料内的可控故障（如 daemon 版本落后/更新后未重启、离线拉起、非代码缺陷的 worker 重载），并按待验证内容真实执行对话、隔离工作区变更与设置调整（禁止以保护预览环境为由跳过实测，涉及磁盘路径须隔离在独立临时目录或 `managed` 工作区并在释放前适度清场）；不可控阻塞、未执行或受阻须明确说明。
- 日常宿主（`~/.paseo`）未获额外授权，绝不安装、更新、启用、禁用或重载插件，不修改其配置或 `pluginsEnabled`，亦不启动、重启或停止其 daemon；且对任何 daemon 均不修改 `pluginsEnabled`，不借重启 daemon 绕过构建/部署直接加载本地源码。
