import { useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import {
  useAgent,
  useAgents,
  useTabState,
  useWorkspaceLayout,
  type AgentRef,
  type PluginWorkspaceLayoutState,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, Modal, ProviderIcon, ScrollView } from "@getpaseo/plugin/client/ui";
import { z } from "zod";
import { Action, PickerOption, type Colors } from "./controls";
import { FileActivityPanel, viewSchema, type Observe } from "./panel";

const workspaceViewSchema = z.object({
  followActive: z.boolean().optional(),
  selectedAgentId: z.string(),
  views: z.record(z.string(), viewSchema),
});

const agentStatusMeta: Record<
  PluginAgentSnapshot["status"],
  { label: string; tone: "success" | "danger" | "warning" | "muted" }
> = {
  running: { label: "运行中", tone: "success" },
  initializing: { label: "启动中", tone: "warning" },
  idle: { label: "空闲", tone: "muted" },
  error: { label: "异常", tone: "danger" },
  closed: { label: "已关闭", tone: "muted" },
};

export function formatAgentLabel(
  agent: Pick<PluginAgentSnapshot, "id" | "title" | "provider">,
): string {
  const name = agent.title?.trim() || agent.provider || "会话";
  return `${name} · ${agent.id.slice(0, 8)}`;
}

export function formatAgentTitle(
  agent: Pick<PluginAgentSnapshot, "id" | "title" | "provider">,
): string {
  return agent.title?.trim() || agent.provider || `会话 ${agent.id.slice(0, 8)}`;
}

function fallbackAgentLabel(id: string): string {
  return `会话 · ${id.slice(0, 8)}`;
}

function statusColor(tone: "success" | "danger" | "warning" | "muted", colors: Colors): string {
  if (tone === "success") return colors.statusSuccess;
  if (tone === "danger") return colors.statusDanger;
  if (tone === "warning") return colors.statusWarning;
  return colors.foregroundMuted;
}

export function selectFocusedAgentId(state: PluginWorkspaceLayoutState): string | null {
  const readAgentId = (tabId: string | null | undefined): string | null => {
    if (!tabId) return null;
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab || tab.panelId !== "paseo/agent") return null;
    const id = tab.params.agentId;
    return typeof id === "string" && id ? id : null;
  };

  const direct = readAgentId(state.focusedTabId);
  if (direct) return direct;

  if (state.focusedPaneId) {
    const focusedPane = state.panes.find(
      (pane) => pane.id === state.focusedPaneId && pane.kind === "main",
    );
    const fromFocused = readAgentId(focusedPane?.activeTabId);
    if (fromFocused) return fromFocused;
  }

  for (const pane of state.panes) {
    if (pane.kind !== "main") continue;
    const candidate = readAgentId(pane.activeTabId);
    if (candidate) return candidate;
  }

  return null;
}

function SelectedAgentTrigger({
  agentRef,
  label,
  following,
  colors,
  compact,
  onPress,
}: {
  agentRef: AgentRef;
  label: string;
  following: boolean;
  colors: Colors;
  compact?: boolean;
  onPress(): void;
}) {
  const agent = useAgent(agentRef);
  const title = agent ? formatAgentTitle(agent) : fallbackAgentLabel(agentRef.id);
  const meta = agent ? agentStatusMeta[agent.status] : undefined;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        minHeight: compact ? 42 : 30,
        paddingHorizontal: 8,
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed || hovered ? colors.surface2 : colors.surface1,
        flex: 1,
        minWidth: 0,
      })}
    >
      {agent?.provider ? (
        <ProviderIcon provider={agent.provider} hostId={agent.hostId} size={14} color={colors.foreground} />
      ) : (
        <Icon name="MessageSquare" size={13} color={colors.foregroundMuted} />
      )}
      <Text
        numberOfLines={1}
        style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "600", flex: 1, minWidth: 0 }}
      >
        {title}
      </Text>
      {meta && agent?.status === "running" ? (
        <View
          style={{
            width: 6,
            height: 6,
            borderRadius: 3,
            backgroundColor: statusColor(meta.tone, colors),
          }}
        />
      ) : null}
      <Text
        style={{
          color: following ? colors.accent : colors.foregroundMuted,
          fontSize: 10.5,
          fontWeight: "600",
          flexShrink: 0,
        }}
      >
        {following ? "跟随中" : "已锁定"}
      </Text>
      <Icon name="ChevronsUpDown" size={13} color={colors.foregroundMuted} />
    </Pressable>
  );
}

function AgentOptionRow({
  agentRef,
  selected,
  colors,
  onSelect,
}: {
  agentRef: AgentRef;
  selected: boolean;
  colors: Colors;
  onSelect(): void;
}) {
  const agent = useAgent(agentRef);
  const label = agent ? formatAgentLabel(agent) : fallbackAgentLabel(agentRef.id);
  const meta = agent ? agentStatusMeta[agent.status] : undefined;

  return (
    <PickerOption
      label={label}
      description={agent?.provider ? `${agent.provider} · ${agent.id.slice(0, 8)}` : agentRef.id}
      badge={meta?.label}
      badgeTone={meta ? statusColor(meta.tone, colors) : undefined}
      leading={
        agent?.provider ? (
          <ProviderIcon provider={agent.provider} hostId={agent.hostId} size={15} color={colors.foreground} />
        ) : undefined
      }
      value={agentRef.id}
      selected={selected}
      colors={colors}
      onSelect={onSelect}
    />
  );
}

function QuickAgentChip({
  agentRef,
  colors,
  compact,
  onSelect,
}: {
  agentRef: AgentRef;
  colors: Colors;
  compact: boolean;
  onSelect(): void;
}) {
  const agent = useAgent(agentRef);
  const title = agent ? formatAgentTitle(agent) : fallbackAgentLabel(agentRef.id);
  const meta = agent ? agentStatusMeta[agent.status] : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`查看会话 ${title}`}
      onPress={onSelect}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        minHeight: compact ? 44 : 36,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: pressed || hovered ? colors.surface2 : colors.surface1,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
      })}
    >
      {agent?.provider ? (
        <ProviderIcon provider={agent.provider} hostId={agent.hostId} size={14} color={colors.foreground} />
      ) : (
        <Icon name="MessageSquare" size={14} color={colors.foregroundMuted} />
      )}
      <Text
        numberOfLines={1}
        style={{ color: colors.foreground, fontSize: 12.5, fontWeight: "500", flex: 1, minWidth: 0 }}
      >
        {title}
      </Text>
      {meta ? (
        <Text style={{ color: statusColor(meta.tone, colors), fontSize: 11 }}>{meta.label}</Text>
      ) : null}
    </Pressable>
  );
}

function AgentPicker({
  label,
  value,
  following,
  focusedRef,
  agents,
  selectedRef,
  onSelectFollow,
  onSelectAgent,
  colors,
  compact,
}: {
  label: string;
  value: string;
  following: boolean;
  focusedRef?: AgentRef;
  agents: readonly AgentRef[];
  selectedRef?: AgentRef;
  onSelectFollow(): void;
  onSelectAgent(value: string): void;
  colors: Colors;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const focusedAgent = useAgent(focusedRef ?? "");
  const focusedName = focusedAgent ? formatAgentTitle(focusedAgent) : null;

  const chooseFollow = () => {
    onSelectFollow();
    setOpen(false);
  };

  const chooseAgent = (next: string) => {
    onSelectAgent(next);
    setOpen(false);
  };

  return (
    <View style={{ minWidth: 0, flex: 1 }}>
      {selectedRef ? (
        <SelectedAgentTrigger
          agentRef={selectedRef}
          label={label}
          following={following}
          colors={colors}
          compact={compact}
          onPress={() => setOpen(true)}
        />
      ) : (
        <Action
          label={label}
          text={
            !following && value
              ? "所选会话（当前不可用）"
              : following
                ? "跟随当前会话"
                : "选择会话"
          }
          icon="ChevronsUpDown"
          align="flex-start"
          colors={colors}
          compact={compact}
          onPress={() => setOpen(true)}
        />
      )}
      {open ? (
        <Modal title="选择会话" open onOpenChange={setOpen}>
          <Modal.Content scrollable={false} contentContainerStyle={{ padding: 8 }}>
            <ScrollView style={{ maxHeight: 420 }}>
              <PickerOption
                label="跟随当前聚焦会话"
                description={
                  focusedName
                    ? `当前聚焦：${focusedName}`
                    : "切换主区会话标签页时自动同步"
                }
                badge="自动"
                badgeTone={colors.accent}
                leading={<Icon name="Link2" size={14} color={colors.accent} />}
                value="__follow__"
                selected={following}
                colors={colors}
                onSelect={chooseFollow}
              />
              {!following && !selectedRef && value ? (
                <PickerOption
                  label="所选会话（当前不可用）"
                  value={value}
                  selected
                  colors={colors}
                  onSelect={() => chooseAgent(value)}
                />
              ) : null}
              {agents.length ? (
                <View
                  style={{
                    height: StyleSheet.hairlineWidth,
                    backgroundColor: colors.border,
                    marginVertical: 6,
                  }}
                />
              ) : null}
              {agents.map((agentRef) => (
                <AgentOptionRow
                  key={agentRef.key}
                  agentRef={agentRef}
                  selected={!following && agentRef.id === value}
                  colors={colors}
                  onSelect={() => chooseAgent(agentRef.id)}
                />
              ))}
            </ScrollView>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

export function WorkspaceFileActivityPanel(
  props: PluginWorkspacePanelProps & { observe: Observe },
) {
  const [state, setState] = useTabState(props.tab, workspaceViewSchema, {
    followActive: true,
    selectedAgentId: "",
    views: {},
  });

  // Legacy persisted tabs with an explicit selectedAgentId and no followActive flag stay pinned.
  const followActive = state.followActive ?? !state.selectedAgentId;

  const query = useMemo(
    () => ({
      hosts: [props.host.id],
      where: (agent: PluginAgentSnapshot) =>
        agent.workspaceId === props.workspaceId && !agent.background,
      orderBy: ["lastActivityAt", "desc"] as const,
    }),
    [props.host.id, props.workspaceId],
  );
  const agentRefs = useAgents(query);

  const focusedAgentId = useWorkspaceLayout(props.workspaceId, selectFocusedAgentId);
  const [lastFollowedId, setLastFollowedId] = useState<string>("");

  const focusedRef = useMemo(
    () => (focusedAgentId ? agentRefs.find((ref) => ref.id === focusedAgentId) : undefined),
    [agentRefs, focusedAgentId],
  );

  useEffect(() => {
    if (followActive && focusedRef) {
      setLastFollowedId(focusedRef.id);
    }
  }, [followActive, focusedRef]);

  const effectiveAgentId = useMemo(() => {
    if (!followActive) return state.selectedAgentId;
    if (focusedRef) return focusedRef.id;
    if (lastFollowedId && agentRefs.some((ref) => ref.id === lastFollowedId)) {
      return lastFollowedId;
    }
    if (agentRefs.length === 1) return agentRefs[0]!.id;
    return "";
  }, [followActive, state.selectedAgentId, focusedRef, lastFollowedId, agentRefs]);

  const selectedRef = useMemo(
    () => (effectiveAgentId ? agentRefs.find((ref) => ref.id === effectiveAgentId) : undefined),
    [agentRefs, effectiveAgentId],
  );
  const available = selectedRef !== undefined;
  const { setTitle } = props.tab;
  useEffect(() => {
    if (!available) setTitle(null);
  }, [available, setTitle]);

  const tab = {
    ...props.tab,
    state: state.views[effectiveAgentId],
    setState(value: Parameters<typeof props.tab.setState>[0]) {
      const parsed = viewSchema.safeParse(value);
      if (parsed.success && effectiveAgentId) {
        setState({
          ...state,
          views: { ...state.views, [effectiveAgentId]: parsed.data },
        });
      }
    },
  };

  const colors = props.theme.colors;
  const compact = props.layout.compact;

  const switchToFollow = () => {
    setState({ ...state, followActive: true, selectedAgentId: "" });
  };

  const pinAgent = (agentId: string) => {
    setState({ ...state, followActive: false, selectedAgentId: agentId });
  };

  const showQuickFollowButton =
    !followActive && focusedRef && focusedRef.id !== state.selectedAgentId;

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.surface0 }}>
      <View
        style={{
          paddingHorizontal: compact ? 8 : 10,
          paddingVertical: 6,
          gap: 6,
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: colors.border,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <AgentPicker
            label="会话"
            value={effectiveAgentId}
            following={followActive}
            focusedRef={focusedRef}
            agents={agentRefs}
            selectedRef={selectedRef}
            colors={colors}
            compact={compact}
            onSelectFollow={switchToFollow}
            onSelectAgent={pinAgent}
          />
          {showQuickFollowButton ? (
            <Action
              colors={colors}
              compact={compact}
              label="切回跟随当前会话"
              text="跟随当前"
              icon="Link2"
              tone={colors.accent}
              onPress={switchToFollow}
            />
          ) : null}
        </View>

        {!agentRefs.length && !(!followActive && state.selectedAgentId) ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            当前工作区没有可用会话。
          </Text>
        ) : null}

        {!followActive && state.selectedAgentId && !available ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <Text style={{ color: colors.statusWarning, fontSize: 12, flex: 1 }}>
              {agentRefs.length
                ? "所选会话当前不可用，请重新选择会话。"
                : "所选会话当前不可用，当前工作区没有其他可用会话。"}
            </Text>
            {agentRefs.length ? (
              <Action
                colors={colors}
                compact={compact}
                label="切回跟随当前会话"
                text="跟随当前"
                icon="Link2"
                onPress={switchToFollow}
              />
            ) : null}
          </View>
        ) : null}
      </View>

      {available ? (
        <FileActivityPanel
          key={props.host.id + ":" + props.workspaceId + ":" + effectiveAgentId}
          {...props}
          context="agent"
          agentId={effectiveAgentId}
          params={{ agentId: effectiveAgentId }}
          tab={tab}
          observe={props.observe}
        />
      ) : agentRefs.length > 0 && followActive ? (
        <View style={{ flex: 1, padding: 14, gap: 10 }}>
          <View style={{ gap: 4 }}>
            <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "600" }}>
              等待聚焦会话，或直接选择一个会话
            </Text>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
              点击主区任意对话标签页即可自动同步显示其文件活动，也可以在下方锁定查看：
            </Text>
          </View>
          <View style={{ gap: 6 }}>
            {agentRefs.slice(0, 6).map((ref) => (
              <QuickAgentChip
                key={ref.key}
                agentRef={ref}
                colors={colors}
                compact={compact}
                onSelect={() => pinAgent(ref.id)}
              />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
