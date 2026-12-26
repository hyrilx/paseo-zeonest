import type { PluginServerContext } from "@getpaseo/plugin/server";
import { recoverAntigravityQuestionnaire, recoverQuestionnaire } from "../shared/contracts";
import { activeSignal } from "./activation";
import { recoverAntigravity } from "./antigravity-session";
import { recover } from "./session";

export default function contribute(server: PluginServerContext) {
  let stopped = false;
  const createCheck = () => {
    const signal = activeSignal();
    return () => {
      if (stopped || signal.aborted) throw new Error("问答选项回顾已停止");
    };
  };
  server.handle(recoverQuestionnaire, async (input, { paseo }) => {
    const check = createCheck();
    check();
    const result = await recover(paseo, input, check);
    check();
    return result;
  });
  server.handle(recoverAntigravityQuestionnaire, async (input, { paseo }) => {
    const check = createCheck();
    check();
    const result = await recoverAntigravity(paseo, input, check);
    check();
    return result;
  });
  return () => { stopped = true; };
}
