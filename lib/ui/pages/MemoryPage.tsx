import { Trash2 } from 'lucide-react';
import { useState } from 'react';
import { removePreference } from '../../insights/apply';
import { readLearning } from '../../learning/run';
import { parseSettings } from '../../planning/settings';
import { notifyPlanChanged } from '../bus';
import { formatDayTime } from '../../time';
import { useLoad } from '../useLoad';
import { useRepo } from '../usePlan';

/** FR7.1: what FocusPilot remembers — viewable and deletable. Plus what it learned (FR7.2). */
export function MemoryPage() {
  const repo = useRepo();
  const [message, setMessage] = useState<string | null>(null);
  const { data, error, reload } = useLoad(async () => {
    const [profile, memory] = await Promise.all([repo.getProfile(), repo.listMemory()]);
    const settings = parseSettings(profile.settings);
    return {
      tz: profile.timezone,
      now: Date.now(),
      memory,
      learning: readLearning(profile.settings),
      prefs: settings.hourPreferences,
      pads: Object.entries(settings.estimatePads),
    };
  }, []);

  const remove = async (id: string, fact: string) => {
    if (!window.confirm(`Forget “${fact}”?`)) return;
    try {
      await repo.deleteMemory(id);
      setMessage('Forgotten.');
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const dropPreference = async (target: Parameters<typeof removePreference>[2], label: string) => {
    if (!window.confirm(`Stop using “${label}” when planning?`)) return;
    try {
      await removePreference(repo, Date.now(), target);
      setMessage('Removed. Your plan was updated.');
      notifyPlanChanged();
      reload();
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    }
  };

  const factors = Object.entries(data?.learning?.estimateFactors ?? {});

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <h1 className="m-0 font-display text-[34px] font-bold leading-none tracking-tight">Memory</h1>
        <span className="text-sm text-subtle">Preferences you told FocusPilot. It uses them when planning. Say “remember …” in chat to add more.</span>
      </div>
      {error && (
        <p role="alert" className="m-0 text-sm text-warn-ink">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="m-0 text-sm text-ink-3">
          {message}
        </p>
      )}

      {/* Wide screens: what you told me on the left; preferences and what was learned on the right. */}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
        <section className="card flex flex-col p-[18px]" aria-labelledby="mem-list">
          <h2 id="mem-list" className="m-0 mb-2 font-display text-[19px] font-semibold">
            What you told me
          </h2>
          {data && data.memory.length === 0 && <p className="m-0 text-sm text-subtle">Nothing saved yet — e.g. “I focus best in the morning”.</p>}
          {data?.memory.map((m) => (
            <div key={m.id} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
              <span className="rounded-full bg-fill px-2 py-[2px] text-xs font-medium text-muted">{m.category}</span>
              <span className="flex-1 text-sm text-ink-2">{m.fact}</span>
              <span className="hidden text-xs text-subtle sm:inline">{formatDayTime(Date.parse(m.updated_at), data.tz, data.now, true)}</span>
              <button
                type="button"
                aria-label={`Forget: ${m.fact}`}
                onClick={() => void remove(m.id, m.fact)}
                className="flex h-9 w-9 items-center justify-center rounded-input border border-warn-line text-warn-ink hover:bg-warn-soft"
              >
                <Trash2 size={15} aria-hidden="true" />
              </button>
            </div>
          ))}
        </section>

        <div className="flex flex-col gap-5">
          {data && (data.prefs.length > 0 || data.pads.length > 0) && (
            <section className="card flex flex-col p-[18px]" aria-labelledby="prefs">
              <h2 id="prefs" className="m-0 mb-1 font-display text-[19px] font-semibold">
                Planning preferences
              </h2>
              <span className="mb-2 text-[13px] text-subtle">Applied from your weekly insights. The scheduler follows them when it can.</span>
              {data.prefs.map((p) => (
                <div key={p.id} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
                  <span className={`rounded-md px-2 py-[2px] text-xs font-medium ${p.effect === 'avoid' ? 'bg-warn-soft text-warn-ink' : 'bg-primary-soft text-primary-ink'}`}>
                    {p.effect === 'avoid' ? 'Avoid' : 'Prefer'}
                  </span>
                  <span className="flex-1 text-sm text-ink-2">{p.label}</span>
                  <button
                    type="button"
                    aria-label={`Remove preference: ${p.label}`}
                    onClick={() => void dropPreference({ hourPreferenceId: p.id }, p.label)}
                    className="flex h-9 w-9 items-center justify-center rounded-input border border-warn-line text-warn-ink hover:bg-warn-soft"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              ))}
              {data.pads.map(([cat, factor]) => (
                <div key={cat} className="flex items-center gap-3 border-b border-divider py-2.5 last:border-b-0">
                  <span className="rounded-full bg-fill px-2 py-[2px] text-xs font-medium text-muted">Estimates</span>
                  <span className="flex-1 text-sm text-ink-2">
                    Pad <strong className="font-semibold">{cat}</strong> estimates by {factor}×
                  </span>
                  <button
                    type="button"
                    aria-label={`Remove estimate padding for ${cat}`}
                    onClick={() => void dropPreference({ padCategory: cat }, `pad ${cat} estimates ${factor}×`)}
                    className="flex h-9 w-9 items-center justify-center rounded-input border border-warn-line text-warn-ink hover:bg-warn-soft"
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              ))}
            </section>
          )}

          <section className="card flex flex-col gap-2 p-[18px]" aria-labelledby="learned">
            <h2 id="learned" className="m-0 font-display text-[19px] font-semibold">
              What FocusPilot learned
            </h2>
            {!data?.learning?.updatedAt && <p className="m-0 text-sm text-subtle">Learning runs every night once you have a few check-ins.</p>}
            {factors.map(([cat, f]) => (
              <p key={cat} className="m-0 text-sm text-ink-2">
                <strong className="font-semibold">{cat}</strong> tasks take about {f.factor}× your estimate ({f.samples} tasks)
                {f.factor >= 1.1 ? ' — new estimates are padded.' : '.'}
              </p>
            ))}
            {(data?.learning?.skipReasons.length ?? 0) > 0 && (
              <p className="m-0 text-sm text-ink-2">
                Common reasons for skipping: {data!.learning!.skipReasons.map((r) => `“${r.reason}” (${r.count})`).join(', ')}
              </p>
            )}
            {data?.learning?.updatedAt && (
              <span className="text-xs text-subtle">Updated {formatDayTime(data.learning.updatedAt, data.tz, data.now, true)}</span>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
