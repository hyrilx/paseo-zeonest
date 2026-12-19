---
adr: "0007"
title: 基于 Paseo Advisor 的分级独立审查、主 Agent 有据裁量与按严重度收敛闭环
status: accepted
date: 2026-12-20
---

# 0007. 基于 Paseo Advisor 的分级独立审查、主 Agent 有据裁量与按严重度收敛闭环

## 背景与决策

在 [ADR-0005](0005-worktree-round-commits-squash-main-and-preview-host.md) 与 [ADR-0006](0006-preview-host-mutex-fifo-queue.md) 建立的独立 worktree 多 Agent 迭代闭环中，`npm run check` 能确定性拦截分端类型、源码边界、文档链接与既有单测回归，但难以单靠实施主 Agent 自身的上下文视角发现隐蔽的并发竞态、cleanup 迟到副作用、越出 `spec.md` `Non-Goals` 的擅自扩权或流于表面的假接缝测试（自审盲区）。

然而，若简单粗暴地在脚手架中规定“所有任务无限循环调用子 Agent 审查直至 0 问题且逐条照改”，会立即触发四类已知工程反模式：

1. **找茬偏置与死循环**：LLM 审查者在真实缺陷消除后若仍被要求找问题直至“0 评论”，必然滑向吹毛求疵、假想极端防御甚至前后轮重构方向互相推翻；
2. **盲从导致架构退化**：审查子 Agent 未经历用户完整需求拷问，容易提出违背本仓「最小壳、子功能隔离、共享信任域、深模块不造假接缝」（见 [docs/architecture.md](../architecture.md)）的过度工程建议；
3. **文本命令空转与人工打断**：若主 Agent 把 `/skill:paseo-advisor` 当作聊天文本打印或每轮停下询问用户“要不要修”，审查闭环会退化为人工传话筒；
4. **共享 Worktree 与预览锁冲突**：同工作区子 Agent 若擅自执行 `npm run build` / `npm run check`（会删除重建 `client/`、`server/`）或在主 Agent 持有 `npm run preview` 共享互斥租约期间挂起等待长推理，会破坏工作区产物或阻塞其他排队 Agent。

为此，我们将独立审查协议收口至 [.agents/skills/zeonest-review/SKILL.md](../../.agents/skills/zeonest-review/SKILL.md)，并在 [AGENTS.md](../../AGENTS.md)、[docs/development.md](../development.md) 及仓库开发技能中确立以下四项核心机制：

1. **分级双卡点与严格时序（`check → review → commit → preview`）**：
   - **L0 微改免审**；**所有 L1/L2 与非 L0 疑难修复**必须在 `npm run check` 全绿后、`git commit` 与 `npm run preview` 获取预览宿主互斥租约前完成代码与契约双轴审查；**L2 与高复杂度 L1** 另在契约（`spec.md` / ADR）草案落盘后、大规模编码前执行 1 轮方案前审；无语义冲突的 `main` Squash 合入直接复用各轮审查结论，不重复总审。
2. **基于 `paseo-advisor`（`/skill:paseo-advisor`）的异构只读派发与目标 Worktree 锚定**：
   - 主 Agent 加载 `paseo-advisor` 与 `paseo` 技能：主路径通过 Paseo MCP（`list_profiles` 查表展开 → `create_agent` → `notifyOnFinish: true` 自动回调唤醒，区分完成、只读权限放行与失败归档重试）驱动闭环；无 MCP 环境明确分离为有界超时的 Paseo CLI 同步等待与 `paseo logs` 读取路径，优先选取 `notes` 匹配审查/审计且**底层 `model` 厂商家族与自身不同**的高推理 Profile；
   - 简报显式锚定目标任务 worktree 绝对路径与 `git -C` 只读检视命令（防止另建 Git worktree 与默认 Paseo workspace 错位产生假空 diff），并强制附加共享 worktree 只读护栏：严禁子 Agent 修改任何文件，亦严禁其执行 `npm run build`、`npm run check`、`npm run docs:features`、`npm run preview` 或写操作 Git 命令。
3. **主 Agent 四态自由裁量 + 非对称举证留痕**：
   - 主 Agent 保有最终拍板权，将每条意见裁决为 `采纳修复`、`有据驳回`、`延后登记（存量无关项）` 或 `升级确认（仅限真实产品/词表/授权冲突）`；
   - 赋予自由裁量权的同时对驳回 `P0` / `P1` 施加**非对称举证责任**：必须核实源码与契约，并在每轮 Git 提交正文与交付回复的 `Review` 账本中写明一句可复核反证（源码 `file:line`、`spec.md` `Non-Goals` 或反过度防御红线），杜绝无痕跳过或敷衍走过场。
4. **以「无未决有效 `P0/P1`」为出口的同会话增量复审与硬熔断**：
   - 明确禁止“迭代至 0 条评论”；无 `P0/P1`、全部有据驳回/延后、或仅做局部机械 `P1` 小修时 **1 轮即止**（绝不为 `P2` 复审）；
   - 仅在实施了 `P0` 修复或触及控制流/并发/生命周期/契约/跨文件边界的非平凡 `P1` 修复后，通过 `send_agent_prompt` 复用**同一 Advisor 会话**执行严格定界的增量复审；
   - 设定常规 ≤2 轮、绝对上限 **3 轮**硬熔断（禁止另开会话重置计数）与观点拉锯熔断；硬上限熔断的是继续调用子 Agent 而非缺陷修复义务（达上限后未证实消除的有效 `P0`/`P1` 禁止伪装通过提交），退出审查阶段时强制归档临时子 Agent。

## 否决的备选方案

- **强制所有变更「多轮循环直至 0 问题」并 100% 采纳审查建议**：实测会诱发 LLM 审查器的找茬偏置，迫使主 Agent 为凑“0 评论”塞入破坏局部性的防御性废代码与假抽象层，且在审美摇摆时极易陷入死循环。
- **每轮复审均冷启动全新子 Agent**：每次重新通读代码树会成倍放大 Token 与等待延迟，且丢失首轮已确认的契约背景，更容易在次轮冒出发散的新 `P2` 噪音。
- **在 `git commit` 或 `npm run preview` 持锁之后才运行审查**：违反 [zeonest-git](../../.agents/skills/zeonest-git/SKILL.md) 每轮单一干净提交的约定，且在等待 Advisor 推理的数分钟内空占共享预览宿主互斥锁，拖慢并行 worktree 轮转。
- **通过 `.githooks/commit-msg` 硬拦截未带特定标签的本地提交**：会误伤临时夹具测试仓库、离线非 Paseo 环境及文档微调，且纯格式校验无法替代提交正文中的实质反证说明。

## 后果与重评条件

- 复杂改动在进入 Git 历史和共享预览宿主前均经过异构高推理模型的独立交叉审视，同时保持全程自动流转、主 Agent 架构主导权与工作区整洁。
- **重评条件**：若 Paseo 后续原生内置工作区级只读沙箱 Diff Review 原语或结构化审阅状态跟踪，再评估是否将提示词级 `Review` 账本迁移至宿主原生审阅元数据。
