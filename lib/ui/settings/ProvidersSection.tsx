import { Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  keyStore,
  listModels,
  maskKey,
  PROVIDER_TYPES,
  PROVIDERS,
  testProvider,
  type ModelInfo,
  type ModelRef,
  type ModelRoles,
  type ProviderCheck,
  type ProviderConfig,
} from '../../llm';
import { ProviderForm, recordUsage } from './ProviderForm';
import { checkLabel, useProviders } from './useProviders';

const CUSTOM = '__custom__';

type PickerProps = {
  id: string;
  label: string;
  hint: string;
  role: keyof ModelRoles;
  providers: ProviderConfig[];
  value: ModelRef | null;
  checks: Record<string, ProviderCheck>;
  modelLists: Record<string, ModelInfo[] | undefined>;
};

/** Agent / insights model selector: "Provider · model" (settings.dc.html). No default models in code. */
function ModelPicker({ id, label, hint, role, providers, value, checks, modelLists }: PickerProps) {
  const [customFor, setCustomFor] = useState<string | null>(null);
  const [customId, setCustomId] = useState('');
  const current = value ? `${value.providerId}::${value.modelId}` : '';

  const save = async (ref: ModelRef | null) => {
    const roles = await keyStore.getRoles();
    await keyStore.setRoles({ ...roles, [role]: ref });
  };

  const onChange = (v: string) => {
    if (v.startsWith(CUSTOM)) {
      setCustomFor(v.slice(CUSTOM.length + 2));
      setCustomId('');
      return;
    }
    setCustomFor(null);
    if (!v) return void save(null);
    const [providerId, ...rest] = v.split('::');
    void save({ providerId: providerId!, modelId: rest.join('::') });
  };

  const check = value ? checks[value.providerId] : undefined;
  const matches = check && value && check.modelId === value.modelId;
  let status: { text: string; className: string };
  if (!value) status = { text: hint, className: 'text-subtle' };
  else if (role === 'agent' && matches && check.status === 'ok') status = { text: '✓ Tool calling supported', className: 'text-primary-ink' };
  else if (role === 'agent' && matches && check.status === 'no_tools')
    status = { text: '⚠ This model did not call tools — pick another for the agent', className: 'text-warn-ink' };
  else if (role === 'agent') status = { text: 'Not tested yet — use Test on the provider', className: 'text-subtle' };
  else status = { text: hint, className: 'text-subtle' };

  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-semibold">
        {label}
      </label>
      <select id={id} className="input h-[42px]" value={customFor ? `${CUSTOM}::${customFor}` : current} onChange={(e) => onChange(e.target.value)}>
        <option value="">{providers.length ? 'Choose a model…' : 'Add a provider first'}</option>
        {providers.map((p) => {
          const list = modelLists[p.id] ?? [];
          const options = role === 'agent' ? list.filter((m) => m.supportsTools !== false) : list;
          const hasCurrent = value?.providerId === p.id && !options.some((m) => m.id === value.modelId);
          return (
            <optgroup key={p.id} label={p.displayName}>
              {hasCurrent && value && <option value={current}>{`${p.displayName} · ${value.modelId}`}</option>}
              {options.map((m) => (
                <option key={m.id} value={`${p.id}::${m.id}`}>
                  {`${p.displayName} · ${m.label}`}
                </option>
              ))}
              <option value={`${CUSTOM}::${p.id}`}>{`${p.displayName} · Type a model ID…`}</option>
            </optgroup>
          );
        })}
      </select>
      {customFor && (
        <div className="flex gap-2">
          <label htmlFor={`${id}-custom`} className="sr-only">
            Model ID
          </label>
          <input id={`${id}-custom`} className="input flex-1" value={customId} onChange={(e) => setCustomId(e.target.value)} placeholder="Model ID or deployment" />
          <button
            type="button"
            className="btn-secondary"
            disabled={!customId.trim()}
            onClick={() => {
              void save({ providerId: customFor, modelId: customId.trim() });
              setCustomFor(null);
            }}
          >
            Use
          </button>
        </div>
      )}
      <span className={`text-xs ${status.className}`}>{status.text}</span>
    </div>
  );
}

/** AI providers & keys (settings.dc.html). Keys stay in chrome.storage.local, shown masked. */
export function ProvidersSection() {
  const { providers, roles, checks, loading } = useProviders();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [rowNote, setRowNote] = useState<Record<string, string>>({});
  const [modelLists, setModelLists] = useState<Record<string, ModelInfo[] | undefined>>({});

  // Fetch each provider's model list once (FR-AI2).
  useEffect(() => {
    for (const p of providers) {
      if (modelLists[p.id] !== undefined || !PROVIDERS[p.type].canListModels) continue;
      setModelLists((m) => ({ ...m, [p.id]: [] }));
      listModels(p)
        .then((list) => setModelLists((m) => ({ ...m, [p.id]: list })))
        .catch(() => setModelLists((m) => ({ ...m, [p.id]: [] })));
    }
  }, [providers, modelLists]);

  const modelFor = (p: ProviderConfig): string | null =>
    roles.agent?.providerId === p.id
      ? roles.agent.modelId
      : roles.insights?.providerId === p.id
        ? roles.insights.modelId
        : (checks[p.id]?.modelId ?? null);

  const test = async (p: ProviderConfig) => {
    const model = modelFor(p);
    if (!model) {
      setRowNote((n) => ({ ...n, [p.id]: 'Choose a model for this provider below, then test.' }));
      return;
    }
    setTesting(p.id);
    setRowNote((n) => ({ ...n, [p.id]: '' }));
    try {
      const check = await testProvider(p, model, { onUsage: recordUsage });
      await keyStore.setCheck(p.id, check);
      if (check.status !== 'ok') setRowNote((n) => ({ ...n, [p.id]: check.message }));
    } finally {
      setTesting(null);
    }
  };

  const remove = async (p: ProviderConfig) => {
    if (!window.confirm(`Remove ${p.displayName}? Its key will be deleted from this device.`)) return;
    await keyStore.removeProvider(p.id);
  };

  const configured = new Set(providers.map((p) => p.type));
  const more = PROVIDER_TYPES.filter((t) => !configured.has(t)).map((t) => PROVIDERS[t].label);

  return (
    <section className="card flex flex-col gap-3.5 p-5" aria-labelledby="ai-providers">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="ai-providers" className="m-0 font-display text-[22px] font-semibold leading-tight">
            AI providers
          </h2>
          <span className="flex items-center gap-1.5 text-[13px] text-muted">
            <Lock size={14} aria-hidden="true" />
            Keys are stored only on this device and sent only to their provider.
          </span>
        </div>
        {!adding && (
          <button type="button" className="btn-primary h-10" onClick={() => setAdding(true)}>
            + Add provider
          </button>
        )}
      </div>

      {adding && (
        <div className="rounded-card border border-line p-4">
          <ProviderForm onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
        </div>
      )}

      {loading ? (
        <p className="m-0 text-sm text-subtle">Loading…</p>
      ) : providers.length === 0 && !adding ? (
        <p className="m-0 text-sm text-ink-2">No providers yet. Add one to start planning in chat — OpenRouter gives access to many models with one key.</p>
      ) : null}

      {providers.map((p) => {
        const label = checkLabel(checks[p.id]);
        return (
          <div key={p.id} className="flex flex-col gap-3 rounded-card border border-line px-4 py-3.5">
            <div className="flex flex-wrap items-center gap-3.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-btn bg-fill font-display text-[15px] font-bold text-ink-3" aria-hidden="true">
                {PROVIDERS[p.type].initials}
              </div>
              <div className="flex min-w-[200px] flex-1 flex-col gap-0.5">
                <span className="text-[15px] font-semibold">{p.displayName}</span>
                <span className="font-mono text-[13px] text-muted">{maskKey(p.apiKey)}</span>
              </div>
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                  label.tone === 'ok' ? 'bg-primary-soft text-primary-ink' : label.tone === 'warn' ? 'bg-warn-soft text-warn-ink' : 'bg-fill text-muted'
                }`}
              >
                {label.text}
              </span>
              <div className="flex gap-1.5">
                <button type="button" className="h-9 rounded-input border border-line-2 bg-surface px-3 text-[13px] hover:bg-bg" disabled={testing === p.id} onClick={() => void test(p)}>
                  {testing === p.id ? 'Testing…' : 'Test'}
                </button>
                <button type="button" className="h-9 rounded-input border border-line-2 bg-surface px-3 text-[13px] hover:bg-bg" onClick={() => setEditing(editing === p.id ? null : p.id)}>
                  Change key
                </button>
                <button type="button" className="h-9 rounded-input border border-warn-line bg-surface px-3 text-[13px] text-warn-ink hover:bg-warn-soft" onClick={() => void remove(p)}>
                  Remove
                </button>
              </div>
            </div>
            {rowNote[p.id] && <p className="m-0 text-[13px] text-warn-ink">{rowNote[p.id]}</p>}
            {editing === p.id && (
              <ProviderForm initial={p} initialModel={modelFor(p) ?? ''} onDone={() => setEditing(null)} onCancel={() => setEditing(null)} />
            )}
          </div>
        );
      })}

      {more.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
          <span>Also supported:</span>
          {more.map((m) => (
            <span key={m} className="rounded-full border border-line bg-bg px-2.5 py-1 text-ink-3">
              {m}
            </span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-3 pt-1.5">
        <ModelPicker
          id="fp-agent"
          label="Agent model (chat + tool calling)"
          hint="Needs tool calling"
          role="agent"
          providers={providers}
          value={roles.agent}
          checks={checks}
          modelLists={modelLists}
        />
        <ModelPicker
          id="fp-insights"
          label="Insights model (weekly report)"
          hint="Cheaper models are fine here"
          role="insights"
          providers={providers}
          value={roles.insights}
          checks={checks}
          modelLists={modelLists}
        />
      </div>
    </section>
  );
}
