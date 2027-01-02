import { describe, expect, it } from "vitest";
import { freshVitals, scopeOrgTree, VITALS_STALE_MS, type OrgNode } from "@radar/core/runtime";
import {
  classifyRadarSn,
  hardwareSeriesLabel,
  networkTypeLabel,
  normalizeBtMac,
  parseBleTargetQr,
  parseRadarQr,
  SAMPLE_RADAR_QRS,
} from "../qr";
import { inferFloorNumber } from "../setup/engine";
import {
  ADD_ZONE_TEMPLATES,
  buildPresetConfig,
  SCENE_PRESETS,
  switchWorkingType,
  tryCreateZoneForConfig,
  type ScenePresetKey,
} from "../setup/presets";
import {
  ALARM_SENSITIVITY_OPTIONS,
  buildSensitivityProperties,
  DEFAULT_ALARM_SENSITIVITY,
  extractSensitivityFromProperties,
  supportsAlarmSensitivity,
} from "../setup/sensitivity";
import { ALARM_RECIPES } from "../scenes/synthesizer";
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

describe("classifyRadarSn", () => {
  it("classifies 20-char standard SNs by 6th character (index 5): 0=Wi-Fi, 1=4G", () => {
    expect(classifyRadarSn("0001000560dc81091515")).toEqual({
      networkType: "wifi",
      series: "standard",
      inferredDeviceType: 6,
    });
    expect(classifyRadarSn("0001010560dc81091516")).toEqual({
      networkType: "4g",
      series: "standard",
      inferredDeviceType: 6,
    });
    expect(classifyRadarSn("0001090560dc81091517")).toEqual({
      networkType: "unknown",
      series: "standard",
      inferredDeviceType: 6,
    });
  });

  it("classifies 16-char Ultra SNs by 4th character (index 3): 1=Wi-Fi, 2=4G", () => {
    expect(classifyRadarSn("01513CDC7570C50D")).toEqual({
      networkType: "wifi",
      series: "ultra",
      inferredDeviceType: 13,
    });
    expect(classifyRadarSn("01523CDC7570C50F")).toEqual({
      networkType: "4g",
      series: "ultra",
      inferredDeviceType: 13,
    });
    // Non-0151/0152 16-char Ultra SN still detects Wi-Fi / 4G while leaving deviceType for manual selection
    expect(classifyRadarSn("01611234567890AB")).toEqual({
      networkType: "wifi",
      series: "ultra",
      inferredDeviceType: undefined,
    });
    expect(classifyRadarSn("01621234567890AB")).toEqual({
      networkType: "4g",
      series: "ultra",
      inferredDeviceType: undefined,
    });
    expect(classifyRadarSn("01593CDC7570C50D")).toEqual({
      networkType: "unknown",
      series: "ultra",
      inferredDeviceType: undefined,
    });
  });

  it("returns unknown for other SN lengths and formats labels", () => {
    expect(classifyRadarSn("869772080000031")).toEqual({
      networkType: "unknown",
      series: "unknown",
      inferredDeviceType: undefined,
    });
    expect(classifyRadarSn("")).toEqual({
      networkType: "unknown",
      series: "unknown",
      inferredDeviceType: undefined,
    });
    expect(networkTypeLabel("wifi")).toBe("Wi-Fi 版");
    expect(networkTypeLabel("4g")).toBe("4G 版");
    expect(networkTypeLabel("unknown")).toBe("未知版本");
    expect(hardwareSeriesLabel("standard")).toBe("标准版");
    expect(hardwareSeriesLabel("ultra")).toBe("Ultra 版");
  });
});

describe("parseRadarQr", () => {
  it("parses AIO 6-type JSON QR format (Wi-Fi & 4G)", () => {
    const res = parseRadarQr(SAMPLE_RADAR_QRS.aio6);
    expect(res).toEqual({
      sn: "0001000560dc81091515",
      inferredDeviceType: 6,
      networkType: "wifi",
      hardwareSeries: "standard",
      btName: "FHK_E98A3F95163C",
      btMac: "E9:8A:3F:95:16:3C",
      format: "aio_json",
      raw: SAMPLE_RADAR_QRS.aio6,
    });

    const res4g = parseRadarQr(SAMPLE_RADAR_QRS.aio6_4g);
    expect(res4g).toEqual({
      sn: "0001010560dc81091516",
      inferredDeviceType: 6,
      networkType: "4g",
      hardwareSeries: "standard",
      btName: undefined,
      btMac: undefined,
      format: "aio_json",
      raw: SAMPLE_RADAR_QRS.aio6_4g,
    });
  });

  it("parses Ultra 13-type JSON QR format (Wi-Fi & 4G) and normalizes MAC", () => {
    const res = parseRadarQr(SAMPLE_RADAR_QRS.ultra13);
    expect(res).toEqual({
      sn: "01513CDC7570C50D",
      inferredDeviceType: 13,
      networkType: "wifi",
      hardwareSeries: "ultra",
      btName: undefined,
      btMac: "3C:DC:75:70:C5:0E",
      format: "ultra_json",
      raw: SAMPLE_RADAR_QRS.ultra13,
    });

    const res4g = parseRadarQr(SAMPLE_RADAR_QRS.ultra13_4g);
    expect(res4g).toEqual({
      sn: "01523CDC7570C50F",
      inferredDeviceType: 13,
      networkType: "4g",
      hardwareSeries: "ultra",
      btName: undefined,
      btMac: undefined,
      format: "ultra_json",
      raw: SAMPLE_RADAR_QRS.ultra13_4g,
    });
  });

  it("keeps inferredDeviceType undefined for non-0151/0152 16-char Ultra SN while still detecting 4G/Wi-Fi", () => {
    const res = parseRadarQr('{"id":"01621234567890AB","bt":"aabbccddeeff"}');
    expect(res?.sn).toBe("01621234567890AB");
    expect(res?.inferredDeviceType).toBeUndefined();
    expect(res?.networkType).toBe("4g");
    expect(res?.hardwareSeries).toBe("ultra");
    expect(res?.btMac).toBe("AA:BB:CC:DD:EE:FF");
  });

  it("supports URL, key-value, and plain SN fallbacks with network classification", () => {
    expect(parseRadarQr("https://rd.igoodlife.com/bind?sn=0151AAAABBBBCCCC&bt=112233445566")).toMatchObject({
      sn: "0151AAAABBBBCCCC",
      inferredDeviceType: 13,
      networkType: "wifi",
      hardwareSeries: "ultra",
      btMac: "11:22:33:44:55:66",
      format: "url",
    });
    expect(parseRadarQr("SN: 00010005AABBCCDD")).toMatchObject({
      sn: "00010005AABBCCDD",
      networkType: "wifi",
      hardwareSeries: "ultra",
      format: "kv",
    });
    expect(parseRadarQr("0001010560dc81091516")).toMatchObject({
      sn: "0001010560dc81091516",
      inferredDeviceType: 6,
      networkType: "4g",
      hardwareSeries: "standard",
      format: "plain",
    });
    expect(parseRadarQr("0151999988887777")).toMatchObject({
      sn: "0151999988887777",
      inferredDeviceType: 13,
      networkType: "wifi",
      hardwareSeries: "ultra",
      format: "plain",
    });
  });

  it("returns null for empty or invalid strings", () => {
    expect(parseRadarQr("")).toBeNull();
    expect(parseRadarQr("   ")).toBeNull();
    expect(parseRadarQr("abc")).toBeNull();
    expect(parseRadarQr("https://example.com/no-param")).toBeNull();
  });

  it("extracts extended Bluetooth field aliases in JSON, URL, and KV formats", () => {
    expect(
      parseRadarQr('{"radar_DID":"0001000560dc81091515","bt_name":"FHK_AABBCCDDEEFF","ble_mac":"aa-bb-cc-dd-ee-ff"}'),
    ).toMatchObject({
      sn: "0001000560dc81091515",
      btName: "FHK_AABBCCDDEEFF",
      btMac: "AA:BB:CC:DD:EE:FF",
      format: "aio_json",
    });

    expect(
      parseRadarQr("https://rd.igoodlife.com/bind?sn=0151AAAABBBBCCCC&BT_name=FHK_112233445566&BT_DID=11:22:33:44:55:66"),
    ).toMatchObject({
      sn: "0151AAAABBBBCCCC",
      btName: "FHK_112233445566",
      btMac: "11:22:33:44:55:66",
      format: "url",
    });

    expect(parseRadarQr("SN=0151AAAABBBBCCCC;BT_DID=112233445566;bt_name=FHK_112233445566")).toMatchObject({
      sn: "0151AAAABBBBCCCC",
      btName: "FHK_112233445566",
      btMac: "11:22:33:44:55:66",
      format: "kv",
    });
  });

  it("normalizes MAC variations", () => {
    expect(normalizeBtMac("3cdc7570c50e")).toBe("3C:DC:75:70:C5:0E");
    expect(normalizeBtMac("3c-dc-75-70-c5-0e")).toBe("3C:DC:75:70:C5:0E");
    expect(normalizeBtMac("invalid")).toBeUndefined();
  });
});

describe("parseBleTargetQr", () => {
  it("parses full radar QR codes across standard and Ultra Wi-Fi/4G models", () => {
    expect(parseBleTargetQr(SAMPLE_RADAR_QRS.aio6)).toMatchObject({
      sn: "0001000560dc81091515",
      btName: "FHK_E98A3F95163C",
      btMac: "E9:8A:3F:95:16:3C",
      networkType: "wifi",
      inferredDeviceType: 6,
      format: "aio_json",
    });
    expect(parseBleTargetQr(SAMPLE_RADAR_QRS.aio6_4g)).toMatchObject({
      sn: "0001010560dc81091516",
      networkType: "4g",
      format: "aio_json",
    });
    expect(parseBleTargetQr(SAMPLE_RADAR_QRS.ultra13)).toMatchObject({
      sn: "01513CDC7570C50D",
      btMac: "3C:DC:75:70:C5:0E",
      networkType: "wifi",
      inferredDeviceType: 13,
      format: "ultra_json",
    });
    expect(parseBleTargetQr(SAMPLE_RADAR_QRS.ultra13_4g)).toMatchObject({
      sn: "01523CDC7570C50F",
      networkType: "4g",
      format: "ultra_json",
    });
  });

  it("parses pure MAC addresses and FHK_ broadcast names", () => {
    expect(parseBleTargetQr("E9:8A:3F:95:16:3C")).toMatchObject({
      btMac: "E9:8A:3F:95:16:3C",
      format: "ble_mac",
    });
    expect(parseBleTargetQr("e9-8a-3f-95-16-3c")).toMatchObject({
      btMac: "E9:8A:3F:95:16:3C",
      format: "ble_mac",
    });
    expect(parseBleTargetQr("E98A3F95163C")).toMatchObject({
      btMac: "E9:8A:3F:95:16:3C",
      format: "ble_mac",
    });

    const byName = parseBleTargetQr("FHK_E98A3F95163C");
    expect(byName).toMatchObject({
      btName: "FHK_E98A3F95163C",
      btMac: "E9:8A:3F:95:16:3C",
      format: "ble_name",
    });
    expect(byName?.sn).toBeUndefined();
  });

  it("parses BT-only JSON, URL, KV, and plain SN fallback", () => {
    expect(parseBleTargetQr('{"bt_name":"FHK_112233445566","ble_mac":"11-22-33-44-55-66"}')).toMatchObject({
      btName: "FHK_112233445566",
      btMac: "11:22:33:44:55:66",
      format: "bt_json",
    });
    expect(parseBleTargetQr("https://rd.igoodlife.com/ble?BT_name=FHK_AABBCCDDEEFF&ble_mac=aabbccddeeff")).toMatchObject({
      btName: "FHK_AABBCCDDEEFF",
      btMac: "AA:BB:CC:DD:EE:FF",
      format: "url",
    });
    expect(parseBleTargetQr("BT_DID:AA:BB:CC:DD:EE:FF")).toMatchObject({
      btMac: "AA:BB:CC:DD:EE:FF",
      format: "kv",
    });
    expect(parseBleTargetQr("0001000560dc81091515")).toMatchObject({
      sn: "0001000560dc81091515",
      networkType: "wifi",
      format: "plain",
    });
  });

  it("returns null for empty or unrecognized strings", () => {
    expect(parseBleTargetQr("")).toBeNull();
    expect(parseBleTargetQr("   ")).toBeNull();
    expect(parseBleTargetQr("abc")).toBeNull();
    expect(parseBleTargetQr('{"foo":"bar"}')).toBeNull();
    expect(parseBleTargetQr("https://example.com/no-bt")).toBeNull();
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

describe("alarm sensitivity presets and device property mapping", () => {
  it("defines exact 3-tier durations for fall and floor_sit", () => {
    expect(DEFAULT_ALARM_SENSITIVITY).toBe("medium");
    expect(ALARM_SENSITIVITY_OPTIONS.fall).toEqual([
      { level: "low", label: "低", seconds: 60, units10s: 6 },
      { level: "medium", label: "中", seconds: 30, units10s: 3 },
      { level: "high", label: "高", seconds: 10, units10s: 1 },
    ]);
    expect(ALARM_SENSITIVITY_OPTIONS.floor_sit).toEqual([
      { level: "low", label: "低", seconds: 90, units10s: 9 },
      { level: "medium", label: "中", seconds: 60, units10s: 6 },
      { level: "high", label: "高", seconds: 30, units10s: 3 },
    ]);
  });

  it("checks device and recipe support accurately", () => {
    expect(supportsAlarmSensitivity(6, "fall")).toBe(true);
    expect(supportsAlarmSensitivity(6, "floor_sit")).toBe(true);
    expect(supportsAlarmSensitivity(13, "fall")).toBe(true);
    expect(supportsAlarmSensitivity(15, "floor_sit")).toBe(true);
    expect(supportsAlarmSensitivity(6, "suspected_fall")).toBe(false);
    expect(supportsAlarmSensitivity(6, "leave_bed")).toBe(false);
    expect(supportsAlarmSensitivity(12, "fall")).toBe(false);
    expect(supportsAlarmSensitivity(1, "fall")).toBe(false);
  });

  it("excludes suspected_fall and suspected_floor_sit from default presets while keeping them in ALARM_RECIPES", () => {
    for (const key of ["bedroom", "bathroom", "living"] as const) {
      const ids = SCENE_PRESETS[key].alarms.map((a) => a.recipeId);
      expect(ids).not.toContain("suspected_fall");
      expect(ids).not.toContain("suspected_floor_sit");
      const fallItem = SCENE_PRESETS[key].alarms.find((a) => a.recipeId === "fall");
      expect(fallItem?.defaultSensitivity).toBe("medium");
    }
    const recipeIds = ALARM_RECIPES.map((r) => r.id);
    expect(recipeIds).toContain("suspected_fall");
    expect(recipeIds).toContain("suspected_floor_sit");
  });

  it("extracts sensitivity levels and custom values for AIO (6) and Ultra (13/15)", () => {
    expect(
      extractSensitivityFromProperties(6, {
        QL_radar_para_fall: { value: 0 },
        QL_radar_para_sit: { value: "[3,9]" },
      }),
    ).toEqual({
      fall: { level: "low", seconds: 60 },
      floor_sit: { level: "low", seconds: 90 },
    });

    expect(
      extractSensitivityFromProperties(6, {
        QL_radar_para_fall: { value: 4 },
        QL_radar_para_sit: { value: [2, 10] },
      }),
    ).toEqual({
      fall: { level: undefined, seconds: 40 },
      floor_sit: { level: undefined, seconds: 100 },
    });

    expect(
      extractSensitivityFromProperties(13, {
        QL_falldown_config: { value: [1, 1, 1, 0, 3] },
      }),
    ).toEqual({
      fall: { level: "high", seconds: 10 },
      floor_sit: { level: "high", seconds: 30 },
    });

    expect(
      extractSensitivityFromProperties(15, {
        QL_falldown_config: { value: "[3,0,1,1,6]" },
      }),
    ).toEqual({
      fall: { level: "medium", seconds: 30 },
      floor_sit: { level: "medium", seconds: 60 },
    });
  });

  it("builds AIO (6) properties without touching sit switch when floor_sit is disabled", () => {
    const onlyFall = buildSensitivityProperties({
      deviceType: 6,
      alarms: [
        { item: { recipeId: "fall" }, enabled: true, sensitivity: "high" },
        { item: { recipeId: "floor_sit" }, enabled: false, sensitivity: "low" },
      ],
      stored: { QL_radar_para_sit: { value: [2, 10] } },
    });
    expect(onlyFall.properties).toEqual([{ propertyName: "QL_radar_para_fall", value: 1 }]);

    const both = buildSensitivityProperties({
      deviceType: 6,
      alarms: [
        { item: { recipeId: "fall" }, enabled: true, sensitivity: "medium" },
        { item: { recipeId: "floor_sit" }, enabled: true, sensitivity: "low" },
      ],
      stored: { QL_radar_para_sit: { value: [0, 10] } },
    });
    expect(both.properties).toEqual([
      { propertyName: "QL_radar_para_fall", value: 3 },
      { propertyName: "QL_radar_para_sit", value: [3, 9] },
    ]);
  });

  it("merges Ultra (13/15) QL_falldown_config while preserving sit-up bit and enforcing posture detection", () => {
    const fallOnly = buildSensitivityProperties({
      deviceType: 13,
      alarms: [
        { item: { recipeId: "fall" }, enabled: true, sensitivity: "high" },
        { item: { recipeId: "floor_sit" }, enabled: false, sensitivity: "medium" },
      ],
      stored: { QL_falldown_config: { value: [6, 0, 1, 1, 10] } },
    });
    expect(fallOnly.properties).toEqual([{ propertyName: "QL_falldown_config", value: [1, 0, 1, 1, 10] }]);

    // Legacy broken record [1, 1, 0, 0, 1] gets posture bit repaired to 1 when enabling floor_sit
    const withSit = buildSensitivityProperties({
      deviceType: 15,
      alarms: [
        { item: { recipeId: "fall" }, enabled: true, sensitivity: "medium" },
        { item: { recipeId: "floor_sit" }, enabled: true, sensitivity: "high" },
      ],
      stored: { QL_falldown_config: { value: [1, 1, 0, 1, 1] } },
    });
    expect(withSit.properties).toEqual([{ propertyName: "QL_falldown_config", value: [3, 1, 1, 1, 3] }]);

    // Unsupported device types return empty properties
    expect(
      buildSensitivityProperties({
        deviceType: 12,
        alarms: [{ item: { recipeId: "fall" }, enabled: true, sensitivity: "high" }],
        stored: {},
      }).properties,
    ).toEqual([]);
  });
});
