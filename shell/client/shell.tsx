import {
  useSettings,
  type PluginActionContribution,
  type PluginClientContext,
  type PluginClientContribution,
  type PluginCommandCenterActionItem,
  type PluginCommandCenterItemContribution,
  type PluginClientSlashCommandContribution,
  type PluginNotificationOpenHandler,
  type PluginSettingsScreenContribution,
  type PluginSidebarItemProps,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import type { PluginText } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import { createLifetime, errorMessage } from "../shared/lifetime";
import { runtimeRpc } from "../shared/runtime";
import { reloadRpc } from "../shared/reload";
import { shellSettings } from "../shared/settings";
import type { FeatureMetadata } from "../shared/catalog";
import {
  FeatureManager,
  type FeatureManagerTab,
  type FeatureStatusFilter,
  type FeatureViewMode,
  type ReloadState,
} from "./feature-manager";
import { createRuntimeStore } from "./runtime-store";
import { useSettingsViewport } from "./settings-viewport";
import { SidebarDrawer } from "./sidebar-drawer";
import { createSidebarRegistry } from "./sidebar-store";

const RELOAD_REFRESH_TIMEOUT_MS = 30_000;

function createPendingSettingsChannel() {
  let targetFeatureId: string | null = null;
  const listeners = new Set<() => void>();
  return {
    push(featureId: string) {
      targetFeatureId = featureId;
      for (const listener of listeners) listener();
    },
    consume(): string | null {
      const value = targetFeatureId;
      targetFeatureId = null;
      return value;
    },
    peek(): string | null {
      return targetFeatureId;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

function createFeatureClient(
  client: PluginClientContext,
  overrides: {
    addSidebarHeaderItem: PluginClientContext["addSidebarHeaderItem"];
    addScreen: PluginClientContext["addScreen"];
    openSettings: PluginClientContext["openSettings"];
    addAction: PluginClientContext["addAction"];
    addCommandCenterItem: PluginClientContext["addCommandCenterItem"];
    addSlashCommand: PluginClientContext["addSlashCommand"];
    onNotificationOpen: PluginClientContext["onNotificationOpen"];
  },
): PluginClientContext {
  return new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === "addSidebarHeaderItem") return overrides.addSidebarHeaderItem;
      if (prop === "addScreen") return overrides.addScreen;
      if (prop === "openSettings") return overrides.openSettings;
      if (prop === "addAction") return overrides.addAction;
      if (prop === "addCommandCenterItem") return overrides.addCommandCenterItem;
      if (prop === "addSlashCommand") return overrides.addSlashCommand;
      if (prop === "onNotificationOpen") return overrides.onNotificationOpen;
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

export function contributeShell(
  client: PluginClientContext,
  featureCatalog: readonly FeatureMetadata[],
  featureContributions: Readonly<Record<string, PluginClientContribution>>,
  featureSettingsScreens: Readonly<Record<string, PluginSettingsScreenContribution>>,
) {
  const lifetime = createLifetime();
  const store = createRuntimeStore();
  const sidebarRegistry = createSidebarRegistry();
  const pendingSettings = createPendingSettingsChannel();
  const catalogById = new Map(featureCatalog.map((feature) => [feature.id, feature]));

  // Map both native settings screen ID and feature ID to the owning featureId for transparent openSettings routing.
  const settingsRouteMap = new Map<string, string>();
  for (const [featureId, screen] of Object.entries(featureSettingsScreens)) {
    settingsRouteMap.set(featureId, featureId);
    settingsRouteMap.set(screen.id, featureId);
  }

  function openFeatureOrHostSettings(id: string) {
    const matchedFeatureId = settingsRouteMap.get(id);
    if (matchedFeatureId) {
      pendingSettings.push(matchedFeatureId);
      client.openSettings("zeonest-features");
      return;
    }
    client.openSettings(id);
  }

  let removeHostSidebar: (() => void) | null = null;
  function releaseHostSidebar() {
    const remove = removeHostSidebar;
    if (!remove) return;
    removeHostSidebar = null;
    remove();
  }
  function ensureHostSidebar() {
    if (removeHostSidebar || lifetime.closed) return;
    const HostSidebar = (props: PluginSidebarItemProps) => (
      <SidebarDrawer {...props} registry={sidebarRegistry} />
    );
    const cleanup = client.addSidebarHeaderItem({
      id: "zeonest-sidebar",
      title: "Zeonest",
      Component: HostSidebar,
    });
    removeHostSidebar = () => {
      void cleanup?.();
    };
  }
  lifetime.add(releaseHostSidebar);

  function wrapAction(contribution: PluginActionContribution<PluginText>) {
    if (!contribution.run) return client.addAction(contribution);
    const run = contribution.run as (ctx: Parameters<NonNullable<typeof contribution.run>>[0]) => void | Promise<void>;
    return client.addAction({
      ...contribution,
      run(context: Parameters<NonNullable<typeof contribution.run>>[0]) {
        return run({
          ...context,
          openSettings: openFeatureOrHostSettings,
        });
      },
    } as PluginActionContribution<PluginText>);
  }

  function wrapCommandCenterItem(
    contribution: PluginCommandCenterItemContribution<PluginText> | PluginCommandCenterActionItem,
  ) {
    if ("action" in contribution) {
      return client.addCommandCenterItem(contribution);
    }
    return client.addCommandCenterItem({
      ...contribution,
      onSelect(context: Parameters<typeof contribution.onSelect>[0]) {
        return (contribution.onSelect as (ctx: typeof context) => void | Promise<void>)({
          ...context,
          openSettings: openFeatureOrHostSettings,
        });
      },
    } as PluginCommandCenterItemContribution<PluginText>);
  }

  function wrapSlashCommand(contribution: PluginClientSlashCommandContribution<PluginText>) {
    return client.addSlashCommand({
      ...contribution,
      onSubmit(context: Parameters<typeof contribution.onSubmit>[0]) {
        return (contribution.onSubmit as (ctx: typeof context) => void | Promise<void>)({
          ...context,
          openSettings: openFeatureOrHostSettings,
        });
      },
    } as PluginClientSlashCommandContribution<PluginText>);
  }

  function wrapNotificationOpen(handler: PluginNotificationOpenHandler) {
    return client.onNotificationOpen((context) =>
      handler({
        ...context,
        openSettings: openFeatureOrHostSettings,
      }),
    );
  }

  let startupPromise: Promise<void> | null = null;
  function startClientRuntime(): Promise<void> {
    if (lifetime.closed) return Promise.resolve();
    if (startupPromise) return startupPromise;
    store.set({ status: "loading", enabledIds: [], error: null, featureErrors: {} });
    startupPromise = client.rpc(runtimeRpc, {}).then((snapshot) => {
      if (lifetime.closed) return;
      const featureErrors: Record<string, string> = { ...(snapshot.featureErrors ?? {}) };
      if (snapshot.error) {
        store.set({ status: "error", enabledIds: [], error: snapshot.error, featureErrors });
        return;
      }
      const runningIds: string[] = [];
      for (const id of snapshot.enabledIds) {
        const contribute = featureContributions[id];
        if (!contribute) {
          runningIds.push(id);
          continue;
        }
        const featureName = catalogById.get(id)?.name ?? id;
        const featureClient = createFeatureClient(client, {
          addSidebarHeaderItem(contribution) {
            const removeItem = sidebarRegistry.register(id, featureName, contribution);
            try {
              ensureHostSidebar();
            } catch (error) {
              removeItem();
              throw error;
            }
            return () => {
              removeItem();
              if (sidebarRegistry.getSnapshot().length === 0) {
                releaseHostSidebar();
              }
            };
          },
          addScreen(contribution) {
            const removeNative = client.addScreen(contribution);
            const removeTracked = sidebarRegistry.registerScreen(id, contribution.id);
            return () => {
              removeTracked();
              return removeNative?.();
            };
          },
          openSettings: openFeatureOrHostSettings,
          addAction: wrapAction,
          addCommandCenterItem: wrapCommandCenterItem,
          addSlashCommand: wrapSlashCommand,
          onNotificationOpen: wrapNotificationOpen,
        });
        try {
          lifetime.add(contribute(featureClient));
          runningIds.push(id);
        } catch (error) {
          const message = errorMessage(error);
          featureErrors[id] = featureErrors[id] ? `${featureErrors[id]}；${message}` : message;
          console.error(`[zeonest] Client feature "${id}" startup failed`, error);
        }
      }
      store.set({ status: "ready", enabledIds: runningIds, error: null, featureErrors });
    }).catch((error: unknown) => {
      if (lifetime.closed) return;
      console.error("[zeonest] Client startup failed; reload the plugin", error);
      store.set({ status: "error", enabledIds: [], error: errorMessage(error), featureErrors: {} });
    }).finally(() => {
      startupPromise = null;
    });
    return startupPromise;
  }

  function retryRuntime() {
    if (lifetime.closed || store.getSnapshot().status !== "error") return;
    void startClientRuntime();
  }

  function Settings(props: PluginSurfaceProps) {
    // Keep the saved switches (and any in-flight save) while visiting child settings.
    const settings = useSettings(shellSettings);
    const runtime = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
    const sidebarItems = useSyncExternalStore(
      sidebarRegistry.subscribe,
      sidebarRegistry.getSnapshot,
      sidebarRegistry.getSnapshot,
    );
    const [reloadState, setReloadState] = useState<ReloadState>({ status: "idle", message: null });
    const [activeFeatureId, setActiveFeatureId] = useState<string | null>(() => pendingSettings.consume());
    const [query, setQuery] = useState("");
    const [statusFilter, setStatusFilter] = useState<FeatureStatusFilter>("all");
    const [tagFilter, setTagFilter] = useState<string | null>(null);
    const [activeTab, setActiveTab] = useState<FeatureManagerTab>("features");
    const [viewMode, setViewMode] = useState<FeatureViewMode>("grouped");
    const viewport = useSettingsViewport(props.layout.platform, activeFeatureId);
    const reloading = useRef(false);
    const mounted = useRef(false);
    const previousHostId = useRef(props.host.id);
    const refreshTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

    function clearRefreshTimer() {
      if (refreshTimer.current !== undefined) {
        clearTimeout(refreshTimer.current);
        refreshTimer.current = undefined;
      }
    }

    useEffect(() => {
      mounted.current = true;
      return () => {
        mounted.current = false;
        clearRefreshTimer();
      };
    }, []);

    // Consume transparent child-settings navigation requests dispatched via `client.openSettings(<child-id>)`.
    useEffect(() => {
      const immediate = pendingSettings.consume();
      if (immediate) setActiveFeatureId(immediate);
      return pendingSettings.subscribe(() => {
        const next = pendingSettings.consume();
        if (next) setActiveFeatureId(next);
      });
    }, []);

    // Reset view state if host switches on the same mounted settings instance.
    useEffect(() => {
      if (previousHostId.current === props.host.id) return;
      previousHostId.current = props.host.id;
      clearRefreshTimer();
      reloading.current = false;
      setActiveFeatureId(null);
      setQuery("");
      setStatusFilter("all");
      setTagFilter(null);
      setActiveTab("features");
      setViewMode("grouped");
      setReloadState({ status: "idle", message: null });
    }, [props.host.id]);

    function clearReloadError() {
      setReloadState((current) => (current.status === "error" ? { status: "idle", message: null } : current));
    }

    function awaitPageRefresh(reason?: string) {
      clearRefreshTimer();
      refreshTimer.current = setTimeout(() => {
        refreshTimer.current = undefined;
        if (!mounted.current || lifetime.closed) return;
        reloading.current = false;
        setReloadState({
          status: "error",
          message: reason
            ? `等待页面刷新超时（${reason}），请检查插件状态后重试。`
            : "等待页面刷新超时，请检查插件状态后重试。",
        });
      }, RELOAD_REFRESH_TIMEOUT_MS);
    }

    async function reloadPlugin() {
      if (reloading.current || lifetime.closed) return;
      reloading.current = true;
      clearRefreshTimer();
      setReloadState({ status: "running", message: null });
      try {
        const result = await client.rpc(reloadRpc, {});
        if (!mounted.current || lifetime.closed) return;
        if (result.error) {
          reloading.current = false;
          setReloadState({ status: "error", message: result.error });
        } else {
          awaitPageRefresh();
        }
      } catch (error) {
        if (!mounted.current || lifetime.closed) return;
        awaitPageRefresh(errorMessage(error));
      }
    }

    const screen = activeFeatureId ? featureSettingsScreens[activeFeatureId] : undefined;
    const activeFeature = activeFeatureId ? catalogById.get(activeFeatureId) : undefined;
    if (screen && activeFeatureId) {
      const Component = screen.Component;
      const colors = props.theme.colors;
      const featureError = runtime.featureErrors?.[activeFeatureId];
      const isRunning = runtime.status === "ready" ? runtime.enabledIds.includes(activeFeatureId) : undefined;
      const isEnabledInSettings = settings.status === "ready" ? settings.values.enabled[activeFeatureId] === true : undefined;
      const isPending = isRunning !== undefined && isEnabledInSettings !== undefined && isRunning !== isEnabledInSettings;
      const badgeText = featureError
        ? "启动失败"
        : isRunning === undefined
          ? "状态未确认"
          : isPending
            ? (isRunning ? "运行中 · 待关闭" : "未启用 · 待启用")
            : isRunning ? "运行中" : "未启用";
      const badgeColor = featureError
        ? colors.statusDanger
        : isPending ? colors.statusWarning : isRunning ? colors.statusSuccess : colors.foregroundMuted;

      return viewport.render(
        <View style={{ gap: 12, backgroundColor: colors.surface0 }}>
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="返回功能集"
                onPress={() => setActiveFeatureId(null)}
                style={({ pressed }) => ({
                  flexDirection: "row", alignItems: "center", gap: 6, minHeight: 44, paddingRight: 8,
                  borderRadius: 6, backgroundColor: pressed ? colors.surface2 : "transparent",
                })}
              >
                <Icon name="ArrowLeft" size={16} color={colors.foregroundMuted} />
                <Text style={{ color: colors.foreground, fontSize: 14 }}>返回功能集</Text>
              </Pressable>
              <View
                testID="zeonest-child-settings-status"
                style={{
                  flexDirection: "row", alignItems: "center", gap: 6,
                  paddingHorizontal: 9, paddingVertical: 4, borderRadius: 999,
                  borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface1,
                }}
              >
                <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: badgeColor }} />
                {activeFeature && (
                  <Text style={{ color: colors.foregroundMuted, fontSize: 11 }}>{`v${activeFeature.version}`}</Text>
                )}
                <Text style={{ color: badgeColor, fontSize: 11, fontWeight: "600" }}>{badgeText}</Text>
              </View>
            </View>
            <Text accessibilityRole="header" style={{ color: colors.foreground, fontSize: 20, fontWeight: "600" }}>
              {screen.title}
            </Text>
            {featureError ? (
              <Text accessibilityRole="alert" style={{ color: colors.statusDanger, fontSize: 12, lineHeight: 17 }}>
                {`当前功能启动失败：${featureError}`}
              </Text>
            ) : isRunning === false ? (
              <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 17 }}>
                {isPending
                  ? "该功能已开启但尚未重载；返回功能集点击「重新加载」后生效。"
                  : "该功能当前未启用，可预先配置；返回功能集开启并重新加载后生效。"}
              </Text>
            ) : null}
          </View>
          <Component key={`${props.host.id}:${screen.id}`} {...props} />
        </View>,
      );
    }

    return viewport.render(
      <FeatureManager
        {...props}
        settings={settings}
        runtime={runtime}
        featureCatalog={featureCatalog}
        featureSettingsScreens={featureSettingsScreens}
        sidebarItems={sidebarItems}
        reloadState={reloadState}
        reloadPlugin={() => { void reloadPlugin(); }}
        clearReloadError={clearReloadError}
        retryRuntime={retryRuntime}
        width={viewport.width}
        query={query}
        setQuery={setQuery}
        statusFilter={statusFilter}
        setStatusFilter={setStatusFilter}
        tagFilter={tagFilter}
        setTagFilter={setTagFilter}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        viewMode={viewMode}
        setViewMode={setViewMode}
        openSettings={(featureId) => { viewport.rememberListOffset(); setActiveFeatureId(featureId); }}
      />,
    );
  }

  lifetime.add(client.addSettingsScreen({
    id: "zeonest-features", title: "功能集", icon: "Blocks", Component: Settings,
  }));
  lifetime.add(client.addCommandCenterItem({
    id: "zeonest-settings", title: "Zeonest：管理功能集", icon: "Blocks",
    context: "global",
    onSelect: ({ openSettings }) => openSettings("zeonest-features"),
  }));

  const ready = startClientRuntime();

  return async () => {
    await Promise.all([ready, lifetime.dispose()]);
  };
}
