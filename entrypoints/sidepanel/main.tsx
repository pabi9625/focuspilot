import type { Session } from '@supabase/supabase-js';
import { ChevronDown, ChevronsDownUp, ChevronsUpDown, Send, Settings, SquarePen } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { KV_KEYS, PendingCheckin } from '../../lib/background/state';
import type { CheckinStatus } from '../../lib/db/schema';
import { idbKV } from '../../lib/local/kv';
import { formatDay, formatDayTime, formatDuration, formatTime, formatTimeRange } from '../../lib/time';
import { answerCheckin, changeMode } from '../../lib/ui/actions';
import { AuthGate } from '../../lib/ui/AuthGate';
import { ChatThread } from '../../lib/ui/chat/ChatThread';
import { useChat } from '../../lib/ui/chat/useChat';
import { openTab, urls } from '../../lib/ui/extension';
import { ModePill } from '../../lib/ui/ModeToggle';
import { mount } from '../../lib/ui/mount';
import { ProgressBar } from '../../lib/ui/PlanBits';
import { Strip, Tag } from '../../lib/ui/Strip';
import { usePlan, type PlanBlock } from '../../lib/ui/usePlan';
import { registerSidePanel } from '../../lib/ui/useSidePanel';

// Design: docs/ui/source/sidepanel.dc.html (400 × full height)

type HeaderProps = {
  mode?: 'on' | 'off';
  busy?: boolean;
  onMode?: (m: 'on' | 'off') => void;
  /** Collapse / expand the Now + Up next area. */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** Start a fresh conversation (older messages are no longer sent to the AI). */
  onNewChat?: () => void;
  newChatDisabled?: boolean;
};

function Header({ mode, busy, onMode, collapsed, onToggleCollapsed, onNewChat, newChatDisabled }: HeaderProps) {
  const Toggle = collapsed ? ChevronsUpDown : ChevronsDownUp;
  return (
    // Compact bar: the browser's side-pane title already shows the FocusPilot name and icon.
    <header className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-4 py-2">
      <div className="flex items-center">{onMode && <ModePill mode={mode} disabled={busy} onChange={onMode} />}</div>
      <div className="flex items-center gap-2">
        {onNewChat && (
          <button
            type="button"
            aria-label="New chat"
            title="New chat"
            disabled={newChatDisabled}
            onClick={onNewChat}
            className="flex h-8 w-8 items-center justify-center rounded-input border border-line bg-surface hover:border-line-2 hover:bg-bg disabled:opacity-60"
          >
            <SquarePen size={16} className="text-subtle" aria-hidden="true" />
          </button>
        )}
        {onToggleCollapsed && (
          <button
            type="button"
            aria-label={collapsed ? 'Show current and next block' : 'Hide current and next block'}
            aria-expanded={!collapsed}
            aria-controls="fp-now-area"
            title={collapsed ? 'Show plan' : 'Hide plan'}
            onClick={onToggleCollapsed}
            className="flex h-8 w-8 items-center justify-center rounded-input border border-line bg-surface hover:border-line-2 hover:bg-bg"
          >
            <Toggle size={16} className="text-subtle" aria-hidden="true" />
          </button>
        )}
        <button
          type="button"
          aria-label="Settings"
          onClick={() => void openTab(urls.options())}
          className="flex h-8 w-8 items-center justify-center rounded-input border border-line bg-surface hover:border-line-2 hover:bg-bg"
        >
          <Settings size={16} className="text-subtle" aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

/** Per-device UI preference (not data): whether the top area is collapsed. */
const COLLAPSED_KEY = 'focuspilot.sidepanel.collapsed';
function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}
function writeCollapsed(v: boolean) {
  try {
    localStorage.setItem(COLLAPSED_KEY, v ? '1' : '0');
  } catch {
    // storage unavailable — keep it for this session only
  }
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
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      writeCollapsed(!c);
      return !c;
    });
  // Opened from a check-in notification → show the check-in buttons even if the area was hidden.
  useEffect(() => {
    if (pending) setCollapsed(false);
  }, [pending]);
  const input = useRef<HTMLTextAreaElement>(null);
  const tz = plan.timezone;

  // A check-in clicked in a notification → show that block with all options (FR4.2, FR4.9).
  useEffect(() => {
    void idbKV.get(KV_KEYS.pending).then((raw) => {
      const p = PendingCheckin.safeParse(raw);
      if (p.success && Date.now() - p.data.at < 30 * 60_000) setPending(p.data);
    });
  }, [plan.blocks]);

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

  return (
    <>
      <Header
        mode={mode}
        busy={busy || plan.loading}
        onMode={(m) => void onMode(m)}
        collapsed={collapsed}
        onToggleCollapsed={toggleCollapsed}
        onNewChat={() => {
          setCheckinFor(null);
          void chat.newChat();
        }}
        newChatDisabled={chat.sending || !chat.messages.length}
      />

      {collapsed && (
        <CollapsedBar
          label={mode === 'off' ? 'Off' : focus ? (plan.now < focus.end ? 'Now' : 'Just ended') : plan.inFreeTime ? 'Free time' : plan.upNext ? 'Up next' : 'Now'}
          text={
            mode === 'off'
              ? "You're offline"
              : focus
                ? `${focus.title} · ${formatTimeRange(focus.start, focus.end, tz)}`
                : plan.inFreeTime || (plan.upNext ? `${formatDayTime(plan.upNext.start, tz, plan.now)} · ${plan.upNext.title}` : 'Nothing scheduled')
          }
          attention={mode !== 'off' && !!focus}
          onExpand={toggleCollapsed}
        />
      )}

      <div id="fp-now-area" hidden={collapsed} className="shrink-0 border-b border-line pb-3">
        {mode === 'off' ? (
          <section className="card mx-4 mt-3.5 flex flex-col gap-2.5 p-4">
            <h2 className="m-0 font-display text-[22px] font-semibold leading-tight">You're offline</h2>
            <span className="text-xs text-subtle">
              {offUntil ? `No check-ins until ${formatDayTime(offUntil, tz, plan.now)}.` : 'No check-ins until you switch back on.'}
            </span>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => void onMode('on')}>
              I'm back on
            </button>
          </section>
        ) : focus ? (
          <div className="mx-4 mt-3.5 flex flex-col gap-3">
            <Strip
              size="lg"
              state={plan.now < focus.end ? 'now' : 'planned'}
              aria-label="Current block"
              times={[formatTime(focus.start, tz), formatTime(focus.end, tz)]}
              title={focus.title}
              aside={
                <>
                  <Tag tone={plan.now < focus.end ? 'now' : 'neutral'}>{plan.now < focus.end ? 'Now' : 'Just ended'}</Tag>
                  <span className="text-xs text-subtle">{focus.category}</span>
                </>
              }
            >
              <div className="mt-1 flex flex-col gap-1.5">
                <ProgressBar value={(plan.now - focus.start) / (focus.end - focus.start)} live={plan.now < focus.end} />
                <span className="text-[13px] text-subtle">
                  {plan.now < focus.end
                    ? `${formatDuration((focus.end - plan.now) / 60_000)} left, next check-in at ${formatTime(nextCheckinAt(focus, plan.settings.checkinIntervalMinutes, plan.now), tz)}`
                    : 'How did it go?'}
                </span>
              </div>
            </Strip>
            <div className="font-display text-[17px] font-semibold">{plan.now < focus.end ? 'Are you on it?' : 'Did you finish?'}</div>
            <CheckinButtons disabled={busy} onAnswer={(s) => void answer(focus, s)} onSomethingElse={() => somethingElse(focus)} />
            {notice && (
              <p className="m-0 text-[13px] text-ink-3" role="status">
                {notice}
              </p>
            )}
          </div>
        ) : (
          <section className="card mx-4 mt-3.5 flex flex-col gap-1.5 p-4">
            <span className={`label ${plan.inFreeTime ? 'text-free-ink' : 'text-muted'}`}>{plan.inFreeTime ? 'Free time' : 'Right now'}</span>
            <h2 className="m-0 font-display text-[22px] font-semibold leading-tight">
              {plan.loading ? 'Loading…' : plan.inFreeTime ? plan.inFreeTime : 'Nothing scheduled right now'}
            </h2>
            {notice && (
              <p className="m-0 text-xs text-ink-3" role="status">
                {notice}
              </p>
            )}
            {plan.error && (
              <p role="alert" className="m-0 text-xs text-warn-ink">
                {plan.error}
              </p>
            )}
          </section>
        )}

        {plan.upNext && mode !== 'off' && (
          <div className="mx-4 mt-2.5 flex flex-col gap-1">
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

        {plan.missed.filter((b) => b.id !== focus?.id).length > 0 && mode !== 'off' && (
          <section className="card mx-4 mt-2.5 flex flex-col gap-2.5 border-warn-line p-3.5" aria-label="Catch up">
            <span className="text-sm font-semibold">
              You missed {plan.missed.length} check-in{plan.missed.length === 1 ? '' : 's'}. What did you get done?
            </span>
            {plan.missed
              .filter((b) => b.id !== focus?.id)
              .map((b) => (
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

/** One-line summary shown when the top area is hidden. Highlighted while a block is running. */
function CollapsedBar({ label, text, attention, onExpand }: { label: string; text: string; attention: boolean; onExpand: () => void }) {
  return (
    <button
      type="button"
      onClick={onExpand}
      aria-controls="fp-now-area"
      aria-expanded={false}
      className={`flex shrink-0 items-center gap-2.5 border-b px-4 py-2.5 text-left ${attention ? 'border-beacon-line bg-beacon-soft' : 'border-line bg-surface'} hover:bg-bg`}
    >
      {attention && <span className="h-2 w-2 shrink-0 animate-beacon rounded-full bg-beacon" aria-hidden="true" />}
      <span className={`label shrink-0 ${attention ? 'text-beacon-ink' : 'text-subtle'}`}>{label}</span>
      <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-ink">{text}</span>
      {attention && <span className="shrink-0 whitespace-nowrap text-xs font-semibold text-beacon-ink">Check in</span>}
      <ChevronDown size={16} className="shrink-0 text-subtle" aria-hidden="true" />
    </button>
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
