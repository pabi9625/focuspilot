import { formatDayTime, formatTime, formatTimeRange } from '../time';

/**
 * chrome.notifications content. Only title, message, context, icon and at most 2 buttons are real
 * (docs/ui/README.md). Copy follows docs/ui/source/notification.dc.html.
 */
export type NotificationContent = {
  title: string;
  message: string;
  contextMessage?: string;
  buttons?: string[];
  requireInteraction?: boolean;
};

export interface Notifier {
  show(id: string, content: NotificationContent): Promise<void>;
  clear(id: string): Promise<void>;
}

export const CHECKIN_BUTTONS = ['On it / Done', 'Not doing it'];
export const OFFLINE_BUTTONS = ["Yes, I'm offline", 'Not yet'];

export const notificationId = {
  checkin: (blockId: string, slotAt: number, final: boolean) => `ci|${blockId}|${slotAt}|${final ? 1 : 0}`,
  offline: (day: string) => `off|${day}`,
  catchup: (at: number) => `cu|${at}`,
  info: (at: number) => `info|${at}`,
  reconnect: (email: string) => `rc|${email}`,
};

export type ParsedNotificationId =
  | { kind: 'checkin'; blockId: string; slotAt: number; final: boolean }
  | { kind: 'offline' }
  | { kind: 'catchup' }
  | { kind: 'info' }
  | { kind: 'reconnect'; email: string };

export function parseNotificationId(id: string): ParsedNotificationId | null {
  const [kind, a, b, c] = id.split('|');
  if (kind === 'ci' && a && b) return { kind: 'checkin', blockId: a, slotAt: Number(b), final: c === '1' };
  if (kind === 'off') return { kind: 'offline' };
  if (kind === 'cu') return { kind: 'catchup' };
  if (kind === 'info') return { kind: 'info' };
  if (kind === 'rc' && a) return { kind: 'reconnect', email: a };
  return null;
}

type BlockInfo = { title: string; start: number; end: number };

export function checkinContent(
  block: BlockInfo,
  slotAt: number,
  final: boolean,
  followup: boolean,
  tz: string,
  now: number,
): NotificationContent {
  const range = formatTimeRange(block.start, block.end, tz);
  const left = Math.max(0, Math.round((block.end - now) / 60_000));
  const title = followup
    ? `Still on “${block.title}”?`
    : final
      ? `Did you finish “${block.title}”?`
      : `Are you on “${block.title}”?`;
  return {
    title,
    message: final ? `Planned ${range} · block ended` : `Planned ${range} · ${left} min left`,
    contextMessage: `Check-in · ${formatTime(slotAt, tz)}`,
    buttons: CHECKIN_BUTTONS,
    requireInteraction: true,
  };
}

export function catchupContent(missedBlocks: number): NotificationContent {
  return {
    title: `You missed ${missedBlocks} check-in${missedBlocks === 1 ? '' : 's'}`,
    message: 'What did you get done? Open FocusPilot to catch up.',
    contextMessage: 'Catch-up',
    requireInteraction: true,
  };
}

export function offlineContent(wake: number | null, tz: string, now: number): NotificationContent {
  return {
    title: 'Are you going offline for the night?',
    message: wake ? `I'll pause check-ins until ${formatDayTime(wake, tz, now)}.` : "I'll pause check-ins until you're back.",
    buttons: OFFLINE_BUTTONS,
  };
}

export function movedContent(title: string, start: number, tz: string, now: number): NotificationContent {
  return { title: 'Plan updated', message: `Moved “${title}” to ${formatDayTime(start, tz, now, true)}.` };
}

/** FR1.2: silent token renewal failed. */
export function reconnectContent(email: string): NotificationContent {
  return {
    title: `Reconnect ${email}`,
    message: 'FocusPilot lost access to this Google Calendar. Click to reconnect it in Settings.',
    contextMessage: 'Calendars',
    requireInteraction: true,
  };
}

export function goodnightContent(summary: string): NotificationContent {
  return { title: 'Good night', message: summary };
}
