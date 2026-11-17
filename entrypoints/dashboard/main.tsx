import type { ReactNode } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppShell, type NavKey } from '../../lib/ui/AppShell';
import { AuthGate } from '../../lib/ui/AuthGate';
import { mount } from '../../lib/ui/mount';
import { CalendarPage } from '../../lib/ui/pages/CalendarPage';
import { DashboardPage } from '../../lib/ui/pages/DashboardPage';
import { MemoryPage } from '../../lib/ui/pages/MemoryPage';
import { TasksPage } from '../../lib/ui/pages/TasksPage';
import { TodayPage } from '../../lib/ui/pages/TodayPage';

// Designs: docs/ui/source/dashboard.dc.html (route /) and calendar.dc.html (route /calendar).
function Page({ nav, children }: { nav: NavKey; children: ReactNode }) {
  return (
    <AppShell active={nav}>
      <AuthGate>{() => children}</AuthGate>
    </AppShell>
  );
}

function Dashboard() {
  return (
    <HashRouter>
      <Routes>
        <Route path="/" element={<Page nav="dashboard"><DashboardPage /></Page>} />
        <Route path="/today" element={<Page nav="today"><TodayPage /></Page>} />
        <Route path="/calendar" element={<Page nav="calendar"><CalendarPage /></Page>} />
        <Route path="/tasks" element={<Page nav="tasks"><TasksPage /></Page>} />
        <Route path="/memory" element={<Page nav="memory"><MemoryPage /></Page>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </HashRouter>
  );
}

mount(<Dashboard />);
