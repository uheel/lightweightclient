import { describe, expect, it } from "vitest";
import type { UpgradePackage } from "@radar/setup/api/upgrade";
import {
  filterUpgradePackages,
  formatUpgradeFileSize,
  formatUpgradePackageMeta,
} from "../MobileOtaPanel";

const SAMPLE_PACKAGES: UpgradePackage[] = [
  {
    id: "pkg-1",
    upgradeName: "22型主固件优化版",
    deviceType: 22,
    version: "v2.4.1",
    upgradeType: 4,
    fileName: "radar22_v2.4.1.bin",
    fileSize: 1_572_864,
    createdAt: "2026-12-18T09:30:00Z",
  },
  {
    id: "pkg-2",
    upgradeName: "蓝牙 V3 通信模块补丁",
    deviceType: 22,
    version: "v1.3.0",
    upgradeType: 9,
    fileName: "蓝牙 V3 通信模块补丁",
    fileSize: 327_680,
    createdAt: "2026-11-02T14:00:00Z",
  },
];

describe("MobileOtaPanel helpers", () => {
  it("formats byte sizes into KB and MB", () => {
    expect(formatUpgradeFileSize(undefined)).toBe("");
    expect(formatUpgradeFileSize(0)).toBe("");
    expect(formatUpgradeFileSize(327_680)).toBe("320 KB");
    expect(formatUpgradeFileSize(1_572_864)).toBe("1.5 MB");
  });

  it("formats metadata subtitle without duplicating identical fileName", () => {
    expect(formatUpgradePackageMeta(SAMPLE_PACKAGES[0])).toBe(
      "固件 (.bin) · 1.5 MB · radar22_v2.4.1.bin · 2026-12-18",
    );
    expect(formatUpgradePackageMeta(SAMPLE_PACKAGES[1])).toBe(
      "蓝牙 V3 (.bin) · 320 KB · 2026-11-02",
    );
  });

  it("filters packages by version, name, fileName, and upgrade type", () => {
    expect(filterUpgradePackages(SAMPLE_PACKAGES, "  ")).toHaveLength(2);
    expect(filterUpgradePackages(SAMPLE_PACKAGES, "2.4.1").map((p) => p.id)).toEqual(["pkg-1"]);
    expect(filterUpgradePackages(SAMPLE_PACKAGES, "radar22").map((p) => p.id)).toEqual(["pkg-1"]);
    expect(filterUpgradePackages(SAMPLE_PACKAGES, "蓝牙 V3").map((p) => p.id)).toEqual(["pkg-2"]);
    expect(filterUpgradePackages(SAMPLE_PACKAGES, "22型 固件").map((p) => p.id)).toEqual(["pkg-1"]);
  });

  it("handles runtime numeric or null fields from backend safely", () => {
    const rawPkg = {
      id: "pkg-num",
      upgradeName: undefined,
      deviceType: 15,
      version: 204,
      upgradeType: 4,
      fileName: "fw_204.bin",
      fileSize: 512_000,
      createdAt: null,
    } as unknown as UpgradePackage;

    expect(formatUpgradePackageMeta(rawPkg)).toBe("固件 (.bin) · 500 KB · fw_204.bin");
    expect(filterUpgradePackages([rawPkg], "204")).toHaveLength(1);
  });
});
