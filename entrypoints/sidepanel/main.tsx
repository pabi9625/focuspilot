import type { Session } from '@supabase/supabase-js';
import { ChevronDown, Send, Settings, SquarePen } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { KV_KEYS, PendingCheckin } from '../../lib/background/state';
import type { CheckinStatus } from '../../lib/db/schema';
import { idbKV } from '../../lib/local/kv';
import { formatDay, formatDayTime, formatDuration, formatTime, formatTimeRange } from '../../lib/time';
import { answerCheckin, changeMode } from '../../lib/ui/actions';
import { AuthGate } from '../../lib/ui/AuthGate';
import { ChatThread, compactTokens } from '../../lib/ui/chat/ChatThread';
import { chatTokenTotal, useChat, type TokenCount } from '../../lib/ui/chat/useChat';
import { openTab, urls } from '../../lib/ui/extension';
import { ModePill } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { ProgressBar } from '../../lib/ui/PlanBits';
import { Strip } from '../../lib/ui/Strip';
import { usePlan, type PlanBlock } from '../../lib/ui/usePlan';
import { registerSidePanel } from '../../lib/ui/useSidePanel';

// Design: docs/ui/source/sidepanel.dc.html (400 × full height)

type HeaderProps = {
  mode?: 'on' | 'off';
  busy?: boolean;
  onMode?: (m: 'on' | 'off') => void;
  /** Start a fresh conversation (older messages are no longer sent to the AI). */
  onNewChat?: () => void;
  newChatDisabled?: boolean;
  /** Tokens used in the current chat. */
  tokens?: TokenCount;
};

const iconBtn =
  'flex h-8 w-8 items-center justify-center rounded-input border border-line bg-surface hover:border-line-2 hover:bg-bg disabled:opacity-60';

const fmtTokens = new Intl.NumberFormat();

function Header({ mode, busy, onMode, onNewChat, newChatDisabled, tokens }: HeaderProps) {
  const totalTokens = tokens ? tokens.in + tokens.out : 0;
  return (
    // Compact bar: the browser's side-pane title already shows the FocusPilot name and icon.
    <header className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-4 py-2">
      <div className="flex items-center">{onMode && <ModePill mode={mode} disabled={busy} onChange={onMode} />}</div>
      <div className="flex items-center gap-2">
        {tokens && totalTokens > 0 && (
          <span
            className="text-xs tabular-nums text-subtle"
            title={`This chat: ${fmtTokens.format(tokens.in)} input + ${fmtTokens.format(tokens.out)} output tokens`}
            aria-label={`This chat used ${fmtTokens.format(totalTokens)} tokens`}
          >
            {compactTokens(totalTokens)} tokens
          </span>
        )}
        {onNewChat && (
          <button type="button" aria-label="New chat" title="New chat" disabled={newChatDisabled} onClick={onNewChat} className={iconBtn}>
            <SquarePen size={16} className="text-subtle" aria-hidden="true" />
          </button>
        )}
        <button type="button" aria-label="Settings" title="Settings" onClick={() => void openTab(urls.options())} className={iconBtn}>
          <Settings size={16} className="text-subtle" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

function nextCheckinAt(block: PlanBlock, intervalMinutes: number, now: number): number {
  const step = intervalMinutes * 60_000;
  for (let t = block.start + step; t < block.end; t += step) if (t > now) return t;
  return block.end;
}

type CheckinButtonsProps = { disabled: boolean; onAnswer: (s: CheckinStatus) => void; onSomethingElse: () => void };

function CheckinButtons({ disabled, onAnswer, onSomethingElse }: CheckinButtonsProps) {
  return (
    <div className="grid grid-cols-2 gap-2">
      <button type="button" className="btn-primary" disabled={disabled} onClick={() => onAnswer('done')}>
        Done / On it
      </button>
      <button type="button" className="btn-secondary" disabled={disabled} onClick={() => onAnswer('partial')}>
        Partly
      </button>
      <button
        type="button"
        disabled={disabled}
        onClick={() => onAnswer('not_doing')}
        className="btn-warn"
      >
        Not doing it
      </button>
      <button type="button" className="btn-secondary" disabled={disabled} onClick={onSomethingElse}>
        Something else
      </button>
    </div>
  );
}

function SidePanelBody({ session }: { session: Session }) {
  const plan = usePlan(session.user.id);
  const chat = useChat(plan.repo, true);
  const [draft, setDraft] = useState('');
  const [checkinFor, setCheckinFor] = useState<PlanBlock | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingCheckin | null>(null);
  /** The user's tap on the status line; null = follow whether a check-in needs an answer. */
  const [expandOverride, setExpandOverride] = useState<boolean | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const tz = plan.timezone;

  // A check-in clicked in a notification → show that block with all options (FR4.2, FR4.9).
  useEffect(() => {
    void idbKV.get(KV_KEYS.pending).then((raw) => {
      const p = PendingCheckin.safeParse(raw);
      if (p.success && Date.now() - p.data.at < 30 * 60_000) setPending(p.data);
    });
  }, [plan.blocks]);

  // Follow "needs an answer" again whenever the block or pending check-in changes.
  useEffect(() => setExpandOverride(null), [pending?.blockId, plan.current?.id]);

  const pendingBlock = pending ? plan.blocks.find((b) => b.id === pending.blockId && (b.status === 'planned' || b.status === 'active')) : undefined;
  const focus = plan.current ?? pendingBlock ?? null;

  const answer = async (block: PlanBlock, status: CheckinStatus, extra: { note?: string } = {}) => {
    setBusy(true);
    setNotice(null);
    try {
      // "Done / On it": mid-block it means "on it"; after the block it means done (FR4.2).
      const effective = status === 'done' && plan.now < block.end ? 'on_it' : status;
      const out = await answerCheckin(plan.repo, block.id, effective, extra);
      await idbKV.delete(KV_KEYS.pending);
      setPending(null);
      const moved = out.replanned?.placed[0];
      setNotice(
        effective === 'on_it'
          ? 'Got it — keep going.'
          : effective === 'done'
            ? 'Nice work — logged as done.'
            : moved
              ? `Moved to ${formatDayTime(moved.start, tz, Date.now(), true)}.`
              : 'Logged.',
      );
      plan.refresh();
      void chat.reload();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const somethingElse = (block: PlanBlock) => {
    setCheckinFor(block);
    setDraft('');
    input.current?.focus();
  };

  const submit = async (text: string) => {
    const t = text.trim();
    if (!t) return;
    setDraft('');
    if (checkinFor) {
      const block = checkinFor;
      setCheckinFor(null);
      const context = `[Check-in for block ${block.id} “${block.title}” ${formatTimeRange(block.start, block.end, tz)}: user is doing something else]`;
      const res = await chat.send(`${context} ${t}`);
      // Without an AI model, still record the answer (the agent would normally parse it, FR4.3).
      if (res.noModel) await answer(block, 'something_else', { note: t });
    } else {
      await chat.send(t);
    }
    plan.refresh();
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void submit(draft);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit(draft);
    }
  };

  const onMode = async (m: 'on' | 'off') => {
    setBusy(true);
    try {
      await changeMode(plan.repo, m);
      plan.refresh();
    } finally {
      setBusy(false);
    }
  };

  const mode = plan.profile?.mode;
  const offUntil = plan.profile?.off_until ? Date.parse(plan.profile.off_until) : null;

  const missed = mode === 'off' ? [] : plan.missed.filter((b) => b.id !== focus?.id);
  // Grow into the full check-in card only when something needs an answer (or the user tapped the line).
  const needsAnswer = mode !== 'off' && (!!pendingBlock || (!!focus && plan.now >= focus.end) || missed.length > 0);
  const expandable = mode !== 'off' && (!!focus || missed.length > 0 || (!!plan.upNext && !!plan.inFreeTime));
  const expanded = expandable && (expandOverride ?? needsAnswer);

  const statusLine: StatusLineContent =
    mode === 'off'
      ? { label: 'Off', text: offUntil ? `until ${formatDayTime(offUntil, tz, plan.now)}` : 'until you switch back on', tone: 'off' }
      : plan.loading && !plan.profile
        ? { label: 'Now', text: 'Loading…', tone: 'idle' }
        : focus && plan.now < focus.end
          ? { label: 'Now', text: focus.title, meta: `${formatDuration((focus.end - plan.now) / 60_000)} left`, tone: 'now' }
          : focus
            ? { label: 'Just ended', text: focus.title, meta: 'Check in', tone: 'now' }
            : plan.inFreeTime
              ? { label: 'Free time', text: plan.inFreeTime, tone: 'free' }
              : plan.upNext
                ? { label: 'Up next', text: plan.upNext.title, meta: formatDayTime(plan.upNext.start, tz, plan.now), tone: 'idle' }
                : { label: 'Now', text: 'Nothing scheduled', tone: 'idle' };

  return (
    <>
      <Header
        mode={mode}
        busy={busy || plan.loading}
        onMode={(m) => void onMode(m)}
        onNewChat={() => {
          setCheckinFor(null);
          void chat.newChat();
        }}
        newChatDisabled={chat.sending || !chat.messages.length}
        tokens={chatTokenTotal(chat.messages)}
      />

      <StatusLine
        mode={mode}
        line={statusLine}
        expanded={expanded}
        expandable={expandable}
        busy={busy}
        onToggle={() => setExpandOverride(!expanded)}
        onBackOn={() => void onMode('on')}
      />

      {!expanded && (notice || plan.error) && (
        <p
          role={plan.error ? 'alert' : 'status'}
          className={`m-0 shrink-0 border-b border-line bg-surface px-4 py-2 text-xs ${plan.error ? 'text-warn-ink' : 'text-ink-3'}`}
        >
          {plan.error ?? notice}
        </p>
      )}

      {expanded && (
        <div id="fp-now-area" className="flex shrink-0 flex-col gap-3 border-b border-line bg-surface px-4 pb-3.5 pt-1">
          {focus && (
            <div className="flex flex-col gap-3">
              {plan.now < focus.end && (
                <div className="flex flex-col gap-1.5">
                  <ProgressBar value={(plan.now - focus.start) / (focus.end - focus.start)} live />
                  <span className="text-[13px] text-subtle">
                    {formatTimeRange(focus.start, focus.end, tz)} · next check-in at{' '}
                    {formatTime(nextCheckinAt(focus, plan.settings.checkinIntervalMinutes, plan.now), tz)}
                  </span>
                </div>
              )}
              <div className="font-display text-[17px] font-semibold">{plan.now < focus.end ? 'Are you on it?' : 'Did you finish?'}</div>
              <CheckinButtons disabled={busy} onAnswer={(s) => void answer(focus, s)} onSomethingElse={() => somethingElse(focus)} />
            </div>
          )}

          {notice && (
            <p className="m-0 text-[13px] text-ink-3" role="status">
              {notice}
            </p>
          )}

          {plan.upNext && (focus || plan.inFreeTime) && (
            <div className="flex flex-col gap-1">
              <span className="label text-muted">Up next</span>
              <Strip
                state="planned"
                aria-label="Up next"
                times={[formatTime(plan.upNext.start, tz)]}
                title={plan.upNext.title}
                aside={
                  <>
                    {formatDay(plan.upNext.start, tz, plan.now) !== 'Today' && (
                      <span className="whitespace-nowrap text-xs font-semibold text-ink-2">{formatDay(plan.upNext.start, tz, plan.now)}</span>
                    )}
                    <span className="whitespace-nowrap text-xs text-subtle">{formatDuration((plan.upNext.end - plan.upNext.start) / 60_000)}</span>
                  </>
                }
              />
            </div>
          )}

          {missed.length > 0 && (
            <section className="card flex flex-col gap-2.5 border-warn-line p-3.5" aria-label="Catch up">
              <span className="text-sm font-semibold">
                You missed {missed.length} check-in{missed.length === 1 ? '' : 's'}. What did you get done?
              </span>
              {missed.map((b) => (
                <div key={b.id} className="flex flex-col gap-1.5">
                  <span className="text-[13px] text-ink-2">
                    <strong className="figure text-sm">{formatTimeRange(b.start, b.end, tz)}</strong> {b.title}
                  </span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button type="button" className="btn-secondary px-2" disabled={busy} onClick={() => void answer(b, 'done')}>
                      Done
                    </button>
                    <button type="button" className="btn-secondary px-2" disabled={busy} onClick={() => void answer(b, 'partial')}>
                      Partly
                    </button>
                    <button type="button" className="btn-secondary px-2" disabled={busy} onClick={() => void answer(b, 'not_doing')}>
                      Not done
                    </button>
                  </div>
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <ChatThread
          messages={chat.messages}
          timezone={tz}
          now={plan.now}
          sending={chat.sending}
          needsModel={chat.needsModel}
          onQuickReply={(t) => void submit(t)}
        />
      </div>

      <form onSubmit={onSubmit} className="flex shrink-0 flex-col gap-2 border-t border-line bg-surface px-4 pb-4 pt-3">
        {checkinFor && (
          <div className="flex items-center justify-between text-xs text-muted">
            <span>
              What are you doing instead of <strong>{checkinFor.title}</strong>?
            </span>
            <button type="button" className="text-primary underline" onClick={() => setCheckinFor(null)}>
              Cancel
            </button>
          </div>
        )}
        <div className="flex items-end gap-2">
          <label htmlFor="fp-msg" className="sr-only">
            Message FocusPilot
          </label>
          <textarea
            id="fp-msg"
            ref={input}
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={checkinFor ? 'e.g. doing the CA paper instead' : 'Tell me what you need to get done…'}
            className="flex-1 resize-none rounded-btn border border-line-2 bg-surface px-3 py-2.5 text-[15px] text-ink outline-none focus:border-primary focus:ring-2 focus:ring-primary-soft"
          />
          <button
            type="submit"
            aria-label="Send"
            disabled={chat.sending || !draft.trim()}
            className="flex h-touch w-touch shrink-0 items-center justify-center rounded-btn border-0 bg-primary text-surface hover:bg-primary-ink disabled:opacity-60"
          >
            <Send size={18} aria-hidden="true" />
          </button>
        </div>
      </form>
    </>
  );
}

type StatusLineContent = { label: string; text: string; meta?: string; tone: 'now' | 'free' | 'idle' | 'off' };

const DOT: Record<StatusLineContent['tone'], string> = {
  now: 'bg-beacon animate-beacon',
  free: 'bg-free-ink',
  idle: 'bg-line-2',
  off: 'bg-subtle',
};

const LABEL: Record<StatusLineContent['tone'], string> = {
  now: 'text-beacon-ink',
  free: 'text-free-ink',
  idle: 'text-subtle',
  off: 'text-subtle',
};

type StatusLineProps = {
  mode: 'on' | 'off' | undefined;
  line: StatusLineContent;
  expanded: boolean;
  expandable: boolean;
  busy: boolean;
  onToggle: () => void;
  onBackOn: () => void;
};

/** One slim status line under the header. Tapping it shows the check-in buttons, up next and missed check-ins. */
function StatusLine({ mode, line, expanded, expandable, busy, onToggle, onBackOn }: StatusLineProps) {
  const content = (
    <>
      <span className={`h-2 w-2 shrink-0 rounded-full ${DOT[line.tone]}`} aria-hidden="true" />
      <span className={`label shrink-0 ${LABEL[line.tone]}`}>{line.label}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{line.text}</span>
      {line.meta && <span className="shrink-0 whitespace-nowrap text-xs text-subtle">{line.meta}</span>}
    </>
  );
  return (
    <div className={`flex min-h-[44px] shrink-0 items-center gap-2 bg-surface px-4 ${expanded ? '' : 'border-b border-line'}`}>
      {expandable ? (
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          aria-controls="fp-now-area"
          title={expanded ? 'Hide check-in' : 'Show check-in'}
          className="-mx-1.5 flex min-w-0 flex-1 items-center gap-2.5 rounded-input px-1.5 py-2 text-left hover:bg-bg"
        >
          {content}
          <ChevronDown size={16} className={`shrink-0 text-subtle transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5 py-2" role="status">
          {content}
        </div>
      )}
      {mode === 'off' && (
        <button type="button" onClick={onBackOn} disabled={busy} className="btn-secondary h-8 min-h-0 shrink-0 px-3 text-[13px]">
          I'm back on
        </button>
      )}
    </div>
  );
}

function SignInPrompt() {
  return (
    <div className="card m-4 flex flex-col gap-3 p-4">
      <h2 className="m-0 font-display text-[22px] font-semibold leading-tight">Sign in to start</h2>
      <p className="m-0 text-sm text-ink-2">FocusPilot needs an account to keep your plan and check-ins.</p>
      <button type="button" className="btn-primary" onClick={() => void openTab(urls.onboarding())}>
        Sign in
      </button>
    </div>
  );
}

function SidePanel() {
  useEffect(() => registerSidePanel(), []);
  return (
    <div className="flex h-screen min-w-0 flex-col bg-bg text-ink">
      <AuthGate
        compact
        signIn={
          <>
            <Header />
            <SignInPrompt />
          </>
        }
      >
        {(session) => <SidePanelBody session={session} />}
      </AuthGate>
    </div>
  );
}

mount(<SidePanel />);
