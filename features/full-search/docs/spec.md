---
feature: full-search
status: active
sdkBaseline: 0.22.1
updated: 2026-12-21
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
- **元数据极速模式（`metadata-fast`）与单字保护（`shortQueryDeferred`）**：当用户仅勾选 `meta` 且查询语法未显式包含正文字段限定符时，走 `metadata-fast` 直接查询内存缓存的 `conversations` 元数据表，严禁读取分片表；实时键入裸单字符（如 `s`、`搜`）且未显式强制全文时同样先行返回 `metadata-fast` 并标记 `shortQueryDeferred: true`，支持按回车或点击按钮立即执行全文检索。
- **归档范围（`ArchiveScope`）**：按会话生命周期划分的快速筛选维度——`all`（活跃与已归档全量）、`active`（仅未归档）与 `archived`（仅已归档）。
- **高级查询语法（Query Language）**：由纯函数解析器 `shared/query-language.ts` 编译为布尔 AST：
  - 逻辑与分组：默认空格为隐式 `AND`，支持大写 `AND` / `OR`、`NOT`、前缀 `-` 排除、括号 `(...)` 嵌套、`"精确短语"` 与正则字面量 `/pattern/flags`（仅允许 `i/m/u/s`，拒绝嵌套量词回溯与超长正则；Unix 路径如 `/Users/a/b` 或 `/tmp/x` 自动作为普通路径字面量处理）。
  - 元数据限定符：`title:`、`ws:`/`workspace:`、`project:`/`proj:`、`branch:`、`path:`/`cwd:`/`dir:`、`provider:`、`model:`、`status:`、`id:`、`label:`/`tag:`、`is:archived|active|background|attention`、`archived:true|false`。
  - 正文与范围限定符：`user:`、`assistant:`/`agent:`、`thinking:`/`reasoning:`、`tool:`、`in:meta|user|assistant|thinking|tool`（收窄自由词检索范围）。
  - 时间限定符：`created:` / `active:` / `updated:` 支持 `today`、`yesterday`、`this-week`、`this-month`、绝对日期 `YYYY-MM-DD`、开闭区间 `date1..date2` / `*..date` 以及相对时长 `7d` / `24h` / `30m`（其中 `active:7d` 与 `active:<=7d` 表示最近 7 天内，`active:>7d` 表示早于 7 天前）。
- **双索引增量持久存储（`SearchIndexStore` & `FullSearchService`）**：服务端基于 Node 内置 `node:sqlite`（WAL + 32 MB 页缓存 + 256 MB `mmap_size`）在 `$PASEO_HOME/zeonest/full-search/index.sqlite` 维护 `v2` 结构：将轻量分片元表 `chunks` 与重正文表 `chunk_bodies` 分离，配两张无正文副本（`content=''`, `contentless_delete=1`）的 FTS5 索引——`chunks_fts`（`trigram`，覆盖 ≥3 字符子串/短语）与 `chunks_bigram_fts`（`unicode61` + `detail=none`，覆盖 2 字符中文与字母数字二元组），并通过**常数时间表结构预备 + 时间片有界可续传后台分批迁移**支持 `v1 → v2` 原地无损升级及 `fts_norm` 重建（在多 GB 历史库上保持启动非阻塞，不重拉既有归档时间线且跨重载续传不回滚）。完全通过 Paseo 官方 SDK 增量同步，不直接读取宿主私有 `paseo.db`。
- **布尔索引下推、精确分片身份与按页懒加载**：检索引擎优先在内存元数据缓存中剪枝元条件与时间/标志位，随后将 `AND` / `OR` / `NOT` 布尔树下推至 `chunks_fts` / `chunks_bigram_fts`（1 字符或含标点 2 字符字面量走 SQLite C 层 `INSTR`；含可证明必填 ≥3 字符字面量的正则先经 `chunks_fts` 预筛候选分片再于 JS 校验，无安全必填字面量的通用正则则按批次扫描候选对话正文校验）。引擎按真实匹配分支保留精确分片 ID 集合做集合并/交/差，从而保证 `totalMatches`、`matchedScopes`、分面计数与相关性评分（不同命中分片按来源权重累计 + 元数据权重 + 活跃时间微调）精确一致且不受 `maxSnippets` 影响；对于非正则与字面量路径，仅在完成聚合与分页后按 `chunk_id` 懒加载**当前页所需展示摘录**的正文文本，并按 `(indexRevision, query, scopes, includeBackground, allowSingleCharFullText)` 缓存非相对日期查询的匹配池。
- **对话聚合命中卡（`ConversationSearchHit`）**：按对话聚合的结果单元，包含元数据、内联标题/分支高亮区间（`titleRanges` / `branchRanges`）、总命中数、命中来源与前 `N` 条带上下文窗口的高亮摘录，支持按需调用 RPC 展开该对话全部命中片段。
- **重入状态保活与自动焕新（`SearchSessionStore` & `StateRetention`）**：客户端按插件安装实例持有的内存态工作台快照（不跨插件重载持久化）。离开工作台后在保活窗口内（默认 `10m`，可在配置切换 `5m` / `10m` / `30m` / `always` / `reset`）重入时无闪烁恢复查询词、范围、归档、排序、分组、筛选、选中预览对话、滚动位置与「上次查看」卡片高亮；超时重入自动焕新为默认新搜索，同时将旧条件归档至「最近搜索」快照（最多 8 条）并展示一键「恢复上次」横幅；随时可点「新建搜索」一键重置全部条件并保留撤销恢复入口。

### 职责范围（Scope）

- 在侧边栏顶部注册「完整搜索」入口（纳入 Zeonest 折叠卷轴区，支持常驻固定），打开独立全页搜索工作台，同时注册全局动作 `full-search.open`（默认快捷键 `Mod+Shift+F`）与 Command Center 入口（打开搜索页与打开配置页）。
- 跨 Paseo 当前宿主管理的全部活跃与已归档对话提供全量检索、范围加速切换、Query Language 高级检索、五维双向排序（相关性/最近活跃/创建时间/命中数/标题）、动态分面筛选（归档态/状态/Workspace/分支/Provider/命中来源/后台会话）、六维可折叠分组（不分组/Workspace/项目/分支/状态/日期）与点击跳转。
- 提供关闭态仍可用的原生配置页（`full-search-settings`，复用 `kit/client`）管理默认范围、默认归档范围、后台会话开关、默认排序/分组、工具输出截断上限、单卡片摘录数及索引状态查看/增量同步/全量重建。

### 非目标（Non-Goals）

- 不直接读取或耦合 Paseo 宿主内部 `paseo.db` 表结构或磁盘会话私有 JSON 文件，所有数据均来自官方 SDK。
- 不实现对话内指定消息 `seq` 滚动定位跳转（受限于 `@getpaseo/plugin@0.22.1` `navigation.openAgent` 仅接受 `{ agentId, serverId?, focusHost? }`）。
- 不跨多台远程宿主联合聚合检索（单插件实例作用域为当前宿主），不修改、编辑或删除对话内容与归档状态。

## 运行端与宿主契约

### 分端入口与生命周期

- **`server/rpc.ts`（同步预注册）**：插件加载时同步声明四个业务 RPC（`zeonest.full-search.search`、`zeonest.full-search.matches`、`zeonest.full-search.status`、`zeonest.full-search.reindex`）与一条实时索引状态订阅（`zeonest.full-search.index-status`）。全部处理函数统一经 `server/runtime.ts` 与 `server/activation.ts` 守卫，未启用、启动失败或 cleanup 后立即拒绝一切业务 IO，且在首次收到 `context.paseo` 时懒绑定宿主 API 并触发非阻塞增量同步。
- **`server/settings.ts`（常驻配置）**：仅注册一次 `full-search-preferences` 原生设置定义，并通过 `server/runtime.ts` 向已启用业务共享只读/订阅句柄，杜绝重复注册冲突。
- **`server/index.ts`（业务运行时）**：以有界时间片打开持久 SQLite 索引、监听配置变更并注册全部宿主钩子；任一注册阶段抛错时自动倒序回滚已注册句柄并释放/反挂载服务（杜绝失败启动残留后台写库任务）。全部注册完成后若存在未完成的 `v1 → v2` 迁移或 `fts_norm` 重建，立即启动独立于 `activeSyncPromise` 的后台分批迁移泵（每批按原始源行上限与时间片双封顶并让出事件循环，通过可选 `migrationProgress` 上报 O(1) 真实进度，释放迁移所有权后再按世代号安全衔接增量同步）；cleanup 倒序幂等反注册钩子、中止在途同步与后台迁移、关闭所有订阅并关闭 SQLite 连接，迟到异步回调经世代号丢弃。
- **`client/index.ts`（客户端入口）**：注册 `addScreen`、`addSidebarHeaderItem`、`addAction`、`addKeybinding` 与 `addCommandCenterItem`，任一步注册异常自动倒序回滚，cleanup 倒序幂等执行。

### 状态与持久化契约

- **偏好设置**：原生 `defineSettings`（`id: "full-search-preferences"`，`scope: "host"`，`version: 1`），空对象 `{}` 经 Zod 自动补齐全部默认值（全 5 项范围、`archiveScope: "all"`、`includeBackground: false`、`defaultSort: "relevance"`、`defaultGroupBy: "none"`、`stateRetention: "10m"`、`maxToolOutputChars: 65536`、`maxSnippetMatches: 2`）。
- **SQLite 持久索引**：存放在 `$PASEO_HOME/zeonest/full-search/index.sqlite`；启动恢复优先分派持久化迁移态（`schema_meta` 中的 `migration_kind`、`migration_cursor`、`migration_min_id`、`migration_max_id`），再检查普通 `version`（当前 `"2"`）与 `fts_norm`。`v1 → v2` 升级先以单次原子 O(1) 事务卸掉旧触发器、将旧 `chunks_fts` 与 `chunks` 分别元数据重命名为 `chunks_fts_legacy` 与 `chunks_v1_legacy`、建立 `v2` 表并以独立主键端点查询（`ORDER BY id ASC/DESC LIMIT 1`）发布迁移态（大体量库与断点续传重开绝不在构造期执行大表页回收），再由后台按有界原始源行分批释放遗留 FTS 页并提交数据与游标，仅在源表耗尽时清理遗留表并完成收口（不以 `cursor >= max_id` 作终态条件；迁移期间实时写入/删除的会话记入 `migration_superseded_agents` 防止旧分片回灌，保留 `conversations.content_indexed` 避免重复拉取既有归档；`rebuild_trigram_fts` 受 `migration_max_id` 上界约束防重复写入新建分片；手动 `full` 重建则立即中止并清理遗留迁移态）。迁移未完成期间列表与详情检索仅执行精确的 `metadata-fast` 检索，延后正文字段限定符及不含 `meta` 范围的自由词查询（杜绝半迁移状态下的否定词误召回与双索引不一致），迁移收口瞬间由客户端独立感知 `migrationProgress` 消失并立即自动刷新检索（不依赖后续增量同步是否到达 `idle`）；未知版本自动重建；所有动态集合查询均通过 `json_each(?)` 参数化绑定，杜绝动态 SQL 拼接。

### 界面与交互约束

- 全页工作台严格使用 Paseo 主题 token，顶部控制栏保留范围、归档、排序、分组与筛选常驻直出但采用去框降噪分段样式，切换纯客户端分组不触发服务端 RPC。
- **宽屏双栏主从视图**：左侧精简结果列表（标题与分支内联高亮、单行轻元数据、单条精炼内容摘录与一键跳转图标，一屏可扫视 7～10 场对话），右侧为选中对话的命中详情预览面板（完整元数据、`ProviderIcon`、按来源筛选的自动加载全部命中片段、语义左侧细色条与等宽工具代码排版、一键复制与打开对话/工作区）。
- **窄屏单列精简卡（`compact` / `390px`）**：自动折叠为单列层级卡片（标题与分支内联高亮、轻元数据、默认精简摘录、柔和主题高亮底色、就地展开其余命中，点击卡片直接跳转对话）；非法语法内联标错并保留原输入，索引同步中展示实时进度条。

### 公开测试接缝（Test Seams）

- **Query Language 接缝**：`parseSearchQuery` / `evaluateQueryAst` / `extractFtsPrefilterClauses`（捕获词法、布尔优先级、括号、正则安全、相对日期与 FTS 预筛完备性缺陷；不测私有扫描指针）。
- **服务端接缝**：`FullSearchService` + `contributeRpc` + `startFullSearchServer`（注入 `:memory:` SQLite 与模拟 `PaseoApi`，捕获增量同步、归档缓存、FTS5/短词中文命中、元数据极速隔离、工具输出截断与未启用拒调缺陷；不测真实 Electron 进程）。
- **客户端接缝**：`contribute` + `FullSearchScreen` + `FullSearchSettings`（注入模拟 RPC/订阅与 `navigation`，捕获入口注册回滚、范围加速切换、展开更多命中、语法错误展示、对话/工作区跳转与 `kit/client` 契约缺陷；视觉排版与真实宿主行为由独立预览宿主浏览器验收覆盖）。

## 核心不变量

- Query Language 解析器必须正确处理自由词 `AND`、引号短语、`-` 排除、`OR`、嵌套括号、字段限定符、时间区间与正则字面量，将 Unix 路径保持为普通字面量，并对未闭合引号、空括号或非法/回溯风险正则返回带位置的结构化错误而非抛未捕获异常（验证：[query-language.test.ts](../tests/query-language.test.ts)）。
- 仅选择 `meta` 范围且无显式正文字段时、实时输入裸单字符且 `allowSingleCharFullText: false` 时，或索引处于后台迁移/重建未完成态时，检索必须走 `metadata-fast` 路径且不得读取不完整的正文分片表（迁移期间含显式正文字段限定符或有效范围不含 `meta` 的自由词查询——含 `-FORBIDDEN` 等否定式——在列表与详情 RPC 均须返回空命中而不产生否定词误召回）；索引就绪后全文模式下 2 字中文/字母数字经 `chunks_bigram_fts`、3 字以上经 `chunks_fts`（含 `AND` / `OR` / `NOT` 精确分片集合下推）、含标点极短词经 SQLite `INSTR` 及正则经安全字面量预筛或 JS 分批校验均须与完整文档 `evaluateQueryAst` 语义零漏召回对齐，且非正则/非通用回退路径仅对当前页命中按需懒加载正文分片（验证：[server.test.ts](../tests/server.test.ts)）。
- 服务端增量同步必须同时覆盖未归档与已归档对话，已归档且 `updatedAt` 未变的对话在后续同步中不得重复拉取时间线；既有 `v1` SQLite 索引库升级至 `v2`（或重建 `fts_norm`）时必须保持构造期有界非阻塞，重启优先按持久化 `migration_kind`/`migration_cursor` 断点续传（含首片即中断、删掉最大 ID、尾部全跳过/孤儿分片场景均按源表耗尽收敛）且不丢失既有正文；迁移期间并发触发的单会话刷新/删除不得被遗留分片覆盖或复活，手动全量重建必须终止并清理遗留迁移态且无迟到增量重启，首次在迁移期绑定 `paseo` 仅在迁移收口后触发一次增量同步，被宿主删除的对话须从索引剔除，单条超长工具输出必须按配置上限截断，且索引或迁移收口变更必须立即使服务端搜索结果缓存失效（验证：[server.test.ts](../tests/server.test.ts)）。
- 未启用、启动失败（含 `startFullSearchServer` 中途挂钩抛错自动回滚并停止后台迁移）或执行 cleanup 后，所有业务 RPC 与索引状态订阅必须立即拒绝调用，且 cleanup 后的迟到同步或迁移回调不得写入或重开已关闭的索引库（验证：[server.test.ts](../tests/server.test.ts)）。
- 客户端宽屏下支持双栏主从预览（左侧选中对话后右侧自动加载该对话全部命中并支持按来源筛选，点击打开按钮或行内直达图标向 `navigation.openAgent` 传入目标 `agentId` 与当前 `host.id`），窄屏下点击卡片直接跳转并支持就地展开其余命中；切换纯客户端分组不得重发服务端搜索 RPC，单字符输入显示元数据极速提示并支持回车/点击强制全文；配置页须严格遵循 `kit/client` 校验与非破坏性恢复默认语义（验证：[client.test.tsx](../tests/client.test.tsx)）。
- 客户端 `SearchSessionStore` 在保活窗口内重入必须完整恢复搜索条件、缓存结果、选中预览对话、滚动位置与「上次查看」标记；超时重入或点击「新建搜索」必须自动归档旧检索至「最近搜索」并支持一键「恢复上次」，且插件 cleanup 必须清空实例内存态（验证：[client.test.tsx](../tests/client.test.tsx)）。

## 决策与否决记录

| 日期 | 决策结论 | 否决的备选方案与原因 | 重评条件 |
| --- | --- | --- | --- |
| 2026-12-12 | 采用 `addSidebarHeaderItem` + `addScreen` 全页工作台并配全局快捷键 `Mod+Shift+F` | 否决 `addSidebarView`（须手动切换全局侧栏视图且宽度局促）与纯 `Popover`（容纳不下多维筛选/分组与多段高亮摘录） | 宿主提供可调宽侧栏抽屉或分屏搜索槽位时重评 |
| 2026-12-12 | 使用 Node 内置 `node:sqlite` 在 `$PASEO_HOME/zeonest/full-search/` 自建增量持久索引 | 否决直读宿主 `paseo.db`（耦合宿主私有表结构，升级易碎）与纯内存无持久化（重载插件后冷启动重拉全部归档会话过慢） | Paseo 公开 SDK 原生提供跨全部归档会话全文检索 RPC 时重评 |
| 2026-12-13 | `v2` 拆分 `chunks`/`chunk_bodies` + 无正文副本 `trigram` 与 `detail=none` `bigram` 双 FTS5 + 布尔下推 + 按页懒加载正文 + 服务端查询缓存 | 否决单表 `trigram` 回退 JS 全表扫描（千场对话下 2 字中文/`OR`/高频词需传输数百 MB 至 JS 致数十秒延迟）与丢弃旧库重建（会重拉全部归档时间线） | SQLite 内置高效多语言 CJK + 任意子串分词器时重评 |
| 2026-12-13 | 实时输入裸单字符先返回 `metadata-fast` 极速结果并支持回车/点击强制全文 | 否决单字即时全表全文扫描（打字/IME 中途连续触发并阻塞单线程 RPC 队列）与完全禁止单字全文检索 | 引入独立后台 worker 线程可零阻塞抢占取消查询时重评 |
| 2026-12-13 | 宽屏采用双栏主从预览视图（左精简列表 + 右命中详情）、窄屏单列精简卡，顶部保留常用控制常驻但去框降噪 | 否决单列每卡直出 5 条 260 字带框摘录（单卡占满整屏、层次扁平难以扫视）与将排序/分组收进二级菜单（增加高频切换步数） | 宿主提供原生多栏分屏搜索模板时重评 |
| 2026-12-12 | 点击结果调用 `navigation.openAgent({ agentId, serverId })` 跳转到对话本身 | 否决伪造锚点或私有路由参数（`@getpaseo/plugin@0.20.0`～`0.22.1` 未暴露消息级 `seq` 跳转参数） | Paseo SDK `openAgent` 新增 `seq` / `messageId` 定位参数时重评 |
| 2026-12-12 | 采用「短时保活（默认 10m）+ 超时自动焕新 + 一键新建搜索 + 最近搜索快照 + 上次查看标记」 | 否决永久不重置（新搜索需逐项清筛选）与多搜索标签页（compact 窄屏垂直开销大） | 宿主支持独立多页签插件容器时重评 |
| 2026-12-21 | **[0.22.1 宿主能力边界]** 保持通过官方插件 `paseo.agents.list()` / `paseo.workspaces.list()` 同步；受限于 Paseo `0.22.1` 插件服务端默认未开启 `CLIENT_CAPS.projectlessWorkspaces`，无项目（`managed`）工作区内的对话暂不可被插件服务端枚举与索引 | 否决直读宿主私有 `paseo.db` 或私建带自定义 capability 的 daemon WebSocket 连接（违背 Non-Goals 与官方插件边界） | 待上游 Paseo 插件服务端开启 `projectless_workspaces` 后自动覆盖并复测 |
| 2026-12-21 | 将 `v1 → v2` 迁移与 `fts_norm` 重建改为「O(1) 原子预备 + 构造期单次有界切片 + 独立后台可续传分批泵 + 迁移期 `metadata-fast` 检索降级 + 可选 `migrationProgress` O(1) 进度上报」 | 否决构造期单事务同步全量迁移（在 2GB 级历史库上阻塞事件循环超 30s，叠加密集 `UsageSource` 图标异步读取竞态会触发 Paseo 30s 初始化超时 `Plugin zeonest did not initialize` 并回滚整个 SQLite 事务形成无限更新失败循环）、否决丢弃旧库重拉（重拉数千场归档时间线过慢且易丢失已裁剪会话）、否决迁移期伪造 `indexedConversations` 或对半迁移索引放行否定正文字段查询（会导致单会话大库进度失真与 `-tool:x` 误召回） | 若未来引入独立 worker 线程或 Paseo 提供原生全文索引引擎时重评 |
| 2026-12-13 | **[待演进 · 存量继承]** 暂保留既有 `FullSearchService` 增量同步中的其余存量边界（单会话 hook 刷新与全量同步并发写排序、时间线分页中途报错仍写 `content_indexed=1`、零宽正则 + `/u` 在代理对上的推进保护） | 本轮聚焦 `v2` 检索加速、结果页 UI 与启动非阻塞可续传迁移，刻意避免扩大无关同步与正则重构面 | 下次迭代后台同步可靠性或正则引擎时集中收敛 |
