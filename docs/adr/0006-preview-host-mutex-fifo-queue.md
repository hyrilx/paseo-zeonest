---
adr: "0006"
title: 独立预览宿主多 Agent 互斥租约与 FIFO 队列轮转
status: accepted
date: 2026-12-12
---

# 0006. 独立预览宿主多 Agent 互斥租约与 FIFO 队列轮转

## 背景与决策

在 [ADR-0005](0005-worktree-round-commits-squash-main-and-preview-host.md) 确立的多 worktree 并行开发模式下，仓库中经常有多个 Agent 会话同时开发不同子功能或壳层改动，但独立预览宿主（`~/.paseo-zeonest-preview`、`127.0.0.1:6799`、`srv_ac1vmF5PAK5F`）只有一个共享实例。此前各 Agent 直接手动拼装 `paseo plugin update zeonest --ref <SHA>` 并在同一浏览器地址上验收，一旦并发请求就会互相覆盖运行中的插件版本、互相干扰插件开关与页面状态，且缺少自发排队轮转机制。

此外，AI Agent 的端到端与视觉验收横跨**多个工具调用轮次**（提交 → 部署 → 多次 `agent-browser` 交互/截图 → 查看日志 → 修复复验 → 释放），每次 bash 工具调用都是短生命周期进程，无法简单依靠单次命令进程存续来维持整段验收的互斥权。

因此，我们在仓库工具链层新增统一预览调度 CLI（[tools/preview.mjs](../../tools/preview.mjs)，入口 `npm run preview -- <subcommand>`），作为多 Agent 访问独立预览宿主的唯一标准入口（详见 [docs/development.md](../development.md#真实-paseo-验收)）：

1. **共置原子互斥与 FIFO 队列**：锁与队列状态存放在 `<previewHome>/zeonest-preview-queue/`（默认 `~/.paseo-zeonest-preview/zeonest-preview-queue/`），与目标预览宿主 1:1 绑定，跨全部 worktree 共享且不污染 Git 仓库；仅使用 Node 内建模块与 POSIX 原子 `mkdir` 临界区锁 + 原子重命名 `state.json`，零新增 npm 依赖。
2. **可续期跨轮租约 + 保位轮转**：
   - 默认按 `PASEO_AGENT_ID` → `PI_SESSION_ID` → `PASEO_WORKSPACE_ID` → worktree 路径自动解析稳定的调用方身份（`ownerId`），同会话跨多轮调用无需手传 token 即可自动续期与重入；
   - 持锁默认 TTL 10 分钟（可配置），`deploy` / `renew` / `ls` / `logs` 在调用方持锁时自动续期；完成验收后执行 `release` 立即唤醒队首等待者；
   - 等待方调用 `acquire` 默认阻塞排队（默认等待 180s）并持续心跳；若等待超时或因工具超时收到 `SIGTERM`，CLI 将该调用方转入队位宽限态（默认 120s）并返回退出码 `75`，Agent 重新执行同一 `acquire` 即可原位续排而不掉队；一旦锁空闲且队首处于宽限态，仅给予有界的交接窗口（默认 30s），超时未认领则自动跳过并轮转给下一位，避免已退出或崩溃的 Agent 阻塞队列。
3. **护栏内聚与变更持锁强校验**：工具内所有 Paseo CLI 调用强制剔除 `PASEO_HOME`/`PASEO_HOST`、显式拒绝日常宿主 `~/.paseo`、强制核对 `serverId`（`srv_ac1vmF5PAK5F`）与监听地址；`deploy`（以及 `run`）强制验证当前调用方持有有效租约，防止绕过排队直接覆盖预览宿主；`acquire --deploy` 若拿锁后部署失败自动回滚释放租约。

## 否决的备选方案

- **仅提供纯锁文件脚本，仍让 Agent 手拼 `paseo plugin update`**：无法防止 Agent 忘记 `unset PASEO_HOME`、漏检 `serverId` 或绕过锁直接部署，高杠杆护栏会散落回多个文档与调用点。
- **仅提供单命令包裹模式（`preview run -- <cmd>`）不支持跨轮租约**：交互式浏览器视觉验收需要跨多轮 LLM 工具调用查看截图与定位问题，命令结束即释放会在轮次间隙被其他 Agent 抢占覆写。
- **将锁文件存放在 `$TMPDIR` 或后台常驻本地守护进程**：不同进程/沙箱可能注入不同的 `TMPDIR` 导致互斥失效；额外常驻守护进程会引入启停、端口/Socket 清理与保活复杂度。
- **等待超时即立即移出队列**：当工具单次 bash 超时短于前序 Agent 验收耗时时，排队者每次重试都排回队尾，在多 Agent 并发场景下会产生饥饿。

## 后果与重评条件

- 验收与排障流程已收口至独立技能 [.agents/skills/zeonest-preview/SKILL.md](../../.agents/skills/zeonest-preview/SKILL.md)，其余技能（`zeonest-shell`、`zeonest-feature`、`zeonest-git`、`zeonest-diagnose`）、`AGENTS.md` 与功能脚手架（`tools/new-feature.mjs`）统一委托该技能与 `npm run preview` 队列轮转工作流，消除跨技能重复定义，不再手写裸 `paseo plugin update --home ~/.paseo-zeonest-preview`。
- 自动化单测覆盖单点锁、多进程并发 FIFO 轮转、超时保位续排、交接宽限跳过、崩溃/TTL 过期回收及日常宿主/`serverId` 阻断（见 [tests/preview.test.ts](../../tests/preview.test.ts)）。
- **重评条件**：若未来同时验收需求常态化超过单宿主吞吐，升级为多实例预览宿主池（多端口/`--home` 池化分配）时，可在同一 `tools/preview.mjs` 接口下扩展为槽位池而不破坏调用方命令契约。
