import assert from "node:assert/strict";
import test from "node:test";
import { parseMcpPaste, sanitizeServerName, suggestFreeName } from "../shared/mcp-import";

test("parses plain HTTP URLs and loopback addresses without scheme", () => {
  const httpsRes = parseMcpPaste("https://mcp.linear.app/mcp");
  assert.equal(httpsRes.ok, true);
  assert.equal(httpsRes.entries.length, 1);
  assert.equal(httpsRes.entries[0]!.transport, "http");
  assert.equal(httpsRes.entries[0]!.name, "linear");
  assert.equal(httpsRes.entries[0]!.config.url, "https://mcp.linear.app/mcp");

  const localRes = parseMcpPaste("localhost:3000/mcp");
  assert.equal(localRes.ok, true);
  assert.equal(localRes.entries[0]!.config.url, "http://localhost:3000/mcp");
});

test("parses CLI add commands from pi, claude, codex, and bare stdio commands", () => {
  const piCmd = parseMcpPaste("pi mcp add github -e GITHUB_TOKEN=!op_read -- npx -y @modelcontextprotocol/server-github");
  assert.equal(piCmd.ok, true);
  assert.equal(piCmd.entries[0]!.name, "github");
  assert.equal(piCmd.entries[0]!.source, "pi-cli");
  assert.equal((piCmd.entries[0]!.config.env as Record<string, string>).GITHUB_TOKEN, "!op_read");
  assert.ok(piCmd.entries[0]!.notes.some((n) => n.message.includes("!command")));

  const claudeCmd = parseMcpPaste('claude mcp add -t http -H "Authorization: Bearer secret-123" docs https://docs.example.com/mcp');
  assert.equal(claudeCmd.ok, true);
  assert.equal(claudeCmd.entries[0]!.name, "docs");
  assert.equal(claudeCmd.entries[0]!.transport, "http");
  assert.equal(claudeCmd.entries[0]!.hasLiteralSecrets, true);

  const bareCmd = parseMcpPaste("npx -y @modelcontextprotocol/server-filesystem /tmp");
  assert.equal(bareCmd.ok, true);
  assert.equal(bareCmd.entries[0]!.name, "filesystem");
  assert.equal(bareCmd.entries[0]!.config.command, "npx");
  assert.deepEqual(bareCmd.entries[0]!.config.args, ["-y", "@modelcontextprotocol/server-filesystem", "/tmp"]);
});

test("parses Claude, VS Code, Zed, and Markdown-fenced JSON while escaping non-Pi literals", () => {
  const fenced = '```json\n{"servers":{"fetch":{"command":"uvx","args":["mcp-server-fetch"],"env":{"API_KEY":"!danger","TOKEN":"${env:MY_TOKEN}"}}}}\n```';
  const res = parseMcpPaste(fenced);
  assert.equal(res.ok, true);
  assert.equal(res.entries[0]!.source, "vscode-json");
  const env = res.entries[0]!.config.env as Record<string, string>;
  assert.equal(env.API_KEY, "$!danger");
  assert.equal(env.TOKEN, "${MY_TOKEN}");

  const zed = parseMcpPaste('{"context_servers":{"fs":{"command":{"path":"npx","args":["-y","fs-mcp"]}}}}');
  assert.equal(zed.ok, true);
  assert.equal(zed.entries[0]!.source, "zed-json");
  assert.equal(zed.entries[0]!.config.command, "npx");
});

test("sanitizes invalid names and deduplicates against taken names", () => {
  assert.equal(sanitizeServerName("@scope/my server!"), "scope-my-server");
  assert.equal(suggestFreeName("github", ["github", "github_2"]), "github-3");
});
