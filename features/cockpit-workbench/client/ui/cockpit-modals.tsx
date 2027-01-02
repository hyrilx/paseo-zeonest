import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  archiveAgentRpc,
  archiveWorkspaceRpc,
  broadcastMessageRpc,
  cancelBroadcastRpc,
  renameAgentRpc,
  type BroadcastMode,
  type BroadcastTargetResult,
} from "../../shared/contracts";
import type { TriagedAgentNode } from "../../shared/triage";
import type { CockpitModalRequest } from "../cockpit-store";
import type { CockpitPalette } from "./cockpit-theme";

const BROADCAST_MODES: ReadonlyArray<{ value: BroadcastMode; label: string; hint: string }> = [
  { value: "queue", label: "排队 (推荐)", hint: "对所有目标显式传 queue，运行中不打断" },
  { value: "skip_running", label: "跳过运行中", hint: "发送前二次核查，仅发给空闲会话" },
  { value: "steer", label: "插话 steer", hint: "运行中尝试插话跟进，不支持则自动排队" },
  { value: "interrupt", label: "中断重发", hint: "直接中断运行中轮次并开始新任务" },
];

const styles = StyleSheet.create({
  section: {
    gap: 10,
  },
  label: {
    fontWeight: "600",
  },
  muted: {
    lineHeight: 18,
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 6,
    borderWidth: 1,
  },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    minHeight: 86,
    textAlignVertical: "top",
  },
  singleInput: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  targetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  targetTitle: {
    flex: 1,
    minWidth: 0,
  },
  warningCard: {
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    gap: 6,
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
    marginTop: 6,
  },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 7,
    borderWidth: 1,
  },
  btnText: {
    fontWeight: "600",
  },
});

export interface CockpitModalsProps {
  modal: CockpitModalRequest | null;
  palette: CockpitPalette;
  nodesById: ReadonlyMap<string, TriagedAgentNode>;
  onClose: () => void;
  onBroadcastDone?: () => void;
  onArchivedAgent?: (agentId: string) => void;
}

export function CockpitModals({
  modal,
  palette: p,
  nodesById,
  onClose,
  onBroadcastDone,
  onArchivedAgent,
}: CockpitModalsProps) {
  if (!modal) return null;

  if (modal.kind === "broadcast") {
    return (
      <BroadcastModal
        agentIds={modal.agentIds ?? []}
        palette={p}
        nodesById={nodesById}
        onClose={onClose}
        onDone={onBroadcastDone}
      />
    );
  }
  if (modal.kind === "rename" && modal.agentId) {
    return (
      <RenameAgentModal
        agentId={modal.agentId}
        initialTitle={modal.agentTitle ?? ""}
        palette={p}
        onClose={onClose}
      />
    );
  }
  if (modal.kind === "archive-agent" && modal.agentId) {
    return (
      <ArchiveAgentModal
        agentId={modal.agentId}
        agentTitle={modal.agentTitle ?? modal.agentId}
        palette={p}
        onClose={onClose}
        onArchived={onArchivedAgent}
      />
    );
  }
  if (modal.kind === "archive-workspace" && modal.workspaceId) {
    return (
      <ArchiveWorkspaceModal
        workspaceId={modal.workspaceId}
        workspaceTitle={modal.workspaceTitle ?? modal.workspaceId}
        palette={p}
        onClose={onClose}
      />
    );
  }
  return null;
}

function BroadcastModal({
  agentIds,
  palette: p,
  nodesById,
  onClose,
  onDone,
}: {
  agentIds: readonly string[];
  palette: CockpitPalette;
  nodesById: ReadonlyMap<string, TriagedAgentNode>;
  onClose: () => void;
  onDone?: () => void;
}) {
  const broadcast = useRpc(broadcastMessageRpc);
  const cancelBroadcast = useRpc(cancelBroadcastRpc);
  const toast = useToast();

  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<BroadcastMode>("queue");
  const [runningId, setRunningId] = useState<string | null>(null);
  const [results, setResults] = useState<BroadcastTargetResult[] | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  const selectedModeMeta = BROADCAST_MODES.find((m) => m.value === mode) ?? BROADCAST_MODES[0]!;

  const handleSubmit = async () => {
    const trimmed = prompt.trim();
    if (!trimmed || agentIds.length === 0 || runningId) return;
    const bid = `bc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    setRunningId(bid);
    setErrorText(null);
    setResults(null);
    try {
      const res = await broadcast({
        broadcastId: bid,
        agentIds: [...agentIds],
        text: trimmed,
        mode,
      });
      setResults(res.results);
      const okCount = res.results.filter((r) => r.status === "submitted").length;
      toast.show(`广播完成：已提交 ${okCount}/${res.results.length} 个会话`, {
        variant: okCount > 0 ? "success" : "warning",
      });
      onDone?.();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setRunningId(null);
    }
  };

  const handleCancel = async () => {
    if (!runningId) return;
    try {
      await cancelBroadcast({ broadcastId: runningId });
      toast.show("已请求取消剩余广播任务", { variant: "info" });
    } catch {
      // ignore
    }
  };

  return (
    <Modal title={`批量广播指令（${agentIds.length} 个目标）`} open onOpenChange={(open) => { if (!open && !runningId) onClose(); }}>
      <Modal.Content>
        <View style={styles.section}>
          <Text style={[styles.label, { color: p.fg, fontSize: p.fontBase }]}>目标会话预览</Text>
          <ScrollView style={{ maxHeight: 140 }}>
            <View style={{ gap: 4 }}>
              {agentIds.map((id) => {
                const node = nodesById.get(id);
                const title = node?.agent.title?.trim() || id;
                const statusLabel = node
                  ? node.bucket === "decision"
                    ? "待决策"
                    : node.agent.status === "running"
                      ? "运行中"
                      : "空闲"
                  : "未知";
                return (
                  <View
                    key={id}
                    style={[
                      styles.targetRow,
                      { borderColor: p.border, backgroundColor: p.surface1 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.targetTitle, { color: p.fg, fontSize: p.fontSm }]}
                    >
                      {title}
                    </Text>
                    <Text style={{ color: p.fgMuted, fontSize: p.fontSm }}>{statusLabel}</Text>
                  </View>
                );
              })}
            </View>
          </ScrollView>

          <Text style={[styles.label, { color: p.fg, fontSize: p.fontBase }]}>发送策略</Text>
          <View style={styles.chipWrap}>
            {BROADCAST_MODES.map((opt) => {
              const active = opt.value === mode;
              return (
                <Pressable
                  key={opt.value}
                  disabled={Boolean(runningId)}
                  onPress={() => setMode(opt.value)}
                  style={[
                    styles.chip,
                    {
                      borderColor: active ? p.accent : p.border,
                      backgroundColor: active ? p.accent : p.surface1,
                    },
                  ]}
                >
                  <Text
                    style={{
                      color: active ? p.accentFg : p.fg,
                      fontSize: p.fontSm,
                      fontWeight: active ? "600" : "400",
                    }}
                  >
                    {opt.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <Text style={[styles.muted, { color: p.fgMuted, fontSize: p.fontSm }]}>
            {selectedModeMeta.hint}
          </Text>

          <Text style={[styles.label, { color: p.fg, fontSize: p.fontBase }]}>广播内容</Text>
          <TextInput
            value={prompt}
            onChangeText={setPrompt}
            multiline
            editable={!runningId}
            placeholder="输入要同时发给已选 Agent 的指令…"
            placeholderTextColor={p.fgMuted}
            style={[
              styles.input,
              {
                borderColor: p.border,
                backgroundColor: p.surface1,
                color: p.fg,
                fontSize: p.fontBase,
              },
            ]}
          />

          {errorText ? (
            <Text style={{ color: p.danger, fontSize: p.fontSm }}>{errorText}</Text>
          ) : null}

          {results ? (
            <View style={{ gap: 4 }}>
              <Text style={[styles.label, { color: p.fg, fontSize: p.fontSm }]}>逐条送达结果</Text>
              {results.map((r) => {
                const title = nodesById.get(r.agentId)?.agent.title?.trim() || r.agentId;
                const statusColor =
                  r.status === "submitted"
                    ? p.success
                    : r.status === "error"
                      ? p.danger
                      : p.warning;
                const statusText =
                  r.status === "submitted"
                    ? "已提交"
                    : r.status === "skipped"
                      ? "已跳过"
                      : r.status === "canceled"
                        ? "已取消"
                        : "失败";
                return (
                  <View
                    key={r.agentId}
                    style={[
                      styles.targetRow,
                      { borderColor: p.border, backgroundColor: p.surface1 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[styles.targetTitle, { color: p.fg, fontSize: p.fontSm }]}
                    >
                      {title}
                    </Text>
                    <Text style={{ color: statusColor, fontSize: p.fontSm, fontWeight: "600" }}>
                      {statusText}
                      {r.reason ? ` · ${r.reason}` : ""}
                    </Text>
                  </View>
                );
              })}
            </View>
          ) : null}

          <View style={styles.footerRow}>
            {runningId ? (
              <Pressable
                onPress={handleCancel}
                style={[styles.btn, { borderColor: p.danger, backgroundColor: p.surface1 }]}
              >
                <Icon name="Square" size={13} color={p.danger} />
                <Text style={[styles.btnText, { color: p.danger, fontSize: p.fontSm }]}>
                  取消剩余
                </Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={onClose}
                style={[styles.btn, { borderColor: p.border, backgroundColor: p.surface1 }]}
              >
                <Text style={[styles.btnText, { color: p.fg, fontSize: p.fontSm }]}>关闭</Text>
              </Pressable>
            )}
            <Pressable
              disabled={!prompt.trim() || agentIds.length === 0 || Boolean(runningId)}
              onPress={handleSubmit}
              style={[
                styles.btn,
                {
                  borderColor: p.accent,
                  backgroundColor: p.accent,
                  opacity: !prompt.trim() || agentIds.length === 0 || Boolean(runningId) ? 0.5 : 1,
                },
              ]}
            >
              <Icon name="Send" size={13} color={p.accentFg} />
              <Text style={[styles.btnText, { color: p.accentFg, fontSize: p.fontSm }]}>
                {runningId ? "正在广播…" : "立即广播"}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function RenameAgentModal({
  agentId,
  initialTitle,
  palette: p,
  onClose,
}: {
  agentId: string;
  initialTitle: string;
  palette: CockpitPalette;
  onClose: () => void;
}) {
  const rename = useRpc(renameAgentRpc);
  const toast = useToast();
  const [title, setTitle] = useState(initialTitle);
  const [saving, setSaving] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    setTitle(initialTitle);
  }, [initialTitle]);

  const handleSave = async () => {
    const trimmed = title.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    setErrorText(null);
    try {
      await rename({ agentId, title: trimmed });
      toast.show("已更新会话标题", { variant: "success" });
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="重命名会话" open onOpenChange={(open) => { if (!open && !saving) onClose(); }}>
      <Modal.Content>
        <View style={styles.section}>
          <TextInput
            value={title}
            onChangeText={setTitle}
            editable={!saving}
            placeholder="输入新的会话标题（1~200 字）"
            placeholderTextColor={p.fgMuted}
            onSubmitEditing={handleSave}
            style={[
              styles.singleInput,
              {
                borderColor: p.border,
                backgroundColor: p.surface1,
                color: p.fg,
                fontSize: p.fontBase,
              },
            ]}
          />
          {errorText ? (
            <Text style={{ color: p.danger, fontSize: p.fontSm }}>{errorText}</Text>
          ) : null}
          <View style={styles.footerRow}>
            <Pressable
              disabled={saving}
              onPress={onClose}
              style={[styles.btn, { borderColor: p.border, backgroundColor: p.surface1 }]}
            >
              <Text style={[styles.btnText, { color: p.fg, fontSize: p.fontSm }]}>取消</Text>
            </Pressable>
            <Pressable
              disabled={!title.trim() || saving}
              onPress={handleSave}
              style={[
                styles.btn,
                {
                  borderColor: p.accent,
                  backgroundColor: p.accent,
                  opacity: !title.trim() || saving ? 0.5 : 1,
                },
              ]}
            >
              <Text style={[styles.btnText, { color: p.accentFg, fontSize: p.fontSm }]}>
                {saving ? "保存中…" : "确认重命名"}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function ArchiveAgentModal({
  agentId,
  agentTitle,
  palette: p,
  onClose,
  onArchived,
}: {
  agentId: string;
  agentTitle: string;
  palette: CockpitPalette;
  onClose: () => void;
  onArchived?: (agentId: string) => void;
}) {
  const archiveAgent = useRpc(archiveAgentRpc);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      await archiveAgent({ agentId });
      toast.show(`已归档「${agentTitle}」`, { variant: "success" });
      onArchived?.(agentId);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="确认归档会话" open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Modal.Content>
        <View style={styles.section}>
          <Text style={[styles.muted, { color: p.fg, fontSize: p.fontBase }]}>
            确定归档会话「{agentTitle}」吗？若该会话仍在运行，将会被中断并移出活跃列表。
          </Text>
          {errorText ? (
            <Text style={{ color: p.danger, fontSize: p.fontSm }}>{errorText}</Text>
          ) : null}
          <View style={styles.footerRow}>
            <Pressable
              disabled={busy}
              onPress={onClose}
              style={[styles.btn, { borderColor: p.border, backgroundColor: p.surface1 }]}
            >
              <Text style={[styles.btnText, { color: p.fg, fontSize: p.fontSm }]}>取消</Text>
            </Pressable>
            <Pressable
              disabled={busy}
              onPress={handleConfirm}
              style={[
                styles.btn,
                { borderColor: p.danger, backgroundColor: p.danger, opacity: busy ? 0.5 : 1 },
              ]}
            >
              <Text style={[styles.btnText, { color: p.accentFg, fontSize: p.fontSm }]}>
                {busy ? "归档中…" : "确认归档"}
              </Text>
            </Pressable>
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}

function ArchiveWorkspaceModal({
  workspaceId,
  workspaceTitle,
  palette: p,
  onClose,
}: {
  workspaceId: string;
  workspaceTitle: string;
  palette: CockpitPalette;
  onClose: () => void;
}) {
  const archiveWorkspace = useRpc(archiveWorkspaceRpc);
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [warnings, setWarnings] = useState<Array<{ message: string; plugin?: string }>>([]);
  const [errorText, setErrorText] = useState<string | null>(null);

  const runArchive = async (force: boolean) => {
    if (busy) return;
    setBusy(true);
    setErrorText(null);
    try {
      const res = await archiveWorkspace({ workspaceId, force });
      if (res.archivedAt) {
        toast.show(`已归档工作区「${workspaceTitle}」`, { variant: "success" });
        onClose();
        return;
      }
      if (res.warnings.length > 0) {
        setWarnings(res.warnings);
      }
      if (res.error) {
        setErrorText(res.error);
      }
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="确认归档工作区" open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <Modal.Content>
        <View style={styles.section}>
          <Text style={[styles.muted, { color: p.fg, fontSize: p.fontBase }]}>
            确定归档工作区「{workspaceTitle}」及其下全部活跃会话与终端吗？
          </Text>

          {warnings.length > 0 ? (
            <View
              style={[
                styles.warningCard,
                { borderColor: p.warning, backgroundColor: p.surface1 },
              ]}
            >
              <Text style={{ color: p.warning, fontWeight: "600", fontSize: p.fontSm }}>
                归档前安全检查发现以下风险（尚未执行任何更改）：
              </Text>
              {warnings.map((w, idx) => (
                <Text key={idx} style={{ color: p.fg, fontSize: p.fontSm }}>
                  • {w.plugin ? `[${w.plugin}] ` : ""}
                  {w.message}
                </Text>
              ))}
            </View>
          ) : null}

          {errorText ? (
            <Text style={{ color: p.danger, fontSize: p.fontSm }}>{errorText}</Text>
          ) : null}

          <View style={styles.footerRow}>
            <Pressable
              disabled={busy}
              onPress={onClose}
              style={[styles.btn, { borderColor: p.border, backgroundColor: p.surface1 }]}
            >
              <Text style={[styles.btnText, { color: p.fg, fontSize: p.fontSm }]}>取消</Text>
            </Pressable>
            {warnings.length > 0 ? (
              <Pressable
                disabled={busy}
                onPress={() => void runArchive(true)}
                style={[
                  styles.btn,
                  { borderColor: p.danger, backgroundColor: p.danger, opacity: busy ? 0.5 : 1 },
                ]}
              >
                <Text style={[styles.btnText, { color: p.accentFg, fontSize: p.fontSm }]}>
                  {busy ? "强制归档中…" : "忽略警告并强制归档"}
                </Text>
              </Pressable>
            ) : (
              <Pressable
                disabled={busy}
                onPress={() => void runArchive(false)}
                style={[
                  styles.btn,
                  { borderColor: p.danger, backgroundColor: p.danger, opacity: busy ? 0.5 : 1 },
                ]}
              >
                <Text style={[styles.btnText, { color: p.accentFg, fontSize: p.fontSm }]}>
                  {busy ? "检查并归档…" : "确认归档"}
                </Text>
              </Pressable>
            )}
          </View>
        </View>
      </Modal.Content>
    </Modal>
  );
}
