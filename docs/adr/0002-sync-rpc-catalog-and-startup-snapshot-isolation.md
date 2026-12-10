---
adr: "0002"
title: 同步 RPC 目录预注册、服务端启动快照与单功能异常隔离
status: accepted
date: 2026-12-10
---

# 0002. 同步 RPC 目录预注册、服务端启动快照与单功能异常隔离

## 背景与决策

Paseo `0.20.0` 服务端宿主在插件入口同步返回后立即冻结该插件的 RPC 与订阅（`defineSubscription`）方法目录；而壳读取 `zeonest-shell` 启停开关（`settings.read()`）是异步操作。若等到异步开关读取完成后再注册子功能业务 RPC，宿主目录将丢失这些方法；反之若客户端自行读取最新开关决定启动哪些前端贡献，则会在「已保存开关但尚未重载插件」期间出现新客户端提前运行而服务端未启动的脑裂。

我们决定采用三项配套机制（实现见 [shell/server/shell.ts](../../shell/server/shell.ts) 与 [shell/client/shell.tsx](../../shell/client/shell.tsx)）：

1. **同步 RPC 预注册 + 功能内启用守卫**：配置注册（`server/settings.ts`）与业务 RPC/订阅声明（`server/rpc.ts`）在读取开关前同步执行；业务 `rpc.ts` 仅注册处理函数并在调用入口校验本功能激活状态，未启用、启动失败或已 cleanup 时立即拒绝业务 IO；真正的 hooks、子进程与监听仍在异步开关确认后的 `server/index.ts` 启动。
2. **固定服务端启动快照**：服务端每次启动仅读取一次开关并固化为 `zeonest.shell.runtime` 快照，所有连接客户端严格按该次服务端快照启动对应客户端贡献；开关变更统一通过整插件重载生效（[shell/server/reload.ts](../../shell/server/reload.ts) 执行前核对 `workerPid === process.ppid`）。
3. **逐功能异常隔离与归因**：服务端同步注册、服务端异步启动与客户端启动均按子功能独立捕获错误并写入快照 `featureErrors`，单功能崩溃绝不阻断「功能集」管理页或其他健康子功能。

## 否决的备选方案

- **在 `server/index.ts` 异步开关读取后再调用 `server.handle`**：实测 Paseo `0.19.0`～`0.20.0` 均不会发布迟到的 RPC 名称，客户端调用直接报方法不存在。
- **由壳统一包装 `PluginServerContext` 自动拦截未启用 RPC**：需要劫持原生 context，违背「子功能直接接收 Paseo 原生 context、不造二级容器 SDK」的边界，且无法替代子功能内部异步回调的世代 token 校验（见脚手架 `activation.ts` 模板）。
- **无重载热启停子功能**：Paseo 原生贡献在部分入口上假设与插件同生命周期，热卸载/热重挂极易残留宿主状态或与现有会话脱节。

## 后果与重评条件

- 拥有业务 RPC 或订阅的子功能必须拆分 `server/rpc.ts`（同步声明 + 守卫）与 `server/index.ts`（激活状态 + 业务副作用），可由 `npm run feature:new -- --rpc` 直接生成标准模板。
- **重评条件**：待 Paseo SDK 公开支持异步初始化阶段注册 RPC/订阅以及官方插件自重载 API 后，再重评 `server/rpc.ts` 拆分与 CLI `workerPid` 自重载实现。
