# 架构决策记录（ADR）

本目录按不可变追加（Append-only）方式记录跨子功能、容器外壳、`kit/client`、构建工具链及 Paseo SDK 升级的关键架构取舍。单个子功能内部的契约、不变量与局部取舍内聚在 `features/<id>/docs/spec.md`，不放入本目录。

## 何时新增 ADR

仅当一项跨切面决策**同时满足**以下三个条件时才新增 ADR：

1. **难以逆转**：后续推翻需要跨模块迁移、破坏持久化格式或重写构建/宿主边界；
2. **无上下文反直觉**：后来的维护者或 Agent 单看源码会疑惑“为什么不按常规做法写”，甚至可能“好心重构”把既有护栏拆掉；
3. **存在真实权衡**：当时确实评估过可行的备选方案，并因明确的宿主约束或架构代价将其否决。

推翻既有决策时，不覆写或删除旧文件：新建下一编号 ADR（Frontmatter 标注 `supersedes: "NNNN"`），并将旧 ADR 的 `status` 更新为 `superseded`（同时标注 `supersededBy: "MMMM"`），同步更新下方索引表（由 `npm run docs:check` 强制校验）。

## 决策索引

| 编号 | 标题 | 状态 | 日期 |
| --- | --- | --- | --- |
| [0001](0001-static-feature-composition-and-runtime-bundles.md) | 功能优先手写源码与运行端优先静态双 Bundle 构建 | `accepted` | 2026-12-10 |
| [0002](0002-sync-rpc-catalog-and-startup-snapshot-isolation.md) | 同步 RPC 目录预注册、服务端启动快照与单功能异常隔离 | `accepted` | 2026-12-10 |
| [0003](0003-minimal-shell-and-autonomous-feature-settings.md) | 最小容器外壳、子功能配置自治与无状态 `kit/client` 边界 | `accepted` | 2026-12-10 |
| [0004](0004-sidebar-header-modal-drawer-and-keepalive.md) | 侧边栏顶部项透明聚合、原生 `Modal` 浮层展开与隐藏保活挂载 | `accepted` | 2026-12-10 |
| [0005](0005-worktree-round-commits-squash-main-and-preview-host.md) | 独立 Worktree 逐轮提交、主干单节点 Squash 与独立预览宿主验收 | `accepted` | 2026-12-10 |
| [0006](0006-preview-host-mutex-fifo-queue.md) | 独立预览宿主多 Agent 互斥租约与 FIFO 队列轮转 | `accepted` | 2026-12-12 |
| [0007](0007-subagent-review-and-discretionary-convergence.md) | 基于 Paseo Advisor 的分级独立审查、主 Agent 有据裁量与按严重度收敛闭环 | `accepted` | 2026-12-20 |
