import { describe, expect, it } from "vitest";
import {
  buildProjectPoints,
  emptyDeliveryIndex,
  mergeDeliveryIndex,
  pointKeyForSn,
  type DeliveryProject,
  type FieldSurveySummary,
  type PointAcceptanceSummary,
  type ProjectAcceptanceSummary,
} from "@radar/setup/api/delivery";
import type { Radar } from "@radar/setup/api/device";
import type { Room } from "@radar/setup/api/room";
import { writeXlsx } from "../../members/xlsx";
import { buildDeliveryWorkbookSheets } from "../exportXlsx";
import { detectImageMime } from "../store";

const project: DeliveryProject = {
  id: "prj_1",
  code: "PRJ-20270102-001",
  name: "1号楼实施项目",
  orgId: "org_1",
  orgName: "示范护理院",
  buildingIds: ["b1"],
  stage: "point_accepting",
  contactName: "陈主任",
  contactPhone: "13800000000",
  createdAt: "2027-01-01T08:00:00.000Z",
  createdBy: "张工",
  updatedAt: "2027-01-02T08:00:00.000Z",
  updatedBy: "张工",
};

const survey: FieldSurveySummary = {
  id: "srv_1",
  recordNo: "SRV-20270102-A1",
  projectId: project.id,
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
  photoCount: 2,
  surveyorName: "张工",
  surveyedAt: "2027-01-02T01:00:00.000Z",
  updatedAt: "2027-01-02T01:00:00.000Z",
};

const acceptedPoint: PointAcceptanceSummary = {
  id: "pt_1",
  reportNo: "PT-20270102-001",
  projectId: project.id,
  pointKey: pointKeyForSn("SN-001"),
  sn: "SN-001",
  deviceName: "301雷达",
  buildingId: "b1",
  buildingName: "1号楼",
  floorId: "f1",
  floorName: "3层",
  roomId: "r1",
  roomName: "301",
  result: "pass",
  passed: true,
  anglePass: true,
  photoCount: 3,
  installerName: "张工",
  customerName: "李护长",
  acceptedAt: "2027-01-02T03:00:00.000Z",
  updatedAt: "2027-01-02T03:00:00.000Z",
};

const orphanPoint: PointAcceptanceSummary = {
  id: "pt_orphan",
  reportNo: "PT-20270102-002",
  projectId: project.id,
  pointKey: pointKeyForSn("SN-OLD"),
  sn: "SN-OLD",
  deviceName: "历史点位",
  roomName: "309",
  result: "conditional_pass",
  passed: true,
  anglePass: false,
  photoCount: 1,
  installerName: "张工",
  acceptedAt: "2027-01-02T04:00:00.000Z",
  updatedAt: "2027-01-02T04:00:00.000Z",
};

const projectAcc: ProjectAcceptanceSummary = {
  id: "pa_1",
  reportNo: "PA-20270102-001",
  projectId: project.id,
  result: "pass",
  passed: true,
  totalPoints: 2,
  acceptedPoints: 1,
  passedPoints: 1,
  photoCount: 4,
  installerName: "张工",
  customerName: "陈主任",
  acceptedAt: "2027-01-02T06:00:00.000Z",
  updatedAt: "2027-01-02T06:00:00.000Z",
};

describe("ops delivery Excel workbook export & image MIME detection", () => {
  it("builds 4 sheets covering project overview, surveys, merged/orphan points, and project acceptance", async () => {
    const rooms: Room[] = [
      { id: "r1", roomName: "301", buildingId: "b1", buildingName: "1号楼", floorId: "f1", floorName: "3层" },
      { id: "r2", roomName: "302", buildingId: "b1", buildingName: "1号楼", floorId: "f1", floorName: "3层" },
    ];
    const radars: Radar[] = [
      {
        id: "d1",
        sn: "SN-001",
        deviceName: "301雷达",
        orgId: "org_1",
        orgName: "示范护理院",
        roomId: "r1",
        roomName: "301",
        isOnline: true,
        isDisabled: false,
      },
      {
        id: "d2",
        sn: "SN-002",
        deviceName: "302雷达",
        orgId: "org_1",
        orgName: "示范护理院",
        roomId: "r2",
        roomName: "302",
        isOnline: false,
        isDisabled: false,
      },
    ];

    let idx = mergeDeliveryIndex(emptyDeliveryIndex(), { upsertProject: project });
    idx = mergeDeliveryIndex(idx, { upsertSurvey: survey });
    idx = mergeDeliveryIndex(idx, { upsertPointAcceptance: acceptedPoint });
    idx = mergeDeliveryIndex(idx, { upsertPointAcceptance: orphanPoint });
    idx = mergeDeliveryIndex(idx, { upsertProjectAcceptance: projectAcc });

    const spaces = {
      buildings: [{ id: "b1", buildingName: "1号楼" }],
      floors: [{ id: "f1", floorName: "3层", buildingId: "b1" }],
      rooms,
      beds: [],
    };
    const { points, stats } = buildProjectPoints(project, spaces, radars, idx);

    const sheets = buildDeliveryWorkbookSheets({
      orgName: "示范护理院",
      project,
      projects: idx.projects,
      spaces,
      surveys: idx.surveys,
      projectPoints: points,
      pointAcceptances: idx.pointAcceptances,
      projectAcceptances: idx.projectAcceptances,
      stats,
    });

    expect(sheets.map((s) => s.name)).toEqual(["项目概况", "现场勘察记录", "点位验收明细", "项目总验收"]);
    // Overview: header + 1 project row
    expect(sheets[0].rows).toHaveLength(2);
    expect(sheets[0].rows[1][1]).toBe("1号楼实施项目");
    expect(sheets[0].rows[1][3]).toBe("1号楼");
    // Surveys: header + 1 survey
    expect(sheets[1].rows).toHaveLength(2);
    expect(sheets[1].rows[1][0]).toBe("SRV-20270102-A1");
    // Points: header + 2 derived points (SN-002 pending, SN-001 accepted) + 1 orphan point (SN-OLD)
    expect(sheets[2].rows).toHaveLength(4);
    expect(sheets[2].rows.some((r) => r[2] === "SN-002" && r[4] === "待验收")).toBe(true);
    expect(sheets[2].rows.some((r) => r[2] === "SN-001" && r[4] === "验收通过")).toBe(true);
    expect(sheets[2].rows.some((r) => r[2] === "SN-OLD" && r[4] === "有条件通过")).toBe(true);
    // Project acceptance: header + 1 row
    expect(sheets[3].rows).toHaveLength(2);
    expect(sheets[3].rows[1][0]).toBe("PA-20270102-001");

    // writeXlsx produces valid PKZIP archive containing all 4 sheets
    const blob = writeXlsx(sheets);
    const buf = new Uint8Array(await blob.arrayBuffer());
    expect(buf[0]).toBe(0x50); // P
    expect(buf[1]).toBe(0x4b); // K
    const text = new TextDecoder().decode(buf);
    expect(text).toContain("xl/worksheets/sheet4.xml");
    expect(text).toContain("PT-20270102-001");
  });

  it("handles full-org export cleanly even with zero projects and standalone point acceptances", () => {
    const standalone: PointAcceptanceSummary = { ...acceptedPoint, projectId: undefined };
    const sheets = buildDeliveryWorkbookSheets({
      orgName: "未建项机构",
      projects: [],
      surveys: [],
      pointAcceptances: [standalone],
      projectAcceptances: [],
    });
    expect(sheets[0].rows).toHaveLength(2);
    expect(sheets[0].rows[1][1]).toContain("全机构档案");
    expect(sheets[2].rows).toHaveLength(2);
    expect(sheets[2].rows[1][8]).toBe("未归属项目");
  });

  it("detects JPEG, PNG, WebP, and GIF magic bytes accurately", () => {
    expect(detectImageMime(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ mime: "image/jpeg", ext: "jpg" });
    expect(detectImageMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toEqual({ mime: "image/png", ext: "png" });
    expect(
      detectImageMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50])),
    ).toEqual({ mime: "image/webp", ext: "webp" });
    expect(detectImageMime(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39]))).toEqual({ mime: "image/gif", ext: "gif" });
  });
});
