// Forktime's Telnyx account, for Minti's numbers: search, order, find, release (Telnyx API v2,
// the same calls forktime-core's TelnyxProvisioningService makes). Plain fetch; errors carry
// Telnyx's own words and the HTTP status (4xx = Telnyx refused, safe to try another number).

export interface TelnyxOffer {
  e164: string;
  monthlyUsd: number;
  upfrontUsd: number;
  locality: string | null;
  region: string | null;
}

export class TelnyxError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const BASE = "https://api.telnyx.com/v2";

export class TelnyxClient {
  constructor(private readonly key: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${BASE}${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.key}`, ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as { data?: unknown; errors?: { title?: string; detail?: string }[] }) : {};
    if (!res.ok) {
      const e = json.errors?.[0];
      throw new TelnyxError(e?.detail || e?.title || `Telnyx answered ${res.status}`, res.status);
    }
    return json as T;
  }

  /** Numbers for sale that take voice calls. `area` is the area code (national destination code); `locality` a town. */
  async search(o: { country: string; type: string; area?: string; locality?: string; limit?: number }): Promise<TelnyxOffer[]> {
    const q = new URLSearchParams({ "filter[country_code]": o.country, "filter[phone_number_type]": o.type, "filter[limit]": String(o.limit ?? 10), "filter[features][]": "voice" });
    if (o.area) q.set("filter[national_destination_code]", o.area);
    if (o.locality) q.set("filter[locality]", o.locality);
    type Row = { phone_number: string; cost_information?: { monthly_cost?: string; upfront_cost?: string }; region_information?: { region_type?: string; region_name?: string }[] };
    const r = await this.call<{ data?: Row[] }>("GET", `/available_phone_numbers?${q}`);
    return (r.data ?? []).map((n) => ({
      e164: n.phone_number,
      monthlyUsd: Number(n.cost_information?.monthly_cost ?? NaN),
      upfrontUsd: Number(n.cost_information?.upfront_cost ?? 0),
      locality: n.region_information?.find((x) => x.region_type === "rate_center" || x.region_type === "location")?.region_name ?? null,
      region: n.region_information?.find((x) => x.region_type === "state")?.region_name ?? null,
    }));
  }

  /** What the carrier asks for before it sells a number of this type here (empty = nothing). */
  async requirements(country: string, type: string): Promise<string[]> {
    const q = new URLSearchParams({ "filter[country_code]": country, "filter[phone_number_type]": type, "filter[action]": "ordering" });
    const r = await this.call<{ data?: { requirement_types?: { name: string }[] }[] }>("GET", `/requirements?${q}`);
    return [...new Set((r.data ?? []).flatMap((x) => (x.requirement_types ?? []).map((t) => t.name)))];
  }

  /** Order one number onto a connection. Returns the order and its status (pending / success / failure). */
  async order(o: { e164: string; connectionId: string; reference: string }): Promise<{ orderId: string; status: string }> {
    const r = await this.call<{ data: { id: string; status: string } }>("POST", "/number_orders", { phone_numbers: [{ phone_number: o.e164 }], connection_id: o.connectionId, customer_reference: o.reference });
    return { orderId: r.data.id, status: r.data.status };
  }

  async orderStatus(orderId: string): Promise<string> {
    const r = await this.call<{ data: { status: string } }>("GET", `/number_orders/${encodeURIComponent(orderId)}`);
    return r.data.status;
  }

  /** The account's own record of a number (its id, for releasing it; `status` "active" once it works), or null. */
  async find(e164: string): Promise<{ id: string; connectionId: string | null; status?: string } | null> {
    const q = new URLSearchParams({ "filter[phone_number]": e164 });
    const r = await this.call<{ data?: { id: string; connection_id?: string | null; status?: string }[] }>("GET", `/phone_numbers?${q}`);
    const n = r.data?.[0];
    return n ? { id: n.id, connectionId: n.connection_id ?? null, status: n.status } : null;
  }

  /** Put a number on a connection (where its calls go). */
  async setConnection(id: string, connectionId: string): Promise<void> {
    await this.call("PATCH", `/phone_numbers/${encodeURIComponent(id)}`, { connection_id: connectionId });
  }

  /** Let a number send texts: put it on a messaging profile (Minti's own, MINTI_MESSAGING_PROFILE_ID). */
  async setMessagingProfile(id: string, profileId: string): Promise<void> {
    await this.call("PATCH", `/phone_numbers/${encodeURIComponent(id)}/messaging`, { messaging_profile_id: profileId });
  }

  /** Send a text (SMS) from one of our numbers; Telnyx's id for it. */
  async sendText(o: { from: string; to: string; text: string; profileId: string }): Promise<string> {
    const r = await this.call<{ data?: { id?: string } }>("POST", "/messages", { from: o.from, to: o.to, text: o.text, messaging_profile_id: o.profileId });
    return r.data?.id ?? "";
  }

  /** Give a number back to Telnyx (it stops costing anything). */
  async release(id: string): Promise<void> {
    await this.call("DELETE", `/phone_numbers/${encodeURIComponent(id)}`);
  }
}
