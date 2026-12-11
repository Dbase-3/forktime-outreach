import { describe, expect, it } from "vitest";
import { callTimeLabel, DEFAULT_NOTIFICATIONS, durationLabel, notificationsOf, wantsSummary, webhookWants } from "../src/notifications";
import { NotificationPrefsSchema, WebhookInputSchema } from "../src/schemas";

describe("summary emails", () => {
  it("defaults to off (owner 2026-12-11), call-backs on, owners and admins", () => {
    expect(notificationsOf(undefined)).toEqual(DEFAULT_NOTIFICATIONS);
    expect(DEFAULT_NOTIFICATIONS.callEmails).toBe("off");
    expect(notificationsOf({ callEmails: "bogus" as never })).toEqual(DEFAULT_NOTIFICATIONS);
    expect(notificationsOf({ callEmails: "off", callBacks: false, recipients: ["a@b.co"] })).toEqual({ callEmails: "off", callBacks: false, recipients: ["a@b.co"] });
  });

  it("calls_in: answered calls in only; all: campaign calls someone picked up too; never test calls", () => {
    const calls_in = notificationsOf({ callEmails: "calls_in" });
    const all = notificationsOf({ callEmails: "all" });
    const off = notificationsOf({ callEmails: "off" });
    const inbound = { direction: "inbound", endReason: "caller_hung_up" };
    const outAnswered = { direction: "outbound", endReason: "agent_ended" };
    const outMissed = { direction: "outbound", endReason: "no_answer" };
    expect(wantsSummary(calls_in, inbound)).toBe(true);
    expect(wantsSummary(calls_in, outAnswered)).toBe(false);
    expect(wantsSummary(all, outAnswered)).toBe(true);
    expect(wantsSummary(all, outMissed)).toBe(false);
    expect(wantsSummary(all, { ...outAnswered, endReason: "voicemail" })).toBe(false);
    expect(wantsSummary(off, inbound)).toBe(false);
    expect(wantsSummary(all, { ...inbound, test: true })).toBe(false);
  });

  it("checks what Settings sends", () => {
    expect(NotificationPrefsSchema.safeParse({ callEmails: "all", callBacks: true, recipients: ["Owner@Shop.com"] }).data?.recipients).toEqual(["owner@shop.com"]);
    expect(NotificationPrefsSchema.safeParse({ callEmails: "all", callBacks: true, recipients: ["not an email"] }).success).toBe(false);
  });

  it("labels times and lengths", () => {
    expect(callTimeLabel(new Date("2026-12-11T04:15:00Z"), "Australia/Sydney")).toBe("Fri 11 Dec, 3:15 pm");
    expect(durationLabel(45)).toBe("45 s");
    expect(durationLabel(125)).toBe("2 min 05 s");
  });
});

describe("webhooks", () => {
  it("an endpoint takes every agent's calls, or only the ones picked, and none when off", () => {
    expect(webhookWants({ enabled: true, agentIds: [] }, "a1")).toBe(true);
    expect(webhookWants({ enabled: true, agentIds: ["a2"] }, "a1")).toBe(false);
    expect(webhookWants({ enabled: true, agentIds: ["a1", "a2"] }, "a1")).toBe(true);
    expect(webhookWants({ enabled: false, agentIds: [] }, "a1")).toBe(false);
  });

  it("takes https addresses only", () => {
    expect(WebhookInputSchema.safeParse({ url: "https://hooks.zapier.com/hooks/catch/1/abc", agentIds: [], enabled: true }).success).toBe(true);
    expect(WebhookInputSchema.safeParse({ url: "http://example.com/hook", agentIds: [], enabled: true }).success).toBe(false);
    expect(WebhookInputSchema.safeParse({ url: "not a url", agentIds: [], enabled: true }).success).toBe(false);
  });
});
