/** Helpers for opening extension pages. */

export const pageUrl = (path: string) => chrome.runtime.getURL(path);

export const urls = {
  onboarding: () => pageUrl('/onboarding.html'),
  dashboard: (route = '/') => pageUrl(`/dashboard.html#${route}`),
  options: () => pageUrl('/options.html'),
};

export async function openTab(url: string): Promise<void> {
  await chrome.tabs.create({ url });
}

/** Opens the side panel in the current window. Must be called from a user gesture. */
export async function openSidePanel(): Promise<void> {
  const win = await chrome.windows.getCurrent();
  if (win.id !== undefined) await chrome.sidePanel.open({ windowId: win.id });
}
