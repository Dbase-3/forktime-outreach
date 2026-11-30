// What another app sends to a campaign's link (a GHL workflow's Webhook step,
// Zapier, a form): who to call and, if it says, when and why. Pure.
//
// Accepted shapes, merged (the URL's query, then the body, then the body's
// `customData`, which is where a GHL Webhook step puts the "Custom Data" rows):
//   phone / phone_number / phoneNumber / mobile           the number (required)
//   name / full_name / fullName, or first_name + last_name
//   email
//   delay / delay_minutes / delayMinutes                  "5", "5m", "2h", "3d" (minutes when bare)
//   purpose / call_purpose / note                         "1-week check-in"
//   consent ("yes" / true …), consent_source
//   fields: { key: value }, and any other plain key       matched to contact fields by key or label

/** The longest delay a link may ask for: 90 days. */
export const MAX_DELAY_MINUTES = 90 * 24 * 60;

export interface TriggerRequest {
  phone: string;
  name: string;
  email: string;
  delayMinutes: number;
  purpose: string;
  consent: { given: boolean; source: string } | null;
  /** Everything else that could be a contact field, as text (matched to the workspace's fields by the API). */
  extra: Record<string, string>;
  problems: string[];
}

const NAMED = new Set(["phone", "phone_number", "phonenumber", "mobile", "name", "full_name", "fullname", "first_name", "firstname", "last_name", "lastname", "email", "delay", "delay_minutes", "delayminutes", "purpose", "call_purpose", "note", "consent", "consent_source", "fields", "customdata", "contact"]);
// GHL's standard webhook body carries these too; they aren't contact fields.
const IGNORED = new Set(["contact_id", "id", "tags", "date_created", "location", "workflow", "triggerdata", "contact_source", "full_address", "country", "timezone", "attributionsource", "lastattributionsource", "user", "company_name", "contact_type"]);

const text = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const isPlain = (v: unknown) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** "5" → 5, "5m" → 5, "2h" → 120, "3d" → 4320, "1w" → 10080. Null when it isn't a delay. */
export function delayMinutes(raw: unknown): number | null {
  const m = text(raw, 20).toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|weeks?)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = (m[2] ?? "m")[0];
  return Math.round(n * (unit === "h" ? 60 : unit === "d" ? 1440 : unit === "w" ? 10080 : 1));
}

const YES = ["yes", "y", "true", "1", "given", "agreed"];

export function readTriggerRequest(query: Record<string, unknown>, body: unknown): TriggerRequest {
  const b = obj(body);
  const all: Record<string, unknown> = { ...obj(query), ...b, ...obj(b.customData), ...obj(b.custom_data) };
  const lower = new Map(Object.entries(all).map(([k, v]) => [k.toLowerCase(), v]));
  const pick = (...keys: string[]) => keys.map((k) => text(lower.get(k))).find(Boolean) ?? "";
  const contact = obj(lower.get("contact"));
  const problems: string[] = [];

  const phone = pick("phone", "phone_number", "phonenumber", "mobile") || text(contact.phone);
  if (!phone) problems.push("Send the phone number to call, as phone (for example +14165550123).");
  const first = pick("first_name", "firstname");
  const last = pick("last_name", "lastname");
  const name = pick("name", "full_name", "fullname") || text(contact.name) || [first, last].filter(Boolean).join(" ");

  const rawDelay = lower.get("delay_minutes") ?? lower.get("delayminutes") ?? lower.get("delay");
  let delay = 0;
  if (rawDelay !== undefined && text(rawDelay) !== "") {
    const d = delayMinutes(rawDelay);
    if (d === null) problems.push('delay must be minutes, or like "5m", "2h", "3d".');
    else delay = Math.min(d, MAX_DELAY_MINUTES);
  }

  const consentRaw = pick("consent");
  const consent = consentRaw ? { given: YES.includes(consentRaw.toLowerCase()), source: pick("consent_source").slice(0, 200) } : null;

  const extra: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...all, ...obj(all.fields) })) {
    const key = k.toLowerCase();
    if (NAMED.has(key) || IGNORED.has(key) || !isPlain(v)) continue;
    const value = text(v);
    if (value) extra[k] = value;
  }

  return { phone, name: name.slice(0, 120), email: pick("email").slice(0, 200), delayMinutes: delay, purpose: pick("purpose", "call_purpose", "note").slice(0, 300), consent, extra, problems };
}
