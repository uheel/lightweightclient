import { describe, expect, it } from "vitest";
import type { PlanElement } from "@radar/setup/api/room";
import { replaceRadarSlotInElements } from "../rmaMigration";

describe("@radar/mobile RMA slot migration", () => {
  it("replaces old radar slot SN/deviceId while preserving room layout config", () => {
    const elements: PlanElement[] = [
      { id: "bed1", type: 4, name: "单人床", x: 100, y: 100 },
      {
        id: "grp1",
        type: 1,
        children: [
          {
            id: "rad1",
            type: 3,
            sn: "OLD-SN-001",
            deviceId: "dev-old",
            deviceName: "301雷达",
            deviceType: 6,
            x: 200,
            y: 0,
            qingLanConfig: { workingType: 15, installType: 1, installDirection: 1, installHeight: 1.8 },
          },
        ],
      },
    ];

    const { elements: next, replaced } = replaceRadarSlotInElements(elements, "old-sn-001", {
      id: "dev-new",
      sn: "NEW-SN-999",
      deviceName: "301雷达",
      deviceType: 6,
    });

    expect(replaced).toBe(true);
    const radar = next[1].children?.[0];
    expect(radar?.sn).toBe("NEW-SN-999");
    expect(radar?.deviceId).toBe("dev-new");
    expect(radar?.qingLanConfig?.installHeight).toBe(1.8);
    expect(next[0].name).toBe("单人床");
  });
});
