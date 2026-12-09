---
adr: "0003"
title: 最小容器外壳、子功能配置自治与无状态 kit/client 边界
status: accepted
date: 2026-12-10
---

# 0003. 最小容器外壳、子功能配置自治与无状态 kit/client 边界

## 背景与决策

随着子功能数量增长到十余个，多个功能都带有配置界面。若放任每个功能从零手写 Paseo `useSettings` 草稿同步、revision 冲突检测、`save(): Promise<boolean>` 返回值判断与恢复默认交互，极易反复出现「保存失败误报成功、嵌套双层 `ScrollView`、远端更新静默覆盖用户输入」等缺陷；但若因此把壳扩建为统一托管子功能配置的业务框架，又会让壳与所有子功能产生深度耦合。

我们决定严格划定三方边界：

1. **壳保持最小职责**：仅持有 `zeonest-shell` 开关与侧边栏折叠偏好，向宿主注册唯一「功能集」设置入口（`zeonest-features`），在页内按 `feature.id` 切换子功能原生 `PluginSettingsScreenContribution.Component`（即使功能处于关闭态仍可配置），并通过客户端 Proxy 透明拦截 `openSettings("<子功能配置页ID>")` 直达目标页；壳**绝不读取、合并、校验或重置任何子功能配置**。
2. **子功能契约完全自治**：子功能直接使用原生 `PluginClientContext` / `PluginServerContext`，可自由选择原生 `defineSettings`、自有 RPC 或本地文件存储，不引入子功能基类、共享容器上下文或跨功能事件总线。
3. **抽离纯可选、无状态的 `kit/client/`**：在 [kit/client/index.ts](../../kit/client/index.ts) 提供 `useDraftSettings`、`SettingsStateGate`、`SettingsStatusView` 与 `SettingsActionBar` UI 积木，统一草稿、冲突保护与操作栏交互；由 [tools/boundaries.mjs](../../tools/boundaries.mjs) 强制校验 `kit/client/` 仅能被客户端按需导入，且自身不得依赖 `shell/`、任何 `features/` 或 Node API。

## 否决的备选方案

- **声明式 JSON 配置 Schema 生成器（由壳自动渲染所有子功能设置页）**：无法覆盖复杂子功能（如 `pi-settings` 的多文件 diff 审阅、`custom-usage-monitor` 的多网关公式编辑器），最终会演变成丑陋且处处受限的自定义 DSL。
- **将配置辅助组件塞进 `shell/client/` 供子功能导入**：打破「子功能零壳依赖」铁律，一旦允许导入 `shell/`，壳内部重构将直接波及子功能。

## 后果与重评条件

- 使用原生 `defineSettings` + `useSettings` 的子功能配置页优先复用 `kit/client` 且不重复渲染外层大标题或 `ScrollView`；自定义存储的配置页完全保留原生自由实现权。
- **重评条件**：除非 Paseo 官方 `@getpaseo/plugin/client/ui` 原生内置了完整的带草稿/冲突保护的表单控制器，否则保持 `kit/client` 独立最小积木定位，不向服务端或跨功能共享逻辑扩张。
