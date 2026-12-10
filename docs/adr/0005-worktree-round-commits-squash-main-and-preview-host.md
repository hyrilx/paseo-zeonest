---
adr: "0005"
title: 独立 Worktree 逐轮提交、主干单节点 Squash 与独立预览宿主验收
status: accepted
date: 2026-12-10
---

# 0005. 独立 Worktree 逐轮提交、主干单节点 Squash 与独立预览宿主验收

## 背景与决策

本仓库常在 Paseo 中由多个不同生态的 Agent（Antigravity、Pi、Claude Code、Codex）并发处理不同子功能或壳层迭代。若共享主工作区切分支会导致 `node_modules`、构建产物 `client/` `server/` 与未提交文件互相踩踏；若直接将多轮试错提交合入 `main` 会污染主干演进脉络，而单纯 squash 又容易让设计推演与被否决方案随对话归档蒸发；此外在日常宿主（`~/.paseo`）直接加载未验收代码一旦崩溃会影响正在工作的 Agent 会话。

我们确立了由 [.agents/skills/zeonest-git/SKILL.md](../../.agents/skills/zeonest-git/SKILL.md) 与 [docs/development.md](../development.md#真实-paseo-验收) 共同约束的协作与验收闭环：

1. **任务专用 Worktree + 逐轮独立提交**：所有修改必须在独立 worktree 的 `feature/`、`bugfix/`、`doc/`、`chore/` 分支进行，每轮改动生成一个独立提交（不 `amend` 历史轮次），保留完整开发轨迹并同步推送开发分支备查。
2. **主干单节点 Squash + 合入前契约消化门禁**：仅在用户明确授权后，从最新 `main` 切出本地临时集成分支 `chore/integrate-*` 执行 `merge --squash` 并快进合入 `main`；合入前必须将本轮新增的不变量与关键决策回写至 `features/<id>/docs/spec.md` 或 `docs/adr/`，并清理开发期临时 `_plan.md`（由 `npm run docs:check` 拦截未消化的临时文件进入 `main`）。
3. **独立预览宿主 `--ref` 隔离验收**：端到端与浏览器视觉验收固定在独立预览宿主（`~/.paseo-zeonest-preview`、`127.0.0.1:6799`、`srv_ac1vmF5PAK5F`）按已提交的完整 Git SHA 执行 `paseo plugin update zeonest --ref <SHA>`，严禁在未获额外授权时触碰日常宿主（`~/.paseo`）。

## 否决的备选方案

- **绑定 GitHub Issues + Pull Request 的外部工单流水线**：本仓为单人高频多 Agent 本地迭代（历史 Issue 数为 0），强制每次中等改动走远端 Issue/PR 会显著拉长反馈回路并引入外部同步状态。
- **在仓库主干保留按日期命名的计划目录（如 `docs/plans/YYYY-MM-DD-*.md`）**：随时间推移会堆积大量与现行代码脱节的过期过程稿，反而误导后续检索的 Agent。

## 后果与重评条件

- `main` 的每一个提交均对应一次完整功能/修复闭环，提交正文统一记录关键原因、契约更新与验证结果；细粒度过程回溯查阅已同步的开发分支或对应 `spec.md` / ADR。
- **重评条件**：若仓库未来转为多人异地异步协作并启用 CI 强制门禁，再评估是否将本地临时集成分支 squash 切换为远端 PR Squash 流程。
