import { describe, expect, it } from "vitest";
import type { MemberRow, Relative } from "../../api/member";
import { matchRelativesForRemove, normalizePhone, planMemberRelative, validatePhone } from "../batchRelatives";

const makeMember = (id: string, realName: string): MemberRow => ({ id, realName });

const RELS: Relative[] = [
  { memberId: "r1", realName: "廖薇", phoneNumber: "18296221564", relationshipType: 99 },
  { memberId: "r2", realName: "黄小红", phoneNumber: "13755295704", relationshipType: 7 },
  { memberId: "r3", realName: "赵水兰", phoneNumber: "158-7087-0872", relationshipType: 7 },
];

describe("batchRelatives helpers", () => {
  it("normalizes and validates phone numbers", () => {
    expect(normalizePhone(" 137-5529 5704 ")).toBe("13755295704");
    expect(validatePhone("")).toBeDefined();
    expect(validatePhone("123")).toBeDefined();
    expect(validatePhone("13755295704")).toBeUndefined();
    expect(validatePhone("+8613755295704")).toBeUndefined();
  });

  it("matches relatives for removal by phone and optional exact name", () => {
    expect(matchRelativesForRemove(RELS, "137-5529-5704").map((r) => r.memberId)).toEqual(["r2"]);
    expect(matchRelativesForRemove(RELS, "15870870872").map((r) => r.memberId)).toEqual(["r3"]);
    expect(matchRelativesForRemove(RELS, "18296221564", "廖薇").map((r) => r.memberId)).toEqual(["r1"]);
    expect(matchRelativesForRemove(RELS, "18296221564", "张三")).toEqual([]);
  });

  it("plans add mode: skips self, skips already bound, adds unbound", () => {
    const selfPlan = planMemberRelative({
      mode: "add",
      member: makeMember("r1", "廖薇"),
      state: "registered",
      relatives: [],
      phoneNumber: "18296221564",
      realName: "廖薇",
      selfMemberId: "r1",
    });
    expect(selfPlan.action).toBe("skip");

    const dupPlan = planMemberRelative({
      mode: "add",
      member: makeMember("m1", "101右"),
      state: "in",
      relatives: RELS,
      phoneNumber: "13755295704",
      realName: "黄小红",
    });
    expect(dupPlan.action).toBe("skip");
    expect(dupPlan.matched.map((r) => r.memberId)).toEqual(["r2"]);

    const addPlan = planMemberRelative({
      mode: "add",
      member: makeMember("m2", "102左"),
      state: "in",
      relatives: [RELS[2]!],
      phoneNumber: "13755295704",
      realName: "黄小红",
      selfMemberId: "r2",
    });
    expect(addPlan.action).toBe("add");
  });

  it("plans remove mode: removes matched relatives and skips unbound members", () => {
    const removePlan = planMemberRelative({
      mode: "remove",
      member: makeMember("m1", "101右"),
      state: "in",
      relatives: RELS,
      phoneNumber: "13755295704",
    });
    expect(removePlan.action).toBe("remove");
    expect(removePlan.matched.map((r) => r.memberId)).toEqual(["r2"]);

    const skipPlan = planMemberRelative({
      mode: "remove",
      member: makeMember("m2", "102左"),
      state: "in",
      relatives: [RELS[2]!],
      phoneNumber: "13755295704",
    });
    expect(skipPlan.action).toBe("skip");
  });
});
