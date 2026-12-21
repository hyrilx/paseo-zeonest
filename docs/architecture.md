# 架构与取舍

## 目标

维护一个可随需要扩充的个人扩展合集，减少多个独立插件带来的维护和分发负担。一个仓库、一个 Paseo 安装项、一个整体发布版本。

这里的「子功能」是源代码组织单位，不是能独立安装的 Paseo 插件。壳不定义新的功能实现协议；组合对象就是 Paseo 原生贡献函数和原生设置页面描述符。

## 静态组合

```text
features/<id>/{feature.json,README.md,client,server,shared}
shell/{client,server,shared}
kit/client (可选纯客户端配置页 UI 积木，无壳状态依赖)
          │ npm run build
          ├── 校验元信息、README、配置页 ID 唯一性、分端类型与源码依赖边界
          ├── 内存中的静态 imports、展示信息和原生贡献表
          ├── client/bundle.js ← index.client.tsx
          └── server/bundle.js ← index.server.ts

服务端 bundle → 逐功能隔离注册 settings/RPC → 读取开关一次 → 逐功能启动已选服务端贡献
                                                       │
                                                 启动快照 RPC（含 featureErrors）
                                                       │
客户端 bundle → 注册功能集页面 → 读取快照一次（可重试） → 逐功能启动对应客户端贡献
```

采用**功能优先的手写源码、运行端优先的构建产物**。功能只在 `features/<id>/` 内维护，壳代码在 `shell/`，可选无状态配置页 UI 积木在 `kit/client/`。统一构建按 ID 稳定排序扫描功能，把明确的静态 import 和六项元信息放入内存入口，直接输出两端 bundle（服务端目标 `node22`，客户端 `es2020`）；不创建需要同步提交的接线文件。shared 按需打入两端，没有第三份强制产物。

Paseo v0.22.1 的编译器仍只认可插件根的 `client/`、`server/`、`shared/` 与两个原生入口，不能直接消费 `features/`、`shell/` 或 `kit/`。固定原生入口各自只重导出本端 bundle，宿主只看到运行目录内的产物。这是普通打包，不通过 alias、软链接、转发源码或伪装依赖绕过宿主边界。

`client/`、`server/` 完全由构建工具管理，产物及其原生类型声明均忽略提交；不要在这些目录写源码。SDK、React、React Native、TanStack Query 和 Zod 等 0.22.1 宿主库保持 external，可静态打包的第三方库放在 `devDependencies` 中随本端打包，使预构建包无需 `node_modules`。运行时没有扫描、远程发现、动态注入或任意功能模块加载器，功能与壳整体分发。

源码归属由构建工具在打包前与分端类型检查阶段双重把关：包含 type-only、类型查询、再导出、全局类型（`shared` 禁用 Node/React，`client` 禁用 Node，`server` 禁用 React）和传递依赖。每个功能及壳内部均遵循本端/shared 规则；功能不得依赖其他功能或壳内部实现；`kit/client/` 仅限客户端按需引用且自身不得依赖壳、功能或 Node。运行代码不得依赖测试/fixtures 或仓库根 `tools/`，本端业务 `tools/` 子目录可以正常使用。shared 的第三方实现图另作共享归属检查。宿主实际消费的入口图和 external 还要在打包后再检查。

Paseo 0.22.1 的服务端宿主仍在同步贡献返回后固定 RPC 与订阅名称目录。配置贡献与可选的 `server/rpc.ts(x)` 因而在读取开关前同步执行；`rpc` 只声明原生处理函数，功能内部在调用前检查自身是否已启用，关闭时拒绝业务 IO。业务 hooks、进程和监听仍只在启用后的 `server/index.ts(x)` 启动。两种入口均为原生 `PluginServerContribution`，构建自动组合，不包装 context 或增加业务生命周期接口。

功能的运行期模块不得在顶层做文件写入、注册、启动计时器等副作用。静态导入会评估所有模块，包括关闭功能；行为应放在原生贡献函数内。

## 开关、侧边栏折叠区与重载

壳使用原生 `defineSettings`，文档 ID 为 `zeonest-shell`，版本 1：

```json
{
  "enabled": { "feature-id": true },
  "sidebar": {
    "pinned": { "sidebar-item-id": true },
    "hoverExpand": true,
    "order": ["sidebar-item-id"]
  }
}
```

不存在的开关默认关闭。未知或已移除的功能 ID 不会运行，也不会在保存其他开关时被强制删除；以后恢复同 ID 功能会继承原来的开关，因此不要把旧 ID 用于无关功能。

客户端侧边栏顶部项由壳透明聚合：子功能仍按原生 `client.addSidebarHeaderItem` 注册并返回原生 cleanup，壳仅在有已启用子功能注册侧边栏顶部项时向宿主注册单一 `zeonest-sidebar` 容器。未勾选常驻外部的项目默认收进顶部底端的折叠卷轴区（带跟随主题前景色的单色 Zeonest 图标，未激活折叠项时显示「Zeonest · N」，激活时高亮显示「Zeonest · 对应标题」），点击或悬停时通过原生 `Modal` 浮层展开（规避宿主侧边栏滚动容器的 `overflow` 裁剪与堆叠上下文遮挡，且不推动下方工作区列表），收起时在隐藏容器内保活挂载（确保侧边栏宿主挂载的全局弹窗在抽屉收起态仍可由 Command Center 唤起），并支持 Web `Escape` 键关闭、窗口尺寸变化重测、悬停防抖与悬停刚展开时的点击防误收。`sidebar.pinned`、`sidebar.hoverExpand` 与 `sidebar.order` 由客户端实时读取，保存后立即生效，无需重载插件。

每次服务端启动只读取一次设置。读取开关完成后，壳在启动各已启用子功能之前及逐个子功能之间让出事件循环（每次恢复前复查 `lifetime.closed`），避免集中同步启动饿死宿主初始化后续异步步骤（如读取已注册 `UsageSource` 的 SVG 图标再发出 `ready`）或阻塞停机信号；同时各子功能自身的 `server/index.ts` 启动须保持轻量非阻塞（大体量磁盘迁移或索引重建须拆分为可中断后台分批任务）。客户端使用该次服务端启动快照，而不是重新读取最新开关来决定启动内容。这避免在「保存但尚未重载」时新连接的客户端提前运行功能。客户端若因短暂断连未能拉取到启动快照，管理页会提供「重试」按钮重新拉取，无需重启插件。

开关保存是 Paseo 原生带 revision 的完整文档写入；冲突或连接错误不会显示为成功，用户可重新读取后重试。管理页顶部常驻展示插件运行/加载状态与「重新加载」按钮，避免横幅显隐导致列表位移：正常运行显示正常图标，保存开关产生待生效改动时转为警告图标并高亮按钮（同时提供「撤销」一键恢复当前运行态开关），存在单功能启动失败时精准告警，触发重载后切换为加载中图标，重载完成后页面随插件重新挂载自然恢复正常状态。后续修改开关或重新读取会自动清除过期的重载错误提示。

0.22.1 的插件公开 SDK 仍未提供插件重载接口，因此服务端继续用明确的 `--home` 选择继承的 `PASEO_HOME`（默认 `~/.paseo`），在 `PATH` 查找 `paseo` 出现 `ENOENT` 时回退探测常见安装路径，并先以 CLI 查询状态确认 `workerPid` 等于插件父进程 ID。核对失败不会执行重载。重载命令脱离插件进程运行，同一进程中的并发请求合并；非零退出时优先提取 `stdout` JSON 错误字段再回退 `stderr`；cleanup 只取消执行前检查，不等待或终止已发出的重载，避免自重载死锁。

所有连接客户端统一使用同一份服务端选项；重载前后现有 agent session 的刷新行为仍由 Paseo 原生机制决定。本项目不额外重载 agent 或中断正在执行的轮次。

## 配置所有权与可选积木

- 外壳只持有启停开关与侧边栏折叠区偏好，不建立子功能统一配置 schema。
- 每个子功能可使用 Paseo 原生 settings、自己的 RPC、文件或其他适合的实现。
- 宿主仅注册一个「功能集」设置入口（`zeonest-features`），子功能配置页在其中按 `feature.id` 切换，原样传入宿主 `PluginSurfaceProps`，顶部展示返回按钮与该功能的只读运行状态/版本徽标。
- 客户端壳通过 Proxy 透明拦截子功能、命令、`addAction`、斜杠命令及通知点击（`onNotificationOpen`）回调中的 `openSettings(<子功能配置页ID>)`，自动打开「功能集」并直达对应子功能配置页；非子功能配置页 ID 原样透传给宿主。`addCommandCenterItem` 亦支持透传 `action` 关联项。
- 仓库在 `kit/client/` 提供**纯可选、无壳耦合**的配置页积木（`useDraftSettings`、`SettingsStateGate`、`SettingsStatusView`、`SettingsActionBar`），帮助使用原生 `useSettings` 的子功能统一保存/放弃修改/恢复默认/重新读取及并发冲突、校验和错误反馈；不依赖或修改任何壳状态，不使用 `defineSettings` 的子功能可完全跳过。
- 可选配置页面始终可从功能集进入，支撑配置的服务端注册也不受业务开关影响，便于启用前配置。
- 原生 host settings 是普通 JSON，不是凭据保险箱；敏感凭据由子功能选择合适的服务端存储。

## 生命周期与失败

外壳保存原生贡献函数返回的 cleanup，在整个插件停止时倒序执行，继续执行其余 cleanup 后汇总错误。延迟的开关读取或 RPC 在 teardown 后不会再启动子功能。

**单功能错误隔离与归因**：服务端同步注册子功能 `settings` / `rpc`、服务端异步启动 `index`、以及客户端启动 `index` 均按功能独立捕获异常并记录到 `runtimeRpc` 的 `featureErrors` 映射中。单个子功能异常不会阻断「功能集」页面加载，也不会连带销毁其他健康子功能；异常原因直接归因展示到对应卡片及子功能配置页顶部，便于用户直接关闭故障功能后重新加载。

壳级设置读取失败或数据无效会在管理页显示明确错误并记录日志，不把未知状态标成正常运行；无效设置不会静默丢弃，用户可显式重置壳的开关。

这仍然是一个**共享信任域**，不是沙箱隔离系统；子功能应在自己的初始化失败路径释放已创建的局部资源。

## 内部文件与非目标

`shell/shared/lifetime.ts`、`shell/shared/runtime.ts` 和 `shell/client/runtime-store.ts` 是壳的实现细节。子功能不依赖它们。

不实现动态装载、依赖注入、沙箱、子功能依赖图、配置 schema 生成器、独立包管理、自动安装和自动更新。需要新的业务能力时先在子功能内部实现，不以未来扩展为由扩大壳的职责。跨切面历史取舍与重评条件见 [架构决策记录（ADR）](adr/README.md)。
