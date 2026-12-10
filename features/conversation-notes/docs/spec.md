---
feature: conversation-notes
status: active
sdkBaseline: 0.20.0
updated: 2026-12-10
---

# 会话笔记 规格契约

## 领域术语与边界

### 核心术语

- **双层笔记模型（全局笔记 vs 会话笔记）**：按宿主隔离存储的两类 Markdown 笔记——**全局笔记**每台 Paseo 宿主唯一一份（`global.json`），跨工作区与会话常驻；**会话笔记**按 Paseo 会话 ID（`sessionId = agent.id`，`1..256` 字符）每场会话独立一份（`SHA-256(sessionId).json`），同一工作区内的多场会话亦严格隔离。
- **三表面共享笔记库（`NoteLibrary` & `SessionNote`）**：客户端通过 `createNoteLibrary` 在单宿主插件生命周期内维护唯一的 `globalNote`、按 `sessionId` 单例复用的 `SessionNote` 实例池及目录叠加态 `NoteActivity`（`{ version, drafts, saved }`）。**笔记中心**（`conversation-notes-hub`）、输入框旁**胶囊浮窗**（`addComposerPill`）与工作区/Explorer **常驻会话侧栏面板**（`conversation-notes-agent-panel`）实时共享同一份内存草稿、乐观锁基线 `base.revision`、受控撤销/重做栈与冲突状态。
- **空墓碑修订记录（Empty Tombstone）**：已落盘笔记被清空保存后不物理删除文件，而是原子写入携带新 `UUID` `revision`、`markdown: ""` 且重置 `pinned: false` 的空记录；目录摘要、存在性探测与全文搜索均将其视作无内容隐藏，但磁盘保留非空 `revision` 以拦截并发客户端持 `expectedRevision: null` 或旧修订号引发的“幽灵旧稿复活（ABA 冲突）”。
- **混合 AST 互动预览（Hybrid Task Preview）**：基于 `@lezer/markdown`（`TaskList`）分片渲染——全文无待办时整篇交由宿主原生 `<Markdown>` 渲染；含待办时仅将待办所属列表/引用容器拆为可点按复选框树（原位替换源码 `[ ]` ↔ `[x]`），其余切片仍交宿主 `<Markdown>` 渲染并自动前置注入全文 `LinkReference` 定义防断链，AST 深度达 `64` 层时熔断降级纯文本。

### 职责范围（Scope）

- 在胶囊浮窗、常驻会话侧栏面板与全屏笔记中心提供全局及会话级 Markdown 编辑、12 项格式工具栏与快捷键、智能列表回车续行/缩进、`100` 步受控撤销/重做、实时分栏与互动待办预览、服务端全文搜索与上下文摘录、四态筛选、五维双向排序、会话置顶及选区优先插入当前会话 Composer。
- 通过 `zeonest.conversation-notes.events` 实时广播全局与会话笔记的保存及置顶元数据，并通过 `conversation-notes-preferences`（`kit/client` + `useSettings`）提供关闭态可配、保存即生效的宿主级排版与编辑辅助偏好。

### 非目标（Non-Goals）

- 不将笔记写入聊天时间线、系统提示词或未经用户显式点击自动发送给 Agent；不在客户端 `localStorage` 跨刷新持久化未保存草稿。
- 不实现多端字符级 CRDT/OT 实时协同编辑（并发写冲突统一走 `expectedRevision` 乐观锁与双栏对比恢复），不维护历史版本回溯库。
- 不接管宿主已硬删除会话的孤儿笔记展示或物理清理（目录仅枚举宿主 `agents.list` 可见会话，磁盘旧文件保留），不为全局笔记提供置顶或无关联会话的 Composer 插入入口。
- 不做单输入面富文本所见即所得（WYSIWYG）混排（受限于 React Native `TextInput` 行内混排与中文 IME 组字边界，固定采用源码编辑 + 分栏/互动预览）。

## 运行端与宿主契约

### 分端入口与生命周期

- **`client/runtime.tsx`（胶囊、常驻侧栏、动作与快捷键）**：由 `client/index.ts` 启动，注册常驻面板 `conversation-notes-agent-panel`（`locations: ["workspace", "explorer"]`，`minWidth: 320`，联动 `tab.setModified(hasDraft)` 与 `tab.setTitle("会话笔记 (N 待办)" | null)`，优先 `beside` 打开、异常回退 `explorer`）、原生动作 `notes.panel`（默认快捷键 `Mod+Alt+N`）与 4 项命令中心入口（无 `addAction` 宿主自动回退 `onSelect` 命令项）；通过无游标 `agents.list({ scope: "active", sync: {}, subscribe: {} })`（断线 `2000ms` 重连）为活跃未归档会话注册 `addComposerPill` 并按 `64` 条微任务合批探测 `notePresence`（不读正文、不预拉偏好）。停用时中止连接、释放订阅、逆序执行 cleanup 并销毁 `NoteLibrary`。
- **`client/hub.tsx`（笔记中心与轻量侧边栏项）**：注册全屏页 `conversation-notes-hub`（按 `key={props.host.id}` 隔离重挂，打开期间常驻挂载 `globalNote`，支持 `params.target === "global"` 与 `params.sessionId` 深链直达）及同名侧边栏顶部项（由壳透明聚合至折叠卷轴区，见 [ADR-0004](../../../docs/adr/0004-sidebar-header-modal-drawer-and-keepalive.md)，收起保活态仅渲染单行 `SidebarRow`，零后台请求）。
- **`client/settings.tsx`（关闭态仍可用）**：导出配置页 `conversation-notes-settings`，遵循 [ADR-0003](../../../docs/adr/0003-minimal-shell-and-autonomous-feature-settings.md) 复用 `kit/client`（`useDraftSettings` + `SettingsStateGate` + `SettingsActionBar`）。`NotesPanel` 优先经 `useSettings(preferences)` 实时响应变更（免重载），无宿主 Provider 时回退 `settingsRpc("conversation-notes-preferences").read` 与 `defaultPreferences`。
- **`server/{settings,rpc,index}.ts`**：遵循 [ADR-0002](../../../docs/adr/0002-sync-rpc-catalog-and-startup-snapshot-isolation.md)，`server/settings.ts` 同步注册 `conversation-notes-preferences`；`server/rpc.ts` 同步预注册全部 8 个业务 RPC 与 `noteEvents` 订阅，入口经 `access()` 校验激活态并生成绑定当前 `NoteStore` 实例引用的 `guard()` 贯穿每步异步磁盘 IO；`server/index.ts` 启用时激活 `NoteStore`，停用或 `rpc.ts` cleanup 时主动报错闭合全部活跃订阅流并阻断在途写盘提交。

### 业务 RPC 与实时订阅目录

| 契约名称 | 类型 | 输入限制与核心职责 |
| --- | --- | --- |
| `zeonest.conversation-notes.read` / `global-read` | RPC | 按 `sessionId`（`1..256` 字符）或宿主全局读取 `Note`（未建档返回 `{ revision: null, markdown: "" }`） |
| `zeonest.conversation-notes.save` / `global-save` | RPC | 携 `expectedRevision` 与 `markdown`（`<= 65,536`）执行同路径串行 CAS 保存，返回 `saved` 或 `conflict` |
| `zeonest.conversation-notes.presence` | RPC | 单批 `<= 64` 个 `sessionId`，返回非空笔记 ID 列表及 `{ todoTotal, todoDone, pinned }`（单文件损坏静默跳过） |
| `zeonest.conversation-notes.summaries` | RPC | 单批 `<= 64` 个 `sessionId`，返回非空 `NoteSummary`（`snippet <= 160`）与损坏 `unreadable` ID 列表 |
| `zeonest.conversation-notes.pin` | RPC | 串行切换非空会话笔记 `pinned` 状态，保持 `revision` 与 `createdAt`/`updatedAt` 不变 |
| `zeonest.conversation-notes.search` | RPC | 单批 `<= 64` 个 `sessionId` + `query`（`trim` 后 `1..200` 字符），返回大小写不敏感全文命中 `excerpt <= 160` |
| `zeonest.conversation-notes.events` | 订阅 | 仅在实际落盘变更时推送 `global` 或 `session` 轻量元数据事件（每连接独立队列 + 单协程 `pump()` 保序） |

### 状态、持久化与同步契约

| 组件 / 存储 | 位置或容量上限 | 一致性与边界语义 |
| --- | --- | --- |
| `NoteStore` 磁盘记录 | `${PASEO_HOME \|\| "~/.paseo"}/zeonest/conversation-notes/{global.json,<sha256>.json}`，正文 `<= 65,536` UTF-16 单元，文件读限 `393,728 B` | 展开字面量 `~`/`~/`，`lstat` 核验 `0o700` 目录，`O_NOFOLLOW` 防软链读；同目录 `.note-<uuid>`（`wx`, `0o600`）写盘、`fsync` 后 `rename` 原子替换；模块级按路径串行队列 `writes`；旧记录缺时间戳回填 `stat.mtimeMs` 并于下次保存固化 `createdAt`，缺 `pinned` 默认 `false` |
| `SessionNote` 草稿与历史栈 | 客户端内存驻留，`600ms` 防抖自动保存，撤销栈上限 `100` 步 | `mounts` 引用计数管理跨表面共挂，末表面卸载若处于 `pending`/`saving` 立即后台串联 `flush()`；`800ms` 内同向非换行单字符输入/删除合并，换行、多字粘贴、格式化、续行、缩进、预览勾选与清空独立建步并恢复 `selection` |
| 目录聚合与排序筛选 | `agents.list` 每页 `200` 条全量分页（含归档与后台），前端搜索防抖 `180ms` | `activity` 按 `version > catalog.since` 覆盖旧快照并叠加未保存草稿；四态筛选中 `todo` 仅计 `0 <= todoDone < todoTotal`；五维双向排序中 **`pinned` 永远置顶、缺失时间戳永远置底**，`zh-CN` 数字自然序决胜；选中行以 `anchor` 保活并冻结排序位防打字跳行 |
| `conversation-notes-preferences` | `defineSettings`（`scope: "host"`, `v1`） | `{}` 解析为 `{ defaultView: "edit", editorSize: "standard", editorFont: "sans", showToolbar: true, autoContinueList: true }`；`defaultView: "split"` 仅在宽屏笔记中心画布生效，浮窗、侧栏与 compact 自动降级为 `"edit"` |

### 界面与交互约束

- **宽屏主从双栏 vs Compact 两级防嵌套滚动**：宽屏笔记中心采用左侧 `344px` 导航栏（常驻全局笔记卡 + 搜索/四态筛选/五维下拉排序 + `FlatList` + `+` 会话选择器弹窗）与右侧全高画布（`编辑 | 分栏 | 预览`）；compact 采用顶部 `全局笔记 | 会话笔记` 分段切换，点击会话进入全高二级详情页（带一键返回），严禁在 `FlatList` 行内嵌套多行编辑器；compact 工具栏隐藏组间竖分隔线防折行首部残影。
- **Popover 原始有界画布防裁切（`0.20.0`）**：胶囊文案按 `有冲突 → 未保存 → N 待办 → 有内容点号 → 默认` 五级优先级实时更新；浮窗（`!embedded`）自管边距（宽屏 `12px` / compact `16px×12px`）与宽屏边界（`width: 420, maxHeight: 440`），主体默认高（`330` / `280`）并开启 `flexShrink: 1, minHeight: 160`，确保顶部弹出确认或异常横幅时内部自适应收缩滚动，绝不裁切底栏（字数达 `85%` 预警色、超限危险色）。
- **显式异常横幅、双栏冲突对比与选区优先插入**：读取/保存失败、超长（`> 65,536`）或版本冲突时直接在编辑区顶部渲染内联恢复横幅，冲突弹窗并排展示「我的草稿」与「宿主最新版本」供分别复制、放弃草稿或覆盖宿主版；会话笔记检测到 `useComposers({ agentId })[0]` 时展示「插入笔记到当前对话框」，存在非空白选区时优先插入选区否则插入全文，写入聚焦成功后自动收起浮窗，失败时自动回退 `copyText` 剪贴板；中文 IME `isComposing` 期间严禁拦截快捷键。

### 公开测试接缝（Test Seams）

- **真实临时文件系统服务端接缝**：在 `os.tmpdir()` 驱动 `NoteStore` 与 `server/{rpc,index,settings}` 测试多会话隔离、串行 CAS 锁、置顶保时间戳、空墓碑消置顶防复活、中断临时文件清理、损坏文件保护、旧记录 `mtimeMs` 迁移及同步预注册停机守卫。
- **纯状态机、AST 分片与目录纯逻辑接缝**：通过 `createSessionNote`、`shared/snippet` 与 `client/{markdown,preview,catalog}` 测试防抖/卸载串联冲刷、迟到读取拦截、`saveUnconfirmed` 保护、远端静默同步与脏草稿隔离、`100` 步合并撤销栈、代码块待办统计、`64` 层预览熔断与置顶排序。
- **esbuild RN 桩三表面与独立预览宿主接缝**：通过 esbuild 内存编译挂载 `startNotes`、`Hub`、`AgentNotesSidePanel` 与 `NotesSettings` 测试三表面共享草稿、标签页状态联动及 `kit/client` 交互；真实 Web Popover 像素边界、`Mod+Alt+N` 快捷键与系统中文输入法在独立预览宿主实测。

## 核心不变量

- **同步预注册与未启用/停机/跨异步换代硬守卫**：`server/settings.ts` 与 `server/rpc.ts` 必须在读取壳开关前同步完成偏好、8 个业务 RPC 与 `noteEvents` 订阅注册；未启用或 cleanup 后一切新调用必须立即拒绝、活跃订阅流必须主动报错闭合，且已在串行队列或写盘途中的任务必须在 `rename` 前被实例 `guard()` 阻断并清理临时文件，对外错误消息严禁泄漏宿主机路径与笔记正文（验证：[server.test.ts](../tests/server.test.ts)）。
- **SHA-256 路径隔离、同目录 `fsync` 原子替换与损坏文件零覆盖**：会话笔记必须以 `SHA-256(sessionId).hex + ".json"` 存储并与 `global.json` 隔离；写盘强制经 `0o700` 目录校验、`0o600` 同目录排他临时文件、`fsync` 与 `rename` 原子替换，读盘强制 `O_NOFOLLOW` 与 `393,728 B` 大小上限；遇 JSON 损坏必须拒绝读写并在批量摘要中归入 `unreadable` 隔离，严禁将损坏文件静默当作空笔记覆写（验证：[server.test.ts](../tests/server.test.ts)、[catalog.test.ts](../tests/catalog.test.ts)）。
- **同路径串行 CAS 乐观锁与同文幂等重试**：同一文件路径的 `save`、`saveGlobal` 与 `pin` 必须经模块级写队列串行化；提交正文与当前磁盘正文相同时幂等返回 `saved`，正文不同且 `expectedRevision !== current.revision` 时必须返回 `{ status: "conflict", note: current }` 绝不落盘（验证：[server.test.ts](../tests/server.test.ts)、[client.test.ts](../tests/client.test.ts)）。
- **置顶切换保编辑时间戳与空墓碑消置顶防旧稿复活**：`pin` 拒绝置顶空记录，切换置顶时严禁改动 `revision`、`createdAt` 与 `updatedAt`；清空笔记必须写入携带新 `UUID` `revision` 且重置 `pinned: false` 的空墓碑记录，严禁退回 `revision: null` 导致持旧基线的并发客户端复活旧稿或残留幽灵置顶（验证：[server.test.ts](../tests/server.test.ts)）。
- **旧版无时间戳/无置顶记录向后兼容与创建基线固化**：读取缺失 `createdAt`、`updatedAt` 或 `pinned` 的历史记录时，必须以文件 `stat.mtimeMs` 回填时间基线、默认 `pinned: false`，并在下次正文保存时将原 `createdAt` 永久固化入 JSON，后续不受文件 `mtime` 变化漂移（验证：[server.test.ts](../tests/server.test.ts)）。
- **三表面草稿单例复用、标签页状态联动与后台目录免误杀**：同一会话在胶囊浮窗、常驻侧栏面板与笔记中心必须共享同一 `SessionNote` 实例并实时联动 `tab.setModified(hasDraft)`、`tab.setTitle` 与胶囊徽标；活跃目录更新触发 `forgetIdle` 时严禁销毁仍处于打开态（`isOpen()`）或含未保存草稿（`hasDraft`）的实例（验证：[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **跨表面卸载串联冲刷与迟到异步读写会话隔离**：切换会话或关闭末个挂载表面时必须递增 `loadGeneration` 作废在途旧读取，并立即冲刷待保存草稿（若首次保存在途期间又有新编辑，返回后必须以新 `revision` 自动串联续存末次草稿），严禁迟到响应串写相邻会话（验证：[client.test.ts](../tests/client.test.ts)、[runtime.test.tsx](../tests/runtime.test.tsx)）。
- **远端事件静默刷新门禁、未确认写保护与显式冲突推进**：收到 `noteEvents` 新 `revision` 时，仅在打开且干净（`!hasDraft && !saving && status === "ready"`）时静默重读；凡有本地草稿、超长文本、在途保存或网络异常未确认态（`saveUnconfirmed`，改回旧文亦保持脏态），严禁覆盖用户输入；进入 `conflict` 后停止自动重试，仅显式「覆盖宿主版」才推进 `expectedRevision` 二次校验（验证：[client.test.ts](../tests/client.test.ts)）。
- **有界 `100` 步受控历史栈、`800ms` 单字合并边界、选区恢复与 IME 避让**：历史栈上限固定 `100` 步，仅合并 `800ms` 内同向非换行单字符输入/删除，格式化、回车续行/空项退列表、缩进、预览勾选与清空必须独立建步并精确恢复 `selection`（撤销回 `base.markdown` 自动清除脏态，未变重开保留历史，远端换版或放弃草稿清空历史）；`isComposing` 期间严禁拦截键盘事件（验证：[client.test.ts](../tests/client.test.ts)、[runtime.test.tsx](../tests/runtime.test.tsx)、[markdown.test.ts](../tests/markdown.test.ts)）。
- **代码块感知待办统计、引用定义补齐、`64` 层预览熔断与置顶优先排序**：待办计数与切换必须忽略围栏代码块与转义标记，摘要与搜索摘录严格 `<= 160` 字符且不劈裂 UTF-16 代理对；互动预览须向切片前置注入全文 `LinkReference` 并在 AST 达 `64` 层时降级纯文本防栈溢出；五维双向排序必须始终将 `pinned` 置顶、缺失时间戳置底，且 `todo` 筛选仅匹配未完成待办（验证：[markdown.test.ts](../tests/markdown.test.ts)、[catalog.test.ts](../tests/catalog.test.ts)）。
- **宿主偏好自治、实时免重载降级与有界容器防裁切**：`conversation-notes-settings` 复用 `kit/client` 守护 `{}` 默认值、失败草稿保留与过期 revision 拦截；偏好保存后实时生效且非宽屏画布自动将 `split` 降级为 `edit`；Popover 必须自管边距并保持主体弹性收缩防裁切底栏，compact 笔记中心采用分段标签 + 全高详情两级视图防嵌套滚动（验证：[runtime.test.tsx](../tests/runtime.test.tsx)、[server.test.ts](../tests/server.test.ts)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-11-21 | 采用「整篇受控 Markdown 源码编辑 + 分栏/混合 AST 互动待办预览」，仅接管含待办容器，其余复用宿主 `<Markdown>` | 否决单输入面富文本混排与首版按块拆分输入框（`blocks.ts`）：RN/Web `TextInput` 不支持单行混排粗体/代码/链接且易破坏中文 IME 组字，按块编辑无法跨块框选且空间利用率低 | Paseo SDK 原生公开跨平台富文本 Markdown 编辑组件后再重评 |
| 2026-11-21 | 笔记独立存储于宿主 `$PASEO_HOME/zeonest/conversation-notes/`（`global.json` + `SHA-256(sessionId).json`），清空写入带新 `UUID` `revision` 且 `pinned: false` 的空墓碑记录 | 否决写入聊天时间线（违背私密便签不污染上下文定位）、否决原始 `sessionId` 拼文件名（路径穿越与 `global` 撞名风险）、否决清空时物理 `unlink`（退回 `revision: null` 会让持旧 `null` 基线的并发客户端复活旧稿，不重置 `pinned` 会导致后续重写幽灵置顶） | 无（核心数据安全底线） |
| 2026-12-04 | 宿主级偏好迁入 `defineSettings("conversation-notes-preferences")` + `kit/client`，面板通过 `useSettings` 实时订阅生效 | 否决手写设置表单状态机与“重开面板/重载插件才生效”：手写表单易漏判 `save(): Promise<boolean>` 与并发 revision 冲突，重开才生效割裂调参体验 | 无 |
| 2026-12-05 | 笔记中心重构为「宽屏 `344px` 左栏 + 全高分栏画布 / compact 分段 + 全高二级详情」，新增 `addAgentPanel`、`noteEvents` 轻量元数据订阅、服务端全文搜索 RPC 及 `createNote` 内置 `100` 步撤销栈 | 否决旧版宽屏左半屏固定给全局笔记 + 右侧 `254px` 手风琴与 compact `stickyHeaderIndices` 拼接（长文难写且嵌套滚动错位）；否决前端仅搜 160 字摘要或订阅推送 64K 全文；否决依赖浏览器原生 `<textarea>` 撤销栈（受控格式化与预览勾选会打断原生历史） | 无 |
| 2026-12-08 | 适配 `0.20.0` Popover 原始有界画布（自管边距 + `flexShrink: 1` 主体）、接入 `notes.panel`（`Mod+Alt+N`）与 `tab.setTitle` 动态标题，暂保留命令式 `addComposerPill` | 否决继续依赖 `0.19.0` 宿主 Popover 默认外层 padding/滚动（`0.20.0` PR #12088 移除后会导致贴边与横幅裁切底栏）；暂缓在 SDK 升级 PR 中同步改写为声明式 `addComposerPillItem`（旧 API 未弃用，避免基线升级混入目录生命周期重写） | 下次重构 `client/runtime.tsx` 或需在已归档会话输入框旁挂笔记胶囊时，迁移至 `addComposerPillItem` 以删减约 150 行活跃目录订阅重连代码并改为按可见标签页按需探测 `notePresence` |
