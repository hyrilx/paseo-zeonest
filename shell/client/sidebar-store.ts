import type { PluginText } from "@getpaseo/plugin";
import type { PluginSidebarItemContribution } from "@getpaseo/plugin/client";

export interface RegisteredSidebarItem {
  readonly id: string;
  readonly featureId: string;
  readonly featureName: string;
  readonly title: string;
  readonly Component: PluginSidebarItemContribution<PluginText>["Component"];
}

export interface SidebarRegistry {
  register(
    featureId: string,
    featureName: string,
    contribution: PluginSidebarItemContribution<PluginText>,
  ): () => void;
  registerScreen(featureId: string, screenId: string): () => void;
  getFeatureIdForScreen(screenId: string): string | undefined;
  getSnapshot(): readonly RegisteredSidebarItem[];
  subscribe(listener: () => void): () => void;
}

function resolveSidebarTitle(
  contribution: PluginSidebarItemContribution<PluginText>,
  featureName: string,
): string {
  if (typeof contribution.title === "string" && contribution.title.trim().length > 0) {
    return contribution.title;
  }
  return featureName || contribution.id;
}

export function createSidebarRegistry(): SidebarRegistry {
  let items: readonly RegisteredSidebarItem[] = [];
  const screenOwners = new Map<string, string>();
  const listeners = new Set<() => void>();

  function emit() {
    for (const listener of listeners) listener();
  }

  return {
    register(featureId, featureName, contribution) {
      const entry: RegisteredSidebarItem = {
        id: contribution.id,
        featureId,
        featureName,
        title: resolveSidebarTitle(contribution, featureName),
        Component: contribution.Component,
      };
      items = [...items.filter((existing) => existing.id !== entry.id), entry];
      emit();

      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        const next = items.filter((existing) => existing !== entry);
        if (next.length !== items.length) {
          items = next;
          emit();
        }
      };
    },
    registerScreen(featureId, screenId) {
      screenOwners.set(screenId, featureId);
      let removed = false;
      return () => {
        if (removed) return;
        removed = true;
        if (screenOwners.get(screenId) === featureId) {
          screenOwners.delete(screenId);
        }
      };
    },
    getFeatureIdForScreen(screenId) {
      return screenOwners.get(screenId);
    },
    getSnapshot: () => items,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
