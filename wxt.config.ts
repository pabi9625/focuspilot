import { defineConfig } from 'wxt';
import extensionKey from './extension-key.json';
import { OPTIONAL_HOST_PERMISSIONS, PROVIDER_HOST_PERMISSIONS } from './lib/llm/hosts';

// See REQUIREMENTS.md §2, §9 (minimal permissions, strict CSP, no remote code).
export default defineConfig({
  modules: ['@wxt-dev/module-react'],
  imports: false, // explicit imports only
  // Expose GOOGLE_CLIENT_ID / MS_CLIENT_ID from .env (public OAuth client IDs, not secrets).
  vite: () => ({ envPrefix: ['VITE_', 'WXT_', 'GOOGLE_', 'MS_'] }),
  manifest: {
    name: 'FocusPilot',
    description: 'AI productivity agent: plans your work around your calendar and checks in while you do it.',
    // Public key only → stable extension ID (needed for the chromiumapp.org OAuth redirect
    // and the Supabase redirect allow-list). See extension-key.json for the resulting ID.
    key: extensionKey.key,
    permissions: ['storage', 'alarms', 'notifications', 'sidePanel', 'identity'],
    // Permission review (Phase 3) — each one is used:
    // storage: AI keys, tokens, settings (chrome.storage.local only) · alarms: 1-min check-in tick,
    // 15-min calendar sync · notifications: check-ins, reconnect, weekly insights · sidePanel: chat ·
    // identity: Google/Microsoft OAuth via launchWebAuthFlow. No tabs/scripting/history/content scripts.
    // Hosts: known AI provider APIs (FR-AI6; custom base URLs are requested at runtime), Google Calendar
    // API + user info (FR1), Microsoft Graph (FR1.6, read-only). login.microsoftonline.com is NOT listed:
    // its token endpoint must be called cross-origin for SPA apps (CORS), which it supports.
    host_permissions: [...PROVIDER_HOST_PERMISSIONS, 'https://www.googleapis.com/*', 'https://graph.microsoft.com/*'],
    optional_host_permissions: OPTIONAL_HOST_PERMISSIONS,
    content_security_policy: {
      extension_pages: "script-src 'self'; object-src 'self'; base-uri 'self'; form-action 'none'",
    },
    action: { default_title: 'FocusPilot' },
  },
});
