---
feature: full-search
status: active
sdkBaseline: 0.20.0
updated: 2026-12-12
---

# 完整搜索 规格契约

## 领域术语与边界

### 核心术语

- **检索范围（`SearchScope`）**：按内容维度切分的五个独立开关，用户在搜索栏可即时切换以加速检索或收窄命中：
  - `meta`：对话标题、Workspace 名称、项目名称、Git 分支、工作目录路径、Provider、模型、状态、标签、短/长会话 ID 及创建/活跃时间文本。
  - `user`：用户输入消息（`user_message`，含附加图片文件名）。
  - `assistant`：Agent 输出正文（`assistant_message`）、任务清单（`todo`）、会话错误（`error`）、系统通知（`notification`）与 Provider 切换记录（`provider_switch`）。
  - `thinking`：模型推理思考过程（`reasoning`）。
  - `tool`：工具调用（`tool_call`），覆盖 `shell`、`read`、`edit`、`write`、`search`、`fetch`、`worktree_setup`、`sub_agent`、`plain_text`、`plan` 与 `unknown` 全部变体及失败错误信息。
- **元数据极速模式（`metadata-fast`）**：当用户仅勾选 `meta` 且查询语法未显式包含正文字段限定符时启用，直接查询 `conversations` 元数据表，严禁扫描或读取 `chunks` / `chunks_fts`。
- **归档范围（`ArchiveScope`）**：按会话生命周期划分的快速筛选维度——`all`（活跃与已归档全量）、`active`（仅未归档）与 `archived`（仅已归档）。
- **高级查询语法（Query Language）**：由纯函数解析器 `shared/query-language.ts` 编译为布尔 AST：
  - 逻辑与分组：默认空格为隐式 `AND`，支持大写 `AND` / `OR`、`NOT`、前缀 `-` 排除、括号 `(...)` 嵌套、`"精确短语"` 与正则字面量 `/pattern/flags`（仅允许 `i/m/u/s`，拒绝嵌套量词回溯与超长正则；Unix 路径如 `/Users/a/b` 或 `/tmp/x` 自动作为普通路径字面量处理）。
  - 元数据限定符：`title:`、`ws:`/`workspace:`、`project:`/`proj:`、`branch:`、`path:`/`cwd:`/`dir:`、`provider:`、`model:`、`status:`、`id:`、`label:`/`tag:`、`is:archived|active|background|attention`、`archived:true|false`。
  - 正文与范围限定符：`user:`、`assistant:`/`agent:`、`thinking:`/`reasoning:`、`tool:`、`in:meta|user|assistant|thinking|tool`（收窄自由词检索范围）。
  - 时间限定符：`created:` / `active:` / `updated:` 支持 `today`、`yesterday`、`this-week`、`this-month`、绝对日期 `YYYY-MM-DD`、开闭区间 `date1..date2` / `*..date` 以及相对时长 `7d` / `24h` / `30m`（其中 `active:7d` 与 `active:<=7d` 表示最近 7 天内，`active:>7d` 表示早于 7 天前）。
- **增量持久索引（`SearchIndexStore` & `FullSearchService`）**：服务端基于 Node 内置 `node:sqlite`（WAL 模式）与 FTS5 `trigram` 维护的本地索引库（`$PASEO_HOME/zeonest/full-search/index.sqlite`），完全通过 Paseo 官方 SDK（`agents.list`、`workspaces.list`、`timeline.refetch`）与生命周期 hooks 增量同步，不直接读取宿主私有 `paseo.db`。
- **对话聚合命中卡（`ConversationSearchHit`）**：按对话聚合的结果单元，展示元数据、总命中数、命中来源与前 `N` 条带上下文窗口的高亮摘录，支持按需调用 RPC 展开该对话的其余全部命中片段。
- **重入状态保活与自动焕新（`SearchSessionStore` & `StateRetention`）**：客户端按插件安装实例持有的内存态工作台快照（不跨插件重载持久化）。离开工作台后在保活窗口内（默认 `10m`，可在配置切换 `5m` / `10m` / `30m` / `always` / `reset`）重入时无闪烁恢复查询词、范围、归档、排序、分组、筛选、滚动位置与「上次查看」卡片高亮；超时重入自动焕新为默认新搜索，同时将旧条件归档至「最近搜索」快照（最多 8 条）并展示一键「恢复上次」横幅；随时可点「新建搜索」一键重置全部条件并保留撤销恢复入口。

### 职责范围（Scope）

- 在侧边栏顶部注册「完整搜索」入口（纳入 Zeonest 折叠卷轴区，支持常驻固定），打开独立全页搜索工作台，同时注册全局动作 `full-search.open`（默认快捷键 `Mod+Shift+F`）与 Command Center 入口（打开搜索页与打开配置页）。
- 跨 Paseo 当前宿主管理的全部活跃与已归档对话提供全量检索、范围加速切换、Query Language 高级检索、五维双向排序（相关性/最近活跃/创建时间/命中数/标题）、动态分面筛选（归档态/状态/Workspace/分支/Provider/命中来源/后台会话）、六维可折叠分组（不分组/Workspace/项目/分支/状态/日期）与点击跳转。
- 提供关闭态仍可用的原生配置页（`full-search-settings`，复用 `kit/client`）管理默认范围、默认归档范围、后台会话开关、默认排序/分组、工具输出截断上限、单卡片摘录数及索引状态查看/增量同步/全量重建。

### 非目标（Non-Goals）

- 不直接读取或耦合 Paseo 宿主内部 `paseo.db` 表结构或磁盘会话私有 JSON 文件，所有数据均来自官方 SDK。
- 不实现对话内指定消息 `seq` 滚动定位跳转（受限于 `@getpaseo/plugin@0.20.0` `navigation.openAgent` 仅接受 `{ agentId, serverId?, focusHost? }`）。
- 不跨多台远程宿主联合聚合检索（单插件实例作用域为当前宿主），不修改、编辑或删除对话内容与归档状态。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/rpc.ts`（同步预注册）**：插件加载时同步声明四个业务 RPC（`zeonest.full-search.search`、`zeonest.full-search.matches`、`zeonest.full-search.status`、`zeonest.full-search.reindex`）与一条实时索引状态订阅（`zeonest.full-search.index-status`）。全部处理函数统一经 `server/runtime.ts` 与 `server/activation.ts` 守卫，未启用、启动失败或 cleanup 后立即拒绝一切业务 IO，且在首次收到 `context.paseo` 时懒绑定宿主 API 并触发非阻塞增量同步。
- **`server/settings.ts`（常驻配置）**：仅注册一次 `full-search-preferences` 原生设置定义，并通过 `server/runtime.ts` 向已启用业务共享只读/订阅句柄，杜绝重复注册冲突。
- **`server/index.ts`（业务运行时）**：激活运行时、打开持久 SQLite 索引、监听配置变更实时更新截断上限，并注册 `agent.turn.after`、`agent.create.after`、`agent.archive.after`、`agent.close.after`、`workspace.create.after`、`workspace.archive.after` 钩子以防抖增量刷新单会话或目录；cleanup 倒序幂等反注册钩子、中止在途同步、关闭所有订阅并关闭 SQLite 连接，迟到异步回调经世代号丢弃。
- **`client/index.ts`（客户端入口）**：注册 `addScreen`、`addSidebarHeaderItem`、`addAction`、`addKeybinding` 与 `addCommandCenterItem`，任一步注册异常自动倒序回滚，cleanup 倒序幂等执行。

### 状态与持久化契约

- **偏好设置**：原生 `defineSettings`（`id: "full-search-preferences"`，`scope: "host"`，`version: 1`），空对象 `{}` 经 Zod 自动补齐全部默认值（全 5 项范围、`archiveScope: "all"`、`includeBackground: false`、`defaultSort: "relevance"`、`defaultGroupBy: "none"`、`stateRetention: "10m"`、`maxToolOutputChars: 65536`、`maxSnippetMatches: 5`）。
- **SQLite 持久索引**：存放在 `$PASEO_HOME/zeonest/full-search/index.sqlite`；表结构由 `schema_meta.version` 管控，版本演进时自动重建；所有动态集合查询均通过 `json_each(?)` 参数化绑定，杜绝动态 SQL 拼接；已归档且 `updatedAt` 未变更的对话永不重复拉取时间线。

### 界面与交互约束

- 全页工作台严格使用 Paseo 主题 token，宽屏与 compact（`390px`）自适应排版；顶部控制区水平溢出胶囊使用横向 `<ScrollView>`，语法帮助面板与结果列表自管 `<ScrollView>`；非法语法内联标错并保留原输入；索引同步中展示实时进度条且允许立即检索已入库元数据与正文。

### 公开测试接缝（Test Seams）

- **Query Language 接缝**：`parseSearchQuery` / `evaluateQueryAst` / `extractFtsPrefilterClauses`（捕获词法、布尔优先级、括号、正则安全、相对日期与 FTS 预筛完备性缺陷；不测私有扫描指针）。
- **服务端接缝**：`FullSearchService` + `contributeRpc` + `startFullSearchServer`（注入 `:memory:` SQLite 与模拟 `PaseoApi`，捕获增量同步、归档缓存、FTS5/短词中文命中、元数据极速隔离、工具输出截断与未启用拒调缺陷；不测真实 Electron 进程）。
- **客户端接缝**：`contribute` + `FullSearchScreen` + `FullSearchSettings`（注入模拟 RPC/订阅与 `navigation`，捕获入口注册回滚、范围加速切换、展开更多命中、语法错误展示、对话/工作区跳转与 `kit/client` 契约缺陷；视觉排版与真实宿主行为由独立预览宿主浏览器验收覆盖）。

## 核心不变量

- Query Language 解析器必须正确处理自由词 `AND`、引号短语、`-` 排除、`OR`、嵌套括号、字段限定符、时间区间与正则字面量，将 Unix 路径保持为普通字面量，并对未闭合引号、空括号或非法/回溯风险正则返回带位置的结构化错误而非抛未捕获异常（验证：[query-language.test.ts](../tests/query-language.test.ts)）。
- 仅选择 `meta` 范围且无显式正文字段时，搜索必须走 `metadata-fast` 路径且不得扫描或命中正文分片表；全文模式下 1～2 字中文/英文短词与 3 字以上词条在 FTS5 `trigram` + 短词回退路径下均须准确召回并返回带上下文的高亮摘录（验证：[server.test.ts](../tests/server.test.ts)）。
- 服务端增量同步必须同时覆盖未归档与已归档对话，已归档且 `updatedAt` 未变的对话在后续同步中不得重复拉取时间线，被宿主删除的对话须从索引剔除，且单条超长工具输出必须按配置上限截断（验证：[server.test.ts](../tests/server.test.ts)）。
- 未启用、启动失败或执行 cleanup 后，所有业务 RPC 与索引状态订阅必须立即拒绝调用，且 cleanup 后的迟到同步回调不得写入或重开已关闭的索引库（验证：[server.test.ts](../tests/server.test.ts)）。
- 客户端点击结果卡片必须向 `navigation.openAgent` 传入目标 `agentId` 与当前 `host.id`，支持就地展开该对话更多命中摘录，且配置页须严格遵循 `kit/client` 校验与非破坏性恢复默认语义（验证：[client.test.tsx](../tests/client.test.tsx)）。
- 客户端 `SearchSessionStore` 在保活窗口内重入必须完整恢复搜索条件、缓存结果、滚动位置与「上次查看」标记；超时重入或点击「新建搜索」必须自动归档旧检索至「最近搜索」并支持一键「恢复上次」，且插件 cleanup 必须清空实例内存态（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-12 | 采用 `addSidebarHeaderItem` + `addScreen` 全页工作台并配全局快捷键 `Mod+Shift+F` | 否决 `addSidebarView`（须手动切换全局侧栏视图且宽度局促）与纯 `Popover`（容纳不下多维筛选/分组与多段高亮摘录） | 宿主提供可调宽侧栏抽屉或分屏搜索槽位时重评 |
| 2026-12-12 | 使用 Node 内置 `node:sqlite` + FTS5 `trigram` 在 `$PASEO_HOME/zeonest/full-search/` 自建增量持久索引 | 否决直读宿主 `paseo.db`（耦合宿主私有表结构，升级易碎）与纯内存无持久化（重载插件后冷启动重拉全部归档会话过慢） | Paseo 公开 SDK 原生提供跨全部归档会话全文检索 RPC 时重评 |
| 2026-12-12 | `trigram` FTS5 候选预筛 + 短词（1～2 字符）及正则回退精确 AST 求值 | 否决仅用 `unicode61`（无法切分中文连续字符）或纯 `trigram`（无法匹配「笔记」「搜索」等 2 字高频中文词） | SQLite 内置可靠多语言 CJK 分词器时重评 |
| 2026-12-12 | 点击结果调用 `navigation.openAgent({ agentId, serverId })` 跳转到对话本身 | 否决伪造锚点或私有路由参数（`@getpaseo/plugin@0.20.0` 未暴露消息级 `seq` 跳转参数） | Paseo SDK `openAgent` 新增 `seq` / `messageId` 定位参数时重评 |
| 2026-12-12 | 采用「短时保活（默认 10m）+ 超时自动焕新 + 一键新建搜索 + 最近搜索快照 + 上次查看标记」 | 否决永久不重置（新搜索需逐项清筛选）与多搜索标签页（compact 窄屏垂直开销大） | 宿主支持独立多页签插件容器时重评 |
