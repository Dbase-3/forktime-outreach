// Where someone is, read from a place written about them (a state, a city, an address), as a time zone. Owner
// 2026-12-18: the number says where a landline is; mobiles carry no place, and a column the owner picks (a state,
// a city, an address) is the next best thing. Never a guess: a place that spans zones, or text that names nothing
// known, reads as null, and the campaign's "If we can't tell where they are" zone applies. Pure.

import { allTimezones, readTimezone } from "./timezones";
import { countryOfZone } from "./phone";

type Country = "AU" | "US" | "CA";

/** Australian states and territories (abbreviation and name). */
const AU_STATES: [string[], string][] = [
  [["NSW", "New South Wales"], "Australia/Sydney"],
  [["ACT", "Australian Capital Territory"], "Australia/Sydney"],
  [["VIC", "Victoria"], "Australia/Melbourne"],
  [["QLD", "Queensland"], "Australia/Brisbane"],
  [["SA", "South Australia"], "Australia/Adelaide"],
  [["WA", "Western Australia"], "Australia/Perth"],
  [["TAS", "Tasmania"], "Australia/Hobart"],
  [["NT", "Northern Territory"], "Australia/Darwin"],
];

/**
 * US states by the zone most of their people are in. Null: states whose second zone holds too many people for the
 * state to tell (Idaho: the north is on Pacific time; Tennessee: the east, a third of it, is on Eastern), left to the
 * number or the fallback.
 */
const US_STATES: [string[], string | null][] = [
  [["AL", "Alabama"], "America/Chicago"], [["AK", "Alaska"], "America/Anchorage"], [["AZ", "Arizona"], "America/Phoenix"],
  [["AR", "Arkansas"], "America/Chicago"], [["CA", "California"], "America/Los_Angeles"], [["CO", "Colorado"], "America/Denver"],
  [["CT", "Connecticut"], "America/New_York"], [["DE", "Delaware"], "America/New_York"], [["DC", "District of Columbia"], "America/New_York"],
  [["FL", "Florida"], "America/New_York"], [["GA", "Georgia"], "America/New_York"], [["HI", "Hawaii"], "Pacific/Honolulu"],
  [["ID", "Idaho"], null], [["IL", "Illinois"], "America/Chicago"], [["IN", "Indiana"], "America/Indiana/Indianapolis"],
  [["IA", "Iowa"], "America/Chicago"], [["KS", "Kansas"], "America/Chicago"], [["KY", "Kentucky"], "America/New_York"],
  [["LA", "Louisiana"], "America/Chicago"], [["ME", "Maine"], "America/New_York"], [["MD", "Maryland"], "America/New_York"],
  [["MA", "Massachusetts"], "America/New_York"], [["MI", "Michigan"], "America/Detroit"], [["MN", "Minnesota"], "America/Chicago"],
  [["MS", "Mississippi"], "America/Chicago"], [["MO", "Missouri"], "America/Chicago"], [["MT", "Montana"], "America/Denver"],
  [["NE", "Nebraska"], "America/Chicago"], [["NV", "Nevada"], "America/Los_Angeles"], [["NH", "New Hampshire"], "America/New_York"],
  [["NJ", "New Jersey"], "America/New_York"], [["NM", "New Mexico"], "America/Denver"], [["NY", "New York"], "America/New_York"],
  [["NC", "North Carolina"], "America/New_York"], [["ND", "North Dakota"], "America/Chicago"], [["OH", "Ohio"], "America/New_York"],
  [["OK", "Oklahoma"], "America/Chicago"], [["OR", "Oregon"], "America/Los_Angeles"], [["PA", "Pennsylvania"], "America/New_York"],
  [["RI", "Rhode Island"], "America/New_York"], [["SC", "South Carolina"], "America/New_York"], [["SD", "South Dakota"], "America/Chicago"],
  [["TN", "Tennessee"], null], [["TX", "Texas"], "America/Chicago"], [["UT", "Utah"], "America/Denver"],
  [["VT", "Vermont"], "America/New_York"], [["VA", "Virginia"], "America/New_York"], [["WA", "Washington"], "America/Los_Angeles"],
  [["WV", "West Virginia"], "America/New_York"], [["WI", "Wisconsin"], "America/Chicago"], [["WY", "Wyoming"], "America/Denver"],
];

/** Canadian provinces and territories. Nunavut spans three zones. */
const CA_PROVINCES: [string[], string | null][] = [
  [["BC", "British Columbia"], "America/Vancouver"], [["AB", "Alberta"], "America/Edmonton"], [["SK", "Saskatchewan"], "America/Regina"],
  [["MB", "Manitoba"], "America/Winnipeg"], [["ON", "Ontario"], "America/Toronto"], [["QC", "Quebec", "Québec"], "America/Toronto"],
  [["NB", "New Brunswick"], "America/Moncton"], [["NS", "Nova Scotia"], "America/Halifax"], [["PE", "PEI", "Prince Edward Island"], "America/Halifax"],
  [["NL", "Newfoundland", "Newfoundland and Labrador"], "America/St_Johns"], [["YT", "Yukon"], "America/Whitehorse"],
  [["NT", "Northwest Territories"], "America/Yellowknife"], [["NU", "Nunavut"], null],
];

/** Cities people write that aren't a time zone's own name. */
const CITIES: Record<string, string> = {
  canberra: "Australia/Sydney", newcastle: "Australia/Sydney", wollongong: "Australia/Sydney", "central coast": "Australia/Sydney",
  geelong: "Australia/Melbourne", ballarat: "Australia/Melbourne", bendigo: "Australia/Melbourne", launceston: "Australia/Hobart",
  "gold coast": "Australia/Brisbane", "sunshine coast": "Australia/Brisbane", cairns: "Australia/Brisbane", townsville: "Australia/Brisbane",
  toowoomba: "Australia/Brisbane", "alice springs": "Australia/Darwin", fremantle: "Australia/Perth", bunbury: "Australia/Perth",
  mandurah: "Australia/Perth", "broken hill": "Australia/Broken_Hill",
};

const TABLES: Record<Country, [string[], string | null][]> = { AU: AU_STATES, US: US_STATES, CA: CA_PROVINCES };

let zoneCities: Map<string, string[]> | null = null;
/** Each zone's own place name ("Perth" → Australia/Perth, "Los Angeles" → America/Los_Angeles). */
function citiesOfZones(): Map<string, string[]> {
  if (zoneCities) return zoneCities;
  zoneCities = new Map();
  for (const z of allTimezones()) {
    const city = z.split("/").pop()!.replace(/_/g, " ").toLowerCase();
    if (!z.includes("/") || z.startsWith("Etc/")) continue;
    zoneCities.set(city, [...(zoneCities.get(city) ?? []), z]);
  }
  return zoneCities;
}

const words = (s: string) => s.toLowerCase().replace(/[^a-zÀ-ɏ ]+/g, " ").replace(/\s+/g, " ").trim();
const has = (text: string, phrase: string) => ` ${words(text)} `.includes(` ${words(phrase)} `);

/**
 * The time zone a place puts someone in, or null. `text` is a state or province ("WA", "Queensland"), a city
 * ("Perth", "Gold Coast"), or an address ("12 Smith St, Perth WA 6000"); `country` (from their number, when it has
 * one) settles abbreviations several countries use ("NT", "WA", "CA"). Two-letter codes are read only in capitals as
 * their own word, so "wa" in a sentence or "Sa" in a name isn't a state.
 */
export function zoneOfPlace(text: string | null | undefined, country?: string | null): string | null {
  const raw = String(text ?? "").trim();
  if (!raw || raw.length > 200) return null;
  const countries: Country[] = country === "AU" || country === "US" || country === "CA" ? [country] : ["AU", "US", "CA"];
  const found = new Set<string | null>();
  for (const c of countries) {
    for (const [names, zone] of TABLES[c]) {
      const [code, ...full] = names;
      if (new RegExp(`(^|[^A-Za-z])${code}([^A-Za-z]|$)`).test(raw) || full.some((n) => has(raw, n))) found.add(zone);
    }
  }
  // "Victoria" is a state and a city (BC); "Washington" a state and a city (DC): one answer from the states, or none.
  if (found.size === 1) return [...found][0];
  if (found.size > 1) return null;
  // A city: ours first, then each zone's own name, kept to the number's country when there is one.
  const city = Object.entries(CITIES).find(([name]) => has(raw, name));
  if (city && (!country || countryOfZone(city[1]) === country)) return city[1];
  const zones = new Set<string>();
  for (const [name, list] of citiesOfZones()) if (has(raw, name)) for (const z of list) if (!country || countryOfZone(z) === country) zones.add(z);
  return zones.size === 1 ? [...zones][0] : null;
}

/** A column the owner picked as where someone is: a time zone as written, else a place. */
export function readZoneOrPlace(text: string | null | undefined, country?: string | null): string | null {
  return readTimezone(text) ?? zoneOfPlace(text, country);
}
