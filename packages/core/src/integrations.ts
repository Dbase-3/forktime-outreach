// Every tool a workspace can connect. No AI-model, speech or voice companies:
// which ones we use is ours to choose and never shown.

export type IntegrationCategory = "crm" | "calendar" | "data" | "messaging" | "automation";

export interface IntegrationInfo {
  id: string;
  name: string;
  domain?: string; // for the logo; absent = drawn icon
  logo?: string; // a direct icon when the domain's favicon is generic (Google apps all show the "G")
  category: IntegrationCategory;
  blurb: string; // one line: what an agent can do with it
  does: string[]; // the connect drawer's list
  syncsContacts?: boolean; // can be a contacts source
  /** Connects for real with an API key the owner pastes (checked, stored encrypted). Others only remember a name for now. */
  apiKey?: { label: string; help: string; placeholder: string; account?: { label: string; help: string; placeholder: string; optional?: boolean } };
  /** Connects by signing in with the provider (OAuth); the server needs its app's keys to offer it. */
  oauth?: { help: string };
}

export const CATEGORIES: { id: IntegrationCategory; label: string }[] = [
  { id: "crm", label: "CRM" },
  { id: "calendar", label: "Calendars" },
  { id: "data", label: "Sheets & data" },
  { id: "messaging", label: "Messaging" },
  { id: "automation", label: "Automation" },
];

const CRM_DOES = ["Pull contacts and their fields into Contacts, kept in sync", "Start calls when new records arrive", "Write what a call collected back to the record", "Log every call with its summary and outcome"];

export const INTEGRATIONS: IntegrationInfo[] = [
  { id: "hubspot", name: "HubSpot", domain: "hubspot.com", category: "crm", blurb: "Sync contacts and deals, log calls, update properties.", does: CRM_DOES, syncsContacts: true },
  { id: "gohighlevel", name: "GoHighLevel", domain: "gohighlevel.com", category: "crm", blurb: "Save callers as contacts with a note of each call, book on your GoHighLevel calendars.", does: ["Save each caller as a contact, with a note of the call and its answers", "Offer free times from one of your calendars and book during the call"], syncsContacts: true, apiKey: { label: "Private integration token", help: "In the sub-account: Settings → Private Integrations → Create new integration. Tick Contacts (view, edit), Calendars (view), Calendar events (view, edit) and Locations (view), then copy the token.", placeholder: "pit-…", account: { label: "Sub-account ID", help: "Settings → Business Profile shows it, or copy it from the address bar: …/location/<this part>/…", placeholder: "e.g. ve9EPM428h8vShlRW1KT" } } },
  { id: "salesforce", name: "Salesforce", domain: "salesforce.com", category: "crm", blurb: "Leads, contacts and opportunities, both ways.", does: CRM_DOES, syncsContacts: true },
  { id: "pipedrive", name: "Pipedrive", domain: "pipedrive.com", category: "crm", blurb: "People and deals, with call notes on each.", does: CRM_DOES, syncsContacts: true },
  { id: "zoho", name: "Zoho CRM", domain: "zoho.com", category: "crm", blurb: "Leads and contacts, with every call logged.", does: CRM_DOES, syncsContacts: true },
  { id: "twenty", name: "Twenty", domain: "twenty.com", category: "crm", blurb: "Open-source CRM: save callers as people, with a note of each call.", does: ["Save each caller as a person, with a note of the call and its answers"], syncsContacts: true, apiKey: { label: "API key", help: "In Twenty, open Settings → APIs & Webhooks (or Developers → API) → Create key, and paste it here.", placeholder: "eyJhbGciOi…", account: { label: "Server address", help: "Leave as is for Twenty Cloud. Self-hosted: your Twenty server's address.", placeholder: "https://api.twenty.com", optional: true } } },
  { id: "close", name: "Close", domain: "close.com", category: "crm", blurb: "Leads and opportunities for sales teams.", does: CRM_DOES, syncsContacts: true },
  { id: "attio", name: "Attio", domain: "attio.com", category: "crm", blurb: "Records and lists, updated after every call.", does: CRM_DOES, syncsContacts: true },
  { id: "monday", name: "monday CRM", domain: "monday.com", category: "crm", blurb: "Boards of contacts and deals.", does: CRM_DOES, syncsContacts: true },

  { id: "google_calendar", name: "Google Calendar", domain: "calendar.google.com", logo: "https://ssl.gstatic.com/calendar/images/dynamiclogo_2020q4/calendar_31_2x.png", category: "calendar", blurb: "Offer free times and book into your Google Calendar.", does: ["Offer free times inside the hours you set, around what's already in your calendar", "Book the time the caller picks, and invite them when they give an email", "Move or cancel bookings it made"], oauth: { help: "Sign in with the Google account whose calendar calls book into. Minti sees when you're busy and adds, moves or cancels only the bookings it makes." } },
  { id: "outlook", name: "Outlook Calendar", domain: "outlook.com", category: "calendar", blurb: "Offer free times and book into Outlook or Microsoft 365.", does: ["Offer free times inside the hours you set, around what's already in your calendar", "Book the time the caller picks, and invite them when they give an email", "Move or cancel bookings it made"], oauth: { help: "Sign in with the Microsoft account (Outlook.com or Microsoft 365) whose calendar calls book into. Minti sees when you're busy and adds, moves or cancels only the bookings it makes." } },
  { id: "calcom", name: "Cal.com", domain: "cal.com", category: "calendar", blurb: "Book into your event types and availability.", does: ["Offer free times from one of your event types", "Book the time the caller picks, during the call"], apiKey: { label: "API key", help: "In Cal.com, open Settings → Developer → API keys, add a key and paste it here.", placeholder: "cal_live_…" } },
  { id: "calendly", name: "Calendly", domain: "calendly.com", category: "calendar", blurb: "Offer your Calendly slots on the call.", does: ["Offer times from your event types", "Book on the call"] },

  { id: "google_sheets", name: "Google Sheets", domain: "sheets.google.com", logo: "https://ssl.gstatic.com/docs/spreadsheets/favicon3.ico", category: "data", blurb: "Use a sheet as a contact list, write results back.", does: ["Use a sheet as a contacts source", "Add a row for every call", "Start calls when new rows appear"], syncsContacts: true },
  { id: "airtable", name: "Airtable", domain: "airtable.com", category: "data", blurb: "Bases as contact lists, results as new fields.", does: ["Use a table as a contacts source", "Update records after each call"], syncsContacts: true },

  { id: "slack", name: "Slack", domain: "slack.com", category: "messaging", blurb: "Post a message for bookings, hot leads or problems.", does: ["Post call summaries to a channel", "Alert someone when a call needs a person"] },
  { id: "teams", name: "Microsoft Teams", domain: "teams.microsoft.com", category: "messaging", blurb: "Call summaries and alerts in a Teams channel.", does: ["Post call summaries", "Alert when a call needs a person"] },
  { id: "gmail", name: "Gmail", domain: "mail.google.com", logo: "https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico", category: "messaging", blurb: "Email follow-ups from your own address.", does: ["Send follow-up emails after calls", "Email summaries to your team"] },

  { id: "zapier", name: "Zapier", domain: "zapier.com", category: "automation", blurb: "Send call results to 6,000+ apps.", does: ["Trigger a Zap for every finished call", "Start calls from any Zap"] },
  { id: "make", name: "Make", domain: "make.com", category: "automation", blurb: "Scenarios that start calls or use their results.", does: ["Send call results to a scenario", "Start calls from a scenario"] },
  { id: "n8n", name: "n8n", domain: "n8n.io", category: "automation", blurb: "Self-hosted workflows with call results.", does: ["Send call results to a workflow", "Start calls from a workflow"] },
  { id: "webhook", name: "Webhook", category: "automation", blurb: "Post each call's answers to your own URL.", does: ["POST the call's data as JSON when it ends", "Retry if your server is down"] },
];

/** Integrations that connect with a real key or a sign-in: connected only once one is stored. */
export const KEYED_INTEGRATIONS = INTEGRATIONS.filter((i) => i.apiKey || i.oauth).map((i) => i.id);

/**
 * What a workspace can connect today: only the ones that really work (owner,
 * 2026-11-28: "show only the integrations that are available, hide the others,
 * it's confusing"). The rest stay in the catalog for later but are never shown,
 * offered by Change with AI, or counted as connected.
 */
export const AVAILABLE_INTEGRATIONS = INTEGRATIONS.filter((i) => i.apiKey || i.oauth);
/**
 * The ones this workspace can really connect: a sign-in calendar needs its app set up on the server (`signIn` = those
 * that have one), unless it's connected already. Whatever tells an AI which tools there are reads this one: Claude was
 * told of an Outlook the Integrations page doesn't offer (2026-12-30).
 */
export const integrationsFor = (connected: Iterable<string> = [], signIn: Iterable<string> = []) => {
  const open = new Set([...connected, ...signIn]);
  return AVAILABLE_INTEGRATIONS.filter((i) => !i.oauth || open.has(i.id));
};
export const isAvailable = (id: string) => AVAILABLE_INTEGRATIONS.some((i) => i.id === id);

export function integrationInfo(id: string): IntegrationInfo | undefined {
  return INTEGRATIONS.find((i) => i.id === id);
}

export function logoUrl(info: IntegrationInfo): string | null {
  if (info.logo) return info.logo;
  return info.domain ? `https://www.google.com/s2/favicons?domain=${info.domain}&sz=64` : null;
}
