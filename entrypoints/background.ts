import { defineBackground } from 'wxt/utils/define-background';

// MV3 service worker: no in-memory state that matters (it can be killed at any time).
// Alarms, notifications and sync arrive in Phase 1+.
export default defineBackground(() => {
  chrome.runtime.onInstalled.addListener((details) => {
    if (details.reason === chrome.runtime.OnInstalledReason.INSTALL) {
      void chrome.tabs.create({ url: chrome.runtime.getURL('/onboarding.html') });
    }
  });
});
