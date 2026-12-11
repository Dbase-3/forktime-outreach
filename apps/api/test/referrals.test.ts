import type { INestApplication } from "@nestjs/common";
import { getModelToken } from "@nestjs/mongoose";
import { Types, type Model } from "mongoose";
import request from "supertest";
import { signRuntime } from "../src/common/runtime-signature";
import { startApp, withWorkspace } from "./helpers";

// A number someone on a call gives for the person we need (owner 2026-12-12, "the Jay number").

const KEY = "r".repeat(40);
let app: INestApplication;
let stop: () => Promise<void>;
beforeAll(async () => {
  process.env.AGENT_RUNTIME_KEY = KEY;
  process.env.LIVEKIT_URL = "";
  ({ app, stop } = await startApp());
});
afterAll(async () => stop());

const model = (name: string) => app.get(getModelToken(name)) as Model<Record<string, unknown>>;

function signed(path: string, body: object) {
  const raw = JSON.stringify(body);
  return request(app.getHttpServer()).post(path).set("content-type", "application/json").set("x-runtime-signature", signRuntime(KEY, "POST", path, raw)).send(raw);
}

/** A live call we placed to Luigi's (an Australian landline). `campaign` = a real campaign call in a campaign with that status. */
async function restaurantCall(o: { campaign?: "running" | "done"; doNotCall?: string[] } = {}) {
  const { agent, ws, id } = await withWorkspace(app, `ref${Math.random()}@example.com`, { sample: true, name: "Minti Test" });
  const wsId = new Types.ObjectId(id);
  if (o.doNotCall) await model("Workspace").updateOne({ _id: wsId }, { $set: { "settings.doNotCall": o.doNotCall } });
  const flows = (await agent.get(`${ws}/agents`)).body as { id: string }[];
  const a = (await model("Agent").findById(flows[0].id).lean())!;
  const luigis = await model("Contact").create({ workspaceId: wsId, name: "Luigi's", phone: "+61298765432", phoneE164: "+61298765432" });
  const campaign = o.campaign ? await model("Campaign").create({ workspaceId: wsId, config: { name: "Restaurants", agentId: String(a._id) }, status: o.campaign }) : null;
  const call = await model("Call").create({
    workspaceId: wsId,
    agentId: a._id,
    contactId: luigis._id,
    direction: "outbound",
    toNumber: "+61298765432",
    startedAt: new Date(),
    live: true,
    test: !campaign,
    ...(campaign ? { campaignId: campaign._id, agentVersionId: null } : {}),
    config: a.draft,
  });
  return { callId: String(call._id), wsId, campaignId: campaign?._id, agentId: a._id };
}

const mark = { name: "Mark", phone: "0412 345 678", role: "owner", given_by: "Jay, front of house", notes: "best after 3 pm" };

describe("save_referral", () => {
  it("on a test call: a contact in the Referrals list with who gave it and the notes; nothing queued, no call promised", async () => {
    const { callId, wsId } = await restaurantCall();
    const res = await signed(`/runtime/calls/${callId}/referral`, mark).expect(200);
    expect(res.body).toMatchObject({ saved: true, line: "Saved +61412345678 for Mark (owner), as a contact for the team" });
    expect(res.body.text).toMatch(/don't promise a call/);
    const c = (await model("Contact").findOne({ workspaceId: wsId, phoneE164: "+61412345678" }).lean())!;
    expect(c).toMatchObject({ name: "Mark", groups: ["Referrals"] });
    expect((c.fields as Record<string, string>).referred_by).toMatch(/^Jay, front of house at Luigi's gave this number on a call on \w{3} \d{1,2} \w{3}$/);
    expect((c.fields as Record<string, string>).referral_notes).toBe("best after 3 pm");
    expect((await model("FieldDef").find({ workspaceId: wsId, key: { $in: ["referred_by", "referral_notes"] } }).lean()).map((f) => f.label).sort()).toEqual(["Referral notes", "Referred by"]);
    expect(await model("Enrollment").countDocuments({ workspaceId: wsId })).toBe(0);
    // The same number again on this call: nothing more.
    const again = await signed(`/runtime/calls/${callId}/referral`, mark).expect(200);
    expect(again.body).toMatchObject({ saved: true, line: null });
    expect((await model("Call").findById(callId).lean())!.referrals).toHaveLength(1);
  });

  it("refuses the number the call is on, one that can't be dialled, and a do-not-call number (saving nothing)", async () => {
    const { callId, wsId } = await restaurantCall({ doNotCall: ["+61412999888"] });
    const own = await signed(`/runtime/calls/${callId}/referral`, { ...mark, phone: "02 9876 5432" }).expect(200);
    expect(own.body).toMatchObject({ saved: false, line: null });
    expect(own.body.text).toMatch(/number this call is on/);
    const bad = await signed(`/runtime/calls/${callId}/referral`, { ...mark, phone: "12" }).expect(200);
    expect(bad.body).toMatchObject({ saved: false, line: null });
    const emergency = await signed(`/runtime/calls/${callId}/referral`, { ...mark, phone: "000" }).expect(200);
    expect(emergency.body.saved).toBe(false);
    const dnc = await signed(`/runtime/calls/${callId}/referral`, { ...mark, phone: "0412 999 888" }).expect(200);
    expect(dnc.body).toMatchObject({ saved: false, line: "Not saved: +61412999888 for Mark (owner) (on the do-not-call list)" });
    expect(await model("Contact").countDocuments({ workspaceId: wsId, groups: "Referrals" })).toBe(0);
  });

  it("keeps an existing contact's name and referral, adds the notes and the list", async () => {
    const { callId, wsId } = await restaurantCall();
    await model("Contact").create({ workspaceId: wsId, name: "Mark Rossi", phone: "+61412345678", phoneE164: "+61412345678", groups: ["Owners"], fields: { referral_notes: "met at the expo" } });
    await signed(`/runtime/calls/${callId}/referral`, mark).expect(200);
    const c = (await model("Contact").findOne({ workspaceId: wsId, phoneE164: "+61412345678" }).lean())!;
    expect(c.name).toBe("Mark Rossi");
    expect(c.groups).toEqual(["Owners", "Referrals"]);
    expect((c.fields as Record<string, string>).referral_notes).toBe("met at the expo; best after 3 pm");
  });

  it("on a campaign call: queued in that campaign, and the call to them knows how we got the number (said only if asked)", async () => {
    const { callId, wsId, campaignId, agentId } = await restaurantCall({ campaign: "running" });
    const res = await signed(`/runtime/calls/${callId}/referral`, mark).expect(200);
    expect(res.body).toMatchObject({ saved: true, line: "Saved +61412345678 for Mark (owner), a call to them is queued in this campaign" });
    expect(res.body.text).toMatch(/you'll give them a ring/);
    const e = (await model("Enrollment").findOne({ workspaceId: wsId, campaignId }).lean())!;
    expect(e).toMatchObject({ round: `referral:${callId}`, source: "referral", state: "waiting" });
    expect(e.referral).toMatch(/^Jay, front of house at Luigi's gave this number/);

    // The campaign rings Mark: the setup carries the referral.
    const a = (await model("Agent").findById(agentId).lean())!;
    const next = await model("Call").create({ workspaceId: wsId, agentId, contactId: e.contactId, campaignId, enrollmentId: e._id, direction: "outbound", toNumber: "+61412345678", startedAt: new Date(), live: true, test: false, config: a.draft });
    const path = `/runtime/calls/${String(next._id)}`;
    const cfg = (await request(app.getHttpServer()).get(path).set("x-runtime-signature", signRuntime(KEY, "GET", path, "")).expect(200)).body;
    expect(cfg.history.referral).toBe(e.referral);
  });

  it("a finished campaign doesn't take new people: saved as a contact only", async () => {
    const { callId, wsId } = await restaurantCall({ campaign: "done" });
    const res = await signed(`/runtime/calls/${callId}/referral`, mark).expect(200);
    expect(res.body.line).toMatch(/as a contact for the team$/);
    expect(await model("Enrollment").countDocuments({ workspaceId: wsId })).toBe(0);
  });
});
