// The app moved to app.minti.ai (2026-12-08). MOVED_TO (set on Vercel once that address works) sends the old
// address there. Not /api: campaign links other apps already hold (GHL) keep posting to the old address.
const MOVED_FROM = "app.digicoinx.com";
const MOVED_TO = process.env.MOVED_TO?.replace(/\/$/, "");

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The shared engine is TypeScript source (packages/core); Next compiles it with the app.
  transpilePackages: ["@outreach/core"],
  // "Flows" became "Agents" (2026-11-26): old links keep working.
  // The NestJS API (apps/api) is reached through this site's own address, so the
  // sign-in cookie stays first-party and there's no CORS. API_URL is server-side only.
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${process.env.API_URL ?? "http://localhost:4300"}/:path*` }];
  },
  // The page where someone lets an AI assistant in can't be shown inside another site (a click there can't be tricked).
  async headers() {
    return [{ source: "/connect", headers: [{ key: "Content-Security-Policy", value: "frame-ancestors 'none'" }, { key: "X-Frame-Options", value: "DENY" }, { key: "Referrer-Policy", value: "no-referrer" }] }];
  },
  async redirects() {
    return [
      ...(MOVED_TO ? [{ source: "/:path((?!api/).*)", has: [{ type: "host", value: MOVED_FROM }], destination: `${MOVED_TO}/:path`, permanent: false }] : []),
      { source: "/flows", destination: "/agents", permanent: true },
      { source: "/flows/:id", destination: "/agents/:id", permanent: true },
      { source: "/automations", destination: "/campaigns", permanent: false },
      { source: "/automations/:id", destination: "/campaigns", permanent: false },
    ];
  },
};

export default nextConfig;
