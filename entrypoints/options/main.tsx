import { AccountCard } from '../../lib/ui/AccountCard';
import { AppShell, PageTitle } from '../../lib/ui/AppShell';
import { AuthGate } from '../../lib/ui/AuthGate';
import { mount } from '../../lib/ui/mount';
import { Placeholder } from '../../lib/ui/Placeholder';

// Design: docs/ui/source/settings.dc.html
function Options() {
  return (
    <AppShell active="settings">
      <PageTitle>Settings</PageTitle>
      <AuthGate>
        {(session) => (
          <div className="flex max-w-3xl flex-col gap-5">
            <AccountCard session={session} />
            <Placeholder
              phase={1}
              title="AI providers & keys"
              items={['Add providers (OpenRouter, OpenAI, Anthropic, …)', 'Agent and insights models', 'Test on save']}
            />
            <Placeholder phase={1} title="Check-ins & hours" items={['Check-in interval', 'Wake, sleep and work hours']} />
            <Placeholder phase={2} title="Calendars" items={['Connect Google accounts', 'FocusPilot calendar']} />
            <Placeholder
              phase={2}
              title="Privacy"
              items={['Send event titles to AI', 'What is stored where', 'Delete all my data (Phase 3)']}
            />
          </div>
        )}
      </AuthGate>
    </AppShell>
  );
}

mount(<Options />);
