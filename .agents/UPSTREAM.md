# 上游工程技能内化与溯源账本

本文件记录 Zeonest 从外部工程方法论仓库提取、裁剪并内化至 `.agents/skills/zeonest-*` 与 `tools/` 的精确基线。文件置于 `.agents/skills/` 之外，不进入日常会话的技能索引预算，也不进入插件发布包。

## 同步基线

| 上游来源 | 类型 | 基线标识 | 同步日期 | 说明 |
| --- | --- | --- | --- | --- |
| `https://github.com/mattpocock/skills` | Git 源码精确拆解 | `1fffdf0c54d934d4cde43044cdf7477ec5284dfd` (`2026-12-09`) | 2026-12-10 | 提取设计树拷问、领域术语锐化、深模块设计、接缝 TDD、双轴审查、排障闭环、架构深潜与环境复盘算子 |
| `https://github.com/Fission-AI/OpenSpec` | 理念参考（不装 CLI） | Brownfield Living-Spec Model | 2026-12-10 | 吸收「活体契约 vs 开发期临时计划分离」与存量功能「触碰即建档（Touch-to-Spec）」演进机制 |

## 吸收映射表（Adopted Mapping）

| 上游路径（`mattpocock/skills`） | 保留的行为控制原语 | 剥离的上游假设 → 注入的 Zeonest 原生契约 | 本仓落点 |
| --- | --- | --- | --- |
| `skills/productivity/grilling/SKILL.md`<br>`skills/engineering/grill-with-docs/SKILL.md` | 按设计树前沿（frontier）分轮追问；每题附推荐答案；环境可查事实由 Agent 自行查清，绝不反问用户；未达成共识前禁写业务代码。 | 剥离独立 `/grill-with-docs` 编排壳；注入 CodeGraph 先行探查与 Paseo `0.22.1` 五维必查决策点（运行端归属、同步 RPC 守卫、配置归属、cleanup 幂等、受控标签）。 | [.agents/skills/zeonest-spec/SKILL.md](skills/zeonest-spec/SKILL.md) |
| `skills/engineering/domain-modeling/SKILL.md`<br>`skills/engineering/domain-modeling/ADR-FORMAT.md` | 挑战含糊或冲突术语、用边界场景做压力测试；仅在同时满足「难逆转、无上下文反直觉、真实权衡」三条件时立 ADR。 | 剥离根级 `GLOSSARY-MAP.md` 与碎片 `GLOSSARY.md`（防破坏子功能单目录可删铁律）；领域术语内联进 `features/<id>/docs/spec.md`，跨切面决策落入 [docs/adr/](../docs/adr/README.md)。 | [.agents/skills/zeonest-spec/SKILL.md](skills/zeonest-spec/SKILL.md)<br>[docs/adr/README.md](../docs/adr/README.md) |
| `skills/engineering/codebase-design/SKILL.md`<br>`skills/engineering/to-spec/SKILL.md` | 深模块/窄接口/接缝（Seam）/杠杆率/局部性词表；删除测试；高歧义接口双方案对比；优先在最高公开接缝锁定测试。 | 剥离外部 Issue Tracker 发布、SaaS 长列表 User Stories 与 `ready-for-agent` 标签；替换为 `docs/adr/` + `features/<id>/docs/spec.md` 双层契约与不变量测试文件绑定。 | [.agents/skills/zeonest-spec/SKILL.md](skills/zeonest-spec/SKILL.md) |
| `skills/productivity/writing-for-agents/SKILL.md` | Context Load × Cognitive Load 双预算；前置高区分度触发词；拒绝把环境可查事实复述为易过期的文档缓存；逐句剔除 No-op 废话。 | 硬化为 `spec.md` 行数上限（80～220 行）、必填章节、相对链接存活与 `sdkBaseline` 对齐校验，直接由脚本执行机械守卫。 | [.agents/skills/zeonest-spec/SKILL.md](skills/zeonest-spec/SKILL.md)<br>[tools/docs-check.mjs](../tools/docs-check.mjs) |
| `skills/engineering/diagnosing-bugs/SKILL.md`<br>`skills/engineering/improve-codebase-architecture/SKILL.md` | 排障六阶段（先脱敏 → 构建红灯紧密反馈环 → 复现与最小化 → 3～5 条可证伪假设 → 带唯一标签插桩 → 正确接缝回归测试与清理）；架构体检（按提交热点定界 → 删除测试找浅模块 → 输出 `$TMPDIR` 可视化对比报告 → 选定后进入设计树拷问）。 | 绑定 CodeGraph 调用链分析、`npm test -- <filter>` 单文件快速反馈环、独立预览宿主 `--ref` 复现，以及修复后回写 `spec.md` 核心不变量。 | [.agents/skills/zeonest-diagnose/SKILL.md](skills/zeonest-diagnose/SKILL.md) |
| `skills/engineering/tdd/SKILL.md`<br>`skills/engineering/code-review/SKILL.md`<br>`skills/engineering/implement/SKILL.md` | 在已确认接缝上按垂直切片做 Red → Green 循环（禁实现耦合与同义反复断言）；提交前做「仓库规范 + Fowler 坏味道基线」与「`spec.md`/ADR 契约」双轴独立审查。 | 独立审查收口至 `zeonest-review`，结合宿主 `paseo-advisor`（`/skill:paseo-advisor`）跨模型家族只读异步派发、主 Agent 四态有据裁量与按严重度收敛熔断；提交与分支纪律完全服从 [zeonest-git](skills/zeonest-git/SKILL.md)。 | [.agents/skills/zeonest-review/SKILL.md](skills/zeonest-review/SKILL.md)<br>[docs/adr/0007-subagent-review-and-discretionary-convergence.md](../docs/adr/0007-subagent-review-and-discretionary-convergence.md)<br>[.agents/skills/zeonest-feature/SKILL.md](skills/zeonest-feature/SKILL.md)<br>[.agents/skills/zeonest-shell/SKILL.md](skills/zeonest-shell/SKILL.md) |
| `skills/engineering/retro/SKILL.md` | 将实施摩擦归类为导航盲区、可自动化的机械检查、判断型规范与无效指令；凡属固定语法/路径/结构违规，一律写进确定性检查脚本而非堆叠口头规则。 | 转化为合入 `main` 前的收尾自检与工具链演进准则（优先沉淀至 `tools/*.mjs` 与 `tests/`）。 | [.agents/skills/zeonest-git/SKILL.md](skills/zeonest-git/SKILL.md) |

## 显式拒收账本（Intentional Rejections）

以下上游技能经评估后明确**不引入、不内化**；后续执行上游增量巡检时直接跳过，不再重复推荐：

| 上游路径 | 拒收原因 |
| --- | --- |
| `skills/productivity/handoff/SKILL.md`<br>`skills/in-progress/claude-handoff/SKILL.md` | 宿主环境已配备全局 `paseo-handoff` 技能，原生支持跨 Agent 派发并继承/创建 Paseo 工作区与 worktree；保持 `zeonest-git` 纯粹只管 Git 与合入门禁，不混入交接规范。 |
| `skills/engineering/setup-matt-pocock-skills/SKILL.md`<br>`skills/engineering/to-tickets/SKILL.md`<br>`skills/engineering/triage/SKILL.md`<br>`skills/engineering/wayfinder/SKILL.md`<br>`skills/engineering/implement-spec/SKILL.md` | 强耦合外部 Issue Tracker（如 GitHub Issues 标签流转与多工单编排）。本仓采用本地 worktree 逐轮提交，多轮任务使用开发分支内的临时 `_plan.md` 锚定进度并在合入 `main` 前强制消化删除。 |
| `skills/engineering/pr/SKILL.md` | 本仓遵循 [zeonest-git](skills/zeonest-git/SKILL.md) 本地临时集成分支 squash + `main` 快进合并，不走 Pull Request 流程。 |
| `skills/productivity/grill-me/SKILL.md` | 宿主与 CLI 已内置通用 `/grill-me` 命令；仓内仅由 `zeonest-spec` 负责带代码探查与契约落盘的工程级拷问。 |
| `skills/engineering/{ask-matt,prototype,research,wizard}/**`<br>`skills/productivity/{teach,to-questionnaire,wait-what}/**`<br>`skills/misc/**`<br>`skills/in-progress/**` | 个人通用生产力、第三方课程脚手架或未定型草稿，与 Zeonest 仓库架构与插件工程闭环无关。 |

## 按需增量巡检 SOP

需要跟进 `mattpocock/skills` 上游演进时，可在对话中指令 Agent：**「按 `.agents/UPSTREAM.md` 巡检上游 `mattpocock/skills` 的增量更新」**，按以下四步执行：

1. **精确拉取增量**：在系统临时目录克隆或拉取 `https://github.com/mattpocock/skills.git`，对上表 `baselineCommit` 执行 `git log --stat <baselineCommit>..HEAD` 与 `git diff <baselineCommit>..HEAD`。
2. **过滤拒收项**：剔除「显式拒收账本」所列路径的无关变动，仅审视已吸收路径的算子改进及新增的通用工程核心技能。
3. **输出三分类决策单**：向维护者呈报精简对比，每项标注 `[建议吸收 / 保持现状 / 加入拒收账本]` 及具体收益，未获确认前不改动仓库。
4. **独立分支落盘**：按 [zeonest-git](skills/zeonest-git/SKILL.md) 在 `doc/` worktree 定向更新对应技能或 `tools/*.mjs`，将本表 `baselineCommit` 推进至最新 40 位 SHA 并运行 `npm run check`。
