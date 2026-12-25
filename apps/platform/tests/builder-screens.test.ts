import { describe, expect, it } from "vitest";
import { builderGroups, builderScreens, firstOf, peopleFor, pickUpChoice } from "../lib/builder-screens";

const ids = (s: ReturnType<typeof builderScreens>) => s.map((x) => x.id);

describe("builder screens", () => {
  it("asks who picks up only on calls out to businesses with staff in front", () => {
    expect(pickUpChoice("restaurant", "outbound")?.first.name).toBe("Staff");
    expect(pickUpChoice("restaurant", "outbound")?.target.name).toBe("Owner or manager");
    expect(pickUpChoice("clinic", "both")?.first.name).toBe("Reception");
    expect(pickUpChoice("restaurant", "inbound")).toBeNull();
    expect(pickUpChoice("customers", "outbound")).toBeNull();
    expect(pickUpChoice(null, "outbound")).toBeNull();
  });

  it("staff first gives both people, no gives the owner alone", () => {
    expect(peopleFor("restaurant", "outbound", true).map((m) => m.name)).toEqual(["Staff", "Owner or manager"]);
    expect(peopleFor("restaurant", "outbound", false).map((m) => m.name)).toEqual(["Owner or manager"]);
    expect(peopleFor("restaurant", "inbound", true).map((m) => m.name)).toEqual(["Guest"]);
    expect(peopleFor(null, "outbound", true)).toEqual([]);
  });

  it("a B2B call out with staff first has every screen but the script", () => {
    const s = builderScreens({ direction: "outbound", industry: "restaurant", staffFirst: true, hooked: true, script: false });
    expect(ids(s)).toEqual(["direction", "business", "pickup", "goal", "result", "offer", "welcome", "booking", "ending", "review"]);
  });

  it("no staff in front: no result question", () => {
    const s = builderScreens({ direction: "outbound", industry: "restaurant", staffFirst: false, hooked: true, script: false });
    expect(ids(s)).not.toContain("result");
    expect(ids(s)).toContain("pickup");
  });

  it("calls in: the questions about the business, no pick-up, no offer, and the step is called Welcome", () => {
    const s = builderScreens({ direction: "inbound", industry: "agency", staffFirst: null, hooked: false, script: false });
    expect(ids(s)).toEqual(["direction", "business", "goal", "answers", "welcome", "booking", "ending", "review"]);
    expect(builderGroups("inbound")[1].label).toBe("Welcome");
    expect(builderGroups("outbound")[1].label).toBe("Offer");
  });

  it("the script box joins the Calls step once its link is used", () => {
    const s = builderScreens({ direction: "outbound", industry: "customers", staffFirst: null, hooked: true, script: true });
    expect(ids(s).slice(0, 4)).toEqual(["direction", "business", "goal", "script"]);
    expect(s[3].group).toBe("calls");
  });

  it("finds a group's first screen", () => {
    const s = builderScreens({ direction: "outbound", industry: "restaurant", staffFirst: true, hooked: true, script: false });
    expect(s[firstOf(s, "approach")].id).toBe("result");
    expect(s[firstOf(s, "tools")].id).toBe("booking");
  });
});
