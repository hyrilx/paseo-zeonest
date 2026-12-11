---
name: zeonest-preview
description: 在 Zeonest 仓库使用独立预览宿主（~/.paseo-zeonest-preview）进行插件部署、端到端测试、故障复现或浏览器视觉验收时使用。统一通过 npm run preview 互斥队列自发完成多 Agent 排队轮转、租约续期与释放，并执行安全红线与宽屏/compact/明暗主题像素验收规范。
---

# Zeonest 独立预览宿主验收与互斥队列

本技能是仓库内所有独立预览宿主操作（端到端验收、浏览器视觉核查、故障复现）的**唯一规范入口**。宿主参数与完整命令细节以 [开发与验证：真实 Paseo 验收](../../../docs/development.md#真实-paseo-验收) 为准，并发调度架构见 [ADR-0006](../../../docs/adr/0006-preview-host-mutex-fifo-queue.md)。

## 授权范围与安全硬红线

已获长期授权在独立预览宿主上更新 `zeonest` 并验收，无需合入 `main` 或推送远端：

- **预览宿主目录**：`~/.paseo-zeonest-preview`（预期 `serverId`：`srv_ac1vmF5PAK5F`，Web UI：`http://127.0.0.1:6799`）
- **Zeonest 设置页**：`http://127.0.0.1:6799/settings/hosts/srv_ac1vmF5PAK5F/plugins/zeonest`
- **硬性红线**：
  - 日常宿主（`~/.paseo`）始终不在授权范围内，绝不对其安装、更新、启停或重载插件；不修改任何 daemon 的 `pluginsEnabled`，不启动或重启 daemon。
  - **严禁绕过队列直接执行裸 `paseo plugin update --home ~/.paseo-zeonest-preview`**；所有更新、查询与日志读取统一经由 `npm run preview` 完成（工具会自动剥离 `PASEO_HOME`/`PASEO_HOST`、拒绝 `~/.paseo` 并核对 `serverId` 与本地 Git 源）。
  - 预览宿主离线、`serverId`/监听地址错配或插件非本地 Git 安装时，**立即停止并报告阻塞**，不得回退到日常宿主。
  - 预览宿主不隔离本机文件系统；涉及文件、Pi 配置或外部状态读写时必须使用独立临时目录和样例数据，不得改动用户日常数据。

## 多 Agent 互斥队列与自发轮转

### 1. 多轮交互验收（推荐）

先在任务 worktree 创建本地提交（见 [zeonest-git](../zeonest-git/SKILL.md)），再按以下三步执行：

```bash
# 1) 排队获取互斥租约并核对 serverId 后部署当前 HEAD（也可传入 --ref <完整SHA>）
npm run preview -- acquire --deploy

# 2) 持锁期间跨多轮执行浏览器验收与排查（默认租期 600s；deploy/ls/logs 均会自动续期）：
npm run preview -- deploy   # 同轮修复并更新本轮未推送提交后原地重部署
npm run preview -- renew    # 长时间交互排查时按需手动续期
npm run preview -- ls       # 核对运行态与 currentRevision
npm run preview -- logs     # 查看预览宿主插件日志
npm run preview -- status   # 只读查看当前持锁者与 FIFO 队列

# 3) 验收完成或中途遇阻放弃后，必须立即释放租约以秒级轮转给下一位 Agent：
npm run preview -- release
```

### 2. 单命令原子包裹（脚本化复现 / 自动断言）

```bash
npm run preview -- run --deploy -- <自动化验证命令及参数...>
```

工具自动完成：FIFO 排队抢锁 → 后台心跳续期 → 可选部署 → 注入 `ZEONEST_PREVIEW_*` 环境变量执行命令 → 无论成败保证释放租约。

### 3. 排队等待与退出码 `75` 自发续排

- 若其他 Agent 正持有租约，`acquire` 自动进入 FIFO 队列阻塞等待（默认 180s），并在 `stderr` 输出队位与持锁者剩余租期。
- 若单次命令超过 `--wait-timeout` 或因工具超时收到 `SIGTERM`，CLI 会保留你的 FIFO 队位进入宽限态（默认 120s）并返回**退出码 `75`**（`status: "queued"`）。
- **遇到退出码 `75` 时的标准动作**：不要放弃、不要绕过锁、**绝不擅自使用 `release --force`**；直接重新执行同一条 `npm run preview -- acquire --deploy` 命令，即可自动复用原 `owner` 身份原位续排，直至前序 Agent 释放或租期到期自动轮转。
- 排队中途放弃请运行 `npm run preview -- cancel`；`release --force` 仅限维护者明确确认持锁者已失联时的破窗恢复。

## UI 与浏览器视觉验收规范

1. **视觉与交互前置**：涉及可见界面、布局、样式或交互改动时，实现前先加载 `design-taste-frontend` 技能指导层级、间距、可访问性与反馈，但实现严格遵守本仓库 React Native、Paseo 原生组件、主题 token、compact 与 SDK 边界，不引入新依赖。
2. **真机浏览器核查**：使用 `agent-browser` CLI 或环境提供的 Paseo MCP `browser_*` 工具验收；截图存入系统临时目录（绝不提交到仓库）并**实际读取图片核查像素表现**，不能仅看源码或文本快照。
3. **必测矩阵**：
   - 宽屏（如 `1440x900`）与 compact 窄屏（如 `390x844`）布局、长文本换行与溢出；
   - 深色与浅色主题对比度、边框/层次与选中态；
   - 目标功能/外壳的核心交互路径（如开关保存与待生效提示、撤销与自重载、搜索/标签筛选、子配置页切换返回、侧边栏折叠卷轴区与 `Escape` 关闭等）；
   - 加载、空态、冲突或错误反馈状态。
4. **收尾与交付记录**：
   - 验收结束（或遇阻中止）第一时间执行 `npm run preview -- release`；
   - 交付说明如实记录：预览宿主版本、部署验证的提交 SHA、视口与主题组合、已验证状态与操作、临时截图路径及未解决问题；未执行或受阻须明确说明，不得声称验收通过。
