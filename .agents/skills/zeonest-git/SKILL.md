---
name: zeonest-git
description: 在 Zeonest 仓库进行任何源码、测试、文档、技能或维护修改时使用。使用 feature/bugfix/doc/chore 分支，核对后复用 Paseo 或 Git 创建的任务专用 worktree，无可复用目录时用 Git 创建。每轮独立提交，复用有效验证结果；获授权后默认 squash 合并并推送 main、同步开发分支，收尾时清理临时集成分支及 Git 自建 worktree（Paseo 管理的 worktree 交给 Paseo 归档）。
---

# Zeonest Git 协作

本 skill 适用于所有仓库修改，包括其他 skill 的维护。先读 `AGENTS.md`、`README.md`、`docs/architecture.md`、`docs/adr/README.md` 和 `docs/development.md`。本 skill 所在目录向上三级为仓库根目录。

## 分支与轮次规范

- 分支前缀：`feature/<主题>`（新功能）、`bugfix/<主题>`（修复）、`doc/<主题>`（文档与技能）、`chore/<主题>`（工具/依赖/维护）。主题使用简短英文 kebab-case，不直接在 `main` 开发或提交。
- 同一任务续做沿用原任务分支和 worktree；已 squash 合并的任务若需后续修改，从最新 `main` 新建分支。
- 每轮有仓库改动时创建恰好一个独立提交；不用 `commit --amend` 覆盖前一轮提交，也不在开发分支提前压缩历史。纯讨论或只读检查不创建空提交。开发分支多轮迭代期间允许在 `features/<id>/docs/_plan.md`（或 `docs/adr/_plan.md`）维护临时实施切片并随开发分支提交，但合入 `main` 前必须消化删除。
- 提交标题使用 `<type>(<scope>): <说明>`（`feat`/`fix`/`docs`/`chore`），正文记录验证结果、阻塞与 `Review` 裁决账本。
- 仅在用户明确授权「合入主干」后才执行 squash 合并与推送 `main`（默认同时同步开发分支最终 tip）；删除**开发分支**仍需另行授权。

## 开始前检查与 worktree 隔离

先只读检查现场：

```bash
pwd -P
git rev-parse --path-format=absolute --show-toplevel --git-common-dir HEAD
git status --short --branch
git worktree list --porcelain
git branch -vv
```

- 若当前已在任务专用独立 worktree（含 Paseo New worktree 创建的目录），核对分支名、HEAD 与归属后直接复用，并记录创建/管理方。
- 否则先 `git fetch origin`，选定最新 `main` 基线 SHA，在仓库外创建独立 worktree（如 `../paseo-zeonest-worktrees/<分支名>`）：
  ```bash
  git worktree add -b feature/<主题> /absolute/path/to/worktrees/feature-<主题> <main基线SHA>
  ```
- 所有读写、安装依赖、测试、构建和提交都在本任务 worktree 中完成，不共用主工作区的 `node_modules` 或在主工作区执行 `switch`/`checkout`/`stash`。不执行会丢失他人内容的 `reset --hard`、`clean -fd` 或强制删除。
- 通过 Paseo 新建的 worktree 会在 `paseo.json` 的 `worktree.setup` 阶段尝试预建本地 CodeGraph 索引，并尝试执行 `skill-link --sync` 继承主仓已链接的冷备技能（优先调用 `PATH` 中的 `skill-link`，否则回退通过 `fish` 执行同名函数/命令，均不可用时静默跳过；软链受 `.git/info/exclude` 忽略，不提交到 Git）。若为 Git 手动创建的 worktree 或索引尚未就绪，进入源码探索前应主动在当前任务 worktree 内自行初始化本地 CodeGraph 索引并优先使用当前上下文中可用的 CodeGraph 技能与工具（保持 `.codegraph/.gitignore` 不变，不提交索引文件），需要冷备技能时亦可按需运行 `skill-link --sync`。

## 每轮开发、验证与提交

1. 在任务 worktree 实施修改并运行 `npm run check`、`npm pack --dry-run --ignore-scripts` 及必要专项检查。
2. **提交前独立子 Agent 审查闭环**：确定性检查全绿后、`git commit` 与获取预览宿主租约前，L1/L2 与非 L0 排障任务必须加载并遵循 [独立子 Agent 审查技能](../zeonest-review/SKILL.md) 调用 `/skill:paseo-advisor` 完成审查、主 Agent 有据裁量、修复复测与 `archive_agent` 归档（L0 微改免审并标注 `Review: skipped (L0)`）。
3. 用 `git diff --check` 与未跟踪列表审查变更，只使用显式路径 `git add -- <本轮文件...>`（禁用 `git add .` / `-A` / `commit -a`），核对 staged diff 后提交本轮唯一提交（正文附精简 `Review` 裁决账本）。
4. 需要端到端或视觉验收时，先创建本地提交，再加载并遵循 [独立预览宿主验收技能](../zeonest-preview/SKILL.md) 通过 `npm run preview` 互斥队列部署 `HEAD` SHA 复验（同轮修复后可更新**本轮**未推送提交并原地 `npm run preview -- deploy`，严禁改写前一轮提交；若验收触发非 L0 逻辑/契约返工，须先 `release` 预览租约，完成增量复审并更新本轮提交后再重部署；验收结束立即 `release`）。
5. 提交后用 `git show --stat --oneline HEAD` 和 `git status --short --branch` 核实结果；交付回复写明分支名、worktree 路径、提交 SHA、验证结果、`Review` 裁决账本、预览验收结果以及合并/推送状态。

## 合入 main：契约消化门禁与单节点 Squash

用户明确授权合入主干且必要验证通过后执行：

1. **合入前契约消化与环境反哺核对（Distill & Retro Gate）**：
   - **契约与决策回写**：确认本任务新增或变更的职责边界、核心不变量（须绑定测试文件相对链接）及非显然取舍已同步落盘至 `features/<id>/docs/spec.md` 或 `docs/adr/`，用户手册 `README.md` 与现行行为一致。
   - **临时计划清零**：确认已将开发期 `_plan.md` / `_*.md` 临时过程稿消化完毕并从分支移除（`npm run docs:check` 会在 `main` 与 `chore/integrate-*` 分支强制阻断任何残留临时稿）。
   - **环境反哺自检**：若本轮开发出现过导航盲区或重复踩坑，优先将可机械判定的固定模式规则（路径、结构、链接、语法边界）沉淀入 `tools/*.mjs` 与测试，而非堆叠口头说明。
2. `git fetch origin`，核对 `main` 与 `origin/main` 一致并固定本次任务开发分支的 tip SHA；核对 `git log <main基线SHA>..<任务tipSHA>` 与差异只属于本任务。
3. 在已确认干净的本任务 worktree（或临时集成 worktree）从该 `main` 基线切出本地临时集成分支 `chore/integrate-<主题>-<短标识>`（**不推送此临时分支到远端**）：
   ```bash
   git checkout -b chore/integrate-<主题>-<短标识> <main基线SHA>
   git merge --squash <任务tipSHA>
   ```
   按语义解决冲突（如有），审查暂存内容并确认验证覆盖（文件树与基线均未变时直接复用已有验证与各轮 `zeonest-review` 结论，不重复总审；若 `main` 基线前进或发生合并冲突则补充运行 `npm run check`，且仅当解决语义冲突实际改动了运行逻辑或契约时才按 [独立子 Agent 审查技能](../zeonest-review/SKILL.md) 对冲突增量补审 1 轮），然后执行一次 `git commit` 生成单节点 squash 提交（提交正文按 `Why`、`Decisions & Docs`、`Verification` 交代动机、关联的 `spec.md`/`ADR-NNNN` 路径、验收与 `Review` 汇总结论），确认 `git rev-list --count <main基线SHA>..HEAD` 为 `1`。
4. 确认主工作区处于 `main` 且工作区与索引完全干净，在其上执行快进合并：
   ```bash
   git -C "$main_worktree" merge --ff-only <squash提交SHA>
   ```
   若期间 `main` 前进导致无法快进，基于新 `main` 重建 squash 候选，不 reset/强推/普通 merge。
5. 推送开发分支最终 tip 与 `main`（优先原子推送）：
   ```bash
   git -C "$main_worktree" push --atomic origin "$task_branch:refs/heads/$task_branch" main:refs/heads/main
   ```
   不支持 `--atomic` 时先推开发分支再推 `main`，分别核对结果。

## 合并后收尾

确认远端 `main` 包含 squash 提交且远端开发分支已同步后：

1. **清理临时集成分支**：切回任务分支（或退出 worktree），立即删除本地临时 `chore/integrate-*` 分支（因已合入 `main`，用 `git branch -d` 即可安全删除），避免在仓库堆积无用分支。
2. **保留或按授权清理开发分支**：默认保留已同步的远端/本地开发分支及其逐轮历史；仅在获得明确删除授权时删除。
3. **清理任务 worktree**：
   - 先运行 `git -C <路径> status --porcelain=v1` 确认无未保存改动或需保留的忽略文件。
   - **Git 自建 worktree**：从保留的工作区运行 `git -C "$main_worktree" worktree remove <待移除路径>`（不用 `--force` 或 `rm -rf`），核对 `git worktree list --porcelain` 确认已移除。
   - **Paseo 管理的 worktree**：不直接用 Git 删除，确认干净后报告「可归档」交由 Paseo 归档清理。
4. 未获主干合入授权、验证未通过或推送失败时保留 worktree 与现场。
