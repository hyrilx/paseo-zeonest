import type { PluginClientContext } from "@getpaseo/plugin/client";
import { renameAgentRpc, toggleAgentLockRpc } from "../shared/contracts";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  try {
    cleanups.push(
      client.addCommandCenterItem({
        id: "tab-auto-naming-settings",
        title: "Tab 自动命名：打开配置",
        icon: "Settings",
        keywords: ["tab", "naming", "rename", "自动命名", "标题"],
        context: "global",
        onSelect({ openSettings }) {
          openSettings("tab-auto-naming-settings");
        },
      }),
    );

    cleanups.push(
      client.addCommandCenterItem({
        id: "tab-auto-naming-rename",
        title: "Tab 自动命名：重新命名当前 Tab",
        icon: "Sparkles",
        keywords: ["tab", "rename", "title", "命名", "重命名"],
        context: "agent",
        async onSelect({ rpc, agent }) {
          const result = await rpc(renameAgentRpc, { agentId: agent.id, force: true });
          if (result.skippedReason === "empty_transcript") {
            throw new Error("当前会话暂无可用对话内容，无法生成标题。");
          }
          if (result.skippedReason === "empty_output") {
            throw new Error("模型未返回有效标题，请检查模型配置或重试。");
          }
        },
      }),
    );

    cleanups.push(
      client.addCommandCenterItem({
        id: "tab-auto-naming-toggle-lock",
        title: "Tab 自动命名：切换当前 Tab 锁定状态",
        icon: "Lock",
        keywords: ["tab", "lock", "naming", "锁定", "自动命名"],
        context: "agent",
        async onSelect({ rpc, agent }) {
          await rpc(toggleAgentLockRpc, { agentId: agent.id });
        },
      }),
    );

    cleanups.push(
      client.addSlashCommand({
        name: "rename",
        description: "使用 AI 根据当前对话内容重新为 Tab 命名",
        argumentHint: "[可选补充要求]",
        context: "agent",
        async onSubmit({ rpc, agent, args }) {
          const extraInstruction = args.trim() || undefined;
          const result = await rpc(renameAgentRpc, {
            agentId: agent.id,
            extraInstruction,
            force: true,
          });
          if (result.skippedReason === "empty_transcript") {
            throw new Error("当前会话暂无可用对话内容，无法生成标题。");
          }
          if (result.skippedReason === "empty_output") {
            throw new Error("模型未返回有效标题，请检查模型配置或重试。");
          }
        },
      }),
    );
  } catch (error) {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
    throw error;
  }

  let cleaned = false;
  return () => {
    if (cleaned) return;
    cleaned = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]?.();
    }
  };
}
