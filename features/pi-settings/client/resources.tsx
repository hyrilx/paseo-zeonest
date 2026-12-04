import { useState } from "react";
import { Linking, Text, View } from "react-native";
import { Markdown, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import type { PackageInfo, PackageRequest, PackageUpdate, RegistryPackage, Resource, SkillShResult } from "../shared/contracts";
import { isObject, normalizePluginSource, resourceTypes, skillInstructionsBody, sourceOf, stringList, type JsonObject } from "../shared/config";
import { canCheckPackage, npmName } from "../shared/management";
import { Badge, Banner, Button, CodeInput, DetailGrid, DetailGridRow, NativeControlRow, ScopeTag, SectionCard, SegmentedControl } from "./components";
import { Caption, Field, Heading, ListRow, matches, row, shortenPath, type Theme } from "./layout";

const PLUGIN_SOURCE_EXAMPLES = [
  "npm:@scope/pi-plugin",
  "git:https://github.com/user/repo",
] as const;

function UpdateStatus({ result, theme }: { result: PackageUpdate; theme: Theme }) {
  const short = (value: string | null) => value?.match(/^[a-f0-9]{40}$/) ? value.slice(0, 8) : value ?? "未知";
  const tone = result.state === "different" ? "warning" : result.state === "current" ? "success" : result.state === "failed" ? "danger" : "muted";
  return (
    <Caption theme={theme} tone={tone}>
      {result.message ?? (result.state === "current" ? `已是最新版本 · ${short(result.installed)}` : `可更新：${short(result.installed)} → ${short(result.remote)}`)}
    </Caption>
  );
}

export function ResourceDetail({
  resource,
  theme,
  enabled,
  change,
  toggleInvocation,
  blocked,
  canEdit,
  canLoad,
  preview,
  loadingPreview,
  open,
  previewText,
  update,
  onCheck,
  onUpdate,
}: {
  resource: Resource;
  theme: Theme;
  enabled: boolean;
  change(value: boolean): void;
  toggleInvocation(value: boolean): void;
  blocked: boolean;
  canEdit: boolean;
  canLoad: boolean;
  preview?: { text: string };
  loadingPreview?: boolean;
  open(): void;
  previewText: () => void;
  update?: PackageUpdate;
  onCheck?(): void;
  onUpdate?(): void;
}) {
  const [rawSource, setRawSource] = useState(false);
  const isSkill = resource.kind === "skill";
  const body = preview ? skillInstructionsBody(preview.text, resource.name) : "";

  return (
    <View style={{ gap: 14 }}>
      <Heading
        title={resource.name}
        theme={theme}
        detail={shortenPath(resource.path)}
        action={
          <View style={row}>
            <ScopeTag scope={resource.scope} theme={theme} />
            {isSkill && <Button label="编辑源文件" icon="Pencil" small theme={theme} disabled={blocked} onPress={open} />}
            {onCheck && <Button label="检查更新" icon="RefreshCw" small theme={theme} disabled={blocked} onPress={onCheck} />}
            {onUpdate && update?.state === "different" && <Button label="更新来源包" icon="ArrowUpCircle" small primary theme={theme} disabled={blocked} onPress={onUpdate} />}
          </View>
        }
      />

      {update && <UpdateStatus result={update} theme={theme} />}

      <DetailGrid theme={theme}>
        <DetailGridRow theme={theme} label="来源" first mono>
          {resource.packageSource ? resource.packageSource : `${resource.scope === "project" ? "项目本地文件" : "全局本地文件"}`}
        </DetailGridRow>
        {resource.description ? (
          <DetailGridRow theme={theme} label="说明">{resource.description}</DetailGridRow>
        ) : null}
        <DetailGridRow theme={theme} label="文件路径" mono tone="muted">{resource.path}</DetailGridRow>
      </DetailGrid>

      <SectionCard theme={theme}>
        <NativeControlRow>
          <SettingsSwitch label="在当前范围加载" value={enabled} disabled={!canLoad} onValueChange={change} />
        </NativeControlRow>
        {isSkill && (
          <NativeControlRow>
            <SettingsSwitch
              label="允许模型自动调用"
              hint="关闭后将写入 SKILL.md 的 disable-model-invocation: true，仍可通过 /skill 手动调用。该修改影响此源文件的所有使用者。"
              value={resource.modelInvocation}
              disabled={!canEdit}
              onValueChange={toggleInvocation}
            />
          </NativeControlRow>
        )}
      </SectionCard>

      <SectionCard
        theme={theme}
        title={isSkill ? "技能说明（SKILL.md）" : "扩展代码预览"}
        action={
          <View style={row}>
            {isSkill && preview && (
              <Button label={rawSource ? "渲染 Markdown" : "查看原文"} icon={rawSource ? "BookOpen" : "Code"} small theme={theme} onPress={() => setRawSource(!rawSource)} />
            )}
            <Button label={preview ? "重新读取" : "读取内容"} icon="RefreshCw" small theme={theme} disabled={blocked || loadingPreview} onPress={previewText} />
          </View>
        }
      >
        {loadingPreview ? (
          <Caption theme={theme}>正在加载内容…</Caption>
        ) : preview ? (
          isSkill && !rawSource ? (
            body ? <Markdown>{body}</Markdown> : <Caption theme={theme}>此技能文件除 frontmatter 外暂无正文说明。</Caption>
          ) : (
            <CodeInput label="资源内容" text={preview.text} onChangeText={() => {}} theme={theme} readOnly minHeight={260} />
          )
        ) : (
          <Caption theme={theme}>点击右上角「读取内容」查看完整源码。</Caption>
        )}
      </SectionCard>
    </View>
  );
}

const packageStatusMeta: Record<NonNullable<PackageInfo["status"]>, { label: string; tone: "success" | "warning" | "danger" | "muted" }> = {
  loaded: { label: "已加载", tone: "success" },
  installed: { label: "已安装（暂无激活资源）", tone: "warning" },
  missing: { label: "未找到安装目录", tone: "danger" },
  disabled: { label: "已停用", tone: "muted" },
};

export function PackageDetail({
  pkg,
  theme,
  settings,
  resources,
  project,
  blocked,
  canAct,
  update,
  onCheck,
  onAction,
  openResource,
  setFilters,
}: {
  pkg: PackageInfo;
  theme: Theme;
  settings: JsonObject;
  resources: Resource[];
  project: boolean;
  blocked: boolean;
  canAct: boolean;
  update?: PackageUpdate;
  onCheck(): void;
  onAction(action: PackageRequest["action"]): void;
  openResource(resource: Resource): void;
  setFilters(key: string, rules: string[] | undefined): void;
}) {
  const name = npmName(pkg.source);
  const [filtersOpen, showFilters] = useState(false);
  const [filterDraft, editFilters] = useState<Partial<Record<typeof resourceTypes[number], string>>>({});
  const configured = Array.isArray(settings.packages) ? settings.packages.find((entry) => sourceOf(entry) === pkg.source) : undefined;
  const statusInfo = packageStatusMeta[pkg.status ?? (pkg.enabled ? (pkg.path ? "loaded" : "missing") : "disabled")];
  const counts = pkg.counts ?? {
    extensions: resources.filter((r) => r.kind === "extension").length,
    skills: resources.filter((r) => r.kind === "skill").length,
    prompts: resources.filter((r) => r.kind === "prompt").length,
    themes: resources.filter((r) => r.kind === "theme").length,
  };
  const resourceSummary = [
    counts.extensions ? `${counts.extensions} 扩展` : "",
    counts.skills ? `${counts.skills} 技能` : "",
    counts.prompts ? `${counts.prompts} 提示词` : "",
    counts.themes ? `${counts.themes} 主题` : "",
  ].filter(Boolean).join(" · ") || "无已发现资源";

  const resourceGroups = ([
    ["extension", "扩展"],
    ["skill", "技能"],
    ["prompt", "提示词"],
    ["theme", "主题"],
  ] as const).map(([kind, label]) => ({
    kind,
    label,
    items: resources.filter((r) => r.kind === kind),
  })).filter((g) => g.items.length > 0);

  return (
    <View style={{ gap: 14 }}>
      <Heading
        theme={theme}
        title={pkg.source}
        detail={pkg.description ?? undefined}
        action={
          <View style={row}>
            <ScopeTag scope={project ? "project" : "global"} theme={theme} />
            {pkg.filtered && <Badge theme={theme} tone="warning">已筛选</Badge>}
            {canCheckPackage(pkg.source) && (
              <Button label="检查版本" icon="RefreshCw" small theme={theme} disabled={blocked} onPress={onCheck} />
            )}
            {/^(npm:|git:|https:\/\/)/.test(pkg.source) && (
              <>
                <Button label="更新" icon="ArrowUpCircle" small primary={update?.state === "different"} theme={theme} disabled={!canAct} onPress={() => onAction("update")} />
                <Button label="卸载" icon="Trash2" small danger theme={theme} disabled={!canAct} onPress={() => onAction("remove")} />
              </>
            )}
          </View>
        }
      />

      {update && <UpdateStatus result={update} theme={theme} />}

      <DetailGrid theme={theme}>
        <DetailGridRow theme={theme} label="状态" first>
          <Badge theme={theme} tone={statusInfo.tone}>{statusInfo.label}</Badge>
        </DetailGridRow>
        <DetailGridRow theme={theme} label="版本" mono>{pkg.version ?? "未知"}</DetailGridRow>
        <DetailGridRow theme={theme} label="包含资源">{resourceSummary}</DetailGridRow>
        <DetailGridRow theme={theme} label="安装位置" mono tone="muted">
          {pkg.path ? shortenPath(pkg.path) : "未找到本地安装目录"}
        </DetailGridRow>
      </DetailGrid>

      <SectionCard theme={theme}>
        <NativeControlRow>
          <SettingsSwitch
            label="启用此包"
            hint="停用时保留本地文件并备份当前资源筛选规则。"
            value={pkg.enabled}
            disabled={!canAct}
            onValueChange={(value) => onAction(value ? "enable" : "disable")}
          />
        </NativeControlRow>
      </SectionCard>

      {!name && pkg.source.startsWith("npm:") && (
        <Caption theme={theme}>固定版本包不会自动跨版本升级；可在「添加插件」指定新版本重新安装。</Caption>
      )}
      {!/^(npm:|git:|https:\/\/)/.test(pkg.source) && (
        <Caption theme={theme}>本地包可在 settings.json 中移除引用，源文件不会被删除。</Caption>
      )}

      <SectionCard theme={theme} title={`包内资源（${resources.length}）`}>
        {resourceGroups.length === 0 ? (
          <Caption theme={theme}>未发现可解析的扩展、技能、提示词或主题。</Caption>
        ) : (
          <View style={{ gap: 10 }}>
            {resourceGroups.map((group) => (
              <View key={group.kind} style={{ gap: 4 }}>
                <Caption theme={theme}>{group.label} · {group.items.length}</Caption>
                {group.items.map((resource) => (
                  <ListRow
                    key={resource.id}
                    theme={theme}
                    label={resource.name}
                    detail={resource.relativePath ?? shortenPath(resource.path)}
                    dotTone={resource.enabled ? "success" : "muted"}
                    dimmed={!resource.enabled}
                    badge={resource.enabled ? "启用" : "停用"}
                    onPress={() => openResource(resource)}
                  />
                ))}
              </View>
            ))}
          </View>
        )}
      </SectionCard>

      <View style={{ alignSelf: "flex-start" }}>
        <Button label={filtersOpen ? "收起资源筛选规则" : "编辑资源筛选规则"} icon="Filter" small theme={theme} onPress={() => { if (!filtersOpen) editFilters({}); showFilters(!filtersOpen); }} />
      </View>
      {filtersOpen && (
        <SectionCard theme={theme} title="包资源筛选规则" subtitle="逗号分隔 Pi 匹配规则；留空恢复默认加载，填写 [] 排除该类资源。">
          {resourceTypes.map((key) => (
            <Field
              key={key}
              label={key}
              mono
              theme={theme}
              disabled={blocked || !pkg.enabled}
              value={filterDraft[key] ?? (isObject(configured) && Array.isArray(configured[key]) ? stringList(configured[key]).join(", ") || "[]" : "")}
              onChangeText={(value) => {
                editFilters((previous) => ({ ...previous, [key]: value }));
                setFilters(key, !value.trim() ? undefined : value.trim() === "[]" ? [] : value.split(",").map((part) => part.trim()).filter(Boolean));
              }}
            />
          ))}
        </SectionCard>
      )}
    </View>
  );
}

export function PackageInstall({
  theme,
  blocked,
  canAct,
  search,
  install,
  isInstalled,
}: {
  theme: Theme;
  blocked: boolean;
  canAct: boolean;
  search(value: string): Promise<RegistryPackage[]>;
  install(source: string): void;
  isInstalled(source: string): boolean;
}) {
  const [query, setQuery] = useState("");
  const [source, setSource] = useState("");
  const [results, setResults] = useState<RegistryPackage[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string>();

  const look = async () => {
    if (searching || blocked || query.length > 100) return;
    setSearching(true); setError(undefined); setResults(null);
    try { setResults(await search(query)); }
    catch (e) { setError(e instanceof Error ? e.message : "搜索失败。"); }
    finally { setSearching(false); }
  };

  const normalized = normalizePluginSource(source).trim();

  return (
    <View style={{ gap: 14 }}>
      <SectionCard theme={theme} title="按源地址安装" subtitle="支持粘贴 npm 包、Git 仓库地址，或直接粘贴 `pi install ...` 命令。">
        <Field
          label="npm / Git 源"
          mono
          placeholder="npm:@scope/pi-tools 或 git:https://github.com/user/repo"
          theme={theme}
          value={source}
          onChangeText={setSource}
          onSubmit={() => { if (canAct && normalized) install(normalized); }}
          disabled={blocked}
          action={
            <Button label="下载并准备安装" icon="Download" small primary theme={theme} disabled={!canAct || !normalized} onPress={() => install(normalized)} />
          }
        />
        <View style={row}>
          <Caption theme={theme}>示例：</Caption>
          {PLUGIN_SOURCE_EXAMPLES.map((example) => (
            <Button key={example} label={example} small ghost theme={theme} onPress={() => setSource(example)} />
          ))}
        </View>
        <Caption theme={theme}>暂存安装禁用 npm 生命周期脚本，安装后将在 diff 弹窗审阅；扩展加载时拥有 Pi 进程权限，请仅安装信任来源。</Caption>
      </SectionCard>

      <SectionCard theme={theme} title="搜索 npm 上的 Pi 包" subtitle="仅检索带 pi-package 关键词的公共 npm 包。">
        <Field
          label="搜索 npm"
          placeholder="输入关键词或包名"
          search
          theme={theme}
          value={query}
          onChangeText={setQuery}
          onSubmit={() => { void look(); }}
          action={<Button label={searching ? "搜索中…" : "搜索 npm"} icon="Search" small theme={theme} disabled={searching || blocked || query.length > 100} onPress={() => { void look(); }} />}
        />
        {error && <Banner theme={theme} tone="danger">{error}</Banner>}
        {results?.length === 0 && <Caption theme={theme}>没有匹配的 Pi 包。</Caption>}
        {results?.map((pkg) => (
          <View key={pkg.name} style={{ ...row, justifyContent: "space-between", borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 8 }}>
            <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
              <Text selectable style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600", fontFamily: "monospace" }}>
                {pkg.name} <Text style={{ color: theme.colors.foregroundMuted, fontWeight: "400" }}>v{pkg.version}</Text>
              </Text>
              {pkg.description ? <Caption theme={theme}>{pkg.description}</Caption> : null}
            </View>
            <Button
              label={isInstalled(`npm:${pkg.name}`) ? "已安装" : "安装"}
              icon={isInstalled(`npm:${pkg.name}`) ? "Check" : "Download"}
              small
              primary={!isInstalled(`npm:${pkg.name}`)}
              theme={theme}
              disabled={!canAct || isInstalled(`npm:${pkg.name}`)}
              onPress={() => install(`npm:${pkg.name}`)}
            />
          </View>
        ))}
      </SectionCard>
    </View>
  );
}

export function SkillAddPane({
  theme,
  blocked,
  canAct,
  currentRefs,
  searchSkills,
  searchNpm,
  installPackage,
  isInstalled,
  onChangeRefs,
}: {
  theme: Theme;
  blocked: boolean;
  canAct: boolean;
  currentRefs: string[];
  searchSkills(query: string): Promise<SkillShResult[]>;
  searchNpm(query: string): Promise<RegistryPackage[]>;
  installPackage(source: string): void;
  isInstalled(source: string): boolean;
  onChangeRefs(next: string[]): void;
}) {
  const [method, setMethod] = useState<"skills-sh" | "package" | "local">("skills-sh");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillShResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runSkillsShSearch() {
    if (!query.trim() || searching || blocked) return;
    setSearching(true); setError(null); setResults(null);
    try { setResults(await searchSkills(query.trim())); }
    catch (e) { setError(e instanceof Error ? e.message : "搜索 skills.sh 失败。"); }
    finally { setSearching(false); }
  }

  return (
    <View style={{ gap: 14 }}>
      <Heading title="添加技能" theme={theme} detail="从 skills.sh 发现社区技能、安装 Pi 包，或直接引用本机 SKILL.md 路径。" />
      <SegmentedControl
        label="添加技能方式"
        theme={theme}
        disabled={blocked}
        value={method}
        options={[
          { value: "skills-sh", label: "搜索 skills.sh" },
          { value: "package", label: "安装 Pi 包" },
          { value: "local", label: "引用本地路径" },
        ]}
        onChange={setMethod}
      />
      {method === "skills-sh" ? (
        <SectionCard theme={theme} title="skills.sh 社区技能目录" subtitle="搜索热门 Agent 技能，可通过 GitHub 仓库源安装或打开主页查看。">
          <Field
            label="搜索 skills.sh"
            placeholder="例如 react、playwright、rust、design"
            search
            theme={theme}
            value={query}
            onChangeText={setQuery}
            onSubmit={() => { void runSkillsShSearch(); }}
            action={<Button label={searching ? "搜索中…" : "搜索"} icon="Search" small primary theme={theme} disabled={searching || blocked || !query.trim()} onPress={() => { void runSkillsShSearch(); }} />}
          />
          {error && <Banner theme={theme} tone="danger">{error}</Banner>}
          {results?.length === 0 && <Caption theme={theme}>没有在 skills.sh 找到相关技能。</Caption>}
          {results?.map((item) => {
            const repoPart = item.package.split("@")[0] ?? "";
            const gitSource = repoPart.includes("/") ? `git:github.com/${repoPart}` : "";
            return (
              <View key={item.package} style={{ ...row, justifyContent: "space-between", borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 8 }}>
                <View style={{ flex: 1, minWidth: 140, gap: 2 }}>
                  <View style={row}>
                    <Text selectable style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{item.name}</Text>
                    {item.installs ? <Badge theme={theme}>{item.installs}</Badge> : null}
                  </View>
                  <Caption theme={theme} selectable>{item.package}</Caption>
                </View>
                <View style={row}>
                  {item.url ? <Button label="查看" icon="ExternalLink" small ghost theme={theme} onPress={() => { void Linking.openURL(item.url).catch(() => {}); }} /> : null}
                  {gitSource ? (
                    <Button
                      label={isInstalled(gitSource) ? "已配置" : "安装仓库"}
                      icon={isInstalled(gitSource) ? "Check" : "Download"}
                      small
                      primary={!isInstalled(gitSource)}
                      theme={theme}
                      disabled={!canAct || isInstalled(gitSource)}
                      onPress={() => installPackage(gitSource)}
                    />
                  ) : null}
                </View>
              </View>
            );
          })}
        </SectionCard>
      ) : method === "package" ? (
        <PackageInstall theme={theme} blocked={blocked} canAct={canAct} search={searchNpm} install={installPackage} isInstalled={isInstalled} />
      ) : (
        <ReferencePath theme={theme} kind="skills" current={currentRefs} blocked={blocked} onChange={onChangeRefs} />
      )}
    </View>
  );
}

export function ReferencePath({
  theme,
  blocked,
  kind,
  current,
  onChange,
}: {
  theme: Theme;
  blocked: boolean;
  kind: "skills" | "extensions";
  current: string[];
  onChange(value: string[]): void;
}) {
  const [path, setPath] = useState("");
  const value = path.trim();
  const valid = !!value && !/^[+!\-]|[\n\r\x00]/.test(value) && !current.includes(value);
  const refs = current.filter((item) => !/^[+!\-]/.test(item));
  const label = kind === "skills" ? "技能" : "扩展";
  return (
    <SectionCard theme={theme} title={`本地${label}路径引用`} subtitle="使用宿主绝对路径或 ~/ 路径；相对路径以当前配置的 .pi 目录为基准。">
      <Field
        label={`${label}路径`}
        mono
        placeholder={kind === "skills" ? "~/skills/my-skill/SKILL.md" : "./extensions/my-extension.ts"}
        theme={theme}
        value={path}
        onChangeText={setPath}
        disabled={blocked}
        action={
          <Button label="添加路径" icon="Plus" small primary theme={theme} disabled={blocked || !valid} onPress={() => { onChange([...current, value]); setPath(""); }} />
        }
      />
      {refs.length === 0 ? (
        <Caption theme={theme}>当前范围尚未配置额外的本地{label}路径引用。</Caption>
      ) : (
        refs.map((item, index) => (
          <View key={`${item}:${index}`} style={{ ...row, justifyContent: "space-between", borderTopWidth: 1, borderTopColor: theme.colors.border, paddingTop: 6 }}>
            <Text selectable style={{ flex: 1, minWidth: 120, color: theme.colors.foreground, fontSize: 12, fontFamily: "monospace" }}>{item}</Text>
            <Button label={`移除 ${item}`} icon="Trash2" small danger theme={theme} disabled={blocked} onPress={() => onChange(current.filter((entry) => entry !== item))} />
          </View>
        ))
      )}
    </SectionCard>
  );
}

export const matchingResources = (resources: Resource[], kind: Resource["kind"], query: string) =>
  resources.filter((resource) => resource.kind === kind && matches(query, resource.name, resource.path, resource.packageSource, resource.description));
