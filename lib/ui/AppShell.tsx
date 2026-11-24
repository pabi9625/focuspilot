import type { ReactNode } from 'react';
import { Brain, Calendar, LayoutDashboard, ListChecks, MessageSquare, PanelRightClose, Settings, Sun } from 'lucide-react';
import { Logo } from './Logo';
import { urls } from './extension';
import { useSidePanelToggle } from './useSidePanel';

export type NavKey = 'today' | 'calendar' | 'dashboard' | 'tasks' | 'memory' | 'settings';

const NAV: { key: NavKey; label: string; href: () => string; Icon: typeof Sun }[] = [
  { key: 'today', label: 'Today', href: () => urls.dashboard('/today'), Icon: Sun },
  { key: 'calendar', label: 'Calendar', href: () => urls.dashboard('/calendar'), Icon: Calendar },
  { key: 'dashboard', label: 'Dashboard', href: () => urls.dashboard('/'), Icon: LayoutDashboard },
  { key: 'tasks', label: 'Tasks', href: () => urls.dashboard('/tasks'), Icon: ListChecks },
  { key: 'memory', label: 'Memory', href: () => urls.dashboard('/memory'), Icon: Brain },
  { key: 'settings', label: 'Settings', href: urls.options, Icon: Settings },
];

/** Left nav shared by the dashboard, calendar and settings pages. Stacks above content at phone width. */
export function AppShell({ active, children }: { active: NavKey; children: ReactNode }) {
  const chat = useSidePanelToggle();
  const ChatIcon = chat.open ? PanelRightClose : MessageSquare;
  return (
    <div className="flex min-h-screen flex-col bg-bg text-ink md:flex-row">
      {/* Stacks above the content at phone width; from tablet up it stays pinned while the page scrolls. */}
      <nav
        aria-label="Main"
        className="flex w-full flex-col gap-1 border-b border-line bg-surface px-4 py-5 md:sticky md:top-0 md:h-screen md:w-[240px] md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r"
      >
        <div className="flex items-center justify-between gap-2 px-2 pb-5 pt-1">
          <Logo size={32} />
          <button
            type="button"
            aria-label={chat.open ? 'Close chat' : 'Open chat'}
            aria-pressed={chat.open}
            title={chat.open ? 'Close chat' : 'Open chat'}
            disabled={!chat.ready}
            onClick={chat.toggle}
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] border transition-colors disabled:opacity-60 ${
              chat.open ? 'border-primary bg-primary text-surface hover:bg-primary-ink' : 'border-line-2 bg-surface text-primary hover:border-primary hover:bg-primary-soft'
            }`}
          >
            <ChatIcon size={17} strokeWidth={2.2} aria-hidden="true" />
          </button>
        </div>
        {NAV.map(({ key, label, href, Icon }) => {
          const current = key === active;
          return (
            <a
              key={key}
              href={href()}
              aria-current={current ? 'page' : undefined}
              className={
                current
                  ? 'relative flex items-center gap-2.5 rounded-input bg-bg px-3 py-2.5 text-[15px] font-semibold text-ink no-underline before:absolute before:inset-y-1.5 before:left-0 before:w-[3px] before:rounded-full before:bg-primary hover:text-ink'
                  : 'flex items-center gap-2.5 rounded-input px-3 py-2.5 text-[15px] font-medium text-ink-3 no-underline hover:bg-bg hover:text-ink'
              }
            >
              <Icon size={16} aria-hidden="true" />
              {label}
            </a>
          );
        })}
      </nav>
      <main className="min-w-0 flex-1 p-5 sm:p-8">{children}</main>
    </div>
  );
}

export function PageTitle({ children, subtitle }: { children: ReactNode; subtitle?: ReactNode }) {
  return (
    <header className="mb-6">
      <h1 className="m-0 font-display text-[34px] font-bold leading-none tracking-tight">{children}</h1>
      {subtitle && <p className="mb-0 mt-2 text-[15px] text-subtle">{subtitle}</p>}
    </header>
  );
}
