// Where to go after signing in (`?next=`): only a path on this site. "/\evil.com" passed the old
// "starts with / and not //" check, and browsers read the backslash as a slash (review W15).

export function safeNext(next: string | null, origin: string): string {
  if (!next || !next.startsWith("/") || next.startsWith("//")) return "/";
  // Backslashes and control characters (tabs, newlines: browsers strip them) can turn a path into another host.
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return "/";
  try {
    const url = new URL(next, origin);
    if (url.origin !== origin) return "/";
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}
