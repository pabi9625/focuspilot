import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell, PageTitle, type NavKey } from '../../lib/ui/AppShell';
import { AuthGate } from '../../lib/ui/AuthGate';
import { mount } from '../../lib/ui/mount';
import { Placeholder } from '../../lib/ui/Placeholder';

type PageDef = { path: string; nav: NavKey; title: string; phase: 1 | 2 | 3; items: string[] };

// Empty pages for Phase 0. Designs: docs/ui/source/dashboard.dc.html and calendar.dc.html.
const PAGES: PageDef[] = [
  {
    path: '/',
    nav: 'dashboard',
    title: 'This week',
    phase: 2,
    items: [
      'KPIs: completion rate, focus hours, streak, rest honored',
      'Planned vs done, best-hours heatmap, completion by category',
      'Weekly AI insights (Phase 3)',
    ],
  },
  {
    path: '/today',
    nav: 'today',
    title: 'Today',
    phase: 2,
    items: ['Planned vs actual timeline', 'Current block and next block'],
  },
  {
    path: '/calendar',
    nav: 'calendar',
    title: 'Calendar',
    phase: 2,
    items: [
      'Week and day view of events, AI blocks, free time and off time',
      '"Why this slot?" panel with scheduler reasons',
      "This week's work and the rules used",
    ],
  },
  {
    path: '/tasks',
    nav: 'tasks',
    title: 'Tasks',
    phase: 1,
    items: ['Tasks created in chat, with estimates, deadlines and progress'],
  },
  {
    path: '/memory',
    nav: 'memory',
    title: 'Memory',
    phase: 2,
    items: ['Preferences FocusPilot remembers about you — view and delete them'],
  },
];

function Dashboard() {
  return (
    <HashRouter>
      <Routes>
        {PAGES.map((p) => (
          <Route
            key={p.path}
            path={p.path}
            element={
              <AppShell active={p.nav}>
                <PageTitle>{p.title}</PageTitle>
                <AuthGate>
                  {() => <Placeholder phase={p.phase} title={`${p.title} — not built yet`} items={p.items} />}
                </AuthGate>
              </AppShell>
            }
          />
        ))}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}

mount(<Dashboard />);
