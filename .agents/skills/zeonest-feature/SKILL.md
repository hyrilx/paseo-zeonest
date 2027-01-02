---
name: zeonest-feature
description: 在 Zeonest 仓库新增、修改或移除静态集成的 Paseo 子功能；处理原生贡献、配置页、元信息和验证。必须使用 zeonest-git 管理任务分支、worktree、逐轮提交、远端同步及合并后清理；L1 提交前独立审查按 zeonest-review 执行，预览宿主部署与浏览器视觉验收按 zeonest-preview 执行。
---

# Zeonest 子功能开发

先读仓库根目录的 `AGENTS.md`、`docs/architecture.md`、`docs/adr/README.md`、`docs/features.md`、`docs/development.md`，以及目标功能的 `features/<id>/docs/spec.md`。本 skill 所在目录向上三级为仓库根目录。

开始修改前，必须加载并遵循 [Git 协作技能](../zeonest-git/SKILL.md)，先确定任务分支和独立 worktree；每轮有改动的对话独立提交，获授权合入主干时先完成契约消化再将整个任务 squash 为一个提交，默认推送 `main` 并同步开发分支，清理临时集成分支与 Git 自建 worktree。

## 工作方式

1. **契约先行与分级分流**：
   - **L0 微改**（文案、局部样式、不改契约与状态机的明确小修）：动代码前先读 `features/<id>/docs/spec.md` 核对核心不变量防回归；若修复暴露新边界，顺手补充一条绑定测试的不变量。
   - **L1 新增子功能 / 行为重构 / 配置与 RPC 协议变更**：编码前必须加载 [需求对齐与契约技能](../zeonest-spec/SKILL.md)，所有子功能均须维护 `docs/spec.md`（编码前先读、契约变更先更，由 `npm run docs:check` 强制校验）；完成设计树前沿拷问并落盘/更新 `features/<id>/docs/spec.md`、达成契约共识前不写业务代码。
   - 排查棘手故障、偶发竞态、性能退化或梳理存量重型功能重构点时，加载 [疑难排障与架构深潜技能](../zeonest-diagnose/SKILL.md)。
2. 探索正在修改的子功能、调用关系及已有测试时，若当前上下文提供 CodeGraph 相关技能或工具，应先确认索引就绪（缺索引则主动初始化）并优先通过其定位源码与影响面，再按需读取待修改文件，避免直接逐文件通读或大范围 `grep`；不把原生配置注册误放入可关闭业务入口。
3. 新功能使用脚手架：
   `npm run feature:new -- <id> --name "名称" --description "说明。" [--author "作者"] [--runtime client|server|both] [--settings] [--rpc] --tag <领域> --tag <生态> [--tag <入口>]`。
   作者优先取仓库根目录 `.author`；文件不存在或为空时须传 `--author`。脚手架只在 `features/<id>/` 生成接入、README、`docs/spec.md` 契约骨架与基础测试，不改壳或根入口。
   - **元信息强校验**：`description` 须为单行中文陈述句（20～80 字，推荐 35～58 字，以 `。` 结尾，说明入口/用途/核心亮点，避免裸黑话）；`tags` 须从受控词表（见 `docs/features.md` 与 `tools/features.mjs`）按 `[领域, 生态, 入口?]` 顺序选 2～3 个。**若现有词表确实无法准确描述新功能，不得硬凑不贴切的标签，应主动向用户提出扩充/更新受控词表**，确认后再同步更新 `tools/features.mjs`、`docs/features.md` 与测试。
4. 所有手写实现内聚于 `features/<id>/{client,server,shared}`，活体契约放 `features/<id>/docs/spec.md`，历史原型归档至 `features/<id>/docs/archive/`（不放在仓库根 `spec/`）。直接使用锁定 0.22.1 原生 SDK，不依赖壳内部 helper 或其他功能；遵守分端类型与源码边界（`shared` 禁用 Node/React，`client` 禁用 Node，`server` 禁用 React）。静态 SVG 使用本功能类型声明和既有文本打包。不要创建功能独立 package.json/构建/安装树。
5. 配置由功能自行定义及渲染，壳只展示元信息、控制业务启停、路由原生设置页（并透明支持 `openSettings("<own-settings-id>")` 直达）。使用原生 `useSettings` 的配置页**推荐按需复用 `../../../kit/client`（`useDraftSettings`、`SettingsStateGate`、`SettingsActionBar`）**，统一保存/放弃修改/恢复默认/重新读取与冲突反馈；不重复渲染大标题或外层 `ScrollView`。不使用 `useSettings` 的配置页完全保持原生自由。
6. 不做顶层业务副作用。业务 RPC 放在 `server/rpc.ts(x)` 同步 `handle`（可通过 `--rpc` 生成守卫模板），未启用/启动失败/cleanup 后均拒绝执行；业务 hooks/监听放在 `server/index.ts(x)`。
7. **公开接缝垂直切片 TDD**：在 `docs/spec.md` 约定的最高公开接缝（Seam）上按垂直切片循环推进——先写一条针对外部可观测行为的失败测试（`npm test -- <功能或测试路径>` 跑红），再写最小实现使其变绿；拒绝耦合私有内部结构或写同义反复断言。
8. **双轨文档同步**：
   - `features/<id>/docs/spec.md`（面向 Agent 与维护者）：维护领域术语/非目标、分端与宿主契约、绑定测试文件相对链接的核心不变量及否决决策表（控制在 80～220 行）。
   - `features/<id>/README.md`（纯用户与运维视角）：记录入口行为、配置生效方式、文件/网络/凭据访问及验证命令（不堆砌单轮开发日志或易漂移的硬编码宿主版本号），更新功能版本并运行 `npm run docs:features` 更新根 README 目录。
9. **全量校验与提交前独立子 Agent 审查**：运行 `npm run check`（含 `docs:check`）和 `npm pack --dry-run --ignore-scripts`（有 LSP 工具时检查变更文件，否则以 `npm run typecheck` 为准）。新增可打包第三方库放在根 `devDependencies` 并同步 lockfile，宿主库保持 external。确定性校验全绿后、执行 `git commit` 与 `npm run preview` 抢锁前：
   - **L1 变更**必须加载并遵循 [独立子 Agent 审查技能](../zeonest-review/SKILL.md)，自主调用宿主 `paseo-advisor`（`/skill:paseo-advisor`）围绕**规范轴**（分端边界、RPC 守卫、cleanup 倒序幂等与世代拦截、`kit/client` 约定、代码坏味道）与**契约轴**（对照 `docs/spec.md` 核查漏项、`Non-Goals` 越界与公开接缝测试覆盖）完成独立审查、主 Agent 四态有据裁量、修复复测与 `archive_agent` 归档，并在提交正文与交付说明输出 `Review` 裁决账本；
   - **L0 微改**免拉起审查子 Agent，主 Agent 自检上述两轴并在账本标注 `Review: skipped (L0)`。
10. 修改现有功能时保持不相关功能与壳不变；删除功能只需移除 `features/<id>/` 并运行 `npm run docs:features` 与 `npm run check`。

## UI 设计、动效、压测与预览验收

涉及可见界面、布局、样式或交互改动时按阶段引用技能（详见 [开发与验证：UI 与浏览器验收规范](../../../docs/development.md#ui-与浏览器验收规范)；冷备技能缺失且本机可用时先运行 `skill-link --sync`）：

- **实现前（设计与布局）**：加载 `interface-design` 指导视觉层级、信息密度、间距与状态一致性；严格遵守 React Native、Paseo 原生组件、主题 token、compact 与锁定 SDK `0.22.1` 边界，不引入新依赖。
- **实现中（仅涉及动效/过渡时按需）**：加载 `animate-expo` 应用动效频率/目的门控与 `transform`/`opacity`、reduced-motion 原则；**严禁安装 `react-native-reanimated`、`expo-router`、`expo-haptics` 等宿主外原生包**。
- **测试与预览前（极端数据压测）**：结合 `break-ui` 针对长名称/路径、单字符名、缺失可选字段、`0`/`1`/超大计数与窄屏溢出构造极端数据（压测 fixtures 仅置 `tests/` 或临时预览，**严禁将开发期切换控件打入正式插件产物**）。
- **端到端与浏览器视觉验收**：统一加载并遵循 [独立预览宿主验收技能](../zeonest-preview/SKILL.md)（通过 `npm run preview` 互斥队列轮转，严禁触碰日常宿主 `~/.paseo`，完整验收清单见 [开发与验证：真实 Paseo 验收](../../../docs/development.md#真实-paseo-验收)）。

## 禁止扩大设计

不引入新的子功能基类、依赖注入、统一业务配置 schema、共享容器上下文、动态加载或通用事件总线。需要通用业务能力时先判断是否属于单个子功能内部，而非扩建壳。
