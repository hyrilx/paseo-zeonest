import { useEffect, useState, useSyncExternalStore } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PluginAgentPanelProps, PluginButtonContentProps, PluginClientContext } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { notePresence, PRESENCE_BATCH_SIZE } from "../shared/contracts";
import { hubScreenId, registerHub } from "./hub";
import { createNoteLibrary, type NoteLibrary } from "./library";
import type { SessionNote } from "./note";
import { NotesPanel } from "./panel";

export const agentPanelId = "conversation-notes-agent-panel";
export const openPanelActionId = "notes.panel";
export const openPanelKeybinding = "Mod+Alt+N";

type Client = Pick<PluginClientContext, "paseo" | "addComposerPill" | "rpc" | "addScreen" | "addSidebarHeaderItem"> &
  Partial<Pick<PluginClientContext, "addAction" | "addKeybinding" | "addAgentPanel" | "addCommandCenterItem" | "openScreen" | "openSettings" | "workspaceLayout" | "subscribe">>;
type Registration = ReturnType<Client["addComposerPill"]>;
type Directory = Awaited<ReturnType<Client["paseo"]["agents"]["list"]>>;
type Session = Directory["entries"][number]["agent"];
interface Pill { workspaceId: string; registration: Registration; unsubscribe(): void }

const panelStyles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, paddingHorizontal: 14, paddingVertical: 12, gap: 8 },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  link: { flexDirection: "row", alignItems: "center", gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 6, borderWidth: 1 },
  caption: { fontSize: 12, lineHeight: 16 },
});

function AgentNotesSidePanel({
  params,
  theme,
  layout,
  tab,
  openScreen,
  library,
  onOpenHub,
}: PluginAgentPanelProps & { library: NoteLibrary; onOpenHub?: (sessionId: string) => void }) {
  const sessionId = params.agentId;
  const [note] = useState(() => library.get(sessionId));
  const state = useSyncExternalStore(note.subscribe, note.get, note.get);
  const { setModified, setTitle } = tab;
  const openTodos = Math.max(0, state.todoTotal - state.todoDone);
  const openHub = onOpenHub ?? ((id: string) => openScreen({ screenId: hubScreenId, params: { sessionId: id } }));

  useEffect(() => {
    setModified(state.hasDraft);
  }, [setModified, state.hasDraft]);

  useEffect(() => {
    setTitle(openTodos > 0 ? `会话笔记 (${openTodos} 待办)` : null);
  }, [setTitle, openTodos]);

  return (
    <View testID="conversation-notes-side-panel" style={[panelStyles.root, { backgroundColor: theme.colors.surface0 }]}>
      <View style={panelStyles.bar}>
        <Text style={[panelStyles.caption, { color: theme.colors.foregroundMuted }]}>
          与对话框「笔记」实时同步
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="在笔记中心打开"
          onPress={() => openHub(sessionId)}
          style={({ pressed }) => [
            panelStyles.link,
            {
              borderColor: theme.colors.border,
              backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
            },
          ]}
        >
          <Icon name="NotebookPen" size={13} color={theme.colors.foregroundMuted} />
          <Text style={[panelStyles.caption, { color: theme.colors.foreground }]}>笔记中心</Text>
        </Pressable>
      </View>
      <NotesPanel
        key={sessionId}
        theme={theme}
        layout={layout}
        agentId={sessionId}
        note={note}
        loadPreferences={library.loadPreferences}
      />
    </View>
  );
}

export function startNotes(client: Client) {
  const library = createNoteLibrary(client);
  const cleanups: (() => void)[] = [];

  function openSidePanel(workspaceId: string, agentId: string) {
    try {
      client.workspaceLayout?.(workspaceId).open(
        { panelId: agentPanelId, params: { agentId } },
        { placement: { type: "beside" } },
      );
    } catch {
      // Fallback to explorer placement if side pane is unavailable.
      try {
        client.workspaceLayout?.(workspaceId).open(
          { panelId: agentPanelId, params: { agentId } },
          { placement: { type: "explorer" } },
        );
      } catch {
        // Ignore if workspace layout is temporarily unavailable.
      }
    }
  }

  cleanups.push(
    registerHub(client, library, {
      onOpenSidePanel: client.workspaceLayout && client.addAgentPanel ? openSidePanel : undefined,
    }),
  );

  if (client.addAgentPanel) {
    cleanups.push(
      client.addAgentPanel({
        id: agentPanelId,
        title: "会话笔记",
        icon: "NotebookPen",
        locations: ["workspace", "explorer"],
        minWidth: 320,
        Component: (props) => (
          <AgentNotesSidePanel
            {...props}
            library={library}
          />
        ),
      }),
    );
  }

  if (client.addCommandCenterItem) {
    cleanups.push(
      client.addCommandCenterItem({
        id: "conversation-notes-open-hub",
        title: "笔记：打开笔记中心",
        icon: "NotebookPen",
        context: "global",
        keywords: ["notes", "笔记", "会话笔记", "markdown"],
        onSelect({ openScreen }) {
          openScreen({ screenId: hubScreenId });
        },
      }),
    );
    cleanups.push(
      client.addCommandCenterItem({
        id: "conversation-notes-open-global",
        title: "笔记：打开全局笔记",
        icon: "NotebookPen",
        context: "global",
        keywords: ["global", "notes", "全局笔记", "备忘"],
        onSelect({ openScreen }) {
          openScreen({ screenId: hubScreenId, params: { target: "global" } });
        },
      }),
    );
    cleanups.push(
      client.addCommandCenterItem({
        id: "conversation-notes-open-settings",
        title: "会话笔记：偏好设置",
        icon: "Settings",
        context: "global",
        keywords: ["notes", "settings", "偏好", "笔记设置"],
        onSelect({ openSettings }) {
          openSettings("conversation-notes-settings");
        },
      }),
    );
    if (client.addAgentPanel) {
      const openAgentNotesPanel = ({
        agent,
        workspaceLayout,
      }: {
        agent: { id: string };
        workspaceLayout: ReturnType<PluginClientContext["workspaceLayout"]>;
      }) => {
        try {
          workspaceLayout.open(
            { panelId: agentPanelId, params: { agentId: agent.id } },
            { placement: { type: "beside" } },
          );
        } catch {
          workspaceLayout.open(
            { panelId: agentPanelId, params: { agentId: agent.id } },
            { placement: { type: "explorer" } },
          );
        }
      };

      if (client.addAction) {
        cleanups.push(
          client.addAction({
            id: openPanelActionId,
            title: "会话笔记：在侧栏打开当前会话笔记",
            icon: "PanelRightOpen",
            context: "agent",
            run: openAgentNotesPanel,
          }),
        );
        if (client.addKeybinding) {
          cleanups.push(
            client.addKeybinding({
              action: openPanelActionId,
              combo: openPanelKeybinding,
            }),
          );
        }
        cleanups.push(
          client.addCommandCenterItem({
            id: "conversation-notes-open-panel",
            action: openPanelActionId,
            keywords: ["notes", "panel", "侧栏", "会话笔记"],
          }),
        );
      } else {
        cleanups.push(
          client.addCommandCenterItem({
            id: "conversation-notes-open-panel",
            title: "会话笔记：在侧栏打开当前会话笔记",
            icon: "PanelRightOpen",
            context: "agent",
            keywords: ["notes", "panel", "侧栏", "会话笔记"],
            onSelect: openAgentNotesPanel,
          }),
        );
      }
    }
  }

  const pills = new Map<string, Pill>();
  const pendingPresence = new Map<string, SessionNote>();
  const releases = new Set<Promise<void>>();
  let attempt: AbortController | undefined;
  let subscription: Directory["subscription"];
  let unobserve: (() => void) | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let presenceQueued = false;
  let stopped = false;

  function probePresence(id: string, note: SessionNote) {
    pendingPresence.set(id, note);
    if (presenceQueued) return;
    presenceQueued = true;
    void Promise.resolve().then(async () => {
      presenceQueued = false;
      const queued = [...pendingPresence];
      pendingPresence.clear();
      for (let start = 0; !stopped && start < queued.length; start += PRESENCE_BATCH_SIZE) {
        const batch = queued.slice(start, start + PRESENCE_BATCH_SIZE);
        try {
          const reply = await client.rpc(notePresence, { sessionIds: batch.map(([key]) => key) });
          if (stopped) return;
          const present = new Set(reply.present);
          const byId = new Map((reply.items ?? []).map((item) => [item.sessionId, item]));
          for (const [key, requested] of batch) {
            if (library.find(key) === requested) {
              const item = byId.get(key);
              requested.setPresence({
                hasContent: present.has(key),
                todoTotal: item?.todoTotal ?? 0,
                todoDone: item?.todoDone ?? 0,
                pinned: item?.pinned ?? false,
              });
            }
          }
        } catch {
          // Presence is optional; opening the pill still reads and reports errors.
        }
      }
    });
  }

  function forget(id: string, keepNote = false) {
    const pill = pills.get(id);
    if (pill) {
      pills.delete(id);
      pill.unsubscribe();
      pill.registration.remove();
    }
    if (!keepNote) library.forgetIdle(id);
  }

  function add(agent: Session) {
    const { id, workspaceId } = agent;
    if (agent.archivedAt || !workspaceId) { forget(id); return; }
    const existing = pills.get(id);
    if (existing?.workspaceId === workspaceId) return;
    if (existing) forget(id, true);
    const note = library.get(id);
    probePresence(id, note);
    const Content = (props: PluginButtonContentProps) =>
      props.context === "agent" && props.agentId === id && props.workspaceId === workspaceId
        ? (
          <NotesPanel
            {...props}
            agentId={id}
            note={note}
            loadPreferences={library.loadPreferences}
            onPopOut={client.workspaceLayout && client.addAgentPanel ? () => {
              props.close();
              openSidePanel(workspaceId, id);
            } : undefined}
          />
        )
        : null;
    function presentation() {
      const state = note.get();
      if (state.status === "conflict" || (state.conflict && state.status !== "saving")) {
        return { label: "笔记 · 有冲突", title: "会话笔记有版本冲突" };
      }
      if (state.status === "save-error" || state.status === "too-long") {
        return { label: "笔记 · 未保存", title: "会话笔记有未保存的草稿" };
      }
      const openTasks = Math.max(0, state.todoTotal - state.todoDone);
      if (openTasks > 0) {
        return { label: `笔记 · ${openTasks} 待办`, title: `会话笔记（${openTasks} 项未完成待办）` };
      }
      if (state.hasContent) return { label: "笔记 ·", title: "会话笔记（有内容）" };
      return { label: "笔记", title: "会话笔记" };
    }
    let shown = presentation();
    const registration = client.addComposerPill({
      id: `conversation-notes-${id}`,
      agentId: id,
      workspaceId,
      button: { ...shown, icon: "FileText", behavior: { kind: "popover", Content } },
    });
    const unsubscribe = note.subscribe(() => {
      const next = presentation();
      if (shown.label !== next.label || shown.title !== next.title) {
        shown = next;
        registration.update(next);
      }
    });
    pills.set(id, { workspaceId, registration, unsubscribe });
  }

  function release(source: Directory["subscription"]) {
    if (!source) return;
    const pending = source.release().catch(() => {});
    releases.add(pending);
    void pending.then(() => { releases.delete(pending); });
  }

  function disconnect() {
    attempt?.abort();
    attempt = undefined;
    unobserve?.();
    unobserve = undefined;
    release(subscription);
    subscription = undefined;
  }

  function reconnect() {
    if (stopped || retry !== undefined) return;
    disconnect();
    retry = setTimeout(() => { retry = undefined; void connect(); }, 2000);
  }

  async function connect() {
    const controller = new AbortController();
    attempt = controller;
    const active = () => !stopped && attempt === controller;
    try {
      // Sequenced sync without a cursor supplies a full active directory, not the default 200-entry page.
      const result = await client.paseo.agents.list({ scope: "active", sync: {}, subscribe: {}, signal: controller.signal });
      if (!active()) { release(result.subscription); return; }
      subscription = result.subscription;
      const stop = subscription.subscribe({
        snapshot(value) {
          if (!active()) return;
          const next = new Set(value.entries.map(({ agent }) => agent.id));
          for (const id of pills.keys()) if (!next.has(id)) forget(id);
          for (const { agent } of value.entries) add(agent);
        },
        update(message) {
          if (!active() || message.type !== "agent_update") return;
          if (message.payload.kind === "upsert") add(message.payload.agent);
          else forget(message.payload.agentId);
        },
        error() { if (active()) reconnect(); },
      });
      if (active()) unobserve = stop;
      else stop();
    } catch { if (active()) reconnect(); }
  }

  void connect();
  return async () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(retry);
    disconnect();
    for (const id of pills.keys()) forget(id);
    for (const cleanup of cleanups.reverse()) cleanup();
    library.dispose();
    pendingPresence.clear();
    await Promise.all(releases);
  };
}
