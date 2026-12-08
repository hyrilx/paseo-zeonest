import type { PluginServerContext } from "@getpaseo/plugin/server";
import { setActiveGitService } from "./activation";
import { GitService } from "./git-service";

export default function contribute(_server: PluginServerContext) {
  const service = new GitService();
  setActiveGitService(service);
  return () => {
    setActiveGitService(undefined);
    service.close();
  };
}
