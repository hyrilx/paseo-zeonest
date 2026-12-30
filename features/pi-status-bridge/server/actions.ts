import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { EntryKind } from "../shared/contracts";
import type { ActiveRuntime, PreferencesSnapshot } from "./runtime";

function assertAgentIdlePi(
  current: ReturnType<ReturnType<PluginHandlerContext["paseo"]["agents"]["ref"]>["current"]>,
  expectedWorkspaceId: string,
  actionLabel: string,
) {
  if (!current || current.provider !== "pi" || current.workspaceId !== expectedWorkspaceId || current.archivedAt) {
    throw new Error("此 Pi 会话已不可用");
  }
  const hasNextTurnPending =
    "nextTurnPending" in current && Boolean((current as { nextTurnPending?: boolean }).nextTurnPending);
  if (
    current.status !== "idle" ||
    current.activeTurn ||
    hasNextTurnPending ||
    current.pendingPermissions.length > 0
  ) {
    throw new Error(`请先等待 Pi 当前任务或对话完成；不会自动中断或排队${actionLabel}`);
  }
}

export async function executeExpansion(
  input: { agentId: string; key: string; command: string; kind?: EntryKind },
  context: PluginHandlerContext,
  active: ActiveRuntime,
  readPreferencesState: () => Promise<PreferencesSnapshot>,
  stillRunning: () => boolean,
) {
  // Omitted kind defaults strictly to "status" for backward compatibility; never guess across kinds.
  const targetKind: EntryKind = input.kind ?? "status";

  async function verifyVisibleMapping(expectedSessionRef?: object) {
    if (!stillRunning() || !active.alive()) {
      throw new Error("Pi 状态桥接已停止");
    }
    const prefState = await readPreferencesState();
    if (!stillRunning() || !active.alive()) {
      throw new Error("Pi 状态桥接已停止");
    }
    if (prefState.status !== "ready") {
      throw new Error(`Pi 状态桥接配置无效，无法执行展开命令：${prefState.error}`);
    }
    const handle = active.bridge.getSessionHandle(input.agentId);
    if (!handle || handle.disconnected || (expectedSessionRef && handle.ref !== expectedSessionRef)) {
      throw new Error("状态已移除、通道已重连或失效，请重新打开胶囊");
    }
    const status = active.bridge
      .snapshot(prefState.values)
      .statuses.find(
        (item) => item.agentId === input.agentId && item.kind === targetKind && item.key === input.key,
      );
    if (!status || !status.command || status.command !== input.command) {
      throw new Error("状态已移除、已隐藏、失效或命令映射已改变，请重新打开胶囊");
    }
    return { status, sessionRef: handle.ref };
  }

  const initial = await verifyVisibleMapping();
  const agent = context.paseo.agents.ref(input.agentId);

  await agent.refresh();
  if (!stillRunning() || !active.alive()) throw new Error("Pi 状态桥接已停止");
  assertAgentIdlePi(agent.current(), initial.status.workspaceId, "执行展开命令");

  const commandName = input.command.slice(1).split(" ")[0]!;
  const result = await agent.commands();
  if (!stillRunning() || !active.alive()) throw new Error("Pi 状态桥接已停止");
  if (result.error) {
    throw new Error(`无法检查 Pi 命令：${result.error}`);
  }
  const hasCommand = result.commands.some(
    (command) => command.name.replace(/^\//, "") === commandName && command.kind !== "skill",
  );
  if (!hasCommand) {
    throw new Error(`Pi 未加载此命令，不会发送：${input.command}`);
  }

  // Re-verify session identity, preferences, visible mapping, and agent idle state right before send.
  await agent.refresh();
  const confirmed = await verifyVisibleMapping(initial.sessionRef);
  assertAgentIdlePi(agent.current(), confirmed.status.workspaceId, "执行展开命令");

  await agent.send(input.command);
  return {
    message: `已发送 ${input.command}。插件通知和普通对话框会出现在 Paseo 聊天中；终端专用界面不支持。`,
  };
}

export async function executeReconnect(
  input: { agentId: string; workspaceId: string },
  context: PluginHandlerContext,
  active: ActiveRuntime,
  stillRunning: () => boolean,
) {
  function verifyDisconnectedSession(expectedSessionRef?: object) {
    if (!stillRunning() || !active.alive()) {
      throw new Error("Pi 状态桥接已停止");
    }
    const handle = active.bridge.getSessionHandle(input.agentId);
    if (!handle || handle.workspaceId !== input.workspaceId) {
      throw new Error("此 Pi 会话未接入状态桥接或已关闭");
    }
    if (expectedSessionRef && handle.ref !== expectedSessionRef) {
      throw new Error("此 Pi 会话已重新打开，无需重复重连");
    }
    if (!handle.disconnected) {
      throw new Error("Pi 状态通道已恢复正常，无需重连");
    }
    return handle;
  }

  const initial = verifyDisconnectedSession();
  const agent = context.paseo.agents.ref(input.agentId);

  await agent.refresh();
  verifyDisconnectedSession(initial.ref);
  assertAgentIdlePi(agent.current(), initial.workspaceId, "重连会话");

  await agent.reload();
  return {
    message: "已触发 Pi 会话重连，等待观察器重新建立连接…",
  };
}
