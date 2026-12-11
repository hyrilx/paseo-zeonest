# 完整搜索

在侧边栏全页检索当前宿主管理的全部活跃与已归档对话，覆盖元数据、用户输入、Agent 输出、思考过程与工具调用，支持范围加速切换、高级 Query Language、多维排序/筛选/分组及一键跳转。

## 入口与交互

- **侧边栏入口**：注册「完整搜索」侧边栏顶部项（默认收口于 Zeonest 折叠卷轴区，可在「功能集 → 侧边栏折叠区」常驻固定），点击打开全页搜索工作台。
- **命令中心与快捷键**：全局动作 `full-search.open` 默认绑定 `Mod+Shift+F`，也可在 Command Center 搜索「完整搜索：搜索全部对话」或「完整搜索：偏好与索引设置」。
- **范围加速**：搜索栏下方提供 `全量`、`仅元数据（极速）` 以及 5 项独立范围开关（`元数据` / `用户输入` / `Agent 输出` / `思考过程` / `工具调用`），并配合 `全部` / `活跃` / `已归档` 归档范围切换。仅选择 `元数据` 时跳过全文分片表直查元数据，响应最快。
- **排序、筛选与分组**：
  - 排序：相关性、最近活跃时间、创建时间、命中数、对话标题（支持升降序切换）。
  - 筛选：动态分面筛选（状态、Workspace、分支、Provider、命中来源、是否包含后台会话）。
  - 分组：不分组、Workspace、项目、分支、状态、日期（支持折叠展开）。
- **重入状态平衡（比对与新搜索兼顾）**：离开面板后在保活窗口内（默认 `10 分钟`，可在设置改为 `5/10/30 分钟`、`始终保持` 或 `每次重置`）重入时无闪烁恢复查询词、范围、归档、排序、分组、筛选、滚动位置并在刚打开的卡片标注「上次查看」；随时可点搜索框旁「新建搜索」一键重置全部条件；离开超时重入时自动开启全新默认搜索，并通过顶部「恢复上次」横幅与「最近」搜索快照（最多 8 条）一键回切。
- **结果卡片与跳转**：按对话聚合展示元数据（Workspace、项目、Git 分支、目录路径、状态、Provider/Model、最近活跃与创建时间）与带上下文的高亮命中摘录；支持在卡片内展开该对话的全部命中片段、复制摘录、打开所属工作区或点击直达该对话（注：受限于当前宿主 SDK，点击跳转至对应对话本身，暂不支持定位到对话内具体消息序号）。

## 高级查询语法（Query Language）

| 语法 | 说明 | 示例 |
| --- | --- | --- |
| 多词空格 | 默认逻辑 `AND` | `sqlite trigram` |
| `"短语"` | 精确连续短语匹配 | `"query language"` |
| `-条件` / `NOT` | 排除匹配项 | `search -deprecated -(foo OR bar)` |
| `OR` / `(...)` | 逻辑或与括号分组（`OR` 须大写） | `(oauth OR token) branch:main` |
| `/正则/flags` | 正则表达式（支持 `i`/`m`/`u`/`s`，Unix 路径自动按普通文本处理） | `tool:/ECONN\w+/i` |
| 元数据字段 | `title:`、`ws:`/`workspace:`、`project:`、`branch:`、`path:`/`cwd:`、`provider:`、`model:`、`status:`、`id:`、`label:` | `ws:zeonest branch:feature status:error` |
| 正文字段 | `user:`、`assistant:`/`agent:`、`thinking:`/`reasoning:`、`tool:` | `thinking:fts5 tool:bash` |
| 范围与状态标志 | `in:meta\|user\|assistant\|thinking\|tool`、`is:archived\|active\|background\|attention`、`archived:true\|false` | `is:archived in:tool npm` |
| 时间过滤 | `created:`、`active:`/`updated:`，支持 `today`、`yesterday`、`7d`、`24h`、`>日期`、`>=日期`、`日期1..日期2` | `active:7d created:2026-12-01..2026-12-10` |

## 配置与本地索引

- **原生配置页（`full-search-settings`）**：功能关闭态亦可提前配置默认检索范围、默认归档范围、默认排序/分组、是否显示后台会话、单条工具输出截断上限（默认 `64 KB`）与单卡片默认摘录数（默认 `5` 条），保存后立即生效。
- **数据访问与持久化**：仅通过 Paseo 官方 SDK（`agents.list`、`workspaces.list`、`timeline.refetch` 与生命周期钩子）同步当前宿主数据，不读取宿主内部数据库。索引保存在 `$PASEO_HOME/zeonest/full-search/index.sqlite`（SQLite WAL + FTS5 `trigram`），已归档且未变更的对话不会重复拉取时间线；可在搜索页或设置页触发增量同步或全量重建。
- **失败与离线处理**：语法错误内联标注位置并保留原输入；索引同步异常或 RPC 故障提供明确提示与重试入口；未启用或停止后服务端拒绝所有业务 RPC 与状态订阅。

## 验证

```bash
npm test -- features/full-search
npm run check
npm pack --dry-run --ignore-scripts
```
