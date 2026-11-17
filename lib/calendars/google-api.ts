import { z } from 'zod';

export type FetchFn = typeof fetch;
const API = 'https://www.googleapis.com/calendar/v3';

export class GoogleApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GoogleApiError';
  }
}

export const GoogleCalendarEntry = z
  .object({
    id: z.string(),
    summary: z.string().optional(),
    description: z.string().optional(),
    primary: z.boolean().optional(),
    selected: z.boolean().optional(),
    accessRole: z.string().optional(),
  })
  .loose();
export type GoogleCalendarEntry = z.infer<typeof GoogleCalendarEntry>;

const EventTime = z.object({ date: z.string().optional(), dateTime: z.string().optional(), timeZone: z.string().optional() }).loose();

export const GoogleEvent = z
  .object({
    id: z.string(),
    status: z.string().optional(),
    summary: z.string().optional(),
    description: z.string().optional(),
    start: EventTime.optional(),
    end: EventTime.optional(),
    transparency: z.string().optional(),
    eventType: z.string().optional(),
    attendees: z.array(z.object({ self: z.boolean().optional(), responseStatus: z.string().optional() }).loose()).optional(),
    extendedProperties: z.object({ private: z.record(z.string(), z.string()).optional() }).loose().optional(),
  })
  .loose();
export type GoogleEvent = z.infer<typeof GoogleEvent>;

const ListPage = <T extends z.ZodType>(item: T) =>
  z.object({ items: z.array(item).default([]), nextPageToken: z.string().optional() }).loose();

export type EventInput = {
  summary: string;
  description: string;
  start: { dateTime: string };
  end: { dateTime: string };
  transparency: 'opaque';
  extendedProperties: { private: Record<string, string> };
};

/** Thin, typed Google Calendar client. The access token comes from the caller (never stored here). */
export class GoogleCalendarApi {
  constructor(
    private readonly token: () => Promise<string>,
    private readonly fetchFn: FetchFn = (...a) => fetch(...a),
  ) {}

  private async request(path: string, init: RequestInit = {}): Promise<unknown> {
    const res = await this.fetchFn(path.startsWith('http') ? path : `${API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${await this.token()}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
    });
    if (res.status === 204) return null;
    if (!res.ok) {
      let message = `Google Calendar error ${res.status}`;
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body.error?.message) message = `${message}: ${body.error.message}`;
      } catch {
        // no body
      }
      throw new GoogleApiError(res.status, message);
    }
    return res.json();
  }

  async userEmail(): Promise<string> {
    const info = z
      .object({ email: z.string() })
      .loose()
      .parse(await this.request('https://www.googleapis.com/oauth2/v3/userinfo'));
    return info.email;
  }

  async listCalendars(): Promise<GoogleCalendarEntry[]> {
    const out: GoogleCalendarEntry[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({ maxResults: '250', ...(pageToken ? { pageToken } : {}) });
      const page = ListPage(GoogleCalendarEntry).parse(await this.request(`/users/me/calendarList?${q}`));
      out.push(...page.items);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  async listEvents(calendarId: string, timeMin: string, timeMax: string): Promise<GoogleEvent[]> {
    const out: GoogleEvent[] = [];
    let pageToken: string | undefined;
    do {
      const q = new URLSearchParams({
        timeMin,
        timeMax,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '2500',
        ...(pageToken ? { pageToken } : {}),
      });
      const page = ListPage(GoogleEvent).parse(await this.request(`/calendars/${encodeURIComponent(calendarId)}/events?${q}`));
      out.push(...page.items);
      pageToken = page.nextPageToken;
    } while (pageToken);
    return out;
  }

  async getCalendar(calendarId: string): Promise<GoogleCalendarEntry | null> {
    try {
      return GoogleCalendarEntry.parse(await this.request(`/calendars/${encodeURIComponent(calendarId)}`));
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return null;
      throw e;
    }
  }

  async createCalendar(summary: string, description: string, timeZone: string): Promise<GoogleCalendarEntry> {
    return GoogleCalendarEntry.parse(
      await this.request('/calendars', { method: 'POST', body: JSON.stringify({ summary, description, timeZone }) }),
    );
  }

  /** Writes are only exposed through FocusPilotCalendar (below) so they can't target other calendars. */
  async _insertEvent(calendarId: string, event: EventInput): Promise<GoogleEvent> {
    return GoogleEvent.parse(
      await this.request(`/calendars/${encodeURIComponent(calendarId)}/events`, { method: 'POST', body: JSON.stringify(event) }),
    );
  }
  async _patchEvent(calendarId: string, eventId: string, event: Partial<EventInput>): Promise<GoogleEvent> {
    return GoogleEvent.parse(
      await this.request(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        body: JSON.stringify(event),
      }),
    );
  }
  async _deleteEvent(calendarId: string, eventId: string): Promise<void> {
    try {
      await this.request(`/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { method: 'DELETE' });
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return; // already gone
      throw e;
    }
  }
  async _deleteCalendar(calendarId: string): Promise<void> {
    try {
      await this.request(`/calendars/${encodeURIComponent(calendarId)}`, { method: 'DELETE' });
    } catch (e) {
      if (e instanceof GoogleApiError && (e.status === 404 || e.status === 410)) return;
      throw e;
    }
  }
}

/** Marker in the dedicated calendar's description — also used to exclude it from busy-time sync. */
export const FOCUSPILOT_CALENDAR_MARKER = 'Created by FocusPilot';

/**
 * The ONLY write path to Google Calendar: bound to the dedicated FocusPilot calendar (FR1.4, CLAUDE.md).
 */
export class FocusPilotCalendar {
  constructor(
    private readonly api: GoogleCalendarApi,
    readonly calendarId: string,
  ) {}
  list(timeMin: string, timeMax: string) {
    return this.api.listEvents(this.calendarId, timeMin, timeMax);
  }
  insert(event: EventInput) {
    return this.api._insertEvent(this.calendarId, event);
  }
  patch(eventId: string, event: Partial<EventInput>) {
    return this.api._patchEvent(this.calendarId, eventId, event);
  }
  delete(eventId: string) {
    return this.api._deleteEvent(this.calendarId, eventId);
  }
  /** FR9.4: remove the whole FocusPilot calendar — only if it really is ours (marker check). */
  async removeCalendar(): Promise<boolean> {
    const cal = await this.api.getCalendar(this.calendarId);
    if (!cal) return false;
    if (!(cal.description ?? '').includes(FOCUSPILOT_CALENDAR_MARKER)) {
      throw new Error('Refusing to delete a calendar FocusPilot did not create.');
    }
    await this.api._deleteCalendar(this.calendarId);
    return true;
  }
}
