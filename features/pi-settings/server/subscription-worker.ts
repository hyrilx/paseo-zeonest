// Kept as source so the server remains a single bundle. This child imports the
// installed Pi SDK, not the CLI entrypoint or any user/project extension.
export const subscriptionWorker = String.raw`
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

const controller = new AbortController();
const { signal } = controller;
let pending;
let sequence = 0;
const send = (message) => process.connected && process.send(message);
function prompt(value) {
  const scoped = value.signal ? AbortSignal.any([signal, value.signal]) : signal;
  scoped.throwIfAborted();
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const abort = () => finish(reject, scoped.reason);
    function finish(done, result) {
      scoped.removeEventListener('abort', abort);
      if (pending?.id === id) pending = undefined;
      send({ type: 'clear', id });
      done(result);
    }
    pending = { id, reply: (answer) => finish(resolve, answer) };
    scoped.addEventListener('abort', abort, { once: true });
    send({ type: 'prompt', id, kind: value.type, message: value.message, options: value.options?.map(({ id, label }) => ({ value: id, label })) });
  });
}
function notify(event) {
  if (event.type === 'auth_url') send({ type: 'link', url: event.url });
  if (event.type === 'device_code') send({ type: 'link', url: event.verificationUri, code: event.userCode });
}
const ref = (model) => model.provider + '/' + model.id;
const CUSTOM_SOURCES = new Set(['models_json_key', 'models_json_command']);
const OAUTH_LABELS = {
  'openai-codex': 'ChatGPT Plus/Pro (legacy)',
  'github-copilot': 'GitHub Copilot',
};

async function run({ entry, version, agentDir, request }) {
  const { ModelRuntime, SettingsManager, resolveModelScopeWithDiagnostics } = await import(pathToFileURL(entry).href);
  const nativeSettings = SettingsManager.create(process.cwd(), agentDir, { projectTrusted: false });
  const runtime = await ModelRuntime.create({
    authPath: join(agentDir, 'auth.json'),
    modelsPath: join(agentDir, 'models.json'),
    modelsStorePath: join(agentDir, 'models-store.json'),
    allowModelNetwork: false,
    signal,
  });

  if (request.action === 'apiKeySave') {
    const provider = runtime.getProvider?.(request.provider) ?? runtime.getProviders().find((item) => item.id === request.provider);
    if (!provider?.auth?.apiKey?.login) throw new Error('该供应商不支持 API Key 登录。');
    const stored = await runtime.listCredentials({ signal });
    if (stored.some((entry) => entry.providerId === request.provider && entry.type === 'oauth')) {
      throw new Error('该供应商当前使用 OAuth 订阅登录，请先退出订阅。');
    }
    let keySent = false;
    await runtime.login(request.provider, 'api_key', {
      signal,
      notify: () => {},
      prompt: async (p) => {
        if (request.serverUrl && p.type === 'text') return request.serverUrl;
        if (p.type === 'select') {
          const opt = p.options?.find((item) => item.id === 'api-key' || item.id === 'bearer-token');
          if (opt) return opt.id;
          throw new Error('该供应商需要交互式认证，请在终端使用 pi auth login。');
        }
        if (!keySent && p.type === 'secret') {
          keySent = true;
          return request.apiKey ?? '';
        }
        throw new Error('该供应商需要额外认证字段，请在终端使用 pi auth login。');
      },
    });
    let refreshFailed = false;
    if (request.provider === 'llama.cpp' && process.env.PI_OFFLINE === undefined) {
      try {
        const result = await runtime.refresh({ providers: [request.provider], allowNetwork: true, signal });
        refreshFailed = !!(result.aborted || result.errors?.has?.(request.provider));
      } catch {
        refreshFailed = true;
      }
    }
    await nativeSettings.flush();
    await runtime.settleCredentialWrites();
    return { success: true, refreshFailed };
  }

  if (request.action === 'apiKeyRemove') {
    const stored = await runtime.listCredentials({ signal });
    const existing = stored.find((entry) => entry.providerId === request.provider);
    if (existing && existing.type !== 'api_key') {
      throw new Error('该供应商当前使用 OAuth 订阅凭据，不能按 API Key 移除。');
    }
    if (existing) {
      await runtime.logout(request.provider, { signal });
      await nativeSettings.flush();
      await runtime.settleCredentialWrites();
    }
    return { success: true };
  }

  const allRuntimeProviders = runtime.getProviders();
  const subscriptions = allRuntimeProviders.filter((provider) => provider.auth?.oauth?.isSubscription || provider.auth?.oauth);
  function requireOAuth(id) {
    if (!subscriptions.some((provider) => provider.id === id)) throw new Error('Not an OAuth provider');
  }
  if (request.action === 'login' || request.action === 'logout') {
    requireOAuth(request.provider);
    const stored = await runtime.listCredentials({ signal });
    if (request.action === 'login') {
      if (stored.some((entry) => entry.providerId === request.provider && entry.type !== 'oauth')) throw new Error('Existing non-OAuth credential');
      await runtime.login(request.provider, 'oauth', { signal, notify, prompt }, { getDeviceId: () => nativeSettings.getOrCreateDeviceId() });
    } else if (stored.some((entry) => entry.providerId === request.provider && entry.type === 'oauth')) {
      await runtime.logout(request.provider, { signal });
    }
    await nativeSettings.flush();
    await runtime.settleCredentialWrites();
    return null;
  }

  let refreshFailed = false;
  if (request.refresh) {
    if (!allRuntimeProviders.some((provider) => provider.id === request.refresh)) throw new Error('Unknown provider');
    if (process.env.PI_OFFLINE !== undefined) refreshFailed = true;
    else {
      const result = await runtime.refresh({ providers: [request.refresh], allowNetwork: true, signal });
      refreshFailed = !!(result.aborted || result.errors?.has?.(request.refresh));
    }
  }

  const [models, stored] = await Promise.all([
    runtime.getAvailable(undefined, { signal }),
    runtime.listCredentials({ signal }).catch(() => []),
  ]);
  const allCatalogModels = typeof runtime.getModels === 'function' ? runtime.getModels() : models;
  const credTypes = new Map();
  for (const item of stored) {
    if (item.type === 'oauth' || item.type === 'api_key') credTypes.set(item.providerId, item.type);
  }

  const seenProviderIds = new Set();
  const allProviders = [];
  for (const provider of allRuntimeProviders) {
    if (seenProviderIds.has(provider.id)) continue;
    seenProviderIds.add(provider.id);
    const status = typeof runtime.getProviderAuthStatus === 'function'
      ? runtime.getProviderAuthStatus(provider.id)
      : { configured: credTypes.has(provider.id) };
    const credType = credTypes.get(provider.id);
    const hasOAuth = Boolean(provider.auth?.oauth);
    const hasApiKey = Boolean(provider.auth?.apiKey?.login) && !(status.source && CUSTOM_SOURCES.has(status.source));
    const oauthConnected = credType === 'oauth';
    const apiKeyConfigured = hasApiKey && Boolean(status.configured) && credType !== 'oauth';
    const apiKeyUnresolved = hasApiKey && !status.configured && status.source === 'stored' && credType === 'api_key';
    const modelCount = allCatalogModels.filter((model) => model.provider === provider.id).length;
    allProviders.push({
      id: provider.id,
      name: String(provider.name ?? provider.id).slice(0, 160),
      hasOAuth,
      ...(hasOAuth ? { oauthName: String(OAUTH_LABELS[provider.id] ?? provider.auth.oauth.name ?? provider.name ?? provider.id).slice(0, 160) } : {}),
      oauthConnected,
      hasApiKey,
      apiKeyConfigured,
      ...(apiKeyConfigured && status.source ? { apiKeySource: String(status.source).slice(0, 60) } : {}),
      ...(apiKeyUnresolved ? { apiKeyUnresolved: true } : {}),
      modelCount,
    });
  }

  const subscriptionOnly = allRuntimeProviders.filter((provider) => provider.auth?.oauth?.isSubscription);
  const oauthList = subscriptionOnly.length ? subscriptionOnly : subscriptions;
  const providers = oauthList.map(({ id, name, auth }) => ({
    id,
    name: String(OAUTH_LABELS[id] ?? auth.oauth.name ?? name ?? id).slice(0, 160),
    connected: credTypes.get(id) === 'oauth',
  }));

  const fixedInventory = { getAvailable: async () => models };
  const rules = [];
  let matchCount = 0;
  for (const pattern of new Set(request.patterns ?? [])) {
    signal.throwIfAborted();
    const { scopedModels } = await resolveModelScopeWithDiagnostics([pattern], fixedInventory, { signal });
    matchCount += scopedModels.length;
    if (matchCount > 50000) throw new Error('Too many model matches');
    rules.push({ pattern, matches: scopedModels.map(({ model, thinkingLevel }) => ({ ref: ref(model), thinking: thinkingLevel })) });
  }
  if (models.length > 10000) throw new Error('Too many models');
  return {
    providers,
    allProviders,
    rules,
    sdkVersion: version,
    refreshFailed,
    models: models.map((model) => ({
      provider: model.provider,
      id: model.id,
      ...(typeof model.name === 'string' && model.name ? { name: model.name.slice(0, 200) } : {}),
      context: String(model.contextWindow),
      contextWindow: model.contextWindow,
      maxOutput: String(model.maxTokens),
      reasoning: !!model.reasoning,
      images: model.input?.includes('image') ?? false,
    })),
  };
}
let started = false;
process.on('message', (message) => {
  if (message.type === 'cancel') controller.abort();
  if (message.type === 'reply' && pending?.id === message.id) pending.reply(message.value);
  if (message.type !== 'start' || started) return;
  started = true;
  run(message).then(
    (value) => send({ type: 'done', value }),
    (error) => send({ type: 'failed', error: error instanceof Error ? error.message.slice(0, 400) : '操作失败' }),
  );
});
process.on('disconnect', () => controller.abort());
`;
