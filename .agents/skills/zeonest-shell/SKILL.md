---
name: zeonest-shell
description: 维护 Zeonest 的最小 Paseo 容器外壳、原生功能管理页、可选客户端配置积木、持久化开关、静态集成工具和启动快照。必须使用 zeonest-git 管理任务分支、worktree、逐轮提交、远端同步及合并后清理；L2 方案与提交前独立审查按 zeonest-review 执行，预览宿主部署与浏览器视觉验收按 zeonest-preview 执行。
---

# Zeonest 外壳维护

先读仓库根目录的 `AGENTS.md`、`docs/architecture.md`、`docs/adr/README.md`、`docs/development.md`。本 skill 所在目录向上三级为仓库根目录。

开始修改前，必须加载并遵循 [Git 协作技能](../zeonest-git/SKILL.md)，先确定任务分支和独立 worktree；每轮有改动的对话独立提交，获授权合入主干时先完成契约消化再将整个任务 squash 为一个提交，默认推送 `main` 并同步开发分支，清理临时集成分支与 Git 自建 worktree。

## 保持职责

外壳仅负责功能元信息、host 级开关与侧边栏折叠区偏好、整体重载时静态组合原生贡献，以及配置入口与透明透传。子功能内部完全内聚，不增加 Zeonest 业务 SDK。`kit/client/` 仅限无状态纯客户端配置页 UI 积木，不得读取或依赖任何壳状态。

## 修改流程

1. **架构决策前置与代码探索**：
   - 涉及外壳协议、`kit/client` 边界、构建/校验工具链或 Paseo SDK 升级等 L2 级架构变更时，先按 [需求对齐与契约技能](../zeonest-spec/SKILL.md) 完成设计树拷问；满足 ADR 准入条件时先新增或替代 `docs/adr/NNNN-<slug>.md` 并同步 `docs/adr/README.md` 与 `docs/architecture.md`，在大规模编码前按 [独立子 Agent 审查技能](../zeonest-review/SKILL.md) 执行 1 轮方案前审。排查复杂加载异常、自重载故障或梳理壳层模块深化时，加载 [疑难排障与架构深潜技能](../zeonest-diagnose/SKILL.md)。
   - 探索 `shell/{client,server,shared}`、`kit/client`、`tools/` 与根 `tests/` 中受影响源码与引用关系时，若当前上下文提供 CodeGraph 相关技能或工具，应先确认索引就绪（缺索引则主动初始化）并优先通过其定位调用链与影响面，再按需读取待修改文件；确认属于壳/积木/工具职责，`features/<id>` 内业务不搬进壳，不得要求新功能维护根清单。
2. 配置界面只通过 Paseo 原生 `addSettingsScreen` 注册单一「功能集」（`zeonest-features`）。子功能配置在该页内部按 `feature.id` 切换，原样传递宿主 `PluginSurfaceProps`，顶部提供「返回功能集」与只读运行状态/版本徽标；透明拦截子功能的 `openSettings(<子功能配置ID>)` 直达对应配置页。
3. 区分保存的期望开关和本次服务端运行快照。新客户端跟随运行快照，不能提前启用待重载功能；客户端支持在快照拉取失败时手动重试。
4. 保持**单功能错误隔离与归因**：服务端 `settings`/`rpc`/`index` 与客户端 `index` 均按功能独立 `try/catch` 并归因到 `featureErrors`，单功能故障不得击穿壳或其他健康功能。
5. 整体重载后生效，不增加热启停或运行时动态注入；自重载需核对目标 `workerPid`、兼容常见 CLI 路径并提取非零退出的 JSON/文本错误。
6. 侧边栏折叠卷轴区通过原生 `Modal` 浮层展开（规避侧边栏滚动容器裁剪与遮挡），收起时保活挂载，支持实时排序、常驻、悬停防抖、`Escape` 关闭与窗口 resize 重测。
7. 异步启动在 cleanup 后不得复活。cleanup 倒序、幂等，单项失败不跳过后续清理。
8. 统一构建（纯构建，不改写 README）按稳定排序扫描 features，校验 `feature.json`、`README.md`、配置页 `id` 唯一性及源码边界；分端类型检查保证 `shared` 无 Node/React、`client` 无 Node、`server` 无 React。`kit/client` 仅限客户端按需导入且不得依赖壳/功能/Node。
9. **接缝 TDD、全量校验与提交前独立子 Agent 审查**：在根 `tests/` 公开接缝上按垂直切片执行 Red → Green 测试保护，同步更新 `docs/architecture.md` 与相关 `docs/adr/`，执行 `npm run check`（含 `docs:check`）、`npm pack --dry-run --ignore-scripts`（有 LSP 工具时一并检查，否则以 `npm run typecheck` 为准并说明）；确定性校验全绿后、`git commit` 与 `npm run preview` 抢锁前，L2 变更必须加载并遵循 [独立子 Agent 审查技能](../zeonest-review/SKILL.md) 调用 `/skill:paseo-advisor` 从「仓库规范与坏味道基线」与「ADR / 架构契约一致性」双轴完成独立审查、有据裁量、修复复测与 `archive_agent` 清场，并输出 `Review` 裁决账本（L0 微改免审并标 `skipped (L0)`）。
10. 升级 SDK 时同步 manifest 最低版本并核对 daemon 与客户端，不凭在线文档假定未发布 API 已可用；同时借 `npm run docs:check` 审视 `features/*/docs/spec.md` 中基于旧版 `sdkBaseline` 记录的历史宿主妥协是否需要跟进更新。

## UI 设计、动效、压测与预览验收

涉及可见界面、布局、样式或交互改动时按阶段引用技能（详见 [开发与验证：UI 与浏览器验收规范](../../../docs/development.md#ui-与浏览器验收规范)；冷备技能缺失且本机可用时先运行 `skill-link --sync`）：

- **实现前与实现中**：加载 `interface-design` 指导层级、密度、间距与状态一致性；仅当涉及动效/转场/手势过渡时按需加载 `animate-expo` 遵循其动效门控与原则（严格在 Paseo 宿主 React Native 能力内实现，严禁引入原生 Expo/Reanimated 依赖）。
- **测试与预览前**：结合 `break-ui` 对功能集卡片、搜索/标签筛选、侧边栏折叠卷轴区与配置切换做真实极端数据压测（长名称/描述、空态/单条/多条、窄屏溢出；严禁将开发期切换控件打入正式产物）。
- **端到端与浏览器视觉验收**：统一加载并遵循 [独立预览宿主验收技能](../zeonest-preview/SKILL.md)（通过 `npm run preview` 互斥队列轮转，严禁触碰日常宿主 `~/.paseo`）。壳管理页额外重点核查搜索/标签筛选、开关待生效/撤销/自重载、子配置页切换与侧边栏折叠卷轴区行为（详见 [开发与验证：真实 Paseo 验收](../../../docs/development.md#真实-paseo-验收)）。
