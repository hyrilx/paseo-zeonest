import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, useTabState, type AgentRef, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { Action, PickerOption, type Colors } from "./controls";
import { FileActivityPanel, viewSchema, type Observe } from "./panel";

const workspaceViewSchema = z.object({ selectedAgentId: z.string(), views: z.record(z.string(), viewSchema) });

export function formatAgentLabel(agent: Pick<PluginAgentSnapshot, "id" | "title" | "provider">): string {
  const name = agent.title?.trim() || agent.provider || "会话";
  return `${name} · ${agent.id.slice(0, 8)}`;
}

function fallbackAgentLabel(id: string): string {
  return `会话 · ${id.slice(0, 8)}`;
}

function SelectedAgentTrigger({ agentRef, label, colors, compact, onPress }: {
  agentRef: AgentRef; label: string; colors: Colors; compact?: boolean; onPress(): void;
}) {
  const text = useAgent(agentRef, formatAgentLabel) ?? fallbackAgentLabel(agentRef.id);
  return <Action label={label} text={text} icon="ChevronsUpDown" align="flex-start" colors={colors} compact={compact} onPress={onPress} />;
}

function AgentOptionRow({ agentRef, selected, colors, onSelect }: {
  agentRef: AgentRef; selected: boolean; colors: Colors; onSelect(): void;
}) {
  const label = useAgent(agentRef, formatAgentLabel) ?? fallbackAgentLabel(agentRef.id);
  return <PickerOption label={label} value={agentRef.id} selected={selected} colors={colors} onSelect={onSelect} />;
}

function AgentPicker({ label, value, agents, selectedRef, onChange, colors, compact }: {
  label: string;
  value: string;
  agents: readonly AgentRef[];
  selectedRef?: AgentRef;
  onChange(value: string): void;
  colors: Colors;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const select = (next: string) => {
    onChange(next);
    setOpen(false);
  };
  return <View style={{ minWidth: 0, flexShrink: 1 }}>
    {selectedRef
      ? <SelectedAgentTrigger agentRef={selectedRef} label={label} colors={colors} compact={compact} onPress={() => setOpen(true)} />
      : <Action label={label} text={value ? "所选会话（当前不可用）" : "选择会话"} icon="ChevronsUpDown" align="flex-start" colors={colors} compact={compact} onPress={() => setOpen(true)} />}
    {open ? <Modal title={label} open onOpenChange={setOpen}><Modal.Content scrollable={false} contentContainerStyle={{ padding: 8 }}>
      <ScrollView style={{ maxHeight: 400 }}>
        <PickerOption label="选择会话" value="" selected={value === ""} colors={colors} onSelect={() => select("")} />
        {!selectedRef && value
          ? <PickerOption label="所选会话（当前不可用）" value={value} selected colors={colors} onSelect={() => select(value)} />
          : null}
        {agents.map((agentRef) => (
          <AgentOptionRow key={agentRef.key} agentRef={agentRef} selected={agentRef.id === value} colors={colors} onSelect={() => select(agentRef.id)} />
        ))}
      </ScrollView>
    </Modal.Content></Modal> : null}
  </View>;
}

export function WorkspaceFileActivityPanel(props: PluginWorkspacePanelProps & { observe: Observe }) {
  const [state, setState] = useTabState(props.tab, workspaceViewSchema, { selectedAgentId: "", views: {} });
  const query = useMemo(() => ({
    hosts: [props.host.id],
    where: (agent: PluginAgentSnapshot) => agent.workspaceId === props.workspaceId && !agent.background,
    orderBy: ["createdAt", "asc"] as const,
  }), [props.host.id, props.workspaceId]);
  const agentRefs = useAgents(query);
  useEffect(() => {
    if (!state.selectedAgentId && agentRefs.length === 1) setState({ ...state, selectedAgentId: agentRefs[0]!.id });
  }, [state, agentRefs, setState]);
  const agentId = state.selectedAgentId;
  const selectedRef = agentRefs.find((ref) => ref.id === agentId);
  const available = selectedRef !== undefined;
  const tab = {
    ...props.tab, state: state.views[agentId],
    setState(value: Parameters<typeof props.tab.setState>[0]) {
      const parsed = viewSchema.safeParse(value);
      if (parsed.success) setState({ ...state, views: { ...state.views, [agentId]: parsed.data } });
    },
  };
  const colors = props.theme.colors;
  return <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
    <View style={{ paddingHorizontal: props.layout.compact ? 8 : 12, paddingVertical: 4, gap: 4, borderBottomWidth: 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <AgentPicker
            label="会话"
            value={agentId}
            agents={agentRefs}
            selectedRef={selectedRef}
            colors={colors}
            compact={props.layout.compact}
            onChange={(selectedAgentId) => setState({ ...state, selectedAgentId })}
          />
        </View>
      </View>
      {!agentRefs.length && !agentId ? <Text style={{ color: colors.foregroundMuted }}>当前工作区没有可用会话。</Text> : null}
      {!agentId && agentRefs.length > 1 ? <Text style={{ color: colors.foregroundMuted }}>请选择要查看的会话。</Text> : null}
      {agentId && !available ? <Text style={{ color: colors.statusWarning }}>
        {agentRefs.length ? "所选会话当前不可用，请重新选择会话。" : "所选会话当前不可用，当前工作区没有其他可用会话。"}
      </Text> : null}
    </View>
    {available ? <FileActivityPanel key={props.host.id + ":" + props.workspaceId + ":" + agentId} {...props} context="agent" agentId={agentId} params={{ agentId }} tab={tab} observe={props.observe} /> : null}
  </View>;
}
