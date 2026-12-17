import { meetingZone, personZone } from "../src/modules/voice/voice.service";

// Owner 2026-12-18: agents have no time zone of their own. The other side's clock is their number, else a time zone
// set on them, else the campaign's "If we can't tell where they are", else the workspace's.
const ws = { timezone: "Asia/Karachi" };
const out = (to: string) => ({ direction: "outbound", toNumber: to, fromNumber: "+14375633151" });

describe("whose clock a call talks in", () => {
  it("their number first, even over a time zone set on them", () => {
    expect(personZone(out("+61892001234"), ws, "Australia/Sydney", null)).toBe("Australia/Perth");
    expect(personZone(out("+14045090399"), ws, null, "Australia/Brisbane")).toBe("America/New_York");
  });
  it("a mobile with no place: their contact's zone, else the campaign's, else the workspace's", () => {
    expect(personZone(out("+61412555019"), ws, "Australia/Darwin", "Australia/Brisbane")).toBe("Australia/Darwin");
    expect(personZone(out("+61412555019"), ws, null, "Australia/Brisbane")).toBe("Australia/Brisbane");
    expect(personZone(out("+61412555019"), ws, null, "skip")).toBe("Asia/Karachi");
    expect(personZone(out("+61412555019"), ws, null, null)).toBe("Asia/Karachi");
  });
  it("a call to the business talks in the workspace's time, whoever rings", () => {
    expect(meetingZone({ direction: "inbound", fromNumber: "+61892001234", toNumber: "+61290001234" }, ws, null, null)).toBe("Asia/Karachi");
    expect(meetingZone(out("+61892001234"), ws, null, null)).toBe("Australia/Perth");
  });
});
