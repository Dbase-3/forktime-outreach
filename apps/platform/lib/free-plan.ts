// The free plan's numbers on screen. Billing is fetched once a minute; the agents list changes at once.

import type { BillingInfo } from "@outreach/core/billing";

/** Billing as fetched, with the free plan's agent count as it is right now (owner 2026-12-03: deleted his one agent,
 * pressed New agent and got the upgrade sheet until a refresh). Pure. */
export function withAgentCount(info: BillingInfo, agents: number): BillingInfo {
  return info.free && info.free.agents !== agents ? { ...info, free: { ...info.free, agents } } : info;
}
