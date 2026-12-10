---
adr: "0001"
title: 功能优先手写源码与运行端优先静态双 Bundle 构建
status: accepted
date: 2026-12-10
---

# 0001. 功能优先手写源码与运行端优先静态双 Bundle 构建

## 背景与决策

Zeonest 需要在一个 Paseo 安装项中容纳十余个可按需启停的个人扩展，而 Paseo `0.20.0` 插件编译器只消费根级 `index.client.tsx`、`index.server.ts` 及 `client/`、`server/`、`shared/` 目录，不识别 `features/`、`shell/` 或 `kit/`。

我们决定采用**「功能优先的手写源码 + 运行端优先的静态构建产物」**：

- 手写代码严格按职责归属在 `features/<id>/`、`shell/` 与 `kit/client/`，增删子功能只改 `features/<id>/`；
- [tools/build.mjs](../../tools/build.mjs) 在构建期按稳定顺序扫描子功能，在内存中生成静态导入与原生贡献表，连同 [tools/boundaries.mjs](../../tools/boundaries.mjs) 与 [tools/typecheck.mjs](../../tools/typecheck.mjs) 完成分端全局类型与源码依赖图校验后，用 esbuild 直接输出 `client/bundle.js` 与 `server/bundle.js`（不提交构建产物，也不生成需手工同步的根级接线清单）；
- 宿主提供的 SDK、React、React Native、TanStack Query 与 Zod 保持 external，其余可静态打包依赖置于根 `devDependencies` 内联进对应端 bundle，使预构建包零 `node_modules` 即可通过 [tools/prepare.mjs](../../tools/prepare.mjs) 安装。

## 否决的备选方案

- **拆分为十几个独立 Paseo 插件仓库**：每次宿主 SDK 升级、安装更新与开关管理都要重复十余遍，个人维护与分发成本过高。
- **通过软链接、tsconfig path alias 或生成源码转发文件欺骗宿主编译器**：脆弱且违背 Paseo `0.20.0` 运行目录边界语义，宿主升级编译器校验时极易断裂。
- **提交静态注册清单文件（如 `registry.generated.ts`）**：多分支并行开发不同子功能时每次合并都会在注册表产生无意义冲突。
- **运行时动态扫描 `features/` 并 `import()`**：客户端 bundle 无法在浏览器运行期扫描文件系统，且破坏静态类型与依赖边界预检。

## 后果与重评条件

- 源码修改后必须运行 `npm run build`（Git/源码安装由 manifest `build` 钩子自动触发 [tools/prepare.mjs](../../tools/prepare.mjs)）；所有模块在静态导入时均会被求值，子功能严禁在模块顶层执行文件读写、计时器或注册副作用。
- **重评条件**：仅当未来 Paseo 插件编译器原生支持自定义源码目录入口且能等价执行跨功能/分端依赖隔离时，才重评是否简化 bundle 层。
