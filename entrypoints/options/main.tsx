import { AccountCard } from '../../lib/ui/AccountCard';
import { AppShell, PageTitle } from '../../lib/ui/AppShell';
import { AuthGate } from '../../lib/ui/AuthGate';
import { mount } from '../../lib/ui/mount';
import { Placeholder } from '../../lib/ui/Placeholder';
import { HoursSection } from '../../lib/ui/settings/HoursSection';
import { ProvidersSection } from '../../lib/ui/settings/ProvidersSection';
import { useRepo } from '../../lib/ui/usePlan';

// Design: docs/ui/source/settings.dc.html
function SettingsBody({ session }: { session: Parameters<typeof AccountCard>[0]['session'] }) {
  const repo = useRepo();
  return (
    <div className="flex max-w-[860px] flex-col gap-5">
      <ProvidersSection />
      <HoursSection repo={repo} />
      <Placeholder phase={2} title="Calendars" items={['Connect Google accounts', 'FocusPilot calendar']} />
      <Placeholder phase={2} title="Privacy" items={['Send event titles to AI', 'What is stored where', 'Delete all my data (Phase 3)']} />
      <AccountCard session={session} />
    </div>
  );
}

function Options() {
  return (
    <AppShell active="settings">
      <PageTitle>Settings</PageTitle>
      <AuthGate>{(session) => <SettingsBody session={session} />}</AuthGate>
    </AppShell>
  );
}

mount(<Options />);
