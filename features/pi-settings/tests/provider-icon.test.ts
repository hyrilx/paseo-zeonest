import assert from "node:assert/strict";
import test from "node:test";
import { resolveProviderIcon } from "../client/provider-icon-map";

test("resolveProviderIcon maps Pi built-in and subscription provider IDs to canonical Paseo ProviderIcon IDs", () => {
  const cases: readonly (readonly [string, string])[] = [
    ["anthropic", "claude"],
    ["claude", "claude"],
    ["claude-code", "claude"],
    ["openai", "codex"],
    ["openai-codex", "codex"],
    ["codex", "codex"],
    ["github-copilot", "copilot"],
    ["copilot", "copilot"],
    ["google", "gemini"],
    ["google-gemini-cli", "gemini"],
    ["google-vertex", "gemini"],
    ["gemini", "gemini"],
    ["google-antigravity", "antigravity"],
    ["antigravity", "antigravity"],
    ["xai", "grok"],
    ["grok", "grok"],
    ["kimi", "kimi"],
    ["kimi-coding", "kimi"],
    ["moonshotai", "kimi"],
    ["moonshotai-cn", "kimi"],
    ["minimax", "minimax"],
    ["minimax-cn", "minimax"],
    ["mistral", "mistral-vibe"],
    ["mistral-vibe", "mistral-vibe"],
    ["opencode", "opencode"],
    ["opencode-go", "opencode"],
    ["qwen", "qwen-code"],
    ["qwen-token-plan", "qwen-code"],
    ["qwen-token-plan-cn", "qwen-code"],
    ["qwen-token-plan-individual-cn", "qwen-code"],
    ["zai", "glm-acp-agent"],
    ["zai-coding-cn", "glm-acp-agent"],
    ["glm", "glm-acp-agent"],
    ["pi", "pi"],
    ["omp", "omp"],
    ["kiro", "kiro"],
  ];

  for (const [input, expected] of cases) {
    assert.deepEqual(resolveProviderIcon(input), { kind: "paseo", provider: expected }, `expected ${input} -> ${expected}`);
  }
});

test("resolveProviderIcon normalizes casing and whitespace", () => {
  assert.deepEqual(resolveProviderIcon("  Anthropic  "), { kind: "paseo", provider: "claude" });
  assert.deepEqual(resolveProviderIcon("OpenAI-Codex"), { kind: "paseo", provider: "codex" });
  assert.deepEqual(resolveProviderIcon("GITHUB-COPILOT"), { kind: "paseo", provider: "copilot" });
  assert.deepEqual(resolveProviderIcon("Llama.cpp"), { kind: "fallback", icon: "Server" });
  assert.deepEqual(resolveProviderIcon("OpenRouter"), { kind: "fallback", icon: "Globe" });
});

test("resolveProviderIcon returns clean semantic fallbacks for gateways, local runtimes, unknown providers and prototype keys", () => {
  assert.deepEqual(resolveProviderIcon("openrouter"), { kind: "fallback", icon: "Globe" });
  assert.deepEqual(resolveProviderIcon("vercel-ai-gateway"), { kind: "fallback", icon: "Globe" });
  assert.deepEqual(resolveProviderIcon("cloudflare-ai-gateway"), { kind: "fallback", icon: "Globe" });

  assert.deepEqual(resolveProviderIcon("llama.cpp"), { kind: "fallback", icon: "Server" });
  assert.deepEqual(resolveProviderIcon("ollama"), { kind: "fallback", icon: "Server" });
  assert.deepEqual(resolveProviderIcon("vllm"), { kind: "fallback", icon: "Server" });

  assert.deepEqual(resolveProviderIcon("groq"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("deepseek"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("amazon-bedrock"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("custom-provider"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon(""), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("   "), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("__proto__"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("constructor"), { kind: "fallback", icon: "Cpu" });
  assert.deepEqual(resolveProviderIcon("toString"), { kind: "fallback", icon: "Cpu" });
});
