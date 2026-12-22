import { describe, expect, it } from "vitest";
import { freshVitals, scopeOrgTree, VITALS_STALE_MS, type OrgNode } from "@radar/core/runtime";
import { normalizeBtMac, parseRadarQr, SAMPLE_RADAR_QRS } from "../qr";
import { inferFloorNumber } from "../setup/engine";
import {
  ADD_ZONE_TEMPLATES,
  buildPresetConfig,
  switchWorkingType,
  tryCreateZoneForConfig,
  type ScenePresetKey,
} from "../setup/presets";
import { normalizeSlimTimestamp, parseInstallationSample, supportsContinuousAngle } from "../api/device";
import {
  boundRect,
  containerRect,
  findZoneConflicts,
  liveToRoom,
  radarInRoom,
  resolveMoveRect,
  resolveResizeRect,
  supervisionRect,
  validate,
  zoneRect,
} from "../rooms/qinglan";

describe("parseRadarQr", () => {
  it("parses AIO 6-type JSON QR format", () => {
    const res = parseRadarQr(SAMPLE_RADAR_QRS.aio6);
    expect(res).toEqual({
      sn: "0001000560dc81091515",
      inferredDeviceType: 6,
      btName: "FHK_E98A3F95163C",
      btMac: "E9:8A:3F:95:16:3C",
      format: "aio_json",
      raw: SAMPLE_RADAR_QRS.aio6,
    });
  });

  it("parses Ultra 13-type JSON QR format and normalizes MAC", () => {
    const res = parseRadarQr(SAMPLE_RADAR_QRS.ultra13);
    expect(res).toEqual({
      sn: "01513CDC7570C50D",
      inferredDeviceType: 13,
      btName: undefined,
      btMac: "3C:DC:75:70:C5:0E",
      format: "ultra_json",
      raw: SAMPLE_RADAR_QRS.ultra13,
    });
  });

  it("keeps inferredDeviceType undefined when id JSON does not start with 0151", () => {
    const res = parseRadarQr('{"id":"01521234567890AB","bt":"aabbccddeeff"}');
    expect(res?.sn).toBe("01521234567890AB");
    expect(res?.inferredDeviceType).toBeUndefined();
    expect(res?.btMac).toBe("AA:BB:CC:DD:EE:FF");
  });

  it("supports URL, key-value, and plain SN fallbacks", () => {
    expect(parseRadarQr("https://rd.igoodlife.com/bind?sn=0151AAAABBBBCCCC&bt=112233445566")).toMatchObject({
      sn: "0151AAAABBBBCCCC",
      inferredDeviceType: 13,
      btMac: "11:22:33:44:55:66",
      format: "url",
    });
    expect(parseRadarQr("SN: 00010005AABBCCDD")).toMatchObject({
      sn: "00010005AABBCCDD",
      format: "kv",
    });
    expect(parseRadarQr("0151999988887777")).toMatchObject({
      sn: "0151999988887777",
      inferredDeviceType: 13,
      format: "plain",
    });
  });

  it("returns null for empty or invalid strings", () => {
    expect(parseRadarQr("")).toBeNull();
    expect(parseRadarQr("   ")).toBeNull();
    expect(parseRadarQr("abc")).toBeNull();
    expect(parseRadarQr("https://example.com/no-param")).toBeNull();
  });

  it("normalizes MAC variations", () => {
    expect(normalizeBtMac("3cdc7570c50e")).toBe("3C:DC:75:70:C5:0E");
    expect(normalizeBtMac("3c-dc-75-70-c5-0e")).toBe("3C:DC:75:70:C5:0E");
    expect(normalizeBtMac("invalid")).toBeUndefined();
  });
});

describe("buildPresetConfig + validate", () => {
  const presets: ScenePresetKey[] = ["bedroom", "bathroom", "living"];
  const mounts: (0 | 1)[] = [0, 1];
  const dirs: (1 | 2 | 3 | 4)[] = [1, 2, 3, 4];

  for (const preset of presets) {
    for (const installType of mounts) {
      for (const installDirection of dirs) {
        it(`generates valid config for ${preset} / mount=${installType} / dir=${installDirection}`, () => {
          const cfg = buildPresetConfig({
            preset,
            roomWidthM: preset === "bathroom" ? 2.2 : 3.6,
            roomLongM: preset === "bathroom" ? 2.4 : 4.0,
            installType,
            installDirection,
            installHeight: installType === 1 ? 2.2 : 2.6,
          });
          const errs = validate(cfg).filter((i) => i.level === "error");
          expect(errs).toEqual([]);
        });
      }
    }
  }
});

describe("liveToRoom", () => {
  it("maps top-mount coordinates accurately across 4 directions", () => {
    const c1 = buildPresetConfig({ preset: "bathroom", roomWidthM: 3.0, roomLongM: 3.0, installType: 0, installDirection: 1, installHeight: 2.6 });
    const r1 = radarInRoom(c1);
    expect(liveToRoom(c1, 30, 50)).toEqual([r1.x + 30, r1.y - 50]);

    const c2 = buildPresetConfig({ preset: "bathroom", roomWidthM: 3.0, roomLongM: 3.0, installType: 0, installDirection: 2, installHeight: 2.6 });
    const r2 = radarInRoom(c2);
    expect(liveToRoom(c2, 30, 50)).toEqual([r2.x + 50, r2.y + 30]);

    const c3 = buildPresetConfig({ preset: "bathroom", roomWidthM: 3.0, roomLongM: 3.0, installType: 0, installDirection: 3, installHeight: 2.6 });
    const r3 = radarInRoom(c3);
    expect(liveToRoom(c3, 30, 50)).toEqual([r3.x - 30, r3.y + 50]);

    const c4 = buildPresetConfig({ preset: "bathroom", roomWidthM: 3.0, roomLongM: 3.0, installType: 0, installDirection: 4, installHeight: 2.6 });
    const r4 = radarInRoom(c4);
    expect(liveToRoom(c4, 30, 50)).toEqual([r4.x - 50, r4.y - 30]);
  });

  it("maps side-mount coordinates accurately across 4 directions", () => {
    const c1 = buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 1, installHeight: 2.2 });
    const r1 = radarInRoom(c1);
    expect(liveToRoom(c1, 40, 100)).toEqual([r1.x - 40, r1.y + 100]);

    const c2 = buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 2, installHeight: 2.2 });
    const r2 = radarInRoom(c2);
    expect(liveToRoom(c2, 40, 100)).toEqual([r2.x - 100, r2.y - 40]);

    const c3 = buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 3, installHeight: 2.2 });
    const r3 = radarInRoom(c3);
    expect(liveToRoom(c3, 40, 100)).toEqual([r3.x + 40, r3.y - 100]);

    const c4 = buildPresetConfig({ preset: "bedroom", roomWidthM: 3.6, roomLongM: 4.0, installType: 1, installDirection: 4, installHeight: 2.2 });
    const r4 = radarInRoom(c4);
    expect(liveToRoom(c4, 40, 100)).toEqual([r4.x + 100, r4.y + 40]);
  });
});

describe("workingType override and switchWorkingType", () => {
  const presets: ScenePresetKey[] = ["bedroom", "bathroom", "living"];
  const modes: (7 | 15)[] = [7, 15];

  for (const preset of presets) {
    for (const workingType of modes) {
      it(`builds valid config for ${preset} with workingType=${workingType}`, () => {
        const cfg = buildPresetConfig({
          preset,
          roomWidthM: preset === "bathroom" ? 2.2 : 3.6,
          roomLongM: preset === "bathroom" ? 2.4 : 4.0,
          installType: preset === "bathroom" ? 0 : 1,
          installDirection: 1,
          installHeight: preset === "bathroom" ? 2.6 : 2.2,
          workingType,
        });
        expect(cfg.workingType).toBe(workingType);
        expect(validate(cfg).filter((i) => i.level === "error")).toEqual([]);
      });
    }
  }

  it("converts supervision bed to normal bed when switching 15 -> 7", () => {
    const cfg15 = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 3.6,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
      workingType: 15,
    });
    const cfg7 = switchWorkingType(cfg15, 7);
    expect(cfg7.workingType).toBe(7);
    expect(cfg7.ranges?.some((z) => z.type === 5)).toBe(false);
    expect(validate(cfg7).filter((i) => i.level === "error")).toEqual([]);
  });
});

describe("normalizeSlimTimestamp", () => {
  const fallback = 1_760_000_000_000;

  it("converts epoch seconds to milliseconds", () => {
    expect(normalizeSlimTimestamp(1_792_551_141, fallback)).toBe(1_792_551_141_000);
  });

  it("keeps epoch milliseconds as-is", () => {
    expect(normalizeSlimTimestamp(1_792_551_141_500, fallback)).toBe(1_792_551_141_500);
  });

  it("falls back to createdAt when device sends pre-NTP small uptime or invalid values", () => {
    expect(normalizeSlimTimestamp(0, fallback)).toBe(fallback);
    expect(normalizeSlimTimestamp(125, fallback)).toBe(fallback);
    expect(normalizeSlimTimestamp(undefined, fallback)).toBe(fallback);
    expect(normalizeSlimTimestamp("bad", fallback)).toBe(fallback);
  });
});

describe("scopeOrgTree", () => {
  const tree: OrgNode[] = [
    {
      key: "root",
      value: "root",
      title: "平台根机构",
      orgType: 0,
      children: [
        {
          key: "parent",
          value: "parent",
          title: "上级代理",
          orgType: 1,
          children: [
            {
              key: "self",
              value: "self",
              title: "本级机构",
              orgType: 2,
              children: [
                { key: "child-a", value: "child-a", title: "下级A", orgType: 2 },
                {
                  key: "child-b",
                  value: "child-b",
                  title: "下级B",
                  orgType: 2,
                  children: [{ key: "grand-b1", value: "grand-b1", title: "孙级B1", orgType: 2 }],
                },
              ],
            },
            { key: "sibling", value: "sibling", title: "平级其他机构", orgType: 2 },
          ],
        },
      ],
    },
  ];

  it("keeps only the login org and its descendants (hiding parents and siblings)", () => {
    const scoped = scopeOrgTree(tree, "self", false);
    expect(scoped).toHaveLength(1);
    expect(scoped[0].value).toBe("self");
    expect(scoped[0].children?.map((c) => c.value)).toEqual(["child-a", "child-b"]);
    expect(scoped[0].children?.[1].children?.map((c) => c.value)).toEqual(["grand-b1"]);
  });

  it("returns only the leaf org when it has no children", () => {
    const scoped = scopeOrgTree(tree, "child-a", false);
    expect(scoped).toHaveLength(1);
    expect(scoped[0].value).toBe("child-a");
    expect(scoped[0].children).toBeUndefined();
  });

  it("returns empty for non-SA when rootOrgId is missing, or full tree when fallback allowed", () => {
    expect(scopeOrgTree(tree, "unknown-id", false)).toEqual([]);
    expect(scopeOrgTree(tree, "unknown-id", true)).toEqual(tree);
    expect(scopeOrgTree(tree, undefined, false)).toEqual([]);
  });
});

describe("zone collision detection", () => {
  it("allows touching edges and interference zones, blocks positive overlaps", () => {
    const cfg = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 4.0,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
    });
    const bed = zoneRect(cfg, cfg.ranges![0]!);

    // Touching right edge is allowed
    const adjacent = { x: bed.x + bed.width, y: bed.y, width: 60, height: 60 };
    expect(findZoneConflicts(cfg, adjacent, 6)).toEqual([]);

    // Overlapping by 10cm is blocked
    const overlapping = { x: bed.x + bed.width - 10, y: bed.y, width: 60, height: 60 };
    const hits = findZoneConflicts(cfg, overlapping, 6);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ kind: "zone", zoneIndex: 0, label: "监护床" });

    // Ignoring self returns no conflict
    expect(findZoneConflicts(cfg, bed, 5, 0)).toEqual([]);

    // Interference zone (type 3) never collides
    expect(findZoneConflicts(cfg, bed, 3)).toEqual([]);
  });

  it("blocks ordinary bed overlapping fixed supervision box in bed-care mode only", () => {
    const cfg = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 4.0,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
    });
    const sup = supervisionRect(cfg);
    const probe = { x: sup.x, y: sup.y, width: 50, height: 50 };
    const hitsCare = findZoneConflicts(cfg, probe, 2);
    expect(hitsCare.some((h) => h.kind === "supervision")).toBe(true);

    const fallCfg = switchWorkingType(cfg, 7);
    const hitsFall = findZoneConflicts(fallCfg, probe, 2);
    expect(hitsFall.some((h) => h.kind === "supervision")).toBe(false);
  });

  it("slides flush to obstacle boundary during move and resize", () => {
    const cfg = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 4.0,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
    });
    const o = containerRect(cfg);
    const bed = zoneRect(cfg, cfg.ranges![0]!);
    const furnitureStart = { x: bed.x + bed.width + 40, y: bed.y + 10, width: 60, height: 60 };
    const withFurniture = {
      ...cfg,
      ranges: [
        ...cfg.ranges!,
        {
          id: "furn1",
          index: 2,
          type: 7,
          text: "家具",
          x: furnitureStart.x - o.x,
          y: furnitureStart.y - o.y,
          width: furnitureStart.width,
          height: furnitureStart.height,
        },
      ],
    };

    // Drag left straight into the bed and slightly down: X stops flush against bed.x + bed.width, Y slides freely
    const moved = resolveMoveRect(withFurniture, 2, 7, furnitureStart, {
      ...furnitureStart,
      x: bed.x + 20,
      y: bed.y + 40,
    });
    expect(moved.conflicts.length).toBeGreaterThan(0);
    expect(moved.rect.x).toBe(bed.x + bed.width);
    expect(moved.rect.y).toBe(bed.y + 40);

    // Resize left edge toward bed: stops flush against bed.x + bed.width
    const resized = resolveResizeRect(withFurniture, 2, 7, furnitureStart, {
      x: bed.x + 20,
      y: furnitureStart.y,
      width: furnitureStart.x + furnitureStart.width - (bed.x + 20),
      height: furnitureStart.height,
    });
    expect(resized.conflicts.length).toBeGreaterThan(0);
    expect(resized.rect.x).toBe(bed.x + bed.width);
    expect(resized.rect.x + resized.rect.width).toBe(furnitureStart.x + furnitureStart.width);
  });

  it("blocks door orientation flip when target wall overlaps an existing zone", () => {
    const cfg = buildPresetConfig({
      preset: "bedroom",
      roomWidthM: 4.0,
      roomLongM: 4.0,
      installType: 1,
      installDirection: 1,
      installHeight: 2.2,
    });
    const door = zoneRect(cfg, cfg.ranges![1]!);
    const bed = zoneRect(cfg, cfg.ranges![0]!);
    const flippedTarget = { x: bed.x, y: bed.y, width: door.height, height: door.width };
    const resolved = resolveMoveRect(cfg, 1, 4, door, flippedTarget);
    expect(resolved.conflicts.length).toBeGreaterThan(0);
    expect(resolved.rect).toEqual(door);
  });

  it("returns null from tryCreateZoneForConfig when no non-overlapping space exists", () => {
    const cfg = buildPresetConfig({
      preset: "bathroom",
      roomWidthM: 2.0,
      roomLongM: 2.0,
      installType: 0,
      installDirection: 1,
      installHeight: 2.5,
      workingType: 7,
    });
    const o = containerRect(cfg);
    const b = boundRect(cfg);
    const fullCfg = {
      ...cfg,
      ranges: [
        { id: "fill", index: 0, type: 7, text: "占满", x: b.x - o.x, y: b.y - o.y, width: b.width, height: b.height },
      ],
    };
    const furnitureTpl = ADD_ZONE_TEMPLATES.find((t) => t.key === "furniture")!;
    const interfereTpl = ADD_ZONE_TEMPLATES.find((t) => t.key === "interfere")!;
    expect(tryCreateZoneForConfig(fullCfg, furnitureTpl)).toBeNull();
    expect(tryCreateZoneForConfig(fullCfg, interfereTpl)).not.toBeNull();
  });
});

describe("freshVitals", () => {
  const t0 = 1_700_000_000_000;

  it("returns active vitals when fresh and positive", () => {
    expect(
      freshVitals({ online: true, presence: 1, heartRate: 64, respiratoryRate: 16, vitalsAt: t0 - 5_000, updatedAt: t0 }, t0),
    ).toEqual({ heartRate: 64, respiratoryRate: 16, active: true });
  });

  it("clears vitals when offline, zeroed, or stale beyond VITALS_STALE_MS", () => {
    expect(
      freshVitals({ online: false, heartRate: 64, respiratoryRate: 16, vitalsAt: t0, updatedAt: t0 }, t0),
    ).toEqual({ active: false });
    expect(
      freshVitals({ online: true, heartRate: 0, respiratoryRate: 0, vitalsAt: t0, updatedAt: t0 }, t0),
    ).toEqual({ active: false });
    expect(
      freshVitals({ online: true, presence: 1, heartRate: 62, respiratoryRate: 17, vitalsAt: t0 - VITALS_STALE_MS - 1, updatedAt: t0 }, t0),
    ).toEqual({ active: false });
  });

  it("clears vitals faster (15s) when room is reported empty", () => {
    expect(
      freshVitals({ online: true, presence: 0, heartRate: 62, respiratoryRate: 17, vitalsAt: t0 - 10_000, updatedAt: t0 }, t0),
    ).toEqual({ heartRate: 62, respiratoryRate: 17, active: true });
    expect(
      freshVitals({ online: true, presence: 0, heartRate: 62, respiratoryRate: 17, vitalsAt: t0 - 16_000, updatedAt: t0 }, t0),
    ).toEqual({ active: false });
  });
});

describe("installation angle helpers", () => {
  it("supports continuous angle reporting for AIO(6) and Ultra(13/15)", () => {
    expect(supportsContinuousAngle(6)).toBe(true);
    expect(supportsContinuousAngle(13)).toBe(true);
    expect(supportsContinuousAngle(15)).toBe(true);
    expect(supportsContinuousAngle(12)).toBe(false);
    expect(supportsContinuousAngle(undefined)).toBe(false);
  });

  it("parses platform radar-installation samples with valid ISO timestamps", () => {
    const parsed = parseInstallationSample({
      x: -1.65,
      y: 65.13,
      z: 24.81,
      deviceTime: "2026-12-21T05:47:37+00:00",
      receivedAt: "2026-12-21T05:47:38.1206463+00:00",
    });
    expect(parsed).toEqual({
      t: Date.parse("2026-12-21T05:47:38.1206463+00:00"),
      x: -1.65,
      y: 65.13,
      z: 24.81,
    });
    expect(parseInstallationSample(null)).toBeUndefined();
    expect(parseInstallationSample({ x: "bad", y: 65, z: 24 })).toBeUndefined();
  });
});

describe("inferFloorNumber", () => {
  it("parses common positive and basement floor names", () => {
    expect(inferFloorNumber("3楼", [])).toBe(3);
    expect(inferFloorNumber("10层", [1, 2])).toBe(10);
    expect(inferFloorNumber("2F", [])).toBe(2);
    expect(inferFloorNumber("F5", [])).toBe(5);
    expect(inferFloorNumber("第8层", [])).toBe(8);
    expect(inferFloorNumber("B1", [1, 2])).toBe(-1);
    expect(inferFloorNumber("负2层", [1])).toBe(-2);
    expect(inferFloorNumber("地下1楼", [])).toBe(-1);
    expect(inferFloorNumber("-3", [])).toBe(-3);
  });

  it("falls back to the lowest unused positive integer when occupied, invalid, or non-numeric", () => {
    expect(inferFloorNumber("3楼", [1, 3])).toBe(2);
    expect(inferFloorNumber("B6", [1])).toBe(2);
    expect(inferFloorNumber("0层", [1, 2])).toBe(3);
    expect(inferFloorNumber("100层", [])).toBe(1);
    expect(inferFloorNumber("夹层", [1, 2])).toBe(3);
  });
});
