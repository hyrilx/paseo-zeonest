---
adr: "0004"
title: 侧边栏顶部项透明聚合、原生 Modal 浮层展开与隐藏保活挂载
status: accepted
date: 2026-12-10
---

# 0004. 侧边栏顶部项透明聚合、原生 Modal 浮层展开与隐藏保活挂载

## 背景与决策

多个已启用子功能（如 `billion-context`、`conversation-notes`、`pi-settings`、`prompt-manager`、双工作台等）均会调用 `client.addSidebarHeaderItem` 注册侧边栏顶部入口。若直接透传给宿主，七八个顶部条目会把左侧工作区会话列表严重挤出首屏；同时部分子功能将其全局弹窗（可由 Command Center 随时唤起）挂载在自己的侧边栏入口组件树内。

我们在 [shell/client/sidebar-drawer.tsx](../../shell/client/sidebar-drawer.tsx) 中采用以下透明聚合设计：

- **零侵入拦截聚合**：子功能仍按原生 `client.addSidebarHeaderItem` 注册并返回 cleanup；壳仅在存在已注册项时向宿主挂载单一 `zeonest-sidebar` 槽位，支持在「功能集」页实时调整排序（`order`）、勾选外部常驻（`pinned`）与悬停展开开关（`hoverExpand`），立即生效无需重载。
- **原生 `Modal` 浮层展开**：未常驻外部的项目收进底部「Zeonest · N / 当前激活项」卷轴把手，点击或悬停时通过 React Native `Modal` 锚定浮层展开——彻底规避宿主侧边栏滚动容器的 `overflow` 裁剪与层叠上下文遮挡，且展开过程绝不推动下方工作区列表抖动；配合悬停刚展开时的点击防误收、`Escape` 关闭与窗口 resize 重测。
- **收起态隐藏容器保活挂载**：浮层关闭时，收纳项组件树仍在隐藏容器内保持挂载（keep-alive），确保子功能随侧边栏入口挂载的全局弹窗与状态订阅在卷轴收起时依然响应 Command Center 唤起。

## 否决的备选方案

- **在侧边栏文档流内联展开抽屉（Accordion）**：每次悬停或点击都会导致下方整列工作区列表上下跳动，且受宿主头部容器高度与 `overflow: hidden/auto` 限制。
- **使用绝对定位浮层（不使用 `Modal` Portal）**：在 React Native Web / Paseo 侧边栏的堆叠上下文中会被相邻工作区列表或分栏边框遮挡裁剪。
- **浮层收起即卸载子功能侧边栏组件**：会导致依赖该组件挂载弹窗（如 `prompt-manager` 插入弹窗）的功能在抽屉收起态从 Command Center 触发时失灵。

## 后果与重评条件

- 保活挂载要求子功能侧边栏顶部项组件本身保持轻量（只渲染一行按钮与按需打开的弹窗，不在未打开弹窗时轮询重任务）。
- **重评条件**：若未来 Paseo 原生 SDK 提供官方插件侧边栏分组折叠夹及独立的全局浮层挂载槽（Overlay Root Contribution），可评估迁回宿主原生分组容器。
