import { z } from 'zod';
import type { FetchFn } from './google-api';

/** Thin, typed, READ-ONLY Microsoft Graph calendar client (FR1.6). No write methods exist. */
const GRAPH = 'https://graph.microsoft.com/v1.0';

export class GraphApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'GraphApiError';
  }
}

export const GraphCalendar = z.object({ id: z.string(), name: z.string().optional(), isDefaultCalendar: z.boolean().optional() }).loose();
export type GraphCalendar = z.infer<typeof GraphCalendar>;

const GraphTime = z.object({ dateTime: z.string(), timeZone: z.string().optional() }).loose();

export const GraphEvent = z
  .object({
    id: z.string(),
    subject: z.string().nullable().optional(),
    start: GraphTime.optional(),
    end: GraphTime.optional(),
    isAllDay: z.boolean().optional(),
    isCancelled: z.boolean().optional(),
    /** free | tentative | busy | oof | workingElsewhere | unknown */
    showAs: z.string().optional(),
    responseStatus: z.object({ response: z.string().optional() }).loose().nullable().optional(),
  })
  .loose();
export type GraphEvent = z.infer<typeof GraphEvent>;

const Page = <T extends z.ZodType>(item: T) => z.object({ value: z.array(item).default([]), '@odata.nextLink': z.string().optional() }).loose();
const Me = z.object({ mail: z.string().nullable().optional(), userPrincipalName: z.string().optional() }).loose();

const MAX_PAGES = 50;

export class GraphCalendarApi {
  constructor(
    private readonly token: () => Promise<string>,
    private readonly fetchFn: FetchFn = (...a) => fetch(...a),
  ) {}

  private async get(pathOrUrl: string): Promise<unknown> {
    const res = await this.fetchFn(pathOrUrl.startsWith('http') ? pathOrUrl : `${GRAPH}${pathOrUrl}`, {
      headers: { Authorization: `Bearer ${await this.token()}`, Prefer: 'outlook.timezone="UTC"' },
    });
    if (!res.ok) {
      let message = `Microsoft Graph error ${res.status}`;
      try {
        const body = (await res.json()) as { error?: { message?: string } };
        if (body.error?.message) message = `${message}: ${body.error.message}`;
      } catch {
        // no body
      }
      throw new GraphApiError(res.status, message);
    }
    return res.json();
  }

  private async all<T extends z.ZodType>(first: string, item: T): Promise<z.infer<T>[]> {
    const out: z.infer<T>[] = [];
    let next: string | undefined = first;
    for (let i = 0; next && i < MAX_PAGES; i++) {
      const page = Page(item).parse(await this.get(next));
      out.push(...page.value);
      next = page['@odata.nextLink'];
    }
    return out;
  }

  async userEmail(): Promise<string> {
    const me = Me.parse(await this.get('/me?$select=mail,userPrincipalName'));
    const email = me.mail ?? me.userPrincipalName;
    if (!email) throw new GraphApiError(500, 'Microsoft did not return an email for this account');
    return email.toLowerCase();
  }

  listCalendars(): Promise<GraphCalendar[]> {
    return this.all('/me/calendars?$select=id,name,isDefaultCalendar&$top=100', GraphCalendar);
  }

  /** Occurrences (recurring events expanded) overlapping [fromIso, toIso). Times come back in UTC. */
  listEvents(calendarId: string, fromIso: string, toIso: string): Promise<GraphEvent[]> {
    const q = new URLSearchParams({
      startDateTime: fromIso,
      endDateTime: toIso,
      $select: 'id,subject,start,end,isAllDay,isCancelled,showAs,responseStatus',
      $top: '200',
    });
    return this.all(`/me/calendars/${encodeURIComponent(calendarId)}/calendarView?${q.toString()}`, GraphEvent);
  }
}
