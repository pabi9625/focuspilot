import { defineConfig } from 'wxt';
import extensionKey from './extension-key.json';

// See REQUIREMENTS.md §2, §9 (minimal permissions, strict CSP, no remote code).
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: false, // explicit imports only
  manifest: {
    name: 'FocusPilot',
    description: 'AI productivity agent: plans your work around your calendar and checks in while you do it.',
    // Public key only → stable extension ID (needed for the chromiumapp.org OAuth redirect
    // and the Supabase redirect allow-list). See extension-key.json for the resulting ID.
    key: extensionKey.key,
    permissions: ['storage', 'alarms', 'notifications', 'sidePanel', 'identity'],
    // AI provider domains are added in Phase 1 (FR-AI6).
    host_permissions: [],
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; base-uri 'self'; form-action 'none'",
    },
    action: { default_title: 'FocusPilot' },
  },
});
