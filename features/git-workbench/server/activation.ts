import type { GitService } from "./git-service";

let active: GitService | undefined;

export function setActiveGitService(service: GitService | undefined) {
  active = service;
}

export function activeGitService(): GitService {
  if (!active) throw new Error("Git 工作台未启用或已停止");
  return active;
}
