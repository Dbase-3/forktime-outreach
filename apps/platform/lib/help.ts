// Where people reach us from inside the app (the Help panel, the error page, Settings). One place, so a change of
// address is one line.

export const HELP_EMAIL = "hello@minti.ai";

/** A mail link that tells us which workspace is asking (the id support looks up). */
export function helpMailto(workspaceId?: string, subject = "Help with Minti"): string {
  const body = workspaceId ? `\n\n\nWorkspace ID: ${workspaceId}` : "";
  return `mailto:${HELP_EMAIL}?subject=${encodeURIComponent(subject)}${body ? `&body=${encodeURIComponent(body)}` : ""}`;
}
