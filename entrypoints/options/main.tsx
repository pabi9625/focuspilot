import { AccountCard } from '../../lib/ui/AccountCard';
import { AppShell, PageTitle } from '../../lib/ui/AppShell';
import { AuthGate } from '../../lib/ui/AuthGate';
import { mount } from '../../lib/ui/mount';
import { CalendarsSection } from '../../lib/ui/settings/CalendarsSection';
import { HoursSection } from '../../lib/ui/settings/HoursSection';
import { PrivacySection } from '../../lib/ui/settings/PrivacySection';
import { ProvidersSection } from '../../lib/ui/settings/ProvidersSection';
import { UsageSection } from '../../lib/ui/settings/UsageSection';
import { useRepo } from '../../lib/ui/usePlan';

// Design: docs/ui/source/settings.dc.html
function SettingsBody({ session }: { session: Parameters<typeof AccountCard>[0]['session'] }) {
  const repo = useRepo();
  return (
    // One column up to large screens; then two columns so wide windows are used:
    // providers across the top, hours on the left, the shorter cards stacked on the right.
    <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-2">
      <div className="xl:col-span-2">
        <ProvidersSection />
      </div>
      <HoursSection repo={repo} />
      <div className="flex flex-col gap-5">
        <CalendarsSection />
        <UsageSection />
        <PrivacySection />
        <AccountCard session={session} />
      </div>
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
