import { describe, expect, it } from "vitest";
import { delayMinutes, readTriggerRequest } from "../src/webhook-payload";

describe("what a link receives", () => {
  it("reads GHL's standard webhook body, with its Custom Data", () => {
    const ghl = {
      contact_id: "abc123", first_name: "Sam", last_name: "Lee", full_name: "Sam Lee", email: "sam@example.com", phone: "+14165550123", tags: "lead,website",
      location: { id: "loc1", name: "Minti Test" }, workflow: { id: "wf1", name: "New lead" },
      customData: { delay: "5m", purpose: "New lead from the website", budget: "40000", consent: "yes", consent_source: "website form" },
      car_model: "Kluger",
    };
    expect(readTriggerRequest({}, ghl)).toEqual({
      phone: "+14165550123", name: "Sam Lee", email: "sam@example.com", delayMinutes: 5, purpose: "New lead from the website",
      consent: { given: true, source: "website form" }, extra: { budget: "40000", car_model: "Kluger" }, problems: [],
    });
  });

  it("takes the query string too, first + last name, a fields object, and says what's wrong", () => {
    const r = readTriggerRequest({ delay: "2h", purpose: "1-week check-in" }, { phone_number: "0412 555 019", first_name: "Ann", fields: { tier: "Gold" } });
    expect(r).toMatchObject({ phone: "0412 555 019", name: "Ann", delayMinutes: 120, purpose: "1-week check-in", consent: null, extra: { tier: "Gold" }, problems: [] });
    expect(readTriggerRequest({}, { name: "No Number", delay: "soon" }).problems).toEqual(["Send the phone number to call, as phone (for example +14165550123).", 'delay must be minutes, or like "5m", "2h", "3d".']);
  });

  it("reads delays, capped at 90 days", () => {
    expect([delayMinutes("5"), delayMinutes("5m"), delayMinutes("2 hours"), delayMinutes("3d"), delayMinutes("1w"), delayMinutes("soon")]).toEqual([5, 5, 120, 4320, 10080, null]);
    expect(readTriggerRequest({}, { phone: "+14165550123", delay: "400d" }).delayMinutes).toBe(90 * 24 * 60);
  });
});
