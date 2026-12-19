---
name: zeonest-review
description: 在 Zeonest 仓库通过宿主全局技能 paseo-advisor（/skill:paseo-advisor）派发只读独立子 Agent 审查闭环。用于 L2 与重型 L1 契约/方案前审、所有 L1/L2 及非 L0 排障提交前代码与契约双轴审查，执行主 Agent 四态自由裁量、按严重度同会话增量复审、反牛角尖过滤、3 轮硬熔断、子 Agent 归档与提交/交付裁决账本留痕。
---

# Zeonest 独立子 Agent 审查与裁量闭环

本技能是仓库内派发独立只读审查子 Agent 的**唯一规范入口**。主 Agent 通过宿主全局 `paseo-advisor`（Pi 中对应 `/skill:paseo-advisor`）获得跨视角的独立审查意见，同时保留最终架构与工程裁量权，在零人工介入的前提下完成「审查 → 有据裁决 → 修复复测 → 收敛归档」。架构取舍见 [ADR-0007](../../../docs/adr/0007-subagent-review-and-discretionary-convergence.md)。

---

## 1. 分级触发矩阵与精确卡点

按 [需求对齐与契约技能](../zeonest-spec/SKILL.md) 的任务分级严格分流，既不在微改上空耗推理预算，也不在复杂改动上漏审：

| 任务类型 | 卡点 A：契约/方案前审（写码前） | 卡点 B：代码与契约审查（提交前） |
| --- | --- | --- |
| **L0 微改**（文案、局部样式/像素微调、纯文档错字/机械同步、单点无状态机小修） | 免审 | **免审**（主 Agent 跑绿校验并自检，账本标 `skipped (L0)`） |
| **常规 L1**（子功能功能迭代、常规配置/RPC 增改，模式成熟） | 主 Agent 按复杂度自主裁量（默认可省） | **必选** |
| **高复杂度 L1**（跨进程/IPC/子进程桥接、复杂并发状态机、安全与凭据边界、新重型工作台，或 [zeonest-diagnose](../zeonest-diagnose/SKILL.md) 分支 B 深化重构） | **必选**（用户前沿拍板且 `spec.md` 草案落盘后、大规模写码前跑 1 轮） | **必选** |
| **L2 基建与壳层**（`shell/`、`kit/client/`、`tools/`、核心工程脚手架、SDK 升级、新增/替代 ADR） | **必选**（契约/ADR 草案定型后、落代码前跑 1 轮；仅不存在独立编码实现阶段的纯文档/规范文字修订可合并至落盘后走卡点 B，`tools/*.mjs` 等含执行逻辑的脚手架改造仍须先走卡点 A） | **必选** |
| **疑难排障**（[zeonest-diagnose](../zeonest-diagnose/SKILL.md) 分支 A） | 连续两轮插桩证伪仍未锁定根因时按需拉起二审 | **所有非 L0 排障修复**（如并发竞态、生命周期、复杂性能或算法退化、安全边界、契约调整）**必选**；纯 L0 单点修复免审 |
| **授权 Squash 合入 `main`**（[zeonest-git](../zeonest-git/SKILL.md)） | — | 开发分支各轮已审且 `merge --squash` 无语义代码冲突时**直接复用，不重复总审**；仅当冲突解决改动了运行逻辑或契约时对冲突增量补审 1 轮 |

### 卡点 B 的强时序红线（严禁颠倒）

```text
编码与公开接缝测试 → npm run check（及必要 npm pack）全绿 → 本技能审查与修复复测全绿 → git commit →（按需）npm run preview 排队验收
```

1. **先过确定性校验，再派语义审查**：`npm run check` 未全绿前严禁拉起审查子 Agent，绝不把高推理模型当人肉类型检查器或链接校验器。
2. **先闭环审查，再创建本轮提交**：所有审查采纳的修复与补充单测直接收口进本轮唯一提交，避免堆砌“fix review”碎提交或违禁 `amend` 历史轮次。
3. **持预览锁期间禁跑审查等待**：[独立预览宿主互斥队列](../zeonest-preview/SKILL.md) 是跨 worktree 共享稀缺资源（TTL 600s）。必须在 `git commit` 前完成审查闭环再去 `npm run preview -- acquire --deploy`；若浏览器验收后确需非 L0 逻辑/契约返工，须先 `npm run preview -- release` 释放队列，完成修改、`check` 与增量复审并更新本轮未推送提交后，再重新 `acquire --deploy` 复验。

---

## 2. 零人工介入的 `/skill:paseo-advisor` 自主调用协议

命中必审卡点时，主 Agent **直接自主推进完整审查与修复闭环**：

- **禁止请求人工许可或纯文本回显指令**：不要停下询问用户“是否需要我现在调用审查？”，也**绝不要**在回复正文中输出 `/skill:paseo-advisor ...` 纯文本指望宿主或用户代为触发（在对话文本中打印斜杠命令只会中断当前轮次并强迫人工介入）。
- **跨 Harness 标准落地步骤**：先加载宿主全局技能 `paseo-advisor` 与 `paseo`（具备 `Skill` 工具的环境调用该工具加载；Pi 等环境直接用 `read` 读取 `<available_skills>` 中 `paseo-advisor` 与 `paseo` 的 `SKILL.md`），优先走 **Paseo MCP 异步回调主路径**（仅当环境未挂载 Paseo MCP 时走下方 **CLI 同步有界回退路径**；离线/非 Paseo 环境无法创建子 Agent 时如实记录 `Review: blocked (<原因>)` 并继续，严禁伪造审查结论）：
  1. **读取 Profile 并做跨模型家族选型（MCP `list_profiles` / CLI `paseo provider`）**：
     - 具备 Paseo MCP 时，**始终先调用 `list_profiles`** 读取全部 Profile 的 `notes`、`provider`、`model` 与运行项——即使指定了 `--profile <name>` 也必须先查表以将其 `provider/model`、`modeId`、`thinkingOptionId`、`systemPrompt` 与 `options`（映射为 `settings.features`）展开写入 `create_agent`（仅跳过自动挑选，不跳过查表展开）；仅具备 Paseo CLI 而无 MCP `list_profiles` 时，通过 `paseo provider ls` 选取异构高推理 `provider/model`（用户强制指定仅存于 MCP 的 `--profile` 而无法解析时如实报告 `Review: blocked`）；
     - 未指定名称时，优先选择 `notes` 匹配代码审查/设计审计（Review / Architect 取向）且**底层模型家族（依据 `model` 厂商前缀如 `openai/*` vs `google-*/*` vs `anthropic/*` 判断，注意多个 Profile 的 `provider` 可能同为 `"pi"`）与当前主 Agent 不同**的高推理 Profile；无匹配 Profile 时自动走 `list_providers` / `inspect_provider` 回退，无需向用户反问选型；
     - 若目标 `provider` 存在会话模式（`modeId`），通过 `inspect_provider` 选择适合只读分析的非交互模式，**严禁为图省事无条件赋予不受控的写操作提权模式**。
  2. **核对目标 Worktree 并派发等待（区分异步订阅成立与同步等待）**：
     - **目标 Worktree 锚定**：派发前先核实本任务 worktree 的**绝对路径、当前分支与基线 SHA**。若该 worktree 为主 Agent 用 Git 另建或属临时集成分支（与当前 Paseo 会话默认 `workspaceId` 目录不一致），优先传入匹配该目录的 `workspaceId`（若已存在），且**必须在简报中显式写死目标 worktree 绝对路径与 `git -C "<worktreeAbsPath>" ...` 检视命令**，严禁让 Advisor 盲审错误的默认目录。
     - **主路径（Paseo MCP，已建立自动通知订阅）**：以 `[Advisor] Spec Review: <scope>`、`[Advisor] Root-Cause Audit: <scope>` 或 `[Advisor] Code Review: <scope>`（≤60 字符）调用 `create_agent`（保持 `notifyOnFinish: true`）。先检查返回值 `guidance`：仅当其确认已建立自动完成通知（Agent-scoped 会话）时**立即结束当前轮次等待 Paseo 自动唤醒**（严禁轮询 `get_agent_status` 或发催促消息）；若处于非 Agent-scoped 顶层 MCP 会话导致未建立完成通知订阅，则对该已创建的 `agentId` 直接复用下方 `paseo wait <agentId> --timeout 600` + `paseo logs <agentId>` 有界同步收口，不重复创建。被自动回调唤醒后先核查事件与报告完整性：
       - `finished`：先确认通知未提示子 Agent 仍有待处理后台任务（若有正常中间通知则继续等待；若提示停止自动跟随则按宿主指引调用 `get_agent_status` 核实终态），且若 `<agent-response>` 出现超长截断标记（`>4000` 字符提示 `truncated`），须先调用一次 `get_agent_activity` 拉取完整审查报告后再进入裁决，防止遗漏尾部 `P0`/`P1` 或提前归档运行中的子 Agent；
       - `needs permission`（子 Agent 正挂起等待权限，尚未完成审查）：调用 `list_pending_permissions` 核查，**仅在请求严格限于目标仓库/worktree 只读检视时**通过 `respond_to_permission` 放行并再次结束轮次等待 `finished`；凡请求写文件、执行 `build/check/preview` 或越界操作，一律拒绝并立即 `archive_agent({ agentId })`，按上限换备选 Profile 重试 1 次；
       - `error` / 异常中断：**必先对失败实例调用 `archive_agent({ agentId })` 清场**，再重试或换备选 Profile 1 次。
     - **回退路径（Paseo CLI，仅限未挂载 MCP 时同步有界执行）**：**严禁照搬“创建后结束轮次等自动唤醒”**（CLI 不会建立 MCP 完成通知订阅）。改用 `paseo run --cwd "<worktreeAbsPath>" --title "[Advisor] ..." --provider <provider/model> --wait-timeout 10m --json "<briefing>"`（或 `--no-wait` 配合 `paseo wait <agentId> --timeout 600`）在有界超时内同步等待完成，再用 `paseo inspect <agentId> --json` 核验终态、用 `paseo logs <agentId>` 读取审查正文；增量复审使用 `paseo send <agentId> --prompt-file <tmpfile>` + `paseo wait <agentId> --timeout 600`；任何失败尝试与审查结束均须执行 `paseo archive <agentId>`。

### 自包含审查简报模板（传绝对路径与命令，不贴大段源码）

审查子 Agent 拥有零对话上下文且与主 Agent **共享目标任务 worktree**，首轮 `initialPrompt` 必须按当前卡点包含以下五项及只读安全硬后缀：

1. **变更意图与已排除项**：一句话说明任务目标、用户已拍板的取舍，以及刻意不做的设计（防 Advisor 重复提议已被否决的方案）。
2. **权威契约坐标**：指明需对照的文件路径——[AGENTS.md](../../../AGENTS.md)、相关 `docs/adr/NNNN-*.md`、目标 `features/<id>/docs/spec.md`（重点核对 `Non-Goals` 与 `核心不变量`）。
3. **目标 Worktree 锚点与分阶段审阅输入**（要求 Advisor 先核对路径与分支，若工作目录或分支不匹配立即回复 `BLOCKED: worktree mismatch`，不得误判为无问题）：
   - **卡点 B（提交前代码与契约审查）**：提供目标 worktree 绝对路径、分支名与基线 SHA、变更/新增文件清单、`git -C "<worktreeAbsPath>" status --short` 与 `git -C "<worktreeAbsPath>" diff HEAD`（或 `diff <base>..HEAD`）只读命令，以及**主 Agent 已跑通的 `npm run check` 全绿基线摘要**；
   - **卡点 A（写码前方案/契约前审）**：提供目标 worktree 绝对路径、已落盘的 `spec.md` / `ADR` 草案路径、备选方案权衡点与拟锁定的最高公开测试接缝（此时尚无业务实现，不要求全绿 `check` 基线）；
   - **排障根因二审（`zeonest-diagnose` 分支 A）**：提供目标 worktree 绝对路径、Phase 1/2 最小红灯复现命令与观测症状，以及前序插桩已证伪的假设与证据。
4. **双轴审查与结构化分级输出要求**：
   - **契约/方案轴（Spec/ADR）**：卡点 A 重点审视职责边界、宿主 `0.20.0` 约束盲区、浅模块风险与公开测试接缝有效性；卡点 B 逐条核查是否完整兑现契约、未越出 `Non-Goals` 扩权且核心不变量已绑定有效接缝测试（排障二审聚焦竞争根因假设与可证伪探针建议）。
   - **规范与缺陷轴（Standards/Bugs）**：分端（`client`/`server`/`shared`）与跨功能隔离、`server/rpc.ts` 未启用/停止拒绝守卫、cleanup 倒序幂等与异步迟到世代拦截、`kit/client` 草稿与 `save()` 布尔返回值处理、真实并发竞态、路径/凭据安全边界及明显的浅模块坏味道。
   - **输出格式约束**：仅报告有明确触发路径的问题；每条须标明 `[P0 | P1 | P2]` + 精确 `file:line` + 具体触发条件/故障后果 + 最小修复建议；若无有效问题直接明确回复 `No P0/P1 findings`。明确要求**抑制纯主观风格偏好、假设性未来扩展与违背共享信任域/已校验类型前提的过度防御建议**。
5. **共享 Worktree 只读安全硬后缀（必附末尾）**：

```text
This is analysis only. Do NOT edit, create, or delete any files. Do NOT write code.
Shared worktree safety: Do NOT run mutating git commands, `npm run build`, `npm run check`, `npm run docs:features`, or `npm run preview` (builds delete and recreate client/ and server/, and preview mutates shared host leases). Use file reads, CodeGraph queries, and read-only git inspection (`git diff`, `git status`, `git show`, `git log`) only.
```

---

## 3. 严重度标尺与主 Agent 四态自由裁量

### 严重度三级标尺

- **`P0`（阻断级）**：确定性逻辑错误、崩溃或状态损坏、并发竞态或 cleanup 后异步副作用复活、`server/rpc.ts` 未启用越权执行、分端/跨功能/壳职责越界、安全/路径穿越/凭据泄漏、违背 `spec.md` 或 ADR 硬契约、核心行为缺失公开接缝自动化测试。
- **`P1`（重要级）**：真实可触发的边界缺陷（空对象 `{}` 默认值解析失败、远端 revision 冲突吞本地草稿、单功能异常未隔离到 `featureErrors`、compact 窄屏或 0.20.0 有界 Popover 溢出无滚动）、明显未通过删除测试的浅模块透传层、耦合私有细节的脆弱测试。
- **`P2`（建议级）**：局部命名、微小代码简化或文档措辞润色。

### 主 Agent 最终裁量权与非对称举证责任

Advisor 提供外部独立视角，**主 Agent 始终是最终责任人与裁决者**——绝不盲目照单全收（盲从审查往往导致违背 `Non-Goals` 的范围蔓延与过度防御代码），也绝不敷衍走过场。主 Agent 收到报告后自主将每条意见归入以下四态之一：

1. **`采纳修复（Accepted）`**：问题真实成立且属本轮职责 → 实施最小化外科手术修复，补充或收紧公开接缝测试，并重跑 `npm test` / `npm run check` 确认全绿。
2. **`有据驳回（Rejected）`**：主 Agent 有权直接拒绝不采纳，但对 `P0` / `P1` 负有**核实与反证义务**（严禁以“概率低/改动麻烦/赶进度”放过真实缺陷），必须在裁决账本写明一句可复核依据，合法驳回基准严格限以下三类：
   - **事实误判（Factually Incorrect）**：经核查源码、测试或锁定 `@getpaseo/plugin@0.20.0` 类型定义，上游调用链、生命周期 token 或 schema 已精确拦截该路径（须指明具体 `file:line` 反证）；
   - **违背契约或非目标（By-Design / Violates `Non-Goals`）**：建议要求引入跨功能依赖、扩建壳层职责、违背现行 ADR / `spec.md` 明确列出的 `Non-Goals`，或推翻用户已明确拍板的交互取舍；
   - **虚构场景与过度防御（Hypothetical / Over-Defensive — 反牛角尖红线）**：
     - 在无外部非信任输入的内部调用点，要求重复防御已由 TypeScript 严格类型、Zod schema 或宿主 SDK 保证的不变量；
     - 无视 [架构文档](../../../docs/architecture.md)「共享信任域而非沙箱隔离系统」的定位，针对本机不可能发生的假想攻击索要冗余防护层（真实外部输入、路径穿越、Shell 注入与凭据脱敏除外）；
     - 脱离当前需求预设“未来某天可能扩展”的配置开关、兜底分支或仅有单一实现的假接缝（违背深模块删除测试）；
     - 无实测热点瓶颈支撑却牺牲局部性与可读性的微优化。
3. **`延后登记（Deferred）`**：Advisor 顺带指出了**与本轮改动无关的存量代码**历史隐患，在本轮顺手改造会引发跨模块范围膨胀 → 不混入本轮 diff，如实记入交付报告（必要时同步记入目标 `spec.md` 待演进项）。
4. **`升级确认（Escalate to User）`**：**唯一允许中断闭环请求人工介入的条件**——缺陷真实存在，但任何修复方案都不可避免要变更用户已确认的产品语义/UI 范围、扩充 `FEATURE_TAG_TAXONOMY` 受控标签词表或突破宿主安全授权。

---

## 4. 按严重度收敛、同会话增量复审与硬熔断

### 收敛出口：拒绝「迭代至 0 条评论」反模式

多轮审查的收敛判据固定为**「无未决的有效 `P0` / `P1`」**，**严禁以「审查子 Agent 输出 0 条意见」为循环目标**（LLM 在真缺陷修完后继续被要求找问题会必然滑向吹毛求疵、反复摇摆重构与过度防御）。

- **1 轮直接收口条件（免复审，赋予主 Agent 自主收口权）**：
  1. 首轮无 `P0` / `P1`（若仅有 `P2`，主 Agent 自行择优采纳或忽略并跑绿 `npm run check`，**严禁为 `P2` 发起第 2 轮复审**）；
  2. 首轮出现的 `P0` / `P1` 经源码与契约核实后全部属于「有据驳回」或「延后登记」，无实质逻辑改动；
  3. 首轮采纳的 `P1` 仅属**局部机械小修**（单一函数/测试内十余行级明确补漏，已由单测直接断言且不触及状态机流转、异步并发时序、cleanup 顺序、RPC/设置契约或跨文件边界）——主 Agent 可直接跑绿 `npm run check` 收口，无需再耗一轮复审。
- **必跑同会话增量复审条件（Persistent Delta Re-Review）**：
  - 凡采纳并实施了 **`P0` 修复**，或触及控制流、异步竞态、生命周期清理、跨端契约或跨文件交互的**非平凡 `P1` 修复**，必须在 `npm run check` 重新跑绿后执行增量复审；
  - **复用同一 Advisor 会话**：通过 `send_agent_prompt`（保持 `notifyOnFinish: true`）向首轮创建的**同一个 `agentId`** 发送增量简报（复用其热上下文缓存，不重复冷启动新 Agent）；
  - **严格增量定界（防发散扩圈）**：增量简报只提供本轮修复的文件/diff 命令、新增回归测试结果，以及首轮被驳回 `P0`/`P1` 的一句事实反证；明确指令 Advisor **仅核验：(a) 前序 `P0`/`P1` 修复是否完整且未引入新回归；(b) 主 Agent 的事实反证是否漏掉真实调用路径；严禁在复审轮追加全新的 `P2` 审美建议或重翻已按契约驳回的非目标项**。

### 三大防死循环熔断器与强制归档

1. **轮次硬上限（常规 ≤2 轮，绝对上限 3 轮；熔断调用而非豁免缺陷）**：
   - 常规复杂改动最多「首轮全审 + 1 轮增量复审」；仅当第 2 轮核实前序 `P0`/`P1` 修复仍不完整，或修复新引入了有效 `P0`/非平凡 `P1` 回归时，才允许在同一会话进入第 3 轮（**严禁另开新 Advisor 会话重置轮次计数**）；第 3 轮结束后**无条件停止继续派发 Advisor**。
   - **熔断后的缺陷处置义务**：硬上限停止的是子 Agent 循环调用，**绝不豁免主 Agent 修复真实缺陷的责任**。若达第 3 轮上限时仍有已确认成立的有效 `P0`/`P1`，主 Agent 须先归档 Advisor，再在本地完成最小修复、针对性公开接缝回归测试与全量 `npm run check`；若该有效 `P0`/`P1` 仍无法被确定性测试证实消除或存在方案风险，**禁止按通过状态执行 `git commit` 或进入 `npm run preview`**，必须作为未收敛阻塞如实上报用户拍板。
2. **观点拉锯/乒乓熔断**：若第 2 轮 Advisor 未给出任何新的具体故障触发路径，仅在工程取舍、抽象层级或防御粒度上重复与主 Agent 相左的意见——立即熔断停止拉锯：属契约内技术取舍由主 Agent 直接行使最终裁量权并在账本记一行分歧依据；属真实需求歧义则归档子 Agent 后向用户单次呈报双边论据。
3. **异常降级熔断**：若子 Agent 启动报错、越界请求写权限被拒、CLI 等待超时或环境通道中断，须先对已创建的异常实例执行 `archive_agent` / `paseo archive` 清场，允许重试或换备选 Profile 1 次；仍失败则立即终止等待并在账本如实标注 `Review: blocked (<故障摘要>)`，不挂死主任务。
4. **强制 `archive_agent` 清场**：无论 1 轮直出、多轮收敛还是熔断退出，退出审查阶段时**必须调用 `archive_agent({ agentId })`（CLI 路径为 `paseo archive <agentId>`）** 归档临时 `[Advisor]` 子 Agent（除非用户事先显式要求保留持续顾问），杜绝僵尸子 Agent 堆积在工作区面板。

---

## 5. 提交正文与交付裁决账本（防走过场留痕）

为确保主 Agent 自由裁量权透明可核查，每轮 Git 提交正文（`Verification` 段内或紧随其后）及面向用户的本轮交付说明中，必须附带 **3～6 行精简 `Review` 账本**（只写结论与证据坐标，不粘贴大段评语原文）：

```text
Review: <Advisor Profile 名称 / model>，<N> 轮（卡点：<方案前审 | 提交前审查 | 方案前审+提交前审查>）
- 采纳修复 (<数量>)：<一句话概括关键修复点与新增/更新的测试文件；无则写 0>
- 有据驳回 (<数量>)：<逐项一句话写明驳回点及源码 file:line 或 spec.md/ADR 依据；无则写 0>
- 延后登记 (<数量>)：<存量无关隐患坐标；无则写 0>
```

- L0 免审任务统一记一行：`Review: skipped (L0 微改，已完成机械校验与主 Agent 自检)`。
- 环境不可用受阻时如实记一行：`Review: blocked (<具体环境阻塞原因>)`。
