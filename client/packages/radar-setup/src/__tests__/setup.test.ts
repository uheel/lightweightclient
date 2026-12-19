import { describe, expect, it } from "vitest";
import { scopeOrgTree, type OrgNode } from "@radar/core/runtime";
import { normalizeBtMac, parseRadarQr, SAMPLE_RADAR_QRS } from "../qr";
import { buildPresetConfig, switchWorkingType, type ScenePresetKey } from "../setup/presets";
import { normalizeSlimTimestamp } from "../api/device";
import { liveToRoom, radarInRoom, validate } from "../rooms/qinglan";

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
