import {
  useSettings,
  type PluginClientContext,
  type PluginSidebarItemProps,
} from "@getpaseo/plugin/client";
import { SidebarRow } from "@getpaseo/plugin/client/ui";
import { useEffect, useId, useMemo, useSyncExternalStore } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  COCKPIT_SIDEBAR_VIEW_ID,
  cockpitPreferences,
  defaultCockpitPreferences,
} from "../../shared/settings";
import {
  DEFAULT_COCKPIT_FILTER,
  buildCockpitTriage,
} from "../../shared/triage";
import type { CockpitClientStore } from "../cockpit-store";
import { SingleHostRosterCollector, useRosterSnapshot, type RosterBus } from "../roster";
import { StatusSignalDot } from "./cockpit-primitives";
import { TABULAR_NUMS, buildCockpitPalette } from "./cockpit-theme";

const styles = StyleSheet.create({
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  count: {
    fontWeight: "600",
  },
});

export function createCockpitSidebarItem({
  client,
  store,
  rosterBus,
}: {
  client: PluginClientContext;
  store: CockpitClientStore;
  rosterBus: RosterBus;
}) {
  return function CockpitSidebarItem(props: PluginSidebarItemProps) {
    const { theme, host } = props;
    const p = useMemo(() => buildCockpitPalette(theme), [theme]);
    const collectorId = useId();

    const settingsState = useSettings(cockpitPreferences);
    const preferences =
      settingsState.status === "ready" ? settingsState.values : defaultCockpitPreferences;

    const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
    const roster = useRosterSnapshot(rosterBus);

    useEffect(() => {
      store.setInstallationHostId(host.id);
      return store.registerRosterCollectorCandidate(collectorId);
    }, [host.id, collectorId]);

    useEffect(() => {
      if (settingsState.status === "ready") {
        store.setPreferences(settingsState.values);
      }
    }, [settingsState]);

    const counts = useMemo(
      () =>
        buildCockpitTriage({
          agents: roster.agents,
          workspaces: roster.workspaces,
          projects: roster.projects,
          ledgers: state.watch.ledgers,
          preferences,
          now: Date.now(),
          filter: DEFAULT_COCKPIT_FILTER,
        }).counts,
      [roster, state.watch.ledgers, preferences],
    );

    let badgeColors: { fg: string; bg: string } | null = null;
    if (counts.decision > 0) {
      badgeColors = { fg: p.warning, bg: p.warningSoft };
    } else if (counts.alert > 0) {
      badgeColors = { fg: p.danger, bg: p.dangerSoft };
    } else if (counts.review > 0) {
      badgeColors = { fg: p.accent, bg: p.accentSoft };
    }
    const badgeCount = counts.urgent > 0 ? counts.urgent : counts.review;

    return (
      <>
        {state.rosterCollectorOwnerId === collectorId ? (
          <SingleHostRosterCollector hostId={host.id} bus={rosterBus} />
        ) : null}
        <SidebarRow
          icon="Radar"
          label="工作台：驾驶舱"
          active={state.sidebarViewActive}
          onPress={() => {
            void client.sidebarView.toggle(COCKPIT_SIDEBAR_VIEW_ID);
          }}
          trailing={
            badgeColors && badgeCount > 0 ? (
              <View style={[styles.badge, { backgroundColor: badgeColors.bg }]}>
                <StatusSignalDot color={badgeColors.fg} size={5} />
                <Text
                  style={[
                    styles.count,
                    {
                      color: badgeColors.fg,
                      fontSize: p.fontXs,
                      fontVariant: [...TABULAR_NUMS],
                    },
                  ]}
                >
                  {badgeCount}
                </Text>
              </View>
            ) : undefined
          }
        />
      </>
    );
  };
}
