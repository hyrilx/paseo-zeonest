import type { PluginServerContext } from "@getpaseo/plugin/server";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setActiveGitService } from "./activation";
import { GitService } from "./git-service";

export default function contribute(_server: PluginServerContext) {
  const home = process.env.PASEO_HOME ?? "~/.paseo";
  const root = home === "~" ? homedir() : home.startsWith("~/") ? join(homedir(), home.slice(2)) : resolve(home);
  const service = new GitService({ dataDir: join(root, "zeonest", "git-workbench") });
  setActiveGitService(service);
  return () => {
    setActiveGitService(undefined);
    service.close();
  };
}
