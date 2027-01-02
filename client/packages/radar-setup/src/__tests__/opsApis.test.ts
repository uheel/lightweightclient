import { describe, expect, it } from "vitest";
import { maskSensitiveLogRaw, restartEndpointForDevice } from "../api/device";
import { isRadarUpgradePackage, isWithinQuietHours } from "../api/upgrade";

describe("@radar/setup ops API helpers", () => {
  it("routes remote restart endpoint by radar protocol family", () => {
    expect(restartEndpointForDevice(6)).toBe("/api/device-config/restart");
    expect(restartEndpointForDevice(12)).toBe("/api/device-config/restart");
    expect(restartEndpointForDevice(13)).toBe("/api/slim-device-config/restart");
    expect(restartEndpointForDevice(15)).toBe("/api/slim-device-config/restart");
  });

  it("masks sensitive credentials in JSON and raw log payloads", () => {
    const raw = JSON.stringify({
      cmd: "IOT.setproperty",
      params: {
        talk_auth_pass: "sipSecret123",
        wifi_pwd: "myWifiPass",
        mqtt_password: "brokerPass",
        debug_token: "tok_abc",
        normal_val: 42,
      },
    });
    const masked = JSON.parse(maskSensitiveLogRaw(raw));
    expect(masked.params.talk_auth_pass).toBe("***");
    expect(masked.params.wifi_pwd).toBe("***");
    expect(masked.params.mqtt_password).toBe("***");
    expect(masked.params.debug_token).toBe("***");
    expect(masked.params.normal_val).toBe(42);

    const broken = `{"talk_auth_pass":"abc123", broken`;
    expect(maskSensitiveLogRaw(broken)).toContain(`"talk_auth_pass":"***"`);
  });

  it("filters radar OTA package types and evaluates quiet hours", () => {
    expect(isRadarUpgradePackage({ upgradeType: 4 })).toBe(true);
    expect(isRadarUpgradePackage({ upgradeType: 1 })).toBe(true);
    expect(isRadarUpgradePackage({ upgradeType: 6 })).toBe(false);
    expect(isRadarUpgradePackage({ upgradeType: 7 })).toBe(false);
    expect(isRadarUpgradePackage({ upgradeType: 8 })).toBe(false);

    expect(isWithinQuietHours(new Date("2026-12-29T23:15:00"))).toBe(true);
    expect(isWithinQuietHours(new Date("2026-12-29T06:30:00"))).toBe(true);
    expect(isWithinQuietHours(new Date("2026-12-29T14:00:00"))).toBe(false);
  });
});
