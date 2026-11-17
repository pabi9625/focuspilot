import { ExternalLink } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { SupabaseRepo } from '../../db/supabase-repo';
import {
  keyStore,
  listModels,
  originPatternFor,
  PROVIDER_TYPES,
  PROVIDERS,
  ProviderConfig,
  safeErrorMessage,
  testProvider,
  type ModelInfo,
  type ProviderCheck,
  type ProviderType,
  type UsageRecord,
} from '../../llm';
import { checkLabel } from './useProviders';

/** Records test-on-save token usage in Supabase (no prompts, no keys — FR-AI8). Best effort. */
export async function recordUsage(u: UsageRecord): Promise<void> {
  try {
    await new SupabaseRepo().insertUsage({
      provider: u.provider,
      model: u.model,
      prompt_tokens: u.promptTokens,
      completion_tokens: u.completionTokens,
    });
  } catch {
    // signed out / offline
  }
}

type Props = {
  /** Editing an existing provider ("Change key"). */
  initial?: ProviderConfig;
  initialModel?: string;
  onDone: (config: ProviderConfig, check: ProviderCheck) => void;
  onCancel?: () => void;
  /** Hide the cancel button (onboarding). */
  submitLabel?: string;
};

/** Add a provider or change its key, pick a model, then Save & test (FR-AI1–AI4, AI9). */
export function ProviderForm({ initial, initialModel, onDone, onCancel, submitLabel = 'Save & test' }: Props) {
  const [type, setType] = useState<ProviderType>(initial?.type ?? 'openrouter');
  const info = PROVIDERS[type];
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '');
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(initial?.baseUrl ?? '');
  const [azureResourceName, setAzureResourceName] = useState(initial?.azureResourceName ?? '');
  const [azureApiVersion, setAzureApiVersion] = useState(initial?.azureApiVersion ?? '');
  const [models, setModels] = useState<ModelInfo[] | null>(null);
  const [modelId, setModelId] = useState(initialModel ?? '');
  const [busy, setBusy] = useState<'models' | 'save' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ProviderCheck | null>(null);
  const [showGuide, setShowGuide] = useState(!initial);

  const build = (): ProviderConfig =>
    ProviderConfig.parse({
      id: initial?.id ?? crypto.randomUUID(),
      type,
      displayName: displayName.trim() || info.label,
      apiKey: apiKey.trim() || initial?.apiKey || '',
      ...(info.needsBaseUrl && baseUrl.trim() ? { baseUrl: baseUrl.trim() } : {}),
      ...(info.needsAzureResource && azureResourceName.trim() ? { azureResourceName: azureResourceName.trim() } : {}),
      ...(info.needsAzureResource && azureApiVersion.trim() ? { azureApiVersion: azureApiVersion.trim() } : {}),
      createdAt: initial?.createdAt ?? Date.now(),
    });

  /** Custom base URLs need a runtime host permission (FR-AI6). Must run inside the click. */
  const requestPermission = async (): Promise<boolean> => {
    if (!info.needsBaseUrl || !baseUrl.trim()) return true;
    try {
      return await chrome.permissions.request({ origins: [originPatternFor(baseUrl.trim())] });
    } catch {
      return false;
    }
  };

  const loadModels = async () => {
    setError(null);
    if (!(await requestPermission())) {
      setError('FocusPilot needs permission to reach that base URL.');
      return;
    }
    setBusy('models');
    try {
      const config = build();
      const list = await listModels(config);
      setModels(list);
      if (!list.length) setError(info.canListModels ? 'No models returned. Type the model ID instead.' : null);
    } catch (e) {
      setModels([]);
      setError(`Couldn't load models (${safeErrorMessage(e, [apiKey])}). Check the key, or type the model ID.`);
    } finally {
      setBusy(null);
    }
  };

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setResult(null);
    const permitted = await requestPermission();
    if (!permitted) {
      setError('FocusPilot needs permission to reach that base URL.');
      return;
    }
    let config: ProviderConfig;
    try {
      config = build();
    } catch {
      setError(
        info.needsBaseUrl && !baseUrl.trim()
          ? 'Enter the base URL.'
          : info.needsAzureResource && !azureResourceName.trim()
            ? 'Enter the Azure resource name.'
            : 'Enter an API key.',
      );
      return;
    }
    if (!modelId.trim()) {
      setError(info.needsAzureResource ? 'Enter your deployment name.' : 'Choose or type a model to test with.');
      return;
    }
    setBusy('save');
    try {
      const check = await testProvider(config, modelId.trim(), { onUsage: recordUsage });
      setResult(check);
      if (check.status === 'invalid_key') return; // don't save a key that doesn't work
      await keyStore.saveProvider(config);
      await keyStore.setCheck(config.id, check);
      const roles = await keyStore.getRoles();
      const ref = { providerId: config.id, modelId: modelId.trim() };
      await keyStore.setRoles({
        agent: roles.agent ?? (check.status === 'ok' ? ref : null),
        insights: roles.insights ?? (check.status === 'ok' || check.status === 'no_tools' ? ref : null),
      });
      onDone(config, check);
    } catch (err) {
      setError(safeErrorMessage(err, [apiKey]));
    } finally {
      setBusy(null);
    }
  };

  const sortedModels = models ? [...models].sort((a, b) => Number(b.supportsTools === true) - Number(a.supportsTools === true)) : null;
  const label = result ? checkLabel(result) : null;

  return (
    <form onSubmit={(e) => void onSubmit(e)} className="flex flex-col gap-4">
      {!initial && (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="mb-2 text-[13px] font-semibold">Provider</legend>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
            {PROVIDER_TYPES.map((t) => (
              <button
                key={t}
                type="button"
                aria-pressed={type === t}
                onClick={() => {
                  setType(t);
                  setModels(null);
                  setModelId('');
                  setResult(null);
                }}
                className={`flex min-h-touch flex-col items-start justify-center rounded-btn border px-3 py-2 text-left text-sm ${
                  type === t ? 'border-primary bg-primary-soft text-primary-ink' : 'border-line-2 bg-surface text-ink hover:bg-fill'
                }`}
              >
                <span className="font-semibold">{PROVIDERS[t].label}</span>
                {PROVIDERS[t].recommended && <span className="text-xs text-subtle">Recommended</span>}
              </button>
            ))}
          </div>
        </fieldset>
      )}

      <div className="rounded-btn bg-fill p-3 text-[13px] text-ink-2">
        <button
          type="button"
          className="font-semibold text-ink"
          aria-expanded={showGuide}
          onClick={() => setShowGuide((s) => !s)}
        >
          How to get an API key {showGuide ? '▾' : '▸'}
        </button>
        {showGuide && (
          <>
            <ol className="mb-1 mt-2 flex list-decimal flex-col gap-1 pl-5">
              {info.keyGuide.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {info.keyPageUrl && (
              <a href={info.keyPageUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium">
                Open the {info.label} key page <ExternalLink size={13} aria-hidden="true" />
              </a>
            )}
          </>
        )}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="pf-name" className="text-[13px] font-semibold">
            Display name
          </label>
          <input id="pf-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder={info.label} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="pf-key" className="text-[13px] font-semibold">
            API key {initial && <span className="font-normal text-subtle">(leave empty to keep the current key)</span>}
          </label>
          <input
            id="pf-key"
            type="password"
            autoComplete="off"
            spellCheck={false}
            className="input font-mono"
            value={apiKey}
            onChange={(e) => setApiKey(e.target.value)}
            placeholder={info.keyPlaceholder}
            required={!initial}
          />
        </div>
        {info.needsBaseUrl && (
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <label htmlFor="pf-base" className="text-[13px] font-semibold">
              Base URL
            </label>
            <input
              id="pf-base"
              type="url"
              className="input"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="http://localhost:11434/v1"
              required
            />
          </div>
        )}
        {info.needsAzureResource && (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="pf-res" className="text-[13px] font-semibold">
                Resource name
              </label>
              <input id="pf-res" className="input" value={azureResourceName} onChange={(e) => setAzureResourceName(e.target.value)} required />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="pf-ver" className="text-[13px] font-semibold">
                API version <span className="font-normal text-subtle">(optional)</span>
              </label>
              <input id="pf-ver" className="input" value={azureApiVersion} onChange={(e) => setAzureApiVersion(e.target.value)} />
            </div>
          </>
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="pf-model" className="text-[13px] font-semibold">
          {info.needsAzureResource ? 'Deployment name' : 'Model'}{' '}
          <span className="font-normal text-subtle">(used for the test; you can change models later)</span>
        </label>
        <div className="flex flex-wrap gap-2">
          {sortedModels && sortedModels.length > 0 ? (
            <select id="pf-model" className="input min-w-0 flex-1" value={modelId} onChange={(e) => setModelId(e.target.value)}>
              <option value="">Choose a model…</option>
              {sortedModels.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                  {m.supportsTools === true ? ' · tools' : m.supportsTools === false ? ' · no tools' : ''}
                </option>
              ))}
            </select>
          ) : (
            <input
              id="pf-model"
              className="input min-w-0 flex-1"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              placeholder={info.needsAzureResource ? 'my-deployment' : 'Model ID'}
            />
          )}
          {info.canListModels && (
            <button type="button" className="btn-secondary" disabled={busy !== null || (!apiKey && !initial)} onClick={() => void loadModels()}>
              {busy === 'models' ? 'Loading…' : 'Load models'}
            </button>
          )}
        </div>
        {sortedModels && sortedModels.length > 0 && (
          <button type="button" className="self-start text-xs text-primary underline" onClick={() => setModels(null)}>
            Type a model ID instead
          </button>
        )}
      </div>

      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      {result && label && (
        <p role="status" className={`m-0 text-sm ${label.tone === 'ok' ? 'text-primary-ink' : 'text-warn-ink'}`}>
          {label.text}
          {result.status !== 'ok' ? ` — ${result.message}` : ''}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn-primary" disabled={busy !== null}>
          {busy === 'save' ? 'Testing…' : submitLabel}
        </button>
        {onCancel && (
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
