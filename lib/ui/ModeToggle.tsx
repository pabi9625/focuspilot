import type { ProfileRow } from '../db/schema';

type Mode = ProfileRow['mode'];
type Props = { mode: Mode | undefined; disabled?: boolean; onChange: (mode: Mode) => void };

/** Popup On/Off segmented control (popup.dc.html). */
export function ModeSegmented({ mode, disabled, onChange }: Props) {
  return (
    <div role="group" aria-label="Mode" className="flex rounded-full border border-line bg-bg p-[3px]">
      {(['on', 'off'] as const).map((m) => {
        const pressed = mode === m;
        return (
          <button
            key={m}
            type="button"
            aria-pressed={pressed}
            disabled={disabled || mode === undefined}
            onClick={() => !pressed && onChange(m)}
            className={`h-7 rounded-full border-0 px-3.5 text-xs font-semibold disabled:cursor-not-allowed ${
              pressed ? 'bg-primary text-surface' : 'bg-transparent text-muted'
            }`}
          >
            {m === 'on' ? 'On' : 'Off'}
          </button>
        );
      })}
    </div>
  );
}

/** Side panel On/Off pill (sidepanel.dc.html). */
export function ModePill({ mode, disabled, onChange }: Props) {
  const on = mode === 'on';
  return (
    <button
      type="button"
      aria-label={`Mode: ${on ? 'On' : 'Off'}. Switch to ${on ? 'Off' : 'On'}`}
      disabled={disabled || mode === undefined}
      onClick={() => onChange(on ? 'off' : 'on')}
      className={`flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-semibold disabled:cursor-not-allowed ${
        on ? 'border-primary bg-primary text-surface' : 'border-line-2 bg-surface text-muted'
      }`}
    >
      <span className={`h-2 w-2 rounded-full ${on ? 'bg-beacon' : 'bg-subtle'}`} aria-hidden="true" />
      {on ? 'On' : 'Off'}
    </button>
  );
}
