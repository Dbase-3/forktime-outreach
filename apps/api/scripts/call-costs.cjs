// What calls cost us, read straight from the database (owner 2026-12-11: there is NO page for this in the app, "we're
// exposing our actual cost… remove this, but read this data"). Every finished call is priced when it ends
// (VoiceService.priceCall, core call-cost) and stored as Call.cost / Call.usage, never served to anyone. This prints
// the summary: per minute overall, where a minute goes, by kind / voice / country (answered calls) and the latest calls.
//
//   cd apps/api && node scripts/call-costs.cjs [days=30] [latest=15]
//
// Reads MONGODB_URI from apps/api/.env (the live database on this Mac). Read only; prints no keys.

const fs = require("node:fs");
const path = require("node:path");
const mongoose = require("mongoose");
const { COST_RATES_AS_OF, costSummary } = require("@outreach/core/call-cost");
const { lineOf } = require("@outreach/core/phone-risk");

const env = fs.readFileSync(path.join(__dirname, "..", ".env"), "utf8");
const uri = /^MONGODB_URI=(.*)$/m.exec(env)?.[1]?.replace(/^["']|["']$/g, "");
if (!uri) throw new Error("No MONGODB_URI in apps/api/.env");

const days = Math.min(365, Math.max(1, Number(process.argv[2]) || 30));
const latest = Math.min(200, Math.max(1, Number(process.argv[3]) || 15));
const money = (n) => `$${n.toFixed(4)}`;
const kindOf = (r) => (r.toNumber ? (r.direction === "inbound" ? "phone in" : "phone out") : "browser");
const voiceOf = (r) => r.usage?.tts?.provider || r.cost.voice || "unknown";
const countryOf = (r) => (r.toNumber ? lineOf(r.toNumber).country ?? "unknown" : "browser");

(async () => {
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db
    .collection("calls")
    .find({ startedAt: { $gte: since }, cost: { $exists: true } }, { projection: { workspaceId: 1, startedAt: 1, durationSec: 1, direction: 1, toNumber: 1, test: 1, cost: 1, usage: 1 } })
    .sort({ startedAt: -1 })
    .limit(5000)
    .toArray();
  const talked = rows.filter((r) => (r.durationSec ?? 0) > 0);
  const row = (r) => ({ usd: r.cost.usd, durationSec: r.durationSec ?? 0, parts: r.cost.parts });
  const all = costSummary(talked.map(row));

  console.log(`Call costs, last ${days} days (list prices of ${COST_RATES_AS_OF}, US dollars; answered calls)`);
  console.log(`  per minute ${money(all.perMinute)} · spent ${money(all.usd)} · talk ${all.minutes} min · ${all.calls} calls · ${talked.filter((r) => r.cost.estimated).length} estimated`);
  console.log("Where a minute goes:");
  for (const [k, v] of Object.entries(all.parts).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(10)} ${money(all.minutes ? v / all.minutes : 0)}  ${all.usd ? Math.round((v / all.usd) * 100) : 0}%`);
  }
  for (const [title, key] of [["By kind", kindOf], ["By voice", voiceOf], ["By country", countryOf]]) {
    const groups = new Map();
    for (const r of talked) groups.set(key(r), [...(groups.get(key(r)) ?? []), r]);
    console.log(`${title}:`);
    for (const [k, rs] of [...groups.entries()].sort((a, b) => b[1].length - a[1].length)) {
      const s = costSummary(rs.map(row));
      console.log(`  ${String(k).padEnd(12)} ${money(s.perMinute)}/min · ${s.calls} calls · ${s.minutes} min`);
    }
  }
  const ids = [...new Set(rows.slice(0, latest).map((r) => String(r.workspaceId)))];
  const names = new Map((await db.collection("workspaces").find({ _id: { $in: ids.map((id) => new mongoose.Types.ObjectId(id)) } }, { projection: { name: 1 } }).toArray()).map((w) => [String(w._id), w.name]));
  console.log("Latest calls:");
  for (const r of rows.slice(0, latest)) {
    const parts = Object.entries(r.cost.parts ?? {}).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(", ");
    console.log(`  ${r.startedAt.toISOString().slice(0, 16)} ${String(names.get(String(r.workspaceId)) ?? "").slice(0, 20).padEnd(20)} ${kindOf(r).padEnd(9)} ${countryOf(r).padEnd(7)} ${voiceOf(r).padEnd(10)} ${String(r.durationSec ?? 0).padStart(4)}s ${money(r.cost.usd)} (${money(r.cost.perMinute)}/min)${r.cost.estimated ? " est." : ""}${r.test ? " test" : ""}  [${parts}]`);
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
