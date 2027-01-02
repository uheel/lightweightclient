import { describe, expect, it } from "vitest";
import {
  buildProjectPoints,
  checkPointAcceptanceEligibility,
  collectRecordOssFileIds,
  emptyDeliveryIndex,
  evaluateMountAngle,
  findLatestPointAcceptanceBySn,
  generateArchiveNo,
  matchProjectForLocation,
  mergeDeliveryIndex,
  pointKeyForSn,
  type DeliveryProject,
  type FieldSurveySummary,
  type PointAcceptanceSummary,
  type ProjectAcceptanceSummary,
} from "../api/delivery";
import type { Radar } from "../api/device";
import type { Room } from "../api/room";

function makeProject(overrides: Partial<DeliveryProject> = {}): DeliveryProject {
  return {
    id: "prj_1",
    code: "PRJ-20270102-A1",
    name: "一号楼一期实施",
    orgId: "org_1",
    orgName: "示范养老院",
    stage: "survey",
    createdAt: "2027-01-01T08:00:00.000Z",
    createdBy: "张工",
    updatedAt: "2027-01-01T08:00:00.000Z",
    updatedBy: "张工",
    ...overrides,
  };
}

describe("@radar/setup delivery domain & index helpers", () => {
  it("merges index mutations concurrently without losing sibling records and advances stage on project acceptance", () => {
    let idx = emptyDeliveryIndex();
    const prj = makeProject();
    idx = mergeDeliveryIndex(idx, { upsertProject: prj, nowIso: "2027-01-02T01:00:00.000Z" });

    const survey: FieldSurveySummary = {
      id: "srv_1",
      recordNo: "SRV-20270102-0001",
      projectId: prj.id,
      buildingId: "b1",
      buildingName: "1号楼",
      floorId: "f1",
      floorName: "3层",
      roomId: "r1",
      roomName: "301",
      scenePreset: "bedroom",
      mountType: "side",
      recommendedMountHeightM: 1.8,
      networkType: "wifi_24g",
      powerCondition: "ready",
      interferenceCount: 1,
      conclusion: "ready",
      photoCount: 3,
      surveyorName: "张工",
      surveyedAt: "2027-01-02T02:00:00.000Z",
      updatedAt: "2027-01-02T02:00:00.000Z",
    };
    idx = mergeDeliveryIndex(idx, { upsertSurvey: survey });

    const pt1: PointAcceptanceSummary = {
      id: "pt_1",
      reportNo: "PT-20270102-0001",
      projectId: prj.id,
      pointKey: pointKeyForSn("SN-AAA-001"),
      sn: "SN-AAA-001",
      roomId: "r1",
      roomName: "301",
      result: "pass",
      passed: true,
      photoCount: 2,
      installerName: "张工",
      acceptedAt: "2027-01-02T03:00:00.000Z",
      updatedAt: "2027-01-02T03:00:00.000Z",
    };
    idx = mergeDeliveryIndex(idx, { upsertPointAcceptance: pt1 });

    // Re-accepting the same SN point replaces summary by pointKey cleanly
    const pt1Updated: PointAcceptanceSummary = {
      ...pt1,
      id: "pt_2",
      reportNo: "PT-20270102-0002",
      photoCount: 4,
      updatedAt: "2027-01-02T04:00:00.000Z",
    };
    idx = mergeDeliveryIndex(idx, { upsertPointAcceptance: pt1Updated });
    expect(idx.pointAcceptances).toHaveLength(1);
    expect(idx.pointAcceptances[0].reportNo).toBe("PT-20270102-0002");

    // Case-insensitive lookup by SN
    expect(findLatestPointAcceptanceBySn(idx, "sn-aaa-001")?.id).toBe("pt_2");

    const pa: ProjectAcceptanceSummary = {
      id: "pa_1",
      reportNo: "PA-20270102-0001",
      projectId: prj.id,
      result: "pass",
      passed: true,
      totalPoints: 1,
      acceptedPoints: 1,
      passedPoints: 1,
      photoCount: 3,
      installerName: "张工",
      customerName: "李院长",
      acceptedAt: "2027-01-02T05:00:00.000Z",
      updatedAt: "2027-01-02T05:00:00.000Z",
    };
    idx = mergeDeliveryIndex(idx, { upsertProjectAcceptance: pa, nowIso: "2027-01-02T05:00:00.000Z" });
    expect(idx.projects[0].stage).toBe("accepted");
    expect(idx.surveys).toHaveLength(1);
    expect(idx.projectAcceptances).toHaveLength(1);
  });

  it("derives scoped project points from radars and surveyed-only rooms with accurate progress stats", () => {
    const prj = makeProject({ id: "prj_b1", buildingIds: ["b1"] });
    const rooms: Room[] = [
      { id: "r1", roomName: "301", buildingId: "b1", buildingName: "1号楼", floorId: "f1", floorName: "3层" },
      { id: "r2", roomName: "302", buildingId: "b1", buildingName: "1号楼", floorId: "f1", floorName: "3层" },
      { id: "r3", roomName: "201", buildingId: "b2", buildingName: "2号楼", floorId: "f2", floorName: "2层" },
    ];
    const radars: Radar[] = [
      {
        id: "d1",
        sn: "0151AAA001",
        deviceName: "301雷达",
        deviceType: 6,
        orgId: "org_1",
        orgName: "示范养老院",
        roomId: "r1",
        roomName: "301",
        isOnline: true,
        isDisabled: false,
      },
      {
        id: "d2",
        sn: "0151BBB002",
        deviceName: "201雷达",
        deviceType: 6,
        orgId: "org_1",
        orgName: "示范养老院",
        roomId: "r3",
        roomName: "201",
        isOnline: true,
        isDisabled: false,
      },
      {
        id: "d3",
        sn: "0151DISABLED",
        deviceName: "停用雷达",
        deviceType: 6,
        orgId: "org_1",
        orgName: "示范养老院",
        roomId: "r1",
        roomName: "301",
        isOnline: false,
        isDisabled: true,
      },
    ];

    let idx = mergeDeliveryIndex(emptyDeliveryIndex(), { upsertProject: prj });
    idx = mergeDeliveryIndex(idx, {
      upsertSurvey: {
        id: "srv_r1",
        recordNo: "SRV-1",
        projectId: prj.id,
        buildingId: "b1",
        buildingName: "1号楼",
        floorId: "f1",
        floorName: "3层",
        roomId: "r1",
        roomName: "301",
        scenePreset: "bedroom",
        mountType: "side",
        networkType: "wifi_24g",
        powerCondition: "ready",
        interferenceCount: 0,
        conclusion: "ready",
        photoCount: 2,
        surveyorName: "张工",
        surveyedAt: "2027-01-02T01:00:00.000Z",
        updatedAt: "2027-01-02T01:00:00.000Z",
      },
    });
    // Room r2 is surveyed but has no radar bound yet
    idx = mergeDeliveryIndex(idx, {
      upsertSurvey: {
        id: "srv_r2",
        recordNo: "SRV-2",
        projectId: prj.id,
        buildingId: "b1",
        buildingName: "1号楼",
        floorId: "f1",
        floorName: "3层",
        roomId: "r2",
        roomName: "302",
        scenePreset: "bathroom",
        mountType: "top",
        networkType: "4g",
        powerCondition: "needs_wiring",
        interferenceCount: 1,
        conclusion: "conditional",
        photoCount: 1,
        surveyorName: "张工",
        surveyedAt: "2027-01-02T02:00:00.000Z",
        updatedAt: "2027-01-02T02:00:00.000Z",
      },
    });
    idx = mergeDeliveryIndex(idx, {
      upsertPointAcceptance: {
        id: "pt_r1",
        reportNo: "PT-001",
        projectId: prj.id,
        pointKey: pointKeyForSn("0151AAA001"),
        sn: "0151AAA001",
        roomId: "r1",
        roomName: "301",
        result: "pass",
        passed: true,
        photoCount: 3,
        installerName: "张工",
        acceptedAt: "2027-01-02T03:00:00.000Z",
        updatedAt: "2027-01-02T03:00:00.000Z",
      },
    });

    const { points, stats } = buildProjectPoints(
      prj,
      { buildings: [], floors: [], rooms, beds: [] },
      radars,
      idx,
    );

    // Building b2 radar and disabled radar are excluded; r1 radar + r2 surveyed room included
    expect(points).toHaveLength(2);
    // Unaccepted point sorted before accepted point
    expect(points[0].roomId).toBe("r2");
    expect(points[0].accepted).toBe(false);
    expect(points[0].survey?.id).toBe("srv_r2");
    expect(points[1].sn).toBe("0151AAA001");
    expect(points[1].accepted).toBe(true);
    expect(points[1].survey?.id).toBe("srv_r1");

    expect(stats.totalPoints).toBe(2);
    expect(stats.passedPoints).toBe(1);
    expect(stats.unacceptedPoints).toBe(1);
    expect(stats.surveyedCount).toBe(2);
    expect(stats.completionRate).toBe(50);
  });

  it("matches the most specific active project for a room location", () => {
    const whole = makeProject({ id: "p_all", buildingIds: undefined });
    const b1 = makeProject({ id: "p_b1", buildingIds: ["b1"] });
    const f1 = makeProject({ id: "p_f1", buildingIds: ["b1"], floorIds: ["f1"] });

    expect(matchProjectForLocation([whole, b1, f1], { buildingId: "b1", floorId: "f1" })?.id).toBe("p_f1");
    expect(matchProjectForLocation([whole, b1, f1], { buildingId: "b1", floorId: "f2" })?.id).toBe("p_b1");
    expect(matchProjectForLocation([whole, b1, f1], { buildingId: "b9" })?.id).toBe("p_all");
  });

  it("evaluates mount angles against ±2° tolerance and generates formatted archive numbers", () => {
    const sideOk = evaluateMountAngle({ x: 0.5, y: 67.2, z: 22.8 }, 1);
    expect(sideOk?.pass).toBe(true);
    expect(sideOk?.maxDriftDeg).toBeCloseTo(0.8, 1);

    const sideBad = evaluateMountAngle({ x: 0, y: 72.5, z: 17.5 }, 1);
    expect(sideBad?.pass).toBe(false);

    const topOk = evaluateMountAngle({ x: -0.4, y: 0.6, z: 89.5 }, 0);
    expect(topOk?.pass).toBe(true);

    const no = generateArchiveNo("SRV", new Date("2027-01-02T12:00:00Z"));
    expect(no).toMatch(/^SRV-20270102-[A-Z0-9]{4}$/);
  });

  it("reverts project stage when removing project acceptance and deduplicates OSS file IDs", () => {
    const prj = makeProject({ id: "prj_rm", stage: "point_accepting" });
    let idx = mergeDeliveryIndex(emptyDeliveryIndex(), { upsertProject: prj });
    idx = mergeDeliveryIndex(idx, {
      upsertProjectAcceptance: {
        id: "pa_rm",
        reportNo: "PA-20270102-RM01",
        projectId: prj.id,
        result: "pass",
        passed: true,
        totalPoints: 2,
        acceptedPoints: 2,
        passedPoints: 2,
        photoCount: 2,
        installerName: "张工",
        customerName: "王院长",
        acceptedAt: "2027-01-02T05:00:00.000Z",
        updatedAt: "2027-01-02T05:00:00.000Z",
      },
      nowIso: "2027-01-02T05:00:00.000Z",
    });
    expect(idx.projects[0].stage).toBe("accepted");
    expect(idx.projectAcceptances).toHaveLength(1);

    idx = mergeDeliveryIndex(idx, {
      removeProjectAcceptanceProjectId: prj.id,
      nowIso: "2027-01-02T06:00:00.000Z",
    });
    expect(idx.projectAcceptances).toHaveLength(0);
    expect(idx.projects[0].stage).toBe("point_accepting");

    const fileIds = collectRecordOssFileIds({
      photos: [
        { id: "p1", fileId: "aaa111", category: "room_overview", takenAt: "2027-01-02T00:00:00Z" },
        { id: "p2", fileId: "aaa111", category: "mount_spot", takenAt: "2027-01-02T00:00:00Z" },
        { id: "p3", fileId: "bbb222", category: "power_net", takenAt: "2027-01-02T00:00:00Z" },
      ],
      surveyorSignatureFileId: "sig_left",
      customerSignatureFileId: "sig_right",
    });
    expect(fileIds).toEqual(["aaa111", "bbb222", "sig_left", "sig_right"]);
  });

  it("blocks point acceptance when device is unbound, disabled, unbound to room, or not installed online", () => {
    expect(checkPointAcceptanceEligibility({ roomId: "r1", online: true })).toMatchObject({
      allowed: false,
      reason: "unbound_device",
    });
    expect(checkPointAcceptanceEligibility({ sn: "SN-1", roomId: "r1", isDisabled: true, online: true })).toMatchObject({
      allowed: false,
      reason: "disabled_device",
    });
    expect(checkPointAcceptanceEligibility({ sn: "SN-1", online: true })).toMatchObject({
      allowed: false,
      reason: "unbound_room",
    });
    expect(checkPointAcceptanceEligibility({ sn: "SN-1", roomId: "r1", online: false })).toMatchObject({
      allowed: false,
      reason: "not_installed",
    });
    expect(checkPointAcceptanceEligibility({ sn: "SN-1", roomId: "r1", online: true })).toEqual({
      allowed: true,
    });
  });
});
