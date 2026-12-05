import { formatArguments, parseArguments } from "../shared/arguments";
import type { Target } from "../shared/contracts";

export type Option = readonly [flag: string, description: string];

const gradleSync: readonly Option[] = [
  ["--offline", "离线模式，仅使用本地缓存"],
  ["--stacktrace", "失败时输出完整异常堆栈"],
  ["--info", "输出更详细的执行日志"],
  ["--refresh-dependencies", "强制刷新远端依赖与快照缓存"],
];

const gradleBuild: readonly Option[] = [
  ["--offline", "离线模式，仅使用本地缓存"],
  ["--stacktrace", "失败时输出完整异常堆栈"],
  ["--rerun-tasks", "忽略任务缓存强制重新编译"],
  ["--info", "输出更详细的执行日志"],
  ["--continue", "多模块出错时继续执行其余任务"],
  ["--refresh-dependencies", "强制刷新远端依赖与快照缓存"],
  ["--no-configuration-cache", "本次禁用 Gradle 配置缓存"],
];

export function commonOptions({ adapter, operation }: Pick<Target, "adapter" | "operation">): readonly Option[] {
  switch (adapter) {
    case "android": return operation ? gradleSync : gradleBuild;
    case "gradle": return operation ? gradleSync : gradleBuild;
    case "cmake": return operation ? [
      ["-DCMAKE_BUILD_TYPE=Release", "采用 Release 构建类型（单配置生成器）"],
      ["-DCMAKE_EXPORT_COMPILE_COMMANDS=ON", "生成 compile_commands.json（Makefile / Ninja）"],
      ["--fresh", "忽略已有缓存重新配置（CMake ≥ 3.24）"],
    ] : [
      ["--parallel", "按宿主可用并行度加速构建"],
      ["--verbose", "显示实际执行的编译与链接命令"],
    ];
    case "cargo": return [
      ["--release", "使用 release 优化配置构建"],
      ["--locked", "要求 Cargo.lock 保持不变"],
      ["--offline", "离线构建，不访问网络"],
      ["--all-features", "启用当前 crate 的全部特性"],
      ["--all-targets", "同时构建 bin、lib、tests 与 examples"],
      ["--keep-going", "出错后继续构建其余目标"],
    ];
    case "npm":
    case "pnpm":
      // Package scripts are arbitrary project commands without universal CLI flags.
      return [];
    case "tauri": return [
      ["--release", "使用 Release 配置构建（保持 --no-bundle）"],
      ["--verbose", "显示详细构建日志"],
      ["--ci", "以非交互 CI 模式运行"],
    ];
    case "xcode": return operation ? [
      ["-verbose", "显示详细探测信息"],
    ] : [
      ["-configuration Release", "使用 Release 配置构建"],
      ["-parallelizeTargets", "并行构建无依赖的 Target"],
      ["-showBuildTimingSummary", "显示各阶段构建用时摘要"],
    ];
  }
}

export function appendOptions(draft: string, flags: readonly string[]) {
  return flags.length ? draft + (draft && !/\s$/u.test(draft) ? " " : "") + flags.join(" ") : draft;
}

export function hasFlagToken(draft: string, flag: string): boolean {
  try {
    const argv = parseArguments(draft);
    const parts = parseArguments(flag);
    if (!parts.length) return false;
    for (let i = 0; i <= argv.length - parts.length; i++) {
      if (parts.every((part, idx) => argv[i + idx] === part)) return true;
    }
    return false;
  } catch {
    return draft.includes(flag);
  }
}

export function toggleFlagToken(draft: string, flag: string): string {
  try {
    const argv = parseArguments(draft);
    const parts = parseArguments(flag);
    if (!parts.length) return draft;
    for (let i = 0; i <= argv.length - parts.length; i++) {
      if (parts.every((part, idx) => argv[i + idx] === part)) {
        const next = [...argv.slice(0, i), ...argv.slice(i + parts.length)];
        return formatArguments(next);
      }
    }
    return appendOptions(draft, [flag]);
  } catch {
    return appendOptions(draft, [flag]);
  }
}

export function syncFlagTokens(draft: string, catalog: readonly Option[], selected: readonly string[]): string {
  let next = draft;
  const wanted = new Set(selected);
  for (const [flag] of catalog) {
    const present = hasFlagToken(next, flag);
    const shouldHave = wanted.has(flag);
    if (present && !shouldHave) next = toggleFlagToken(next, flag);
    else if (!present && shouldHave) next = toggleFlagToken(next, flag);
  }
  return next;
}
