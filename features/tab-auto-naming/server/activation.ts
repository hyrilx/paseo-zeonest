let currentToken: symbol | null = null;

export function activateFeature(): () => void {
  const token = Symbol("tab-auto-naming");
  currentToken = token;
  return () => {
    if (currentToken === token) currentToken = null;
  };
}

export function assertFeatureActive(): symbol {
  if (!currentToken) throw new Error("Tab 自动命名 未启用或已停止。");
  return currentToken;
}

export function isTokenActive(token: symbol): boolean {
  return currentToken === token;
}
