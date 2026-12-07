import type { PluginClientContext } from "@getpaseo/plugin/client";
import type { StepItem } from "../shared/steps";

export type Paseo = PluginClientContext["paseo"];
export type Agent = ReturnType<Paseo["agents"]["ref"]>;
export type AgentSnapshot = NonNullable<ReturnType<Agent["current"]>>;
export type TimelineMessage = Parameters<Parameters<Agent["timeline"]["subscribe"]>[0]>[0];
export type StreamEvent = TimelineMessage["event"];
export type TimelineItem = Extract<StreamEvent, { type: "timeline" }>["item"];
export type TimelinePage = Awaited<ReturnType<Agent["timeline"]["refetch"]>>;

export interface StepsSnapshot {
  steps: readonly StepItem[];
  status: "loading" | "ready" | "error";
  warning: string;
  removed: boolean;
}
