// Real connections for integrations that take an API key (Cal.com, GoHighLevel,
// Twenty). The key is checked with the provider before it's kept, then stored
// sealed; only this service ever opens it, to talk to the provider for the
// workspace.

import { Inject, Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { type BookingHours, cleanBookingHours } from "@outreach/core/booking-hours";
import { integrationInfo } from "@outreach/core/integrations";
import { Types } from "mongoose";
import { ApiError, notFound, unprocessable } from "../../common/errors";
import { seal, secretKey, unseal } from "../../common/secrets";
import { integrationOut } from "../../common/serialize";
import { ENV, type Env } from "../../config/env";
import type { M } from "../../db/models";
import { CalCom } from "./calcom";
import { Ghl } from "./ghl";
import { GoogleCalendar } from "./google-calendar";
import { OAUTH_PROVIDERS, type OAuthProvider, OAuthToken, authorizeUrl, exchangeCode, isOAuthProvider, oauthApp, readState, redirectUri, signState } from "./oauth";
import { Outlook } from "./outlook";
import { Twenty } from "./twenty";
import { type Bookable, type CalendarClient, type CrmClient, ProviderError } from "./providers";

export interface Calendar {
  client: CalendarClient;
  eventType: Bookable;
}

type KeyClient = CalCom | Ghl | Twenty;

@Injectable()
export class ConnectionsService {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @InjectModel("Integration") private readonly integrations: M<"Integration">,
    @InjectModel("Membership") private readonly memberships: M<"Membership">,
    @InjectModel("Workspace") private readonly workspaces: M<"Workspace">,
  ) {}

  private sealKey(): Buffer {
    const key = secretKey(this.env.INTEGRATIONS_KEY);
    if (!key) throw unprocessable("Connecting with a key isn't set up on this server yet.");
    return key;
  }

  /** A client for a provider with a key (and, for GHL, the sub-account). */
  client(provider: string, apiKey: string, accountId?: string | null): KeyClient {
    if (provider === "calcom") return new CalCom(apiKey, this.env.CALCOM_API_URL);
    if (provider === "gohighlevel") {
      if (!accountId) throw unprocessable("Add the sub-account ID too.");
      return new Ghl(apiKey, accountId, this.env.GHL_API_URL);
    }
    if (provider === "twenty") {
      const base = (accountId || this.env.TWENTY_API_URL).trim().replace(/\/+$/, "");
      if (!/^https?:\/\/[^/\s]+/.test(base)) throw unprocessable("The server address should look like https://crm.example.com.");
      // Anything but Twenty Cloud (or this server's configured address) is someone's own server: guarded.
      return new Twenty(apiKey, base, base !== this.env.TWENTY_API_URL.replace(/\/+$/, ""));
    }
    throw notFound("That integration");
  }

  /** Check the key with the provider, then keep it (sealed) with the account it belongs to. */
  async connectWithKey(ws: Types.ObjectId, provider: string, apiKey: string, accountId?: string) {
    const info = integrationInfo(provider);
    if (!info?.apiKey) throw notFound("That integration");
    if (info.apiKey.account && !info.apiKey.account.optional && !accountId?.trim()) throw unprocessable(`Add the ${info.apiKey.account.label.charAt(0).toLowerCase()}${info.apiKey.account.label.slice(1)} too.`);
    const key = this.sealKey();
    const client = this.client(provider, apiKey, accountId?.trim());
    let account: string;
    let calendars: Bookable[];
    if (client instanceof CalCom) {
      const me = await client.me().catch(toApiError);
      account = me.email || me.username;
      calendars = await client.calendars().catch(toApiError);
    } else if (client instanceof Twenty) {
      await client.check().catch(toApiError);
      account = new URL((accountId?.trim() || this.env.TWENTY_API_URL).replace(/\/+$/, "")).host;
      calendars = [];
    } else {
      // Listing calendars proves the token works for this sub-account.
      calendars = await client.calendars().catch(toApiError);
      account = (await client.locationName()) || `Sub-account ${client.locationId}`;
    }
    const first = calendars[0];
    const doc = await this.integrations
      .findOneAndUpdate(
        { workspaceId: ws, providerId: provider },
        {
          $set: { connected: true, hasKey: true, secret: seal(key, apiKey), accountId: accountId?.trim().replace(/\/+$/, "") || null, account, eventType: first ? { id: first.id, name: first.name, minutes: first.minutes } : null },
          $unset: { lastError: 1 },
        },
        { upsert: true, new: true },
      )
      .lean();
    return integrationOut(doc!);
  }

  private async open(ws: Types.ObjectId, provider: string) {
    const doc = await this.integrations.findOne({ workspaceId: ws, providerId: provider, connected: true, hasKey: true }).select("+secret").lean();
    if (!doc?.secret) return null;
    const key = this.sealKey();
    if (isOAuthProvider(provider)) {
      const app = oauthApp(this.env, provider);
      if (!app) throw unprocessable(`${integrationInfo(provider)?.name ?? provider} isn't set up on this server.`);
      const { refresh } = JSON.parse(unseal(key, doc.secret)) as { refresh: string };
      // Microsoft hands out a new refresh token as it goes: keep the newest.
      const token = new OAuthToken(provider, app, refresh, async (next) => void (await this.integrations.updateOne({ _id: doc._id }, { $set: { secret: seal(key, JSON.stringify({ refresh: next })) } })));
      const hours = cleanBookingHours(doc.booking as Partial<BookingHours> | null, await this.zoneOf(ws));
      const calendarId = String((doc.eventType as Bookable | null)?.id ?? "primary");
      return { doc, client: provider === "google_calendar" ? new GoogleCalendar(token, hours, calendarId) : new Outlook(token, hours, calendarId) };
    }
    return { doc, client: this.client(provider, unseal(key, doc.secret), doc.accountId) };
  }

  private async zoneOf(ws: Types.ObjectId): Promise<string> {
    const w = await this.workspaces.findById(ws).select("settings.timezone").lean();
    return (w?.settings as { timezone?: string } | undefined)?.timezone || "UTC";
  }

  // --- Google Calendar and Outlook: connected by signing in (owner 2026-12-11) ---

  /** The sign-in calendars this server can offer (its OAuth app keys are set). */
  oauthReady(): OAuthProvider[] {
    return OAUTH_PROVIDERS.filter((p) => oauthApp(this.env, p));
  }

  /** Where the owner signs in to connect this calendar. */
  oauthStart(ws: Types.ObjectId, userId: string, provider: string): { url: string } {
    if (!isOAuthProvider(provider)) throw notFound("That integration");
    const app = oauthApp(this.env, provider);
    if (!app) throw unprocessable(`${integrationInfo(provider)?.name} isn't set up on this server yet.`);
    const state = signState(this.sealKey(), { ws: String(ws), provider, user: userId });
    return { url: authorizeUrl(provider, app, redirectUri(this.env), state) };
  }

  /**
   * Back from the sign-in: the code becomes a lasting sign-in, kept sealed, and the account's main calendar is picked
   * with weekday office hours in the workspace's time zone. Whoever started it must still be an owner or admin.
   */
  async oauthFinish(code: string, rawState: string): Promise<{ provider: OAuthProvider }> {
    const key = this.sealKey();
    const state = readState(key, rawState);
    if (!state) throw unprocessable("That sign-in link ran out. Press Connect again.");
    const m = Types.ObjectId.isValid(state.user) && Types.ObjectId.isValid(state.ws) ? await this.memberships.findOne({ userId: new Types.ObjectId(state.user), workspaceId: new Types.ObjectId(state.ws) }).lean() : null;
    if (!m || !["owner", "admin"].includes(String(m.role))) throw unprocessable("Only owners and admins can connect calendars.");
    const app = oauthApp(this.env, state.provider);
    if (!app) throw unprocessable("That calendar isn't set up on this server.");
    const got = await exchangeCode(state.provider, app, redirectUri(this.env), code).catch(toApiError);
    const ws = new Types.ObjectId(state.ws);
    const hours = cleanBookingHours(null, await this.zoneOf(ws));
    const token = new OAuthToken(state.provider, app, got.refresh);
    const probe = state.provider === "google_calendar" ? new GoogleCalendar(token, hours, "primary") : new Outlook(token, hours, "");
    const calendars = await probe.calendars().catch(toApiError);
    const first = calendars[0];
    await this.integrations.findOneAndUpdate(
      { workspaceId: ws, providerId: state.provider },
      {
        $set: { connected: true, hasKey: true, secret: seal(key, JSON.stringify({ refresh: got.refresh })), accountId: null, account: got.account ?? integrationInfo(state.provider)?.name, booking: hours, eventType: first ? { id: first.id, name: first.name, minutes: hours.minutes } : null },
        $unset: { lastError: 1 },
      },
      { upsert: true, new: true },
    );
    return { provider: state.provider };
  }

  /** When a Google or Outlook calendar takes bookings: days, hours, length, notice (in the workspace's time zone). */
  async setBooking(ws: Types.ObjectId, provider: string, input: Partial<BookingHours>) {
    if (!isOAuthProvider(provider)) throw notFound("That integration");
    const doc = await this.integrations.findOne({ workspaceId: ws, providerId: provider, connected: true, hasKey: true }).lean();
    if (!doc) throw notFound("That connection");
    const hours = cleanBookingHours({ ...input, zone: await this.zoneOf(ws) }, await this.zoneOf(ws));
    const et = doc.eventType as Bookable | null;
    const out = await this.integrations.findOneAndUpdate({ _id: doc._id }, { $set: { booking: hours, ...(et ? { eventType: { ...et, minutes: hours.minutes } } : {}) } }, { new: true }).lean();
    return integrationOut(out!);
  }

  /** What a connected calendar can book into, for the picker. */
  async eventTypes(ws: Types.ObjectId, provider: string): Promise<Bookable[]> {
    const c = await this.open(ws, provider);
    if (!c) throw notFound("That connection");
    if (!("calendars" in c.client)) return [];
    return c.client.calendars().catch(toApiError);
  }

  async setEventType(ws: Types.ObjectId, provider: string, id: string | number) {
    const t = (await this.eventTypes(ws, provider)).find((x) => String(x.id) === String(id));
    if (!t) throw unprocessable("That calendar isn't in the connected account.");
    const doc = await this.integrations.findOneAndUpdate({ workspaceId: ws, providerId: provider }, { $set: { eventType: { id: t.id, name: t.name, minutes: t.minutes } } }, { new: true }).lean();
    return integrationOut(doc!);
  }

  /** What a call books with: the client and the calendar, or null when it isn't connected or none is picked. */
  async calendar(ws: Types.ObjectId, provider: string): Promise<Calendar | null> {
    const c = await this.open(ws, provider);
    const et = c?.doc.eventType as Bookable | null | undefined;
    return c && et && "slots" in c.client ? { client: c.client, eventType: et } : null;
  }

  /** A connected CRM, or null. */
  async crm(ws: Types.ObjectId, provider: string): Promise<CrmClient | null> {
    const c = await this.open(ws, provider);
    return c && "upsertContact" in c.client ? c.client : null;
  }
}

/** A provider's refusal as a message the owner can act on. */
export function toApiError(err: unknown): never {
  if (err instanceof ProviderError) throw new ApiError(err.status === 401 ? 422 : 502, "provider", err.message);
  throw err;
}
