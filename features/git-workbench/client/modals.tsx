import { memo, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import type { BranchInfo, BranchList } from "../shared/contracts";
import type { DiscardTargetItem } from "./changes-pane.tsx";
import { Badge, Button, Caption, Chip, Notice, SearchInput, uiStyles, type Colors } from "./ui.tsx";

export type ModalState =
  | { kind: "none" }
  | { kind: "new-branch"; startPoint?: string }
  | { kind: "rename-branch"; oldName: string }
  | { kind: "delete-branch"; name: string }
  | { kind: "discard"; items: DiscardTargetItem[] }
  | { kind: "reset"; ref: string; label?: string }
  | { kind: "push" }
  | { kind: "pull" }
  | { kind: "merge"; sourceRef: string }
  | { kind: "compare"; baseRef?: string; targetRef?: string }
  | { kind: "stash-save" }
  | { kind: "quick-branch" };

function ModalField({
  colors,
  label,
  value,
  onChange,
  placeholder,
  hint,
}: {
  colors: Colors;
  label: string;
  value: string;
  onChange(v: string): void;
  placeholder?: string;
  hint?: string;
}) {
  return (
    <View style={local.field}>
      <Text style={[uiStyles.label, { color: colors.foreground, fontWeight: "600" }]}>{label}</Text>
      <View style={[local.inputWrap, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
        <TextInput
          accessibilityLabel={label}
          value={value}
          onChangeText={onChange}
          placeholder={placeholder}
          placeholderTextColor={colors.foregroundMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={[local.input, uiStyles.mono, { color: colors.foreground }]}
        />
      </View>
      {hint ? <Caption colors={colors}>{hint}</Caption> : null}
    </View>
  );
}

const MAX_QUICK_BRANCH_ROWS = 60;

export const GitModals = memo(function GitModals({
  colors,
  modal,
  onClose,
  busy,
  currentBranch,
  remotes,
  branches,
  skipHooks,
  onCreateBranch,
  onRenameBranch,
  onDeleteBranch,
  onDiscard,
  onReset,
  onPush,
  onPull,
  onMerge,
  onCompare,
  onStashSave,
  onCheckoutBranch,
  onOpenNewBranch,
}: {
  colors: Colors;
  modal: ModalState;
  onClose(): void;
  busy: boolean;
  currentBranch?: string;
  remotes: string[];
  branches?: BranchList;
  skipHooks: boolean;
  onCreateBranch(name: string, startPoint: string | undefined, checkout: boolean): void;
  onRenameBranch(oldName: string, newName: string): void;
  onDeleteBranch(name: string, force: boolean): void;
  onDiscard(items: DiscardTargetItem[]): void;
  onReset(ref: string, mode: "soft" | "mixed" | "hard"): void;
  onPush(opts: { remote?: string; setUpstream: boolean; forceWithLease: boolean; noVerify: boolean }): void;
  onPull(opts: { remote?: string; rebase: boolean; noVerify: boolean }): void;
  onMerge(sourceRef: string, noFastForward: boolean, noVerify: boolean): void;
  onCompare(baseRef: string, targetRef: string): void;
  onStashSave(message: string, includeUntracked: boolean): void;
  onCheckoutBranch(branch: BranchInfo): void;
  onOpenNewBranch(): void;
}) {
  const [text1, setText1] = useState("");
  const [text2, setText2] = useState("");
  const [flag1, setFlag1] = useState(true);
  const [flag2, setFlag2] = useState(false);
  const [flag3, setFlag3] = useState(false);
  const [resetMode, setResetMode] = useState<"soft" | "mixed" | "hard">("mixed");
  const [selectedRemote, setSelectedRemote] = useState(remotes[0] ?? "origin");
  const [quickQuery, setQuickQuery] = useState("");
  const [quickLimit, setQuickLimit] = useState(MAX_QUICK_BRANCH_ROWS);

  useEffect(() => {
    setSelectedRemote(remotes[0] ?? "origin");
    if (modal.kind === "new-branch") {
      setText1("");
      setText2(modal.startPoint ?? "");
      setFlag1(true);
    } else if (modal.kind === "rename-branch") {
      setText1(modal.oldName);
    } else if (modal.kind === "delete-branch") {
      setFlag1(false);
    } else if (modal.kind === "reset") {
      setResetMode("mixed");
    } else if (modal.kind === "push") {
      setFlag1(false);
      setFlag2(false);
      setFlag3(skipHooks);
    } else if (modal.kind === "pull") {
      setFlag1(false);
      setFlag3(skipHooks);
    } else if (modal.kind === "merge") {
      setFlag1(false);
      setFlag3(skipHooks);
    } else if (modal.kind === "compare") {
      const defaultBase =
        modal.baseRef ??
        branches?.local.find((b) => !b.current && (b.name === "main" || b.name === "master"))?.name ??
        branches?.local.find((b) => !b.current)?.name ??
        "HEAD~1";
      setText1(defaultBase);
      setText2(modal.targetRef ?? currentBranch ?? "HEAD");
    } else if (modal.kind === "stash-save") {
      setText1("");
      setFlag1(true);
    } else if (modal.kind === "quick-branch") {
      setQuickQuery("");
      setQuickLimit(MAX_QUICK_BRANCH_ROWS);
    }
  }, [modal, remotes, branches, currentBranch, skipHooks]);

  useEffect(() => {
    setQuickLimit(MAX_QUICK_BRANCH_ROWS);
  }, [quickQuery]);

  const quickMatches = useMemo(() => {
    if (modal.kind !== "quick-branch") return [];
    const q = quickQuery.trim().toLowerCase();
    const all = [...(branches?.local ?? []), ...(branches?.remote ?? [])];
    return q ? all.filter((b) => b.name.toLowerCase().includes(q)) : all;
  }, [modal.kind, quickQuery, branches]);

  const visibleQuickMatches = useMemo(
    () => (quickMatches.length > quickLimit ? quickMatches.slice(0, quickLimit) : quickMatches),
    [quickMatches, quickLimit],
  );
  const hiddenQuickCount = quickMatches.length - visibleQuickMatches.length;

  const branchQuickPicks = useMemo(() => {
    if (modal.kind !== "compare") return [];
    const names: string[] = [];
    for (const b of (branches?.local ?? []).slice(0, 10)) names.push(b.name);
    for (const b of (branches?.remote ?? []).slice(0, 6)) names.push(b.name);
    return names.slice(0, 10);
  }, [modal.kind, branches]);

  // Avoid mounting 10 hidden Modal trees when no dialog is active
  if (modal.kind === "none") return null;

  return (
    <>
      {/* New Branch */}
      <Modal
        title="新建分支"
        icon={<Icon name="GitBranchPlus" size={16} color={colors.accent} />}
        open={modal.kind === "new-branch"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          <ModalField
            colors={colors}
            label="新分支名称"
            value={text1}
            onChange={setText1}
            placeholder="例如：feature/login-flow"
          />
          <ModalField
            colors={colors}
            label="起点引用（可选，留空基于当前 HEAD）"
            value={text2}
            onChange={setText2}
            placeholder="HEAD / 分支名 / 提交哈希"
          />
          <View style={uiStyles.actions}>
            <Chip colors={colors} label="创建后立即检出" icon="Check" active={flag1} onPress={() => setFlag1((v) => !v)} />
          </View>
          <View style={local.footer}>
            <Button colors={colors} label="取消" onPress={onClose} />
            <Button
              colors={colors}
              primary
              icon="GitBranchPlus"
              label="创建分支"
              disabled={busy || !text1.trim()}
              onPress={() => onCreateBranch(text1.trim(), text2.trim() || undefined, flag1)}
            />
          </View>
        </Modal.Content>
      </Modal>

      {/* Rename Branch */}
      <Modal
        title="重命名分支"
        icon={<Icon name="Pencil" size={16} color={colors.accent} />}
        open={modal.kind === "rename-branch"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {modal.kind === "rename-branch" ? (
            <>
              <Caption colors={colors}>原分支名：{modal.oldName}</Caption>
              <ModalField colors={colors} label="新分支名称" value={text1} onChange={setText1} />
              <View style={local.footer}>
                <Button colors={colors} label="取消" onPress={onClose} />
                <Button
                  colors={colors}
                  primary
                  label="确认重命名"
                  disabled={busy || !text1.trim() || text1.trim() === modal.oldName}
                  onPress={() => onRenameBranch(modal.oldName, text1.trim())}
                />
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Delete Branch */}
      <Modal
        title="删除本地分支"
        icon={<Icon name="Trash2" size={16} color={colors.statusDanger} />}
        open={modal.kind === "delete-branch"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {modal.kind === "delete-branch" ? (
            <>
              <Notice colors={colors} tone="danger" title={`确定删除分支「${modal.name}」？`}>
                默认仅允许删除已合并分支（-d）；勾选强制删除（-D）将忽略未合并提交。
              </Notice>
              <View style={uiStyles.actions}>
                <Chip colors={colors} label="强制删除 (-D)" tone="danger" active={flag1} onPress={() => setFlag1((v) => !v)} />
              </View>
              <View style={local.footer}>
                <Button colors={colors} label="取消" onPress={onClose} />
                <Button
                  colors={colors}
                  danger
                  icon="Trash2"
                  label={flag1 ? "强制删除" : "删除分支"}
                  disabled={busy}
                  onPress={() => onDeleteBranch(modal.name, flag1)}
                />
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Discard File Changes */}
      <Modal
        title="回退更改确认"
        icon={<Icon name="RotateCcw" size={16} color={colors.statusDanger} />}
        open={modal.kind === "discard"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {modal.kind === "discard" ? (() => {
            const untrackedCount = modal.items.filter((i) => i.untracked).length;
            const trackedCount = modal.items.length - untrackedCount;
            const title =
              untrackedCount > 0 && trackedCount > 0
                ? `将回退 ${trackedCount} 个已跟踪文件并永久删除 ${untrackedCount} 个未跟踪文件`
                : untrackedCount > 0
                  ? `将永久删除以下 ${untrackedCount} 个未跟踪文件`
                  : `将放弃以下 ${trackedCount} 个文件的未暂存更改`;
            return (
              <>
                <Notice colors={colors} tone="danger" title={title}>
                  此操作无法撤销。
                </Notice>
                <ScrollView style={[local.pathList, { borderColor: colors.border, backgroundColor: colors.surface0 }]} nestedScrollEnabled>
                  {modal.items.map((item) => (
                    <View key={`${item.untracked ? "u" : "t"}:${item.path}`} style={uiStyles.inline}>
                      <Badge colors={colors} tone={item.untracked ? "danger" : "warning"}>
                        {item.untracked ? "删除" : "回退"}
                      </Badge>
                      <Text numberOfLines={1} style={[uiStyles.mono, { color: colors.foreground, flex: 1 }]}>
                        {item.path}
                      </Text>
                    </View>
                  ))}
                </ScrollView>
                <View style={local.footer}>
                  <Button colors={colors} label="取消" onPress={onClose} />
                  <Button
                    colors={colors}
                    danger
                    icon="RotateCcw"
                    label={untrackedCount > 0 && trackedCount === 0 ? "永久删除" : "确认回退"}
                    disabled={busy}
                    onPress={() => onDiscard(modal.items)}
                  />
                </View>
              </>
            );
          })() : null}
        </Modal.Content>
      </Modal>

      {/* Reset Branch */}
      <Modal
        title="重置当前分支 (Git Reset)"
        icon={<Icon name="RotateCcw" size={16} color={colors.statusWarning} />}
        open={modal.kind === "reset"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {modal.kind === "reset" ? (
            <>
              <Caption colors={colors}>
                将当前分支「{currentBranch ?? "HEAD"}」重置到目标提交：{modal.label ?? modal.ref.slice(0, 10)}
              </Caption>
              {(
                [
                  { mode: "soft", title: "Soft (--soft)", desc: "仅移动分支指针，所有改动保留在已暂存区。" },
                  { mode: "mixed", title: "Mixed (--mixed)", desc: "移动分支指针并重置暂存区，改动保留在工作区（推荐默认）。" },
                  { mode: "hard", title: "Hard (--hard)", desc: "彻底丢弃所有暂存与未暂存更改，不可恢复！" },
                ] as const
              ).map((item) => {
                const active = resetMode === item.mode;
                return (
                  <Pressable
                    key={item.mode}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: active }}
                    onPress={() => setResetMode(item.mode)}
                    style={[
                      local.optionCard,
                      {
                        borderColor: active
                          ? item.mode === "hard"
                            ? colors.statusDanger
                            : colors.accent
                          : colors.border,
                        backgroundColor: active ? colors.surface2 : colors.surface0,
                      },
                    ]}
                  >
                    <Text
                      style={[
                        uiStyles.label,
                        {
                          fontWeight: "700",
                          color: item.mode === "hard" ? colors.statusDanger : colors.foreground,
                        },
                      ]}
                    >
                      {item.title}
                    </Text>
                    <Caption colors={colors}>{item.desc}</Caption>
                  </Pressable>
                );
              })}
              <View style={local.footer}>
                <Button colors={colors} label="取消" onPress={onClose} />
                <Button
                  colors={colors}
                  primary={resetMode !== "hard"}
                  danger={resetMode === "hard"}
                  label={`执行 ${resetMode.toUpperCase()} 重置`}
                  disabled={busy}
                  onPress={() => onReset(modal.ref, resetMode)}
                />
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Push Modal */}
      <Modal
        title="推送到远端 (Git Push)"
        icon={<Icon name="ArrowUp" size={16} color={colors.accent} />}
        open={modal.kind === "push"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          <Caption colors={colors}>当前分支：{currentBranch ?? "HEAD"}</Caption>
          {remotes.length > 0 ? (
            <View style={local.field}>
              <Text style={[uiStyles.label, { color: colors.foreground, fontWeight: "600" }]}>目标远端</Text>
              <View style={uiStyles.actions}>
                {remotes.map((r) => (
                  <Chip key={r} colors={colors} label={r} icon="Cloud" active={selectedRemote === r} onPress={() => setSelectedRemote(r)} />
                ))}
              </View>
            </View>
          ) : (
            <Notice colors={colors} tone="warning" title="当前仓库未配置远端 (remote)">
              请先通过终端使用 git remote add 添加远程仓库。
            </Notice>
          )}
          <View style={uiStyles.actions}>
            <Chip colors={colors} label="绑定上游 (-u)" active={flag1} onPress={() => setFlag1((v) => !v)} />
            <Chip
              colors={colors}
              label="安全强推 (--force-with-lease)"
              tone="warning"
              active={flag2}
              onPress={() => setFlag2((v) => !v)}
            />
            <Chip
              colors={colors}
              label="跳过 Hook (--no-verify)"
              icon="ShieldOff"
              tone="warning"
              active={flag3}
              onPress={() => setFlag3((v) => !v)}
            />
          </View>
          {flag2 ? (
            <Notice colors={colors} tone="warning" title="将使用 --force-with-lease 覆盖远端分支">
              仅在远端未被他人更新时允许覆盖，比 --force 更安全。
            </Notice>
          ) : null}
          <View style={local.footer}>
            <Button colors={colors} label="取消" onPress={onClose} />
            <Button
              colors={colors}
              primary={!flag2}
              warning={flag2}
              icon="ArrowUp"
              label={flag2 ? "安全强推" : "推送"}
              disabled={busy || remotes.length === 0}
              onPress={() => onPush({ remote: selectedRemote, setUpstream: flag1, forceWithLease: flag2, noVerify: flag3 })}
            />
          </View>
        </Modal.Content>
      </Modal>

      {/* Pull Modal */}
      <Modal
        title="拉取远端更新 (Git Pull)"
        icon={<Icon name="ArrowDown" size={16} color={colors.accent} />}
        open={modal.kind === "pull"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {remotes.length > 0 ? (
            <View style={local.field}>
              <Text style={[uiStyles.label, { color: colors.foreground, fontWeight: "600" }]}>远端来源</Text>
              <View style={uiStyles.actions}>
                {remotes.map((r) => (
                  <Chip key={r} colors={colors} label={r} icon="Cloud" active={selectedRemote === r} onPress={() => setSelectedRemote(r)} />
                ))}
              </View>
            </View>
          ) : null}
          <View style={uiStyles.actions}>
            <Chip colors={colors} label="拉取时使用变基 (--rebase)" active={flag1} onPress={() => setFlag1((v) => !v)} />
            <Chip
              colors={colors}
              label="跳过 Hook"
              icon="ShieldOff"
              tone="warning"
              active={flag3}
              onPress={() => setFlag3((v) => !v)}
            />
          </View>
          <View style={local.footer}>
            <Button colors={colors} label="取消" onPress={onClose} />
            <Button
              colors={colors}
              primary
              icon="ArrowDown"
              label={flag1 ? "Pull (--rebase)" : "拉取"}
              disabled={busy || remotes.length === 0}
              onPress={() => onPull({ remote: selectedRemote, rebase: flag1, noVerify: flag3 })}
            />
          </View>
        </Modal.Content>
      </Modal>

      {/* Merge Modal */}
      <Modal
        title="合并分支 (Git Merge)"
        icon={<Icon name="GitMerge" size={16} color={colors.accent} />}
        open={modal.kind === "merge"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          {modal.kind === "merge" ? (
            <>
              <View style={uiStyles.inline}>
                <Badge colors={colors} tone="accent" mono>{modal.sourceRef}</Badge>
                <Icon name="ArrowRight" size={14} color={colors.foregroundMuted} />
                <Badge colors={colors} tone="success" mono>{currentBranch ?? "HEAD"}</Badge>
              </View>
              <Caption colors={colors}>将 {modal.sourceRef} 的提交合并到当前分支 {currentBranch ?? "HEAD"}。</Caption>
              <View style={uiStyles.actions}>
                <Chip colors={colors} label="禁用快进 (--no-ff，保留合并节点)" active={flag1} onPress={() => setFlag1((v) => !v)} />
                <Chip
                  colors={colors}
                  label="跳过 Hook (--no-verify)"
                  icon="ShieldOff"
                  tone="warning"
                  active={flag3}
                  onPress={() => setFlag3((v) => !v)}
                />
              </View>
              <View style={local.footer}>
                <Button colors={colors} label="取消" onPress={onClose} />
                <Button
                  colors={colors}
                  primary
                  icon="GitMerge"
                  label="执行合并"
                  disabled={busy}
                  onPress={() => onMerge(modal.sourceRef, flag1, flag3)}
                />
              </View>
            </>
          ) : null}
        </Modal.Content>
      </Modal>

      {/* Compare Refs Modal */}
      <Modal
        title="比较分支或提交"
        icon={<Icon name="GitCompare" size={16} color={colors.accent} />}
        open={modal.kind === "compare"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          <ModalField colors={colors} label="基准引用 (Base)" value={text1} onChange={setText1} placeholder="如 main / HEAD~1" />
          <ModalField colors={colors} label="目标引用 (Target)" value={text2} onChange={setText2} placeholder="如 feature/xxx / HEAD" />
          {branchQuickPicks.length > 0 ? (
            <View style={local.field}>
              <Caption colors={colors}>快速填充基准分支：</Caption>
              <View style={uiStyles.actions}>
                {branchQuickPicks.map((name) => (
                  <Chip key={name} colors={colors} label={name} active={text1 === name} onPress={() => setText1(name)} />
                ))}
              </View>
            </View>
          ) : null}
          <View style={local.footer}>
            <Button colors={colors} label="取消" onPress={onClose} />
            <Button
              colors={colors}
              primary
              icon="GitCompare"
              label="开始比较"
              disabled={busy || !text1.trim() || !text2.trim()}
              onPress={() => onCompare(text1.trim(), text2.trim())}
            />
          </View>
        </Modal.Content>
      </Modal>

      {/* Save Stash Modal */}
      <Modal
        title="保存暂存 (Git Stash)"
        icon={<Icon name="Archive" size={16} color={colors.accent} />}
        open={modal.kind === "stash-save"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content>
          <ModalField
            colors={colors}
            label="暂存备注（可选）"
            value={text1}
            onChange={setText1}
            placeholder="例如：WIP 支付模块重构"
          />
          <View style={uiStyles.actions}>
            <Chip colors={colors} label="包含未跟踪文件 (-u)" icon="FilePlus" active={flag1} onPress={() => setFlag1((v) => !v)} />
          </View>
          <View style={local.footer}>
            <Button colors={colors} label="取消" onPress={onClose} />
            <Button
              colors={colors}
              primary
              icon="Archive"
              label="保存暂存"
              disabled={busy}
              onPress={() => onStashSave(text1.trim(), flag1)}
            />
          </View>
        </Modal.Content>
      </Modal>

      {/* Quick Branch Switcher Modal — natural height, zero wasted dead space */}
      <Modal
        title="快速切换分支"
        icon={<Icon name="GitBranch" size={16} color={colors.accent} />}
        open={modal.kind === "quick-branch"}
        onOpenChange={(open) => { if (!open) onClose(); }}
      >
        <Modal.Content contentContainerStyle={local.quickContent}>
          <View style={local.quickTop}>
            <SearchInput
              colors={colors}
              value={quickQuery}
              onChange={setQuickQuery}
              placeholder="输入分支名快速筛选…"
              label="筛选分支"
            />
            <Button
              colors={colors}
              small
              primary
              icon="GitBranchPlus"
              label="新建"
              onPress={onOpenNewBranch}
            />
          </View>
          <View style={local.quickList}>
            {visibleQuickMatches.map((b) => (
              <Pressable
                key={b.fullName}
                accessibilityRole="button"
                accessibilityLabel={`切换到 ${b.name}`}
                disabled={busy || b.current}
                onPress={() => onCheckoutBranch(b)}
                style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                  local.quickRow,
                  {
                    borderColor: b.current ? colors.accent : colors.border,
                    backgroundColor: b.current ? colors.surface2 : pressed || hovered ? colors.surface1 : colors.surface0,
                  },
                ]}
              >
                <Icon name={b.kind === "remote" ? "Cloud" : "GitBranch"} size={14} color={b.current ? colors.accent : colors.foregroundMuted} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <Text numberOfLines={1} style={[uiStyles.mono, { color: colors.foreground, fontWeight: b.current ? "700" : "500" }]}>
                    {b.name}
                  </Text>
                  <Caption colors={colors} numberOfLines={1}>{b.shortOid} · {b.subject}</Caption>
                </View>
                {b.current ? <Badge colors={colors} tone="accent">当前</Badge> : <Caption colors={colors}>检出</Caption>}
              </Pressable>
            ))}
            {hiddenQuickCount > 0 ? (
              <View style={local.quickMore}>
                <Button
                  colors={colors}
                  small
                  label={`显示更多（还有 ${hiddenQuickCount} 个分支）`}
                  onPress={() => setQuickLimit((n) => n + MAX_QUICK_BRANCH_ROWS)}
                />
              </View>
            ) : null}
            {quickMatches.length === 0 ? <Caption colors={colors}>没有匹配的分支。</Caption> : null}
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
});

const local = StyleSheet.create({
  field: { gap: 6 },
  inputWrap: { borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, height: 36, justifyContent: "center" },
  input: { fontSize: 13, padding: 0 },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 8 },
  pathList: { borderWidth: 1, borderRadius: 6, padding: 8, gap: 5, maxHeight: 180 },
  optionCard: { borderWidth: 1, borderRadius: 6, padding: 10, gap: 3 },
  quickContent: { padding: 16, gap: 10 },
  quickTop: { flexDirection: "row", alignItems: "center", gap: 8 },
  quickList: { gap: 6 },
  quickMore: { paddingTop: 4, alignItems: "center" },
  quickRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 6,
    borderWidth: 1,
  },
});
