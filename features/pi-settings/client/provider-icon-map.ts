export type FallbackProviderIconName = "Cpu" | "Globe" | "Server";

export type ProviderIconDescriptor =
  | { kind: "paseo"; provider: string }
  | { kind: "fallback"; icon: FallbackProviderIconName };

/**
 * Canonical mapping from Pi built-in / subscription / common custom provider IDs
 * to Paseo 0.19.0 ProviderIcon IDs (built-in + ACP catalog).
 */
const PASEO_PROVIDER_ALIASES: Readonly<Record<string, string>> = {
  // Paseo built-in provider icons
  anthropic: "claude",
  claude: "claude",
  "claude-code": "claude",
  "anthropic-claude": "claude",
  openai: "codex",
  "openai-codex": "codex",
  codex: "codex",
  chatgpt: "codex",
  "github-copilot": "copilot",
  copilot: "copilot",
  "google-antigravity": "antigravity",
  antigravity: "antigravity",
  agy: "antigravity",
  minimax: "minimax",
  "minimax-cn": "minimax",
  "minimax-code": "minimax",
  opencode: "opencode",
  "opencode-go": "opencode",
  "opencode-zen": "opencode",
  pi: "pi",
  omp: "omp",
  kiro: "kiro",

  // Paseo ACP catalog provider icons
  google: "gemini",
  "google-gemini-cli": "gemini",
  "google-vertex": "gemini",
  "google-ai-studio": "gemini",
  gemini: "gemini",
  "gemini-cli": "gemini",
  xai: "grok",
  grok: "grok",
  kimi: "kimi",
  "kimi-coding": "kimi",
  "kimi-for-coding": "kimi",
  moonshot: "kimi",
  moonshotai: "kimi",
  "moonshotai-cn": "kimi",
  mistral: "mistral-vibe",
  "mistral-vibe": "mistral-vibe",
  mistralai: "mistral-vibe",
  qwen: "qwen-code",
  "qwen-code": "qwen-code",
  "qwen-token-plan": "qwen-code",
  "qwen-token-plan-cn": "qwen-code",
  "qwen-token-plan-individual": "qwen-code",
  "qwen-token-plan-individual-cn": "qwen-code",
  zai: "glm-acp-agent",
  "zai-coding": "glm-acp-agent",
  "zai-coding-cn": "glm-acp-agent",
  glm: "glm-acp-agent",
  "glm-acp-agent": "glm-acp-agent",
  zhipu: "glm-acp-agent",
  cursor: "cursor",
  cline: "cline",
  kilo: "kilo",
  goose: "goose",
  devin: "devin",
  junie: "junie",
};

const PASEO_PREFIX_RULES: readonly (readonly [prefix: string, provider: string])[] = [
  ["qwen-token-plan-", "qwen-code"],
  ["minimax-", "minimax"],
  ["moonshotai-", "kimi"],
  ["zai-", "glm-acp-agent"],
  ["opencode-", "opencode"],
];

const LOCAL_RUNTIME_PROVIDERS = new Set([
  "llama.cpp",
  "ollama",
  "lmstudio",
  "lm-studio",
  "vllm",
  "local",
]);

const GATEWAY_PROVIDERS = new Set([
  "openrouter",
  "vercel-ai-gateway",
  "cloudflare-ai-gateway",
  "litellm",
]);

export function resolveProviderIcon(providerId: string): ProviderIconDescriptor {
  const normalized = providerId.trim().toLowerCase();
  if (!normalized) return { kind: "fallback", icon: "Cpu" };

  if (Object.hasOwn(PASEO_PROVIDER_ALIASES, normalized)) {
    return { kind: "paseo", provider: PASEO_PROVIDER_ALIASES[normalized]! };
  }

  for (const [prefix, provider] of PASEO_PREFIX_RULES) {
    if (normalized.startsWith(prefix)) {
      return { kind: "paseo", provider };
    }
  }

  if (LOCAL_RUNTIME_PROVIDERS.has(normalized)) {
    return { kind: "fallback", icon: "Server" };
  }

  if (GATEWAY_PROVIDERS.has(normalized)) {
    return { kind: "fallback", icon: "Globe" };
  }

  return { kind: "fallback", icon: "Cpu" };
}
