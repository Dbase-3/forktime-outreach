// What the address asks a page to open (core app-links.ts: an assistant's "connect it here", "get a number here"):
// read once and taken off the address, so a reload or Back doesn't open it again.

export function takeFromAddress<T>(names: readonly string[], read: (p: URLSearchParams) => T | null): T | null {
  const params = new URLSearchParams(window.location.search);
  const found = read(params);
  if (found === null) return null;
  names.forEach((n) => params.delete(n));
  window.history.replaceState(null, "", `${window.location.pathname}${params.size ? `?${params}` : ""}`);
  return found;
}
