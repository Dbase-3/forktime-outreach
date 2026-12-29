// Addresses in the web app that open something ready to finish: a tool to connect, a number to pick, a plan or
// minutes to pay for. Assistants give them to people (apps/api connect), and the pages read them back, so both sides
// of each address are here. `w` is the workspace: without it a link opened whichever business the browser was in last,
// and someone in two could connect a key to, or pay for, the wrong one.

import { packOf, type PackId } from "./billing";
import type { NumberKind } from "./numbers"; // only its type: every page reads this file, and numbers brings the phone library

export interface NumberWanted {
  country?: string;
  kind?: NumberKind;
  area?: string;
}
type Params = Pick<URLSearchParams, "get">;

export const WORKSPACE_PARAM = "w";
export const inWorkspace = (path: string, ws: string) => `${path}${path.includes("?") ? "&" : "?"}${WORKSPACE_PARAM}=${ws}`;

export const connectLink = (integration: string) => `/integrations?connect=${integration}`;

export function numberLink(q: NumberWanted = {}): string {
  return `/numbers?${new URLSearchParams({ get: "1", ...(q.country ? { country: q.country } : {}), ...(q.kind ? { type: q.kind } : {}), ...(q.area ? { area: q.area } : {}) })}`;
}
export const NUMBER_PARAMS = ["get", "country", "type", "area"];
/** What a number link asks for (anything unreadable is left out), or null when it isn't one. */
export function numberWanted(p: Params): NumberWanted | null {
  if (p.get("get") !== "1") return null;
  const [country, kind, area] = [p.get("country") ?? "", p.get("type") ?? "", p.get("area") ?? ""];
  return {
    ...(/^[A-Z]{2}$/.test(country) ? { country } : {}),
    ...(["local", "mobile", "tollfree"].includes(kind) ? { kind: kind as NumberKind } : {}),
    ...(/^\d{1,6}$/.test(area) ? { area } : {}),
  };
}

/** The plan and its price, with the button to Checkout (or to a new card, when a payment failed). */
export const PLAN_LINK = "/settings/billing?upgrade=1";
export const minutesLink = (pack?: PackId) => `/settings/billing?buy=${pack ?? "minutes"}`;
export const BILLING_PARAMS = ["upgrade", "buy"];
export function billingWanted(p: Params): { minutes: PackId | null } | "plan" | null {
  const buy = p.get("buy");
  if (buy) return { minutes: packOf(buy)?.id ?? null };
  return p.get("upgrade") === "1" ? "plan" : null;
}
