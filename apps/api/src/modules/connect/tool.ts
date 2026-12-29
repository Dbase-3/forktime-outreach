// What a tool is. Each one calls the API's own routes through `api` (tickets.ts), so roles, plan limits and checks
// are theirs; a tool only picks the route and says the answer in a shape an assistant reads well. Names, titles and
// hints follow Claude's connector rules: reading and changing are separate tools, every one says which it is.

import { z } from "zod";
import type { Caller, Permission } from "./connect.service";

export interface ToolContext {
  who: Caller;
  /** A route in the caller's workspace: api("GET", "/agents"). Throws ToolError with the API's own words. */
  api: <T>(method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: unknown) => Promise<T>;
  /** A page of the web app, to give the person: it opens in this connection's workspace. */
  page: (path: string) => string;
}

export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  reads: boolean;
  /** Everything that changes something needs one, ticked by the person for this connection; so does reading contacts. */
  needs?: Permission;
  /** It replaces or takes away something that was there (an assistant asks the person first). */
  replaces?: boolean;
  /** It reaches people outside Minti: real phones ring. */
  outside?: boolean;
  run: (args: never, t: ToolContext) => Promise<unknown>;
}

/** Said to the assistant as the tool's answer, so it can put it right or tell the person. */
export class ToolError extends Error {
  constructor(message: string, readonly code?: string, readonly details?: unknown) {
    super(message);
  }
}

export function tool<S extends z.ZodObject>(t: Omit<Tool, "input" | "run"> & { input: S; run: (args: z.infer<S>, t: ToolContext) => Promise<unknown> }): Tool {
  return t as unknown as Tool;
}

const NOT_ALLOWED: Record<Permission, string> = {
  build: "This connection can look but not make or change agents: the person hasn't turned that on.",
  publish: "This connection can't change what real callers hear (live agents, their numbers and knowledge): the person hasn't turned that on.",
  contacts: "This connection can't see or change contacts, or set up campaigns: the person hasn't turned that on.",
  call: "This connection can't start or pause campaigns, or do anything that makes real calls go out: the person hasn't turned that on.",
};

/** Every tool is listed either way, so one turned on in Settings works at once, with no need to connect again. */
export function mustBeAllowed(needs: Permission, t: Pick<ToolContext, "who" | "page">): void {
  if (!t.who.can.includes(needs)) throw new ToolError(`${NOT_ALLOWED[needs]} They can turn it on here, then you can carry on: ${t.page("/settings/assistants")}`);
}

/** Ids go into a route's path, so nothing but an id gets through. */
export const id = (what: string) => z.string().regex(/^[a-f0-9]{24}$/, "That isn't an id.").describe(what);

/** "Tue 29 Dec 2026, 4:05 pm": the workspace's own clock, never UTC. */
export function localTime(at: string | Date | null | undefined, zone: string): string | null {
  if (!at) return null;
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: zone }).format(d);
}
