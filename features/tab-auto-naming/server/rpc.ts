import type { PluginServerContext } from "@getpaseo/plugin/server";
import { renameAgentRpc, toggleAgentLockRpc } from "../shared/contracts";
import { assertFeatureActive, isTokenActive } from "./activation";
import { getActiveBusinessService } from "./runtime";

export default function contributeRpc(server: PluginServerContext) {
  let closed = false;

  server.handle(renameAgentRpc, async (input, context) => {
    if (closed) throw new Error("Tab 自动命名 未启用或已停止。");
    const token = assertFeatureActive();
    const service = getActiveBusinessService();
    return service.renameAgentNow(input, context.paseo, () => !closed && isTokenActive(token));
  });

  server.handle(toggleAgentLockRpc, async (input, context) => {
    if (closed) throw new Error("Tab 自动命名 未启用或已停止。");
    assertFeatureActive();
    const service = getActiveBusinessService();
    return service.toggleAgentLock(input, context.paseo);
  });

  return () => {
    closed = true;
  };
}
