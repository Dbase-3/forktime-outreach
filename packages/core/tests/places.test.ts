import { describe, expect, it } from "vitest";
import { readZoneOrPlace, zoneOfPlace } from "../src/places";

describe("zoneOfPlace: a state, a city or an address as a time zone (owner 2026-12-18)", () => {
  it("reads Australian states, cities and addresses", () => {
    expect(zoneOfPlace("WA", "AU")).toBe("Australia/Perth");
    expect(zoneOfPlace("Western Australia")).toBe("Australia/Perth");
    expect(zoneOfPlace("12 Smith St, Perth WA 6000", "AU")).toBe("Australia/Perth");
    expect(zoneOfPlace("Darwin", "AU")).toBe("Australia/Darwin");
    expect(zoneOfPlace("NT", "AU")).toBe("Australia/Darwin");
    expect(zoneOfPlace("Queensland")).toBe("Australia/Brisbane");
    expect(zoneOfPlace("Gold Coast", "AU")).toBe("Australia/Brisbane");
    expect(zoneOfPlace("Canberra", "AU")).toBe("Australia/Sydney");
    expect(zoneOfPlace("1 King William St, Adelaide SA 5000", "AU")).toBe("Australia/Adelaide");
    expect(zoneOfPlace("Broken Hill", "AU")).toBe("Australia/Broken_Hill");
  });
  it("reads US states and Canadian provinces, with the number's country settling shared codes", () => {
    expect(zoneOfPlace("Austin, TX 78701", "US")).toBe("America/Chicago");
    expect(zoneOfPlace("CA", "US")).toBe("America/Los_Angeles");
    expect(zoneOfPlace("Ontario", "CA")).toBe("America/Toronto");
    expect(zoneOfPlace("NT", "CA")).toBe("America/Yellowknife");
    expect(zoneOfPlace("Saskatchewan")).toBe("America/Regina");
  });
  it("can't tell: split states, shared codes with no country, unknown text, lower-case words", () => {
    expect(zoneOfPlace("Idaho", "US")).toBeNull();
    expect(zoneOfPlace("Nashville, TN", "US")).toBeNull();
    expect(zoneOfPlace("NT")).toBeNull(); // Northern Territory or Northwest Territories
    expect(zoneOfPlace("WA")).toBeNull(); // Western Australia or Washington
    expect(zoneOfPlace("somewhere nice")).toBeNull();
    expect(zoneOfPlace("we're open sa and su", "AU")).toBeNull();
    expect(zoneOfPlace("")).toBeNull();
  });
  it("a city that names a zone, kept to the number's country", () => {
    expect(zoneOfPlace("Los Angeles", "US")).toBe("America/Los_Angeles");
    expect(zoneOfPlace("Perth", "US")).toBeNull();
  });
  it("readZoneOrPlace takes a time zone as written first", () => {
    expect(readZoneOrPlace("Australia/Perth")).toBe("Australia/Perth");
    expect(readZoneOrPlace("GMT+10")).toBe("Etc/GMT-10");
    expect(readZoneOrPlace("Perth WA", "AU")).toBe("Australia/Perth");
  });
});
