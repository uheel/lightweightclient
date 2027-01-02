import { describe, expect, it } from "vitest";
import { isLocalNetworkServer } from "@radar/core/runtime";
import { diagnoseNetworkConnectFailure } from "@radar/setup/provisioning";

describe("Android 17 ACCESS_LOCAL_NETWORK target detection", () => {
  it("detects RFC1918 private IPv4 and link-local addresses", () => {
    expect(isLocalNetworkServer("http://192.168.1.10:8080")).toBe(true);
    expect(isLocalNetworkServer("http://10.0.0.2")).toBe(true);
    expect(isLocalNetworkServer("http://172.16.5.9:9000")).toBe(true);
    expect(isLocalNetworkServer("http://172.31.255.1")).toBe(true);
    expect(isLocalNetworkServer("169.254.1.2:1883")).toBe(true);
    expect(isLocalNetworkServer("100.64.1.5")).toBe(true);
  });

  it("detects mDNS / intranet hostnames and local IPv6 ranges", () => {
    expect(isLocalNetworkServer("http://radar-box.local:8080")).toBe(true);
    expect(isLocalNetworkServer("http://care-server:8080")).toBe(true);
    expect(isLocalNetworkServer("http://[fd00::10]:8080")).toBe(true);
    expect(isLocalNetworkServer("http://[fe80::1%25wlan0]:8080")).toBe(true);
    expect(isLocalNetworkServer("http://[::ffff:192.168.1.20]:8080")).toBe(true);
  });

  it("does not flag public domains, public IPs, or loopback", () => {
    expect(isLocalNetworkServer("https://rd.igoodlife.com")).toBe(false);
    expect(isLocalNetworkServer("https://global.igoodlife.com")).toBe(false);
    expect(isLocalNetworkServer("mqtt.igoodlife.com")).toBe(false);
    expect(isLocalNetworkServer("http://172.32.0.1")).toBe(false);
    expect(isLocalNetworkServer("http://8.8.8.8")).toBe(false);
    expect(isLocalNetworkServer("http://localhost:1440")).toBe(false);
    expect(isLocalNetworkServer("http://127.0.0.1:8080")).toBe(false);
    expect(isLocalNetworkServer("http://[::1]:8080")).toBe(false);
  });

  it("surfaces actionable Android 17 local network diagnostic when MQTT probe is blocked", () => {
    const items = diagnoseNetworkConnectFailure({
      wifi: {
        ssid: "Hospital_2.4G",
        password: "password123",
        mqtt: {
          presetId: "custom",
          server: "192.168.10.20",
          port: 1883,
        },
      },
      mqttProbe: {
        reachable: false,
        errorType: "local_network_permission",
        error: "Android 17 访问内网服务器需要授予「附近设备 / 本地网络」权限",
      },
    });
    const hit = items.find((i) => i.code === "local_network_permission_required");
    expect(hit).toBeDefined();
    expect(hit?.severity).toBe("high");
    expect(hit?.quickFix).toBe("request_local_network");
  });
});
