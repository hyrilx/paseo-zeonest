import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Loading } from "@getpaseo/plugin/client/ui";
import * as rpc from "../shared/contracts";
import type { DirectoryStateResult, WorkbenchScope } from "../shared/contracts";
import {
  DirectoryEmptyState,
  DirectoryPickerModal,
  DirectorySelectorPill,
  type PickerTab,
} from "./directory-picker.tsx";
import { BuildWorkbench } from "./panel.tsx";
import { errorMessage } from "./panel-ui.tsx";

const lastHostDirectoryCache = new Map<string, string>();

export function BuildScreen(props: PluginScreenProps) {
  return <BuildDirectoryScreen key={props.host.id} {...props} />;
}

function BuildDirectoryScreen({ host, layout, theme, params }: PluginScreenProps) {
  const { colors } = theme;
  const getDirectoryState = useRpc(rpc.directoryState);
  const saveDirectory = useRpc(rpc.selectDirectory);

  const [dirState, setDirState] = useState<DirectoryStateResult>();
  const [loadingState, setLoadingState] = useState(true);
  const [stateError, setStateError] = useState("");
  const [activeDirectory, setActiveDirectory] = useState<string | undefined>(() => {
    const paramDir = params?.directory?.trim();
    if (paramDir) return paramDir;
    return lastHostDirectoryCache.get(host.id);
  });
  const [missingDirectory, setMissingDirectory] = useState<string>();
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerTab, setPickerTab] = useState<PickerTab>("projects");
  const [selecting, setSelecting] = useState(false);
  const [width, setWidth] = useState(0);
  const paramRevision = useRef(0);
  const loadSeq = useRef(0);

  const tight = width > 0 && width <= 530;

  const refreshDirectoryState = useCallback(
    async (applyLast = false) => {
      const seq = ++loadSeq.current;
      setLoadingState(true);
      setStateError("");
      try {
        const res = await getDirectoryState({});
        if (seq !== loadSeq.current) return;
        setDirState(res);
        if (applyLast) {
          if (res.lastDirectory && res.lastDirectoryValid) {
            lastHostDirectoryCache.set(host.id, res.lastDirectory);
            setActiveDirectory(res.lastDirectory);
            setMissingDirectory(undefined);
          } else if (res.lastDirectory && !res.lastDirectoryValid) {
            lastHostDirectoryCache.delete(host.id);
            setActiveDirectory(undefined);
            setMissingDirectory(res.lastDirectory);
          } else {
            lastHostDirectoryCache.delete(host.id);
            setActiveDirectory(undefined);
            setMissingDirectory(undefined);
          }
        }
      } catch (err) {
        if (seq === loadSeq.current) {
          setStateError(errorMessage(err));
        }
      } finally {
        if (seq === loadSeq.current) {
          setLoadingState(false);
        }
      }
    },
    [getDirectoryState, host.id],
  );

  const handleSelectDirectory = useCallback(
    async (targetPath: string): Promise<string | undefined> => {
      setSelecting(true);
      try {
        const res = await saveDirectory({ directory: targetPath });
        lastHostDirectoryCache.set(host.id, res.directory);
        setActiveDirectory(res.directory);
        setMissingDirectory(undefined);
        setDirState((prev) =>
          prev
            ? {
                ...prev,
                lastDirectory: res.directory,
                lastDirectoryValid: true,
                recentDirectories: res.recentDirectories,
              }
            : prev,
        );
        setPickerOpen(false);
        return undefined;
      } catch (err) {
        return errorMessage(err);
      } finally {
        setSelecting(false);
      }
    },
    [saveDirectory, host.id],
  );

  const paramDirectory = params?.directory?.trim() || "";
  const paramRunId = params?.runId?.trim() || undefined;

  // Sync directory state on mount, and honor explicit screen params.directory (e.g. from notification tap).
  useEffect(() => {
    if (paramDirectory) {
      paramRevision.current += 1;
      void handleSelectDirectory(paramDirectory).then((err) => {
        if (err) {
          setMissingDirectory(paramDirectory);
          setActiveDirectory(undefined);
        }
        void refreshDirectoryState(false);
      });
      return;
    }
    void refreshDirectoryState(true);
  }, [paramDirectory, handleSelectDirectory, refreshDirectoryState]);

  const openPicker = useCallback(
    (tab: PickerTab) => {
      setPickerTab(tab);
      setPickerOpen(true);
      void refreshDirectoryState(false);
    },
    [refreshDirectoryState],
  );

  const scope = useMemo<WorkbenchScope | undefined>(
    () => (activeDirectory ? { directory: activeDirectory } : undefined),
    [activeDirectory],
  );
  const scopeKey = activeDirectory ? JSON.stringify([host.id, "dir", activeDirectory]) : "";

  const toolbarPrefix = useMemo(
    () => (
      <DirectorySelectorPill
        colors={colors}
        directory={activeDirectory}
        homePath={dirState?.homePath}
        tight={tight}
        disabled={selecting}
        onPress={() => openPicker("projects")}
      />
    ),
    [colors, activeDirectory, dirState?.homePath, tight, selecting, openPicker],
  );

  const workbenchParams = useMemo(() => (paramRunId ? { runId: paramRunId } : {}), [paramRunId]);

  return (
    <View
      style={[local.root, { backgroundColor: colors.surface0 }]}
      onLayout={({ nativeEvent: { layout: size } }) => setWidth((old) => (old === size.width ? old : size.width))}
    >
      {scope ? (
        <BuildWorkbench
          key={scopeKey}
          scope={scope}
          scopeKey={scopeKey}
          params={workbenchParams}
          revision={paramRevision.current}
          layout={layout}
          theme={theme}
          toolbarPrefix={toolbarPrefix}
        />
      ) : loadingState && !dirState ? (
        <View style={local.center}>
          <Loading />
        </View>
      ) : (
        <DirectoryEmptyState
          colors={colors}
          tight={tight}
          state={dirState}
          loadingState={loadingState}
          stateError={stateError}
          missingDirectory={missingDirectory}
          selecting={selecting}
          onSelectDirectory={handleSelectDirectory}
          onOpenPicker={openPicker}
          onRefreshState={() => void refreshDirectoryState(false)}
        />
      )}

      {pickerOpen ? (
        <DirectoryPickerModal
          open={pickerOpen}
          initialTab={pickerTab}
          colors={colors}
          currentDirectory={activeDirectory}
          state={dirState}
          loadingState={loadingState}
          stateError={stateError}
          selecting={selecting}
          onRefreshState={() => void refreshDirectoryState(false)}
          onSelectDirectory={handleSelectDirectory}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </View>
  );
}

const local = StyleSheet.create({
  root: { flex: 1, minHeight: 0, minWidth: 0, overflow: "hidden" },
  center: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
});
