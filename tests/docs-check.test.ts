import assert from "node:assert/strict";
import test from "node:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { checkDocs, MAX_SPEC_LINES, parseFrontmatter } from "../tools/docs-check.mjs";
import { projectRoot } from "../tools/features.mjs";
import { createFeature } from "../tools/new-feature.mjs";

const sampleMeta = (id = "alpha") => ({
  id,
  name: "Feature " + id,
  description: "在侧边栏管理个人常用测试工作流与配置模板，支持快速检索与一键应用。",
  version: "0.1.0",
  tags: ["效率工具", "通用", "侧边栏"],
  author: "test",
});

async function docsFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), "zeonest-docs-check-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp(path.join(projectRoot, "package.json"), path.join(root, "package.json"));
  await mkdir(path.join(root, "docs", "adr"), { recursive: true });
  await mkdir(path.join(root, "features"), { recursive: true });

  await writeFile(
    path.join(root, "docs", "adr", "README.md"),
    [
      "# ADR",
      "",
      "| 编号 | 标题 | 状态 | 日期 |",
      "| --- | --- | --- | --- |",
      "| [0001](0001-initial-architecture.md) | 初始架构决策 | `accepted` | 2026-12-10 |",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(root, "docs", "adr", "0001-initial-architecture.md"),
    [
      "---",
      'adr: "0001"',
      "title: 初始架构决策",
      "status: accepted",
      "date: 2026-12-10",
      "---",
      "",
      "# 0001. 初始架构决策",
      "",
      "详见 [package.json](../../package.json)。",
      "",
    ].join("\n"),
  );
  return root;
}

test("repository baseline ADRs, skills, UPSTREAM ledger and links pass docs-check", async () => {
  const result = await checkDocs(projectRoot);
  assert.ok(result.adrCount >= 7);
  assert.ok(result.featureCount >= 13);
  assert.equal(result.specCount, result.featureCount);
  assert.deepEqual(result.warnings, []);
  const reviewSkill = await readFile(
    path.join(projectRoot, ".agents", "skills", "zeonest-review", "SKILL.md"),
    "utf8",
  );
  const { fields, body } = parseFrontmatter(reviewSkill, ".agents/skills/zeonest-review/SKILL.md");
  assert.equal(fields.name, "zeonest-review");
  assert.ok(fields.description && fields.description.length > 20);
  assert.match(body, /\/skill:paseo-advisor/);
  assert.match(body, /list_profiles/);
  assert.match(body, /archive_agent/);
});

test("scaffolded features generate valid docs/spec.md across runtimes and options", async (t) => {
  const root = await docsFixture(t);
  await createFeature(root, sampleMeta("alpha"), "client", false);
  await createFeature(root, sampleMeta("beta"), "server", true, { rpc: true });
  await createFeature(root, sampleMeta("gamma"), "both", true, { rpc: true });

  const result = await checkDocs(root, { branch: "feature/test" });
  assert.equal(result.adrCount, 1);
  assert.equal(result.specCount, 3);
  assert.equal(result.featureCount, 3);
  assert.deepEqual(result.warnings, []);
});

test("docs-check enforces ADR sequential numbering, index sync and bidirectional supersede links", async (t) => {
  const root = await docsFixture(t);

  // Gap in ADR numbering fails.
  await writeFile(
    path.join(root, "docs", "adr", "0003-gap.md"),
    '---\nadr: "0003"\ntitle: Gap\nstatus: accepted\ndate: 2026-12-10\n---\n\n# Gap\n',
  );
  await assert.rejects(checkDocs(root), /non-sequential ADR number 0003/);
  await rm(path.join(root, "docs", "adr", "0003-gap.md"));

  // Valid supersede chain passes only when ADR-0001, ADR-0002 and README.md all agree.
  await writeFile(
    path.join(root, "docs", "adr", "0002-new-approach.md"),
    '---\nadr: "0002"\ntitle: 新架构决策\nstatus: accepted\ndate: 2026-12-10\nsupersedes: "0001"\n---\n\n# 0002\n',
  );
  await assert.rejects(checkDocs(root), /status: superseded/);

  await writeFile(
    path.join(root, "docs", "adr", "0001-initial-architecture.md"),
    '---\nadr: "0001"\ntitle: 初始架构决策\nstatus: superseded\ndate: 2026-12-10\nsupersededBy: "0002"\n---\n\n# 0001\n',
  );
  await assert.rejects(checkDocs(root), /ADR 0001 status is "accepted" but frontmatter is "superseded"/);

  await writeFile(
    path.join(root, "docs", "adr", "README.md"),
    [
      "# ADR",
      "",
      "| 编号 | 标题 | 状态 | 日期 |",
      "| --- | --- | --- | --- |",
      "| [0001](0001-initial-architecture.md) | 初始架构决策 | `superseded` | 2026-12-10 |",
      "",
    ].join("\n"),
  );
  await assert.rejects(checkDocs(root), /missing index table row for ADR 0002/);

  await writeFile(
    path.join(root, "docs", "adr", "README.md"),
    [
      "# ADR",
      "",
      "| 编号 | 标题 | 状态 | 日期 |",
      "| --- | --- | --- | --- |",
      "| [0001](0001-initial-architecture.md) | 初始架构决策 | `superseded` | 2026-12-10 |",
      "| [0002](0002-new-approach.md) | 新架构决策 | `accepted` | 2026-12-10 |",
      "",
    ].join("\n"),
  );
  const ok = await checkDocs(root);
  assert.equal(ok.adrCount, 2);
});

test("docs-check validates mandatory spec.md presence, sections, line budget, test bindings, sdkBaseline drift and archive markers", async (t) => {
  const root = await docsFixture(t);
  await createFeature(root, sampleMeta("alpha"), "client", false);
  const docsDir = path.join(root, "features", "alpha", "docs");
  const specPath = path.join(docsDir, "spec.md");
  const validSpec = await readFile(specPath, "utf8");

  // Missing docs/spec.md (either missing file or missing docs/ directory) fails.
  await rm(specPath);
  await assert.rejects(checkDocs(root), /Missing features\/alpha\/docs\/spec\.md/);

  await rm(docsDir, { recursive: true, force: true });
  await assert.rejects(checkDocs(root), /Missing features\/alpha\/docs\/spec\.md/);

  await mkdir(docsDir, { recursive: true });
  await writeFile(specPath, validSpec);

  // Missing test link in 核心不变量 fails.
  await writeFile(
    specPath,
    validSpec.replace("[feature.test.ts](../tests/feature.test.ts)", "[index.ts](../client/index.ts)"),
  );
  await assert.rejects(checkDocs(root), /must bind at least one relative link to an existing \*\.test\.ts/);

  // Broken relative link fails.
  await writeFile(
    specPath,
    validSpec.replace("../tests/feature.test.ts", "../tests/missing.test.ts"),
  );
  await assert.rejects(checkDocs(root), /broken relative link/);

  // Machine-local file:// and /tmp/ links fail.
  await writeFile(
    specPath,
    validSpec + "\n详见 [local](file:///Users/demo/file.ts)。\n",
  );
  await assert.rejects(checkDocs(root), /file:\/\/ link is forbidden/);

  await writeFile(
    specPath,
    validSpec + "\n![shot](/tmp/preview.png)\n",
  );
  await assert.rejects(checkDocs(root), /ephemeral temporary path link is forbidden/);

  // Exceeding 220-line budget fails.
  await writeFile(
    specPath,
    validSpec + "\n" + Array.from({ length: MAX_SPEC_LINES }, (_, i) => `- 行 ${i}`).join("\n"),
  );
  await assert.rejects(checkDocs(root), /exceeds 220-line budget/);

  // Older sdkBaseline emits warning by default and rejects under strictSdkBaseline.
  await writeFile(specPath, validSpec.replace("sdkBaseline: 0.20.0", "sdkBaseline: 0.19.0"));
  const drifted = await checkDocs(root);
  assert.equal(drifted.warnings.length, 1);
  assert.match(drifted.warnings[0]!, /sdkBaseline \(0\.19\.0\) lags behind/);
  await assert.rejects(checkDocs(root, { strictSdkBaseline: true }), /lags behind/);

  await writeFile(specPath, validSpec);

  // Archived docs must declare Status: Historical, and once marked their historical broken links are ignored.
  await mkdir(path.join(root, "features", "alpha", "docs", "archive"), { recursive: true });
  const archivedDoc = path.join(root, "features", "alpha", "docs", "archive", "old-notes.md");
  await writeFile(archivedDoc, "# Old Notes\n\nBroken [old](../removed-file.ts)\n");
  await assert.rejects(checkDocs(root), /Status: Historical/);

  await writeFile(archivedDoc, "# Old Notes\n\n> Status: Historical\n\nBroken [old](../removed-file.ts)\n");
  const passed = await checkDocs(root);
  assert.equal(passed.specCount, 1);
});

test("temporary _plan.md drafts are allowed on task branches but blocked on main and integration branches", async (t) => {
  const root = await docsFixture(t);
  await createFeature(root, sampleMeta("alpha"), "client", false);
  const planPath = path.join(root, "features", "alpha", "docs", "_plan.md");
  await writeFile(planPath, "# Slice Plan\n\n- [ ] Step 1\n");

  const onFeatureBranch = await checkDocs(root, { branch: "feature/alpha" });
  assert.deepEqual(onFeatureBranch.tempDrafts, ["features/alpha/docs/_plan.md"]);

  await assert.rejects(checkDocs(root, { branch: "main" }), /Temporary plan\/draft files must be distilled/);
  await assert.rejects(
    checkDocs(root, { branch: "chore/integrate-alpha-1234" }),
    /Temporary plan\/draft files must be distilled/,
  );
});
