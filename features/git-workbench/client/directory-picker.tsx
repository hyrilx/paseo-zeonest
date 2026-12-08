import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import * as rpc from "../shared/contracts";
import type { BrowseDirectoryResult, DirectoryStateResult, ProjectDirectoryEntry, RecentDirectoryEntry } from "../shared/contracts";
import { Badge, Button, Caption, Notice, Tab, Tabs, errorMessage, uiStyles, type Colors } from "./ui.tsx";

export type PickerTab = "projects" | "browse";

export function shortenHomePath(path: string, homePath?: string): string {
  if (!homePath) return path;
  if (path === homePath) return "~";
  if (path.startsWith(`${homePath}/`) || path.startsWith(`${homePath}\\`)) {
    return `~${path.slice(homePath.length)}`;
  }
  return path;
}

export function directoryBasename(path: string): string {
  const normalized = path.replace(/[/\\]+$/u, "");
  if (!normalized) return path;
  const idx = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return idx >= 0 ? normalized.slice(idx + 1) || path : normalized;
}

export const DirectorySelectorPill = memo(function DirectorySelectorPill({
  colors,
  directory,
  homePath,
  tight,
  disabled,
  onPress,
}: {
  colors: Colors;
  directory?: string;
  homePath?: string;
  tight?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const label = directory ? directoryBasename(directory) : "选择目录…";
  const shortPath = directory ? shortenHomePath(directory, homePath) : undefined;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={directory ? `当前目录 ${directory}，点击切换目录` : "选择 Git 工作目录"}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
        local.selectorPill,
        tight && local.selectorPillTight,
        {
          borderColor: directory ? colors.border : colors.accent,
          backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0,
          opacity: disabled ? 0.55 : 1,
        },
      ]}
    >
      <Icon name="FolderGit2" size={14} color={colors.accent} />
      <Text numberOfLines={1} style={[uiStyles.mono, local.selectorName, { color: colors.foreground }]}>
        {label}
      </Text>
      {!tight && shortPath && shortPath !== label ? (
        <Text numberOfLines={1} style={[uiStyles.mono, local.selectorPath, { color: colors.foregroundMuted }]}>
          {shortPath}
        </Text>
      ) : null}
      <Icon name="ChevronDown" size={12} color={colors.foregroundMuted} />
    </Pressable>
  );
});

export function DirectoryPickerModal({
  open,
  initialTab = "projects",
  colors,
  currentDirectory,
  state,
  loadingState,
  stateError,
  selecting,
  onRefreshState,
  onSelectDirectory,
  onClose,
}: {
  open: boolean;
  initialTab?: PickerTab;
  colors: Colors;
  currentDirectory?: string;
  state?: DirectoryStateResult;
  loadingState: boolean;
  stateError: string;
  selecting: boolean;
  onRefreshState(): void;
  onSelectDirectory(path: string): Promise<string | undefined>;
  onClose(): void;
}) {
  const browseRpc = useRpc(rpc.browseDirectoryRpc);
  const [tab, setTab] = useState<PickerTab>(initialTab);
  const [projectQuery, setProjectQuery] = useState("");
  const [browseQuery, setBrowseQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [pathDraft, setPathDraft] = useState("");
  const [browseData, setBrowseData] = useState<BrowseDirectoryResult>();
  const [browseLoading, setBrowseLoading] = useState(false);
  const [browseError, setBrowseError] = useState("");
  const [selectError, setSelectError] = useState("");
  const browseSeq = useRef(0);

  const loadBrowse = useCallback(
    async (targetPath?: string, hidden = showHidden) => {
      const seq = ++browseSeq.current;
      setBrowseLoading(true);
      setBrowseError("");
      try {
        const res = await browseRpc({ path: targetPath, showHidden: hidden });
        if (seq !== browseSeq.current) return;
        setBrowseData(res);
        setPathDraft(res.currentPath);
        setBrowseQuery("");
      } catch (err) {
        if (seq === browseSeq.current) {
          setBrowseError(errorMessage(err));
        }
      } finally {
        if (seq === browseSeq.current) {
          setBrowseLoading(false);
        }
      }
    },
    [browseRpc, showHidden],
  );

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setProjectQuery("");
    setBrowseQuery("");
    setSelectError("");
    setBrowseError("");
    if (initialTab === "browse") {
      void loadBrowse(currentDirectory || state?.lastDirectory || state?.homePath, showHidden);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open || tab !== "browse") return;
    const startPath = browseData?.currentPath || currentDirectory || state?.lastDirectory || state?.homePath;
    void loadBrowse(startPath, showHidden);
  }, [open, tab, showHidden]);

  const homePath = state?.homePath ?? browseData?.homePath;

  const filteredRecent = useMemo<RecentDirectoryEntry[]>(() => {
    const list = state?.recentDirectories ?? [];
    const q = projectQuery.trim().toLowerCase();
    if (!q) return list.slice(0, 6);
    return list.filter((item) => item.name.toLowerCase().includes(q) || item.path.toLowerCase().includes(q));
  }, [state?.recentDirectories, projectQuery]);

  const filteredProjects = useMemo<ProjectDirectoryEntry[]>(() => {
    const list = state?.projects ?? [];
    const q = projectQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (item) =>
        item.name.toLowerCase().includes(q) ||
        (item.projectName?.toLowerCase().includes(q) ?? false) ||
        item.path.toLowerCase().includes(q),
    );
  }, [state?.projects, projectQuery]);

  const filteredEntries = useMemo(() => {
    const list = browseData?.entries ?? [];
    const q = browseQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter((item) => item.name.toLowerCase().includes(q));
  }, [browseData?.entries, browseQuery]);

  const handleChoose = useCallback(
    async (targetPath: string) => {
      setSelectError("");
      const err = await onSelectDirectory(targetPath);
      if (err) setSelectError(err);
    },
    [onSelectDirectory],
  );

  const trimmedDraft = pathDraft.trim();
  const draftChanged = Boolean(trimmedDraft && browseData && trimmedDraft !== browseData.currentPath);
  const confirmTarget = draftChanged ? trimmedDraft : browseData?.currentPath ?? trimmedDraft;

  return (
    <Modal
      title="选择 Git 仓库目录"
      icon={<Icon name="FolderGit2" size={16} color={colors.accent} />}
      open={open}
      onOpenChange={(next) => { if (!next) onClose(); }}
    >
      <Modal.Content scrollable={false} style={local.modalFill} contentContainerStyle={local.modalBody}>
        {/* Tab Bar */}
        <View style={[local.modalHead, { borderColor: colors.border }]}>
          <Tabs label="目录选择方式">
            <Tab
              colors={colors}
              label="项目目录"
              count={state?.projects.length || undefined}
              active={tab === "projects"}
              onPress={() => { setSelectError(""); setTab("projects"); }}
            />
            <Tab
              colors={colors}
              label="系统路径"
              active={tab === "browse"}
              onPress={() => { setSelectError(""); setTab("browse"); }}
            />
          </Tabs>
          {tab === "projects" ? (
            <Button
              colors={colors}
              small
              icon="RefreshCw"
              iconOnly
              label="刷新项目列表"
              disabled={loadingState}
              onPress={onRefreshState}
            />
          ) : (
            <Button
              colors={colors}
              small
              icon={showHidden ? "Eye" : "EyeOff"}
              label="隐藏目录"
              active={showHidden}
              onPress={() => setShowHidden((v) => !v)}
            />
          )}
        </View>

        {selectError ? (
          <Notice colors={colors} tone="danger" title="无法打开所选目录">
            {selectError}
          </Notice>
        ) : null}

        {tab === "projects" ? (
          <View style={local.tabBody}>
            <View style={[local.searchBox, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
              <Icon name="Search" size={13} color={colors.foregroundMuted} />
              <TextInput
                value={projectQuery}
                onChangeText={setProjectQuery}
                placeholder="筛选项目名称、工作区或路径…"
                placeholderTextColor={colors.foregroundMuted}
                style={[local.searchInput, { color: colors.foreground }]}
              />
              {projectQuery ? (
                <Pressable accessibilityRole="button" accessibilityLabel="清除筛选" onPress={() => setProjectQuery("")}>
                  <Icon name="X" size={13} color={colors.foregroundMuted} />
                </Pressable>
              ) : null}
            </View>

            {stateError ? (
              <Notice colors={colors} tone="warning" title="获取项目列表失败" action={<Button colors={colors} small label="重试" onPress={onRefreshState} />}>
                {stateError}
              </Notice>
            ) : null}

            <ScrollView style={local.listScroll} contentContainerStyle={local.listContent}>
              {loadingState && !state ? (
                <View style={local.center}><Loading /></View>
              ) : (
                <>
                  {filteredRecent.length > 0 ? (
                    <View style={local.group}>
                      <Caption colors={colors}>最近使用</Caption>
                      {filteredRecent.map((item) => {
                        const active = currentDirectory === item.path;
                        return (
                          <Pressable
                            key={`recent:${item.path}`}
                            accessibilityRole="button"
                            accessibilityLabel={`选择最近目录 ${item.name}`}
                            disabled={selecting || !item.exists}
                            onPress={() => void handleChoose(item.path)}
                            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                              local.row,
                              {
                                borderColor: active ? colors.accent : colors.border,
                                backgroundColor: active ? colors.surface2 : pressed || hovered ? colors.surface2 : colors.surface0,
                                opacity: item.exists ? 1 : 0.55,
                              },
                            ]}
                          >
                            <Icon name={item.isGitRepo ? "FolderGit2" : "History"} size={14} color={active ? colors.accent : colors.foregroundMuted} />
                            <View style={local.rowMeta}>
                              <View style={uiStyles.inline}>
                                <Text numberOfLines={1} style={[uiStyles.label, local.rowTitle, { color: colors.foreground }]}>
                                  {item.name}
                                </Text>
                                {item.isGitRepo ? <Badge colors={colors} tone="accent">Git</Badge> : null}
                                {!item.exists ? <Badge colors={colors} tone="danger">不存在</Badge> : null}
                                {active ? <Badge colors={colors} tone="success">当前</Badge> : null}
                              </View>
                              <Text numberOfLines={1} style={[uiStyles.mono, local.rowPath, { color: colors.foregroundMuted }]}>
                                {shortenHomePath(item.path, homePath)}
                              </Text>
                            </View>
                          </Pressable>
                        );
                      })}
                    </View>
                  ) : null}

                  <View style={local.group}>
                    <Caption colors={colors}>已有项目与工作区</Caption>
                    {filteredProjects.length === 0 ? (
                      <View style={[local.emptyBox, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                        <Caption colors={colors}>
                          {projectQuery ? "没有匹配的项目或工作区。" : "当前宿主还没有已登记的项目目录。"}
                        </Caption>
                        <Button
                          colors={colors}
                          small
                          icon="FolderSearch"
                          label="切换到系统路径浏览"
                          onPress={() => setTab("browse")}
                        />
                      </View>
                    ) : (
                      filteredProjects.map((item) => {
                        const active = currentDirectory === item.path;
                        return (
                          <Pressable
                            key={`proj:${item.path}`}
                            accessibilityRole="button"
                            accessibilityLabel={`选择项目目录 ${item.name}`}
                            disabled={selecting || !item.exists}
                            onPress={() => void handleChoose(item.path)}
                            style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                              local.row,
                              {
                                borderColor: active ? colors.accent : colors.border,
                                backgroundColor: active ? colors.surface2 : pressed || hovered ? colors.surface2 : colors.surface0,
                                opacity: item.exists ? 1 : 0.55,
                              },
                            ]}
                          >
                            <Icon
                              name={item.kind === "workspace" ? "GitFork" : item.isGitRepo || item.projectKind === "git" ? "FolderGit2" : "Folder"}
                              size={15}
                              color={active ? colors.accent : colors.foregroundMuted}
                            />
                            <View style={local.rowMeta}>
                              <View style={uiStyles.inline}>
                                <Text numberOfLines={1} style={[uiStyles.label, local.rowTitle, { color: colors.foreground }]}>
                                  {item.name}
                                </Text>
                                <Badge colors={colors}>{item.kind === "workspace" ? "工作区" : "项目"}</Badge>
                                {item.isGitRepo ? <Badge colors={colors} tone="accent">Git</Badge> : null}
                                {item.projectName ? (
                                  <Text numberOfLines={1} style={[uiStyles.label, local.subTag, { color: colors.foregroundMuted }]}>
                                    {item.projectName}
                                  </Text>
                                ) : null}
                                {!item.exists ? <Badge colors={colors} tone="danger">不存在</Badge> : null}
                                {active ? <Badge colors={colors} tone="success">当前</Badge> : null}
                              </View>
                              <Text numberOfLines={1} style={[uiStyles.mono, local.rowPath, { color: colors.foregroundMuted }]}>
                                {shortenHomePath(item.path, homePath)}
                              </Text>
                            </View>
                          </Pressable>
                        );
                      })
                    )}
                  </View>
                </>
              )}
            </ScrollView>
          </View>
        ) : (
          <View style={local.tabBody}>
            {/* Direct Path Entry */}
            <View style={local.pathInputRow}>
              <View style={[local.searchBox, local.pathInputWrap, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                <Icon name="Terminal" size={13} color={colors.foregroundMuted} />
                <TextInput
                  value={pathDraft}
                  onChangeText={setPathDraft}
                  placeholder="输入绝对路径或 ~/路径，例如 ~/dev/repo"
                  placeholderTextColor={colors.foregroundMuted}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={() => { if (trimmedDraft) void loadBrowse(trimmedDraft, showHidden); }}
                  style={[uiStyles.mono, local.searchInput, { color: colors.foreground }]}
                />
              </View>
              <Button
                colors={colors}
                small
                label="前往"
                disabled={browseLoading || !trimmedDraft}
                onPress={() => void loadBrowse(trimmedDraft, showHidden)}
              />
            </View>

            {/* Quick Navigation & Filter */}
            <View style={local.navBar}>
              <Button
                colors={colors}
                small
                icon="Home"
                label="主目录"
                disabled={browseLoading}
                onPress={() => void loadBrowse(homePath, showHidden)}
              />
              <Button
                colors={colors}
                small
                icon="CornerLeftUp"
                label="上一级"
                disabled={browseLoading || !browseData?.parentPath}
                onPress={() => { if (browseData?.parentPath) void loadBrowse(browseData.parentPath, showHidden); }}
              />
              <View style={[local.searchBox, local.inlineFilter, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                <Icon name="Search" size={12} color={colors.foregroundMuted} />
                <TextInput
                  value={browseQuery}
                  onChangeText={setBrowseQuery}
                  placeholder="筛选当前目录…"
                  placeholderTextColor={colors.foregroundMuted}
                  style={[local.searchInput, { color: colors.foreground, fontSize: 12 }]}
                />
              </View>
            </View>

            {browseData?.breadcrumbs.length ? (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={local.crumbScroll} contentContainerStyle={local.crumbContent}>
                {browseData.breadcrumbs.map((crumb, idx) => {
                  const isLast = idx === browseData.breadcrumbs.length - 1;
                  return (
                    <View key={crumb.path} style={local.crumbItem}>
                      {idx > 0 ? <Icon name="ChevronRight" size={12} color={colors.foregroundMuted} /> : null}
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`跳转到 ${crumb.path}`}
                        disabled={isLast || browseLoading}
                        onPress={() => void loadBrowse(crumb.path, showHidden)}
                        style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                          local.crumbChip,
                          {
                            backgroundColor: isLast ? colors.surface2 : pressed || hovered ? colors.surface2 : "transparent",
                          },
                        ]}
                      >
                        <Text style={[uiStyles.mono, { fontSize: 11.5, color: isLast ? colors.foreground : colors.foregroundMuted, fontWeight: isLast ? "700" : "500" }]}>
                          {crumb.name}
                        </Text>
                      </Pressable>
                    </View>
                  );
                })}
              </ScrollView>
            ) : null}

            {browseError ? (
              <Notice colors={colors} tone="danger" title="无法浏览该路径">
                {browseError}
              </Notice>
            ) : null}

            <ScrollView style={local.listScroll} contentContainerStyle={local.listContent}>
              {browseLoading && !browseData ? (
                <View style={local.center}><Loading /></View>
              ) : filteredEntries.length === 0 ? (
                <View style={[local.emptyBox, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
                  <Caption colors={colors}>
                    {browseQuery ? "当前目录下没有匹配的子目录。" : "当前目录下没有可见子目录，可直接选择当前目录。"}
                  </Caption>
                </View>
              ) : (
                <>
                  {filteredEntries.map((entry) => {
                    const active = currentDirectory === entry.path;
                    return (
                      <View
                        key={entry.path}
                        style={[
                          local.browseRow,
                          {
                            borderColor: active ? colors.accent : colors.border,
                            backgroundColor: active ? colors.surface2 : colors.surface0,
                          },
                        ]}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`进入目录 ${entry.name}`}
                          disabled={browseLoading}
                          onPress={() => void loadBrowse(entry.path, showHidden)}
                          style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                            local.browseMain,
                            (pressed || hovered) && { backgroundColor: colors.surface2 },
                          ]}
                        >
                          <Icon
                            name={entry.isGitRepo ? "FolderGit2" : "Folder"}
                            size={14}
                            color={entry.isGitRepo || active ? colors.accent : colors.foregroundMuted}
                          />
                          <Text numberOfLines={1} style={[uiStyles.mono, local.browseName, { color: colors.foreground }]}>
                            {entry.name}
                          </Text>
                          {entry.isGitRepo ? <Badge colors={colors} tone="accent">Git</Badge> : null}
                          {active ? <Badge colors={colors} tone="success">当前</Badge> : null}
                        </Pressable>
                        <View style={local.browsePick}>
                          <Button
                            colors={colors}
                            small
                            label="选择"
                            disabled={selecting}
                            onPress={() => void handleChoose(entry.path)}
                          />
                        </View>
                      </View>
                    );
                  })}
                  {browseData?.truncated ? (
                    <Caption colors={colors}>目录项较多，仅展示前 300 个子目录，可在上方直接输入完整路径。</Caption>
                  ) : null}
                </>
              )}
            </ScrollView>

            {/* Footer */}
            <View style={[local.footer, { borderColor: colors.border }]}>
              <Text numberOfLines={1} style={[uiStyles.mono, local.footerPath, { color: colors.foregroundMuted }]}>
                {confirmTarget ? shortenHomePath(confirmTarget, homePath) : "未选择路径"}
              </Text>
              <View style={uiStyles.actions}>
                <Button colors={colors} small label="取消" onPress={onClose} />
                <Button
                  colors={colors}
                  small
                  primary
                  icon="Check"
                  label={draftChanged ? "选择输入路径" : "选择当前目录"}
                  disabled={selecting || !confirmTarget}
                  onPress={() => { if (confirmTarget) void handleChoose(confirmTarget); }}
                />
              </View>
            </View>
          </View>
        )}
      </Modal.Content>
    </Modal>
  );
}

export function DirectoryEmptyState({
  colors,
  tight,
  state,
  loadingState,
  stateError,
  missingDirectory,
  selecting,
  onSelectDirectory,
  onOpenPicker,
  onRefreshState,
}: {
  colors: Colors;
  tight: boolean;
  state?: DirectoryStateResult;
  loadingState: boolean;
  stateError: string;
  missingDirectory?: string;
  selecting: boolean;
  onSelectDirectory(path: string): Promise<string | undefined>;
  onOpenPicker(tab: PickerTab): void;
  onRefreshState(): void;
}) {
  const homePath = state?.homePath;
  const projects = (state?.projects ?? []).filter((p) => p.exists).slice(0, 6);
  const recent = (state?.recentDirectories ?? []).filter((r) => r.exists).slice(0, 4);

  return (
    <View style={[local.emptyScreen, { backgroundColor: colors.surface0 }]}>
      <View style={[local.emptyToolbar, tight && local.emptyToolbarTight, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
        <DirectorySelectorPill colors={colors} tight={tight} onPress={() => onOpenPicker("projects")} />
      </View>

      <ScrollView style={local.listScroll} contentContainerStyle={local.landingWrap}>
        <View style={[local.landingCard, { borderColor: colors.border, backgroundColor: colors.surface1 }]}>
          <View style={local.landingHead}>
            <View style={[local.landingIcon, { borderColor: colors.border, backgroundColor: colors.surface0 }]}>
              <Icon name="GitBranch" size={22} color={colors.accent} />
            </View>
            <View style={local.rowMeta}>
              <Text style={[uiStyles.label, local.landingTitle, { color: colors.foreground }]}>
                工作台：Git
              </Text>
              <Caption colors={colors}>
                选择已有项目目录或本地系统路径查看变更、差异、分支提交图与暂存；下次进入将自动恢复上次打开的路径。
              </Caption>
            </View>
          </View>

          {missingDirectory ? (
            <Notice colors={colors} tone="warning" title="上次打开的目录已不存在">
              {missingDirectory}
            </Notice>
          ) : null}

          {stateError ? (
            <Notice colors={colors} tone="danger" title="读取目录列表失败" action={<Button colors={colors} small label="重试" onPress={onRefreshState} />}>
              {stateError}
            </Notice>
          ) : null}

          <View style={uiStyles.actions}>
            <Button colors={colors} primary icon="FolderSearch" label="浏览系统路径" onPress={() => onOpenPicker("browse")} />
            <Button colors={colors} icon="FolderGit2" label="全部项目目录" onPress={() => onOpenPicker("projects")} />
          </View>

          {loadingState && !state ? (
            <View style={local.center}><Loading /></View>
          ) : (
            <>
              {recent.length > 0 ? (
                <View style={local.group}>
                  <Caption colors={colors}>最近打开</Caption>
                  {recent.map((item) => (
                    <Pressable
                      key={`landing-recent:${item.path}`}
                      accessibilityRole="button"
                      disabled={selecting}
                      onPress={() => void onSelectDirectory(item.path)}
                      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                        local.row,
                        { borderColor: colors.border, backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0 },
                      ]}
                    >
                      <Icon name={item.isGitRepo ? "FolderGit2" : "History"} size={14} color={item.isGitRepo ? colors.accent : colors.foregroundMuted} />
                      <View style={local.rowMeta}>
                        <View style={uiStyles.inline}>
                          <Text numberOfLines={1} style={[uiStyles.label, local.rowTitle, { color: colors.foreground }]}>{item.name}</Text>
                          {item.isGitRepo ? <Badge colors={colors} tone="accent">Git</Badge> : null}
                        </View>
                        <Text numberOfLines={1} style={[uiStyles.mono, local.rowPath, { color: colors.foregroundMuted }]}>{shortenHomePath(item.path, homePath)}</Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              ) : null}

              {projects.length > 0 ? (
                <View style={local.group}>
                  <Caption colors={colors}>已有项目</Caption>
                  {projects.map((item) => (
                    <Pressable
                      key={`landing-proj:${item.path}`}
                      accessibilityRole="button"
                      disabled={selecting}
                      onPress={() => void onSelectDirectory(item.path)}
                      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => [
                        local.row,
                        { borderColor: colors.border, backgroundColor: pressed || hovered ? colors.surface2 : colors.surface0 },
                      ]}
                    >
                      <Icon name={item.kind === "workspace" ? "GitFork" : "FolderGit2"} size={14} color={colors.accent} />
                      <View style={local.rowMeta}>
                        <View style={uiStyles.inline}>
                          <Text numberOfLines={1} style={[uiStyles.label, local.rowTitle, { color: colors.foreground }]}>{item.name}</Text>
                          <Badge colors={colors}>{item.kind === "workspace" ? "工作区" : "项目"}</Badge>
                          {item.isGitRepo ? <Badge colors={colors} tone="accent">Git</Badge> : null}
                        </View>
                        <Text numberOfLines={1} style={[uiStyles.mono, local.rowPath, { color: colors.foregroundMuted }]}>{shortenHomePath(item.path, homePath)}</Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

const local = StyleSheet.create({
  selectorPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    borderWidth: 1,
    borderRadius: 6,
    height: 30,
    paddingHorizontal: 9,
    maxWidth: 300,
    minWidth: 0,
    flexShrink: 1,
    overflow: "hidden",
  },
  selectorPillTight: { maxWidth: 148, paddingHorizontal: 7, gap: 5 },
  selectorName: { fontSize: 12.5, fontWeight: "700", flexShrink: 1, minWidth: 0 },
  selectorPath: { fontSize: 11, flexShrink: 2, minWidth: 0 },
  modalFill: { flex: 1, minHeight: 0 },
  modalBody: { flex: 1, minHeight: 360, padding: 14, gap: 10 },
  modalHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingBottom: 8, borderBottomWidth: 1 },
  tabBody: { flex: 1, minHeight: 0, gap: 8 },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 6, borderWidth: 1, borderRadius: 6, paddingHorizontal: 9, height: 34 },
  searchInput: { flex: 1, minWidth: 0, fontSize: 13, paddingVertical: 0 },
  pathInputRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  pathInputWrap: { flex: 1 },
  navBar: { flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 },
  inlineFilter: { flex: 1, minWidth: 120, height: 30 },
  crumbScroll: { flexGrow: 0, maxHeight: 30 },
  crumbContent: { flexDirection: "row", alignItems: "center", gap: 2, paddingVertical: 2 },
  crumbItem: { flexDirection: "row", alignItems: "center", gap: 2 },
  crumbChip: { paddingHorizontal: 6, paddingVertical: 3, borderRadius: 4 },
  listScroll: { flex: 1, minHeight: 0 },
  listContent: { gap: 6, paddingBottom: 6 },
  group: { gap: 6, marginTop: 4 },
  row: { flexDirection: "row", alignItems: "center", gap: 10, borderWidth: 1, borderRadius: 7, paddingHorizontal: 10, paddingVertical: 8 },
  rowMeta: { flex: 1, minWidth: 0, gap: 2 },
  rowTitle: { fontSize: 13, fontWeight: "600", flexShrink: 1 },
  subTag: { fontSize: 11.5, flexShrink: 1 },
  rowPath: { fontSize: 11.5 },
  browseRow: { flexDirection: "row", alignItems: "center", borderWidth: 1, borderRadius: 7, overflow: "hidden" },
  browseMain: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 10, paddingVertical: 8 },
  browseName: { flex: 1, minWidth: 0, fontSize: 12.5, fontWeight: "600" },
  browsePick: { paddingRight: 6 },
  emptyBox: { borderWidth: 1, borderRadius: 7, padding: 14, alignItems: "center", gap: 8 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10, paddingTop: 10, borderTopWidth: 1, flexWrap: "wrap" },
  footerPath: { flex: 1, minWidth: 120, fontSize: 11.5 },
  center: { padding: 24, alignItems: "center", justifyContent: "center" },
  emptyScreen: { flex: 1, minHeight: 0 },
  emptyToolbar: { flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 10, paddingVertical: 6, minHeight: 46, borderBottomWidth: 1 },
  emptyToolbarTight: { paddingHorizontal: 6 },
  landingWrap: { padding: 20, alignItems: "center" },
  landingCard: { width: "100%", maxWidth: 620, borderWidth: 1, borderRadius: 10, padding: 20, gap: 14 },
  landingHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  landingIcon: { width: 42, height: 42, borderRadius: 9, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  landingTitle: { fontSize: 16, fontWeight: "700" },
});
