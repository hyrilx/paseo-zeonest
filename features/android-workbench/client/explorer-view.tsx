import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, Icon, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import {
  explorerDeleteRpc,
  explorerDownloadBytesRpc,
  explorerDownloadToHostRpc,
  explorerListDebuggableRpc,
  explorerListRpc,
  explorerMkdirRpc,
  explorerPreviewRpc,
  explorerRenameRpc,
  explorerUploadBytesRpc,
  explorerUploadFromHostRpc,
  hostBrowseRpc,
  type ExplorerEntry,
  type ExplorerPreviewResult,
  type HostBrowseResult,
} from "../shared/contracts";
import {
  ActionButton,
  canUseBrowserFileIO,
  Chip,
  EmptyCard,
  errorMessage,
  formatBytes,
  MONO_FONT,
  NoticeBanner,
  pickBrowserFiles,
  StatusBadge,
  triggerBrowserDownloadBase64,
  type Colors,
} from "./ui";

function entryIconName(entry: ExplorerEntry): string {
  if (entry.kind === "directory") return "Folder";
  if (entry.kind === "symlink") return "FolderSymlink";
  const lower = entry.name.toLowerCase();
  if (/\.(png|jpg|jpeg|webp|gif|bmp|svg)$/u.test(lower)) return "Image";
  if (/\.(json|xml|kt|java|ts|tsx|js|py|sh|yaml|yml|toml|gradle|md|txt|log)$/u.test(lower)) return "FileCode";
  if (/\.(apk|zip|tar|gz)$/u.test(lower)) return "Archive";
  return "File";
}

function parentPathOf(path: string, runAsPackage?: string): string | null {
  if (runAsPackage) {
    if (path === "." || !path) return null;
    const idx = path.lastIndexOf("/");
    return idx <= 0 ? "." : path.slice(0, idx);
  }
  if (path === "/" || !path) return null;
  const trimmed = path.endsWith("/") && path.length > 1 ? path.slice(0, -1) : path;
  const idx = trimmed.lastIndexOf("/");
  return idx <= 0 ? "/" : trimmed.slice(0, idx);
}

function buildBreadcrumbs(path: string, runAsPackage?: string): Array<{ label: string; path: string }> {
  if (runAsPackage) {
    const out = [{ label: `run-as:${runAsPackage}`, path: "." }];
    if (path === "." || !path) return out;
    const parts = path.split("/").filter(Boolean);
    let acc = "";
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      out.push({ label: part, path: acc });
    }
    return out;
  }
  const out = [{ label: "/", path: "/" }];
  const parts = path.split("/").filter(Boolean);
  let acc = "";
  for (const part of parts) {
    acc = `${acc}/${part}`;
    out.push({ label: part, path: acc });
  }
  return out;
}

const PreviewInspector = memo(function PreviewInspector({
  colors,
  preview,
  loading,
  error,
  onDownloadBrowser,
  onDownloadHost,
  onClose,
}: {
  colors: Colors;
  preview: ExplorerPreviewResult | null;
  loading: boolean;
  error: string;
  onDownloadBrowser(path: string): void;
  onDownloadHost(path: string): void;
  onClose(): void;
}) {
  const toast = useToast();
  const [prettyJson, setPrettyJson] = useState(true);
  const [wrapText, setWrapText] = useState(true);

  const formattedText = useMemo(() => {
    if (!preview || preview.previewKind !== "text" || !preview.text) return "";
    if (prettyJson && (preview.mimeType === "application/json" || preview.name.toLowerCase().endsWith(".json"))) {
      try {
        return JSON.stringify(JSON.parse(preview.text), null, 2);
      } catch {
        return preview.text;
      }
    }
    return preview.text;
  }, [preview, prettyJson]);

  if (loading) {
    return (
      <View style={styles.previewCenter}>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>正在读取文件预览…</Text>
      </View>
    );
  }

  if (error) {
    return (
      <View style={{ padding: 12 }}>
        <NoticeBanner colors={colors} tone="danger" message={error} />
      </View>
    );
  }

  if (!preview) {
    return (
      <EmptyCard
        colors={colors}
        icon="Eye"
        title="点击文件即可预览"
        description="支持文本、代码、JSON（可格式化）、XML、图片及二进制十六进制转储预览。"
      />
    );
  }

  const isJson = preview.mimeType === "application/json" || preview.name.toLowerCase().endsWith(".json");

  return (
    <View style={styles.previewRoot}>
      <View style={[styles.previewHeader, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.previewTitleWrap}>
          <Text numberOfLines={1} style={[styles.previewTitle, { color: colors.foreground }]}>
            {preview.name}
          </Text>
          <Text numberOfLines={1} style={[styles.previewMeta, { color: colors.foregroundMuted }]}>
            {formatBytes(preview.size)} · {preview.mimeType}
            {preview.lineCount === undefined ? "" : ` · ${preview.lineCount} 行`}
          </Text>
        </View>
        <View style={styles.previewActions}>
          {preview.previewKind === "text" && isJson ? (
            <ActionButton
              colors={colors}
              small
              label="JSON美化"
              active={prettyJson}
              onPress={() => setPrettyJson((v) => !v)}
            />
          ) : null}
          {preview.previewKind === "text" ? (
            <>
              <ActionButton
                colors={colors}
                small
                icon="WrapText"
                active={wrapText}
                title="自动折行"
                onPress={() => setWrapText((v) => !v)}
              />
              <ActionButton
                colors={colors}
                small
                icon="Copy"
                title="复制文本"
                onPress={() => {
                  void copyText(formattedText).then(() => toast.show("已复制文件内容", { variant: "success" }));
                }}
              />
            </>
          ) : null}
          {canUseBrowserFileIO() ? (
            <ActionButton
              colors={colors}
              small
              icon="Download"
              label="下载"
              onPress={() => onDownloadBrowser(preview.path)}
            />
          ) : null}
          <ActionButton
            colors={colors}
            small
            icon="FolderDown"
            title="导出到宿主目录"
            onPress={() => onDownloadHost(preview.path)}
          />
          <ActionButton colors={colors} small icon="X" onPress={onClose} />
        </View>
      </View>

      {preview.warning ? (
        <View style={{ padding: 8 }}>
          <NoticeBanner colors={colors} tone="warning" message={preview.warning} />
        </View>
      ) : null}

      <ScrollView style={[styles.previewBody, { backgroundColor: colors.surface0 }]} contentContainerStyle={styles.previewBodyContent}>
        {preview.previewKind === "image" && preview.base64 ? (
          <View style={[styles.imageFrame, { backgroundColor: colors.surface1, borderColor: colors.border }]}>
            <Image
              source={{ uri: `data:${preview.mimeType};base64,${preview.base64}` }}
              style={styles.previewImage}
              resizeMode="contain"
            />
          </View>
        ) : null}

        {preview.previewKind === "text" ? (
          <Text
            selectable
            numberOfLines={wrapText ? undefined : undefined}
            style={[styles.previewMono, { color: colors.foreground }]}
          >
            {formattedText || "(空文件)"}
          </Text>
        ) : null}

        {preview.previewKind === "hex" && preview.hexLines ? (
          <View style={{ gap: 2 }}>
            <Text style={[styles.hexHeading, { color: colors.foregroundMuted }]}>
              OFFSET    00 01 02 03 04 05 06 07  08 09 0A 0B 0C 0D 0E 0F  |ASCII|
            </Text>
            <Text selectable style={[styles.previewMono, { color: colors.foreground }]}>
              {preview.hexLines.join("\n")}
            </Text>
          </View>
        ) : null}

        {preview.previewKind === "unsupported" ? (
          <View style={{ padding: 16, alignItems: "center", gap: 8 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              无法直接预览该文件，请点击上方按钮下载到本地或导出到宿主目录。
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
});

export interface ExplorerViewProps {
  serial: string;
  colors: Colors;
  compact: boolean;
  showHidden: boolean;
  bookmarks: readonly string[];
  onToggleHidden(next: boolean): void;
}

export function ExplorerView({
  serial,
  colors,
  compact,
  showHidden,
  bookmarks,
  onToggleHidden,
}: ExplorerViewProps) {
  const toast = useToast();
  const listDir = useRpc(explorerListRpc);
  const listDebuggable = useRpc(explorerListDebuggableRpc);
  const previewFile = useRpc(explorerPreviewRpc);
  const uploadBytes = useRpc(explorerUploadBytesRpc);
  const uploadFromHost = useRpc(explorerUploadFromHostRpc);
  const downloadBytes = useRpc(explorerDownloadBytesRpc);
  const downloadToHost = useRpc(explorerDownloadToHostRpc);
  const mkdir = useRpc(explorerMkdirRpc);
  const rename = useRpc(explorerRenameRpc);
  const delPaths = useRpc(explorerDeleteRpc);
  const browseHost = useRpc(hostBrowseRpc);

  const [currentPath, setCurrentPath] = useState("/sdcard");
  const [pathDraft, setPathDraft] = useState("/sdcard");
  const [runAsPackage, setRunAsPackage] = useState<string | undefined>(undefined);
  const [debuggablePkgs, setDebuggablePkgs] = useState<string[]>([]);
  const [entries, setEntries] = useState<ExplorerEntry[]>([]);
  const [dirWarning, setDirWarning] = useState("");
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState("");
  const [filterText, setFilterText] = useState("");
  const [busyMessage, setBusyMessage] = useState("");

  // Preview state
  const [preview, setPreview] = useState<ExplorerPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [compactPreviewOpen, setCompactPreviewOpen] = useState(false);

  // Modals
  const [sandboxModalOpen, setSandboxModalOpen] = useState(false);
  const [mkdirModalOpen, setMkdirModalOpen] = useState(false);
  const [mkdirName, setMkdirName] = useState("");
  const [renameTarget, setRenameTarget] = useState<ExplorerEntry | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ExplorerEntry | null>(null);

  // Host browser modal (upload from host / download to host)
  const [hostModalMode, setHostModalMode] = useState<"upload" | "download" | null>(null);
  const [hostDownloadRemotePath, setHostDownloadRemotePath] = useState("");
  const [hostState, setHostState] = useState<HostBrowseResult | null>(null);
  const [hostLoading, setHostLoading] = useState(false);
  const [hostError, setHostError] = useState("");
  const [hostPathInput, setHostPathInput] = useState("");

  const loadSeq = useRef(0);

  const loadDirectory = useCallback(
    async (targetPath: string, pkg: string | undefined) => {
      const seq = ++loadSeq.current;
      setLoading(true);
      setListError("");
      setDirWarning("");
      try {
        const res = await listDir({
          serial,
          path: targetPath,
          runAsPackage: pkg,
          showHidden,
        });
        if (seq !== loadSeq.current) return;
        setCurrentPath(res.path);
        setPathDraft(res.path);
        setEntries(res.entries);
        setDirWarning(res.warning || "");
      } catch (err) {
        if (seq === loadSeq.current) {
          setListError(errorMessage(err));
          setEntries([]);
        }
      } finally {
        if (seq === loadSeq.current) setLoading(false);
      }
    },
    [listDir, serial, showHidden],
  );

  useEffect(() => {
    setPreview(null);
    setPreviewError("");
    void loadDirectory(currentPath, runAsPackage);
  }, [serial, showHidden]);

  const navigateTo = useCallback(
    (nextPath: string, pkg: string | undefined = runAsPackage) => {
      setRunAsPackage(pkg);
      setFilterText("");
      void loadDirectory(nextPath, pkg);
    },
    [loadDirectory, runAsPackage],
  );

  const openPreview = useCallback(
    async (entry: ExplorerEntry) => {
      setPreviewLoading(true);
      setPreviewError("");
      if (compact) setCompactPreviewOpen(true);
      try {
        const res = await previewFile({
          serial,
          path: entry.path,
          runAsPackage,
        });
        setPreview(res);
      } catch (err) {
        setPreview(null);
        setPreviewError(errorMessage(err));
      } finally {
        setPreviewLoading(false);
      }
    },
    [previewFile, serial, runAsPackage, compact],
  );

  const handleBrowserUpload = useCallback(async () => {
    try {
      const picked = await pickBrowserFiles();
      if (picked.length === 0) return;
      setBusyMessage(`正在上传 ${picked.length} 个文件…`);
      for (const file of picked) {
        await uploadBytes({
          serial,
          remoteDir: currentPath,
          fileName: file.name,
          base64: file.base64,
          runAsPackage,
        });
      }
      toast.show(`已上传 ${picked.length} 个文件到 ${currentPath}`, { variant: "success" });
      await loadDirectory(currentPath, runAsPackage);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyMessage("");
    }
  }, [uploadBytes, serial, currentPath, runAsPackage, toast, loadDirectory]);

  const handleBrowserDownload = useCallback(
    async (remotePath: string) => {
      setBusyMessage("正在从设备拉取文件…");
      try {
        const res = await downloadBytes({ serial, remotePath, runAsPackage });
        if (triggerBrowserDownloadBase64(res.fileName, res.mimeType, res.base64)) {
          toast.show(`已开始下载 ${res.fileName}（${formatBytes(res.size)}）`, { variant: "success" });
        } else {
          toast.error("当前客户端环境不支持浏览器下载，请使用「导出到宿主目录」。");
        }
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setBusyMessage("");
      }
    },
    [downloadBytes, serial, runAsPackage, toast],
  );

  const openHostModal = useCallback(
    async (mode: "upload" | "download", remotePath = "") => {
      setHostModalMode(mode);
      setHostDownloadRemotePath(remotePath);
      setHostLoading(true);
      setHostError("");
      try {
        const res = await browseHost({ path: hostState?.path });
        setHostState(res);
        setHostPathInput(res.path);
      } catch (err) {
        setHostError(errorMessage(err));
      } finally {
        setHostLoading(false);
      }
    },
    [browseHost, hostState?.path],
  );

  const navigateHostDir = useCallback(
    async (target: string) => {
      setHostLoading(true);
      setHostError("");
      try {
        const res = await browseHost({ path: target });
        setHostState(res);
        setHostPathInput(res.path);
      } catch (err) {
        setHostError(errorMessage(err));
      } finally {
        setHostLoading(false);
      }
    },
    [browseHost],
  );

  const handleConfirmHostUpload = useCallback(
    async (hostFilePath: string) => {
      setHostModalMode(null);
      setBusyMessage("正在从宿主推送文件到设备…");
      try {
        const res = await uploadFromHost({
          serial,
          remoteDir: currentPath,
          hostPath: hostFilePath,
          runAsPackage,
        });
        toast.show(`已上传至 ${res.remotePath}（${formatBytes(res.size)}）`, { variant: "success" });
        await loadDirectory(currentPath, runAsPackage);
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setBusyMessage("");
      }
    },
    [uploadFromHost, serial, currentPath, runAsPackage, toast, loadDirectory],
  );

  const handleConfirmHostDownload = useCallback(
    async (hostDirPath: string) => {
      const targetRemote = hostDownloadRemotePath;
      setHostModalMode(null);
      setBusyMessage("正在导出设备文件到宿主目录…");
      try {
        const res = await downloadToHost({
          serial,
          remotePath: targetRemote,
          hostDir: hostDirPath,
          runAsPackage,
        });
        toast.show(`已导出至 ${res.hostPath}（${formatBytes(res.size)}）`, { variant: "success" });
      } catch (err) {
        toast.error(errorMessage(err));
      } finally {
        setBusyMessage("");
      }
    },
    [downloadToHost, hostDownloadRemotePath, serial, runAsPackage, toast],
  );

  const handleMkdir = useCallback(async () => {
    const name = mkdirName.trim();
    if (!name) return;
    setMkdirModalOpen(false);
    setBusyMessage("正在创建目录…");
    try {
      await mkdir({ serial, parentDir: currentPath, name, runAsPackage });
      setMkdirName("");
      toast.show(`已创建目录 ${name}`, { variant: "success" });
      await loadDirectory(currentPath, runAsPackage);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyMessage("");
    }
  }, [mkdir, mkdirName, serial, currentPath, runAsPackage, toast, loadDirectory]);

  const handleRename = useCallback(async () => {
    if (!renameTarget) return;
    const nextName = renameDraft.trim();
    if (!nextName || nextName === renameTarget.name) {
      setRenameTarget(null);
      return;
    }
    const parent = parentPathOf(renameTarget.path, runAsPackage);
    let nextPath: string;
    if (runAsPackage) {
      nextPath = !parent || parent === "." ? nextName : `${parent}/${nextName}`;
    } else {
      nextPath = !parent || parent === "/" ? `/${nextName}` : `${parent}/${nextName}`;
    }
    setRenameTarget(null);
    setBusyMessage("正在重命名…");
    try {
      await rename({ serial, fromPath: renameTarget.path, toPath: nextPath, runAsPackage });
      toast.show(`已重命名为 ${nextName}`, { variant: "success" });
      await loadDirectory(currentPath, runAsPackage);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyMessage("");
    }
  }, [rename, renameTarget, renameDraft, runAsPackage, serial, currentPath, toast, loadDirectory]);

  const handleDelete = useCallback(async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setBusyMessage("正在删除…");
    try {
      await delPaths({ serial, paths: [target.path], runAsPackage });
      if (preview?.path === target.path) setPreview(null);
      toast.show(`已删除 ${target.name}`, { variant: "success" });
      await loadDirectory(currentPath, runAsPackage);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusyMessage("");
    }
  }, [delPaths, deleteTarget, serial, runAsPackage, preview?.path, toast, currentPath, loadDirectory]);

  const handleOpenSandboxModal = useCallback(async () => {
    setSandboxModalOpen(true);
    try {
      const res = await listDebuggable({ serial });
      setDebuggablePkgs(res.packages);
    } catch {
      setDebuggablePkgs([]);
    }
  }, [listDebuggable, serial]);

  const filteredEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, filterText]);

  const breadcrumbs = useMemo(() => buildBreadcrumbs(currentPath, runAsPackage), [currentPath, runAsPackage]);
  const parentPath = parentPathOf(currentPath, runAsPackage);

  return (
    <View style={styles.root}>
      {/* Row 1: Bookmarks & App Sandbox + Path Jump */}
      <View style={[styles.toolbar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <View style={styles.cluster}>
          <Chip
            colors={colors}
            small
            icon="Box"
            active={Boolean(runAsPackage)}
            label={runAsPackage ? `沙箱: ${runAsPackage}` : "应用沙箱 (run-as)"}
            onPress={() => void handleOpenSandboxModal()}
          />
          {compact
            ? null
            : bookmarks.map((bm) => (
                <Chip
                  key={bm}
                  colors={colors}
                  small
                  label={bm}
                  active={!runAsPackage && currentPath === bm}
                  onPress={() => navigateTo(bm, undefined)}
                />
              ))}
        </View>
        <View style={styles.cluster}>
          {canUseBrowserFileIO() ? (
            <ActionButton
              colors={colors}
              small
              primary
              icon="Upload"
              label={compact ? "上传" : "上传文件"}
              disabled={Boolean(busyMessage)}
              onPress={() => void handleBrowserUpload()}
            />
          ) : null}
          <ActionButton
            colors={colors}
            small
            icon="FolderUp"
            label={compact ? undefined : "宿主上传"}
            title="从 Paseo 宿主磁盘上传文件"
            disabled={Boolean(busyMessage)}
            onPress={() => void openHostModal("upload")}
          />
          <ActionButton
            colors={colors}
            small
            icon="FolderPlus"
            title="新建文件夹"
            disabled={Boolean(busyMessage)}
            onPress={() => {
              setMkdirName("");
              setMkdirModalOpen(true);
            }}
          />
          <ActionButton
            colors={colors}
            small
            icon={showHidden ? "Eye" : "EyeOff"}
            active={showHidden}
            title="显示/隐藏点文件"
            onPress={() => onToggleHidden(!showHidden)}
          />
          <ActionButton
            colors={colors}
            small
            icon="RefreshCw"
            title="刷新当前目录"
            onPress={() => void loadDirectory(currentPath, runAsPackage)}
          />
        </View>
      </View>

      {/* Row 2: Up + Direct Path Input + Directory Filter */}
      <View style={[styles.toolbar, { backgroundColor: colors.surface1, borderBottomColor: colors.border }]}>
        <ActionButton
          colors={colors}
          small
          icon="ArrowUp"
          title="上级目录"
          disabled={!parentPath}
          onPress={() => {
            if (parentPath) navigateTo(parentPath);
          }}
        />
        <View style={[styles.pathInputBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
          <TextInput
            value={pathDraft}
            onChangeText={setPathDraft}
            onSubmitEditing={() => navigateTo(pathDraft)}
            placeholder="/sdcard"
            placeholderTextColor={colors.foregroundMuted}
            style={[styles.pathInput, { color: colors.foreground }]}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ActionButton colors={colors} small icon="CornerDownLeft" title="跳转路径" onPress={() => navigateTo(pathDraft)} />
        </View>
        <View style={[styles.filterInputBox, { backgroundColor: colors.surface0, borderColor: colors.border }]}>
          <Icon name="Search" size={12} color={colors.foregroundMuted} />
          <TextInput
            value={filterText}
            onChangeText={setFilterText}
            placeholder="过滤当前目录…"
            placeholderTextColor={colors.foregroundMuted}
            style={[styles.filterInput, { color: colors.foreground }]}
            autoCapitalize="none"
            autoCorrect={false}
          />
        </View>
      </View>

      {/* Breadcrumbs */}
      <View style={[styles.breadcrumbRow, { backgroundColor: colors.surface0, borderBottomColor: colors.border }]}>
        {breadcrumbs.map((crumb, idx) => (
          <View key={`${crumb.path}-${idx}`} style={styles.crumbItem}>
            {idx > 0 && breadcrumbs[idx - 1]?.label !== "/" ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>/</Text>
            ) : null}
            <Pressable onPress={() => navigateTo(crumb.path)}>
              <Text
                style={[
                  styles.crumbText,
                  {
                    color: idx === breadcrumbs.length - 1 ? colors.foreground : colors.accent,
                    fontWeight: idx === breadcrumbs.length - 1 ? "600" : "500",
                  },
                ]}
              >
                {crumb.label}
              </Text>
            </Pressable>
          </View>
        ))}
        {busyMessage ? (
          <View style={{ marginLeft: "auto" }}>
            <StatusBadge colors={colors} tone="accent" label={busyMessage} />
          </View>
        ) : null}
      </View>

      {listError ? (
        <View style={styles.bannerWrap}>
          <NoticeBanner colors={colors} tone="danger" message={listError} />
        </View>
      ) : null}
      {dirWarning ? (
        <View style={styles.bannerWrap}>
          <NoticeBanner colors={colors} tone="warning" message={dirWarning} />
        </View>
      ) : null}

      {/* Main Split: File List + Preview Inspector */}
      <View style={styles.splitBody}>
        <View style={[styles.listPane, { borderRightColor: colors.border, borderRightWidth: compact ? 0 : 1 }]}>
          {loading ? (
            <View style={styles.previewCenter}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>正在读取设备目录…</Text>
            </View>
          ) : null}
          {!loading && filteredEntries.length === 0 ? (
            <EmptyCard
              colors={colors}
              icon="FolderOpen"
              title="当前目录为空"
              description={filterText ? "没有匹配过滤词的条目。" : "可上传文件或点击右上角新建文件夹。"}
            />
          ) : null}
          {!loading && filteredEntries.length > 0 ? (
            <ScrollView style={styles.listScroll}>
              {filteredEntries.map((entry) => {
                const isSelected = preview?.path === entry.path;
                const isNavigable = entry.kind === "directory" || entry.kind === "symlink";
                return (
                  <Pressable
                    key={entry.path}
                    onPress={() => {
                      if (isNavigable) navigateTo(entry.path);
                      else void openPreview(entry);
                    }}
                    style={[
                      styles.entryRow,
                      {
                        borderBottomColor: colors.border,
                        backgroundColor: isSelected ? `${colors.accent}18` : "transparent",
                      },
                    ]}
                  >
                    <Icon
                      name={entryIconName(entry)}
                      size={15}
                      color={isNavigable ? colors.accent : colors.foregroundMuted}
                    />
                    <View style={styles.entryMain}>
                      <View style={styles.entryNameRow}>
                        <Text numberOfLines={1} style={[styles.entryName, { color: colors.foreground }]}>
                          {entry.name}
                        </Text>
                        {entry.symlinkTarget ? (
                          <Text numberOfLines={1} style={[styles.symlinkText, { color: colors.foregroundMuted }]}>
                            → {entry.symlinkTarget}
                          </Text>
                        ) : null}
                      </View>
                      <Text numberOfLines={1} style={[styles.entryMeta, { color: colors.foregroundMuted }]}>
                        {entry.permissions}
                        {entry.kind === "file" ? ` · ${formatBytes(entry.size)}` : ""}
                        {entry.modifiedAt ? ` · ${entry.modifiedAt}` : ""}
                      </Text>
                    </View>

                    <View style={styles.entryActions}>
                      {entry.kind === "file" ? (
                        <>
                          <ActionButton
                            colors={colors}
                            small
                            icon="Eye"
                            title="预览"
                            onPress={() => void openPreview(entry)}
                          />
                          {canUseBrowserFileIO() ? (
                            <ActionButton
                              colors={colors}
                              small
                              icon="Download"
                              title="浏览器下载"
                              onPress={() => void handleBrowserDownload(entry.path)}
                            />
                          ) : null}
                          <ActionButton
                            colors={colors}
                            small
                            icon="FolderDown"
                            title="导出到宿主目录"
                            onPress={() => void openHostModal("download", entry.path)}
                          />
                        </>
                      ) : null}
                      <ActionButton
                        colors={colors}
                        small
                        icon="Pencil"
                        title="重命名"
                        onPress={() => {
                          setRenameTarget(entry);
                          setRenameDraft(entry.name);
                        }}
                      />
                      <ActionButton
                        colors={colors}
                        small
                        danger
                        icon="Trash2"
                        title="删除"
                        onPress={() => setDeleteTarget(entry)}
                      />
                    </View>
                  </Pressable>
                );
              })}
            </ScrollView>
          ) : null}
        </View>

        {compact ? null : (
          <View style={styles.inspectorPane}>
            <PreviewInspector
              colors={colors}
              preview={preview}
              loading={previewLoading}
              error={previewError}
              onDownloadBrowser={(p) => void handleBrowserDownload(p)}
              onDownloadHost={(p) => void openHostModal("download", p)}
              onClose={() => {
                setPreview(null);
                setPreviewError("");
              }}
            />
          </View>
        )}
      </View>

      {/* Compact preview modal */}
      {compact && compactPreviewOpen ? (
        <Modal open title={preview?.name || "文件预览"} onOpenChange={setCompactPreviewOpen}>
          <Modal.Content scrollable={false} style={{ height: 480 }}>
            <PreviewInspector
              colors={colors}
              preview={preview}
              loading={previewLoading}
              error={previewError}
              onDownloadBrowser={(p) => void handleBrowserDownload(p)}
              onDownloadHost={(p) => void openHostModal("download", p)}
              onClose={() => setCompactPreviewOpen(false)}
            />
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Debuggable App Sandbox Modal */}
      {sandboxModalOpen ? (
        <Modal open title="切换设备文件系统 / 可调试应用沙箱 (run-as)" onOpenChange={setSandboxModalOpen}>
          <Modal.Content>
            <View style={{ gap: 8 }}>
              <Chip
                colors={colors}
                label="标准设备文件系统 (/sdcard)"
                active={!runAsPackage}
                onPress={() => {
                  setSandboxModalOpen(false);
                  navigateTo("/sdcard", undefined);
                }}
              />
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, marginTop: 4 }}>
                以下为本设备可调试的第三方应用（支持 run-as 访问私有目录）：
              </Text>
              {debuggablePkgs.length === 0 ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>
                  未发现可调试（debuggable）应用。
                </Text>
              ) : (
                debuggablePkgs.map((pkg) => (
                  <Pressable
                    key={pkg}
                    onPress={() => {
                      setSandboxModalOpen(false);
                      navigateTo(".", pkg);
                    }}
                    style={[
                      styles.modalRowCard,
                      {
                        backgroundColor: runAsPackage === pkg ? `${colors.accent}20` : colors.surface1,
                        borderColor: runAsPackage === pkg ? colors.accent : colors.border,
                      },
                    ]}
                  >
                    <Icon name="Box" size={14} color={colors.accent} />
                    <Text style={[styles.previewMono, { color: colors.foreground }]}>{pkg}</Text>
                  </Pressable>
                ))
              )}
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* New Folder Modal */}
      {mkdirModalOpen ? (
        <Modal open title="新建文件夹" onOpenChange={setMkdirModalOpen}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>所在目录：{currentPath}</Text>
              <TextInput
                value={mkdirName}
                onChangeText={setMkdirName}
                placeholder="文件夹名称"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.modalInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
              />
              <View style={styles.cluster}>
                <ActionButton colors={colors} primary label="创建" disabled={!mkdirName.trim()} onPress={() => void handleMkdir()} />
                <ActionButton colors={colors} label="取消" onPress={() => setMkdirModalOpen(false)} />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Rename Modal */}
      {renameTarget ? (
        <Modal open title="重命名" onOpenChange={(open) => { if (!open) setRenameTarget(null); }}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>原路径：{renameTarget.path}</Text>
              <TextInput
                value={renameDraft}
                onChangeText={setRenameDraft}
                placeholder="新名称"
                placeholderTextColor={colors.foregroundMuted}
                style={[styles.modalInput, { color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
              />
              <View style={styles.cluster}>
                <ActionButton colors={colors} primary label="确认重命名" disabled={!renameDraft.trim()} onPress={() => void handleRename()} />
                <ActionButton colors={colors} label="取消" onPress={() => setRenameTarget(null)} />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Delete Confirmation Modal */}
      {deleteTarget ? (
        <Modal open title="确认删除设备文件" onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <NoticeBanner
                colors={colors}
                tone="danger"
                message={`即将永久删除设备上的「${deleteTarget.path}」，此操作不可撤销。`}
              />
              <View style={styles.cluster}>
                <ActionButton colors={colors} danger label="确认删除" onPress={() => void handleDelete()} />
                <ActionButton colors={colors} label="取消" onPress={() => setDeleteTarget(null)} />
              </View>
            </View>
          </Modal.Content>
        </Modal>
      ) : null}

      {/* Host File/Directory Picker Modal */}
      {hostModalMode ? (
        <Modal
          open
          title={hostModalMode === "upload" ? "选择宿主文件上传到设备" : "选择宿主目录导出设备文件"}
          onOpenChange={(open) => { if (!open) setHostModalMode(null); }}
        >
          <Modal.Content>
            <View style={{ gap: 10 }}>
              <View style={styles.cluster}>
                <ActionButton
                  colors={colors}
                  small
                  icon="ArrowUp"
                  disabled={!hostState?.parent}
                  onPress={() => { if (hostState?.parent) void navigateHostDir(hostState.parent); }}
                />
                <TextInput
                  value={hostPathInput}
                  onChangeText={setHostPathInput}
                  onSubmitEditing={() => void navigateHostDir(hostPathInput)}
                  style={[styles.modalInput, { flex: 1, color: colors.foreground, borderColor: colors.border, backgroundColor: colors.surface1 }]}
                />
                <ActionButton colors={colors} small label="前往" onPress={() => void navigateHostDir(hostPathInput)} />
              </View>

              {hostModalMode === "download" && hostState ? (
                <ActionButton
                  colors={colors}
                  primary
                  icon="FolderDown"
                  label={`导出到当前目录：${hostState.path}`}
                  onPress={() => void handleConfirmHostDownload(hostState.path)}
                />
              ) : null}

              {hostError ? <NoticeBanner colors={colors} tone="danger" message={hostError} /> : null}
              {hostLoading ? (
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>正在读取宿主目录…</Text>
              ) : (
                <View style={{ gap: 4 }}>
                  {(hostState?.entries ?? []).map((item) => (
                    <Pressable
                      key={item.path}
                      onPress={() => {
                        if (item.kind === "directory") void navigateHostDir(item.path);
                        else if (hostModalMode === "upload") void handleConfirmHostUpload(item.path);
                      }}
                      style={[
                        styles.modalRowCard,
                        { backgroundColor: colors.surface1, borderColor: colors.border },
                      ]}
                    >
                      <Icon
                        name={item.kind === "directory" ? "Folder" : "File"}
                        size={14}
                        color={item.kind === "directory" ? colors.accent : colors.foregroundMuted}
                      />
                      <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 12 }}>
                        {item.name}
                      </Text>
                      {item.kind === "file" ? (
                        <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{formatBytes(item.size)}</Text>
                      ) : null}
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          </Modal.Content>
        </Modal>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    minHeight: 0,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  cluster: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 6,
  },
  pathInputBox: {
    flex: 1,
    minWidth: 180,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingLeft: 8,
    paddingRight: 2,
    borderRadius: 6,
    borderWidth: 1,
  },
  pathInput: {
    flex: 1,
    fontSize: 12,
    fontFamily: MONO_FONT,
    paddingVertical: 0,
  },
  filterInputBox: {
    width: 170,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  filterInput: {
    flex: 1,
    fontSize: 12,
    paddingVertical: 0,
  },
  breadcrumbRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderBottomWidth: 1,
  },
  crumbItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  crumbText: {
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
  bannerWrap: {
    paddingHorizontal: 10,
    paddingTop: 6,
  },
  splitBody: {
    flex: 1,
    minHeight: 0,
    flexDirection: "row",
  },
  listPane: {
    flex: 1.15,
    minWidth: 0,
    minHeight: 0,
  },
  inspectorPane: {
    flex: 1,
    minWidth: 260,
    minHeight: 0,
  },
  listScroll: {
    flex: 1,
  },
  entryRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  entryMain: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  entryNameRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  entryName: {
    fontSize: 12,
    fontWeight: "500",
    fontFamily: MONO_FONT,
    flexShrink: 1,
  },
  symlinkText: {
    fontSize: 11,
    fontFamily: MONO_FONT,
    flexShrink: 1,
  },
  entryMeta: {
    fontSize: 10,
    fontFamily: MONO_FONT,
  },
  entryActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexShrink: 0,
  },
  previewRoot: {
    flex: 1,
    minHeight: 0,
  },
  previewHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderBottomWidth: 1,
  },
  previewTitleWrap: {
    flex: 1,
    minWidth: 120,
  },
  previewTitle: {
    fontSize: 12,
    fontWeight: "600",
    fontFamily: MONO_FONT,
  },
  previewMeta: {
    fontSize: 10,
  },
  previewActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 4,
  },
  previewBody: {
    flex: 1,
  },
  previewBodyContent: {
    padding: 10,
  },
  previewCenter: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  previewMono: {
    fontFamily: MONO_FONT,
    fontSize: 11.5,
    lineHeight: 17,
  },
  hexHeading: {
    fontFamily: MONO_FONT,
    fontSize: 10.5,
    marginBottom: 4,
  },
  imageFrame: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 12,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 240,
  },
  previewImage: {
    width: "100%",
    height: 360,
  },
  modalRowCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 7,
    fontSize: 12,
    fontFamily: MONO_FONT,
  },
});
