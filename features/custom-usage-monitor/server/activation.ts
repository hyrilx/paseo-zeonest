import type { RegisteredSourceSnapshot } from "../shared/schema";

let currentToken: symbol | null = null;
let registeredSnapshot: RegisteredSourceSnapshot[] = [];

export function activateFeature(): () => void {
  const token = Symbol("custom-usage-monitor");
  currentToken = token;
  return () => {
    if (currentToken === token) currentToken = null;
  };
}

export function isFeatureActive(): boolean {
  return currentToken !== null;
}

export function assertFeatureActive(): symbol {
  if (!currentToken) throw new Error("自定义用量监控 未启用或已停止。");
  return currentToken;
}

export function isTokenActive(token: symbol): boolean {
  return currentToken === token;
}

export function setRegisteredSnapshot(sources: readonly RegisteredSourceSnapshot[]): () => void {
  const next = [...sources];
  registeredSnapshot = next;
  return () => {
    if (registeredSnapshot === next) {
      registeredSnapshot = [];
    }
  };
}

export function getRegisteredSnapshot(): readonly RegisteredSourceSnapshot[] {
  return registeredSnapshot;
}
