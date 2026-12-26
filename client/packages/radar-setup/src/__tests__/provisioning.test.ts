import { describe, expect, it, vi } from "vitest";
import {
  areIpsInSameSubnet,
  checkProvisioningPreflight,
  createFhkProvisioningPackets,
  decodeProvisioningReply,
  diagnoseBleFailure,
  diagnoseNetworkConnectFailure,
  encodeChineseSsidToHex,
  extractMacFromBleName,
  FHK_BLE_MTU,
  FHK_BLE_NOTIFY_UUID,
  FHK_BLE_SERVICE_UUID,
  FHK_BLE_WRITE_UUID,
  getBuiltInOfficialMqtt,
  includeChinese,
  inferDefaultMqttConfig,
  isProvisioningReplyMatched,
  parseWifiCapabilities,
  runFhkBleProvisioning,
  validateWifiPassword,
  type BleGattTransport,
  type ProvisioningProgressEvent,
} from "../provisioning";

describe("FHK BLE provisioning protocol", () => {
  it("decodes built-in official MQTT config and infers defaults per server", () => {
    const official = getBuiltInOfficialMqtt();
    expect(official.server).toBe("mqtt.igoodlife.com");
    expect(official.port).toBe(1883);
    expect(official.keepAlive).toBe(60);
    expect(official.username).toBe("fhk-radar");
    expect(official.password).toBeTruthy();
    expect(official.isBuiltIn).toBe(true);

    expect(inferDefaultMqttConfig("https://rd.igoodlife.com")).toMatchObject({
      presetId: "official",
      server: "mqtt.igoodlife.com",
      port: 1883,
      isBuiltIn: true,
    });
    expect(inferDefaultMqttConfig("https://preprod.igoodlife.com")).toMatchObject({
      presetId: "preprod",
      server: "preprod-mqtt.igoodlife.com",
      port: 1883,
    });
    expect(inferDefaultMqttConfig("http://192.168.10.20:8080")).toMatchObject({
      presetId: "custom",
      server: "192.168.10.20",
      port: 1883,
    });
  });

  it("generates exact packet sequence for DHCP + WPA2-Personal and masks sensitive values", () => {
    const pkts = createFhkProvisioningPackets({
      ssid: "NursingHome-2.4G",
      password: "secret-password",
      mqtt: getBuiltInOfficialMqtt(),
    });

    expect(pkts.map((p) => p.key)).toEqual([
      "WIFI_SSID",
      "WIFI_PWD",
      "MQTT_addr",
      "MQTT_port",
      "MQTT_keep_alive",
      "MQTT_username",
      "MQTT_passwd",
      "Local_DHCP_EN",
      "Net_config_Done",
    ]);

    expect(pkts[0]!.text).toBe('{"WIFI_SSID":"NursingHome-2.4G"}');
    expect(pkts[1]!.text).toBe('{"WIFI_PWD":"secret-password"}');
    expect(pkts[1]!.maskedText).toBe('{"WIFI_PWD":"******"}');
    expect(pkts[2]!.text).toBe('{"MQTT_addr":"mqtt.igoodlife.com"}');
    expect(pkts[2]!.maskedText).toBe('{"MQTT_addr":"<内置配置>"}');
    expect(pkts[3]!.text).toBe('{"MQTT_port":1883}');
    expect(pkts[4]!.text).toBe('{"MQTT_keep_alive":60}');
    expect(pkts[6]!.maskedText).toBe('{"MQTT_passwd":"******"}');
    expect(pkts[7]!.text).toBe('{"Local_DHCP_EN":1}');
    expect(pkts[8]!.text).toBe('{"Net_config_Done":1}');
  });

  it("hex-encodes SSIDs containing Chinese characters identically to official demo app", () => {
    expect(includeChinese("Office-2.4G")).toBe(false);
    expect(includeChinese("测试WiFi")).toBe(true);

    // "测试WiFi" UTF-8 bytes: e6 b5 8b e8 af 95 57 69 46 69
    expect(encodeChineseSsidToHex("测试WiFi")).toBe("\\xe6\\xb5\\x8b\\xe8\\xaf\\x95\\x57\\x69\\x46\\x69");

    const pkts = createFhkProvisioningPackets({
      ssid: "测试WiFi",
      password: "pass1234",
    });
    expect(JSON.parse(pkts[0]!.text)).toEqual({
      WIFI_SSID: "\\xe6\\xb5\\x8b\\xe8\\xaf\\x95\\x57\\x69\\x46\\x69",
    });
  });

  it("appends static IP packets when DHCP is disabled", () => {
    const pkts = createFhkProvisioningPackets({
      ssid: "Hospital-LAN",
      password: "pass1234",
      dhcpEnabled: false,
      staticIp: {
        ip: "10.0.1.50",
        netmask: "255.255.255.0",
        gateway: "10.0.1.1",
        dns: "",
      },
      mqtt: { server: "10.0.1.10", port: 1883, keepAlive: 90, username: "u", password: "p" },
    });

    expect(pkts.map((p) => p.key)).toEqual([
      "WIFI_SSID",
      "WIFI_PWD",
      "MQTT_addr",
      "MQTT_port",
      "MQTT_keep_alive",
      "MQTT_username",
      "MQTT_passwd",
      "Local_DHCP_EN",
      "Local_IP",
      "Local_netmask",
      "Local_gateway",
      "Local_DNS",
      "Net_config_Done",
    ]);
    expect(pkts[7]!.text).toBe('{"Local_DHCP_EN":0}');
    expect(pkts[8]!.text).toBe('{"Local_IP":"10.0.1.50"}');
    expect(pkts[11]!.text).toBe('{"Local_DNS":"10.0.1.1"}');
  });

  it("appends WPA2-Enterprise EAP packets and uses eapPassword", () => {
    const pkts = createFhkProvisioningPackets({
      ssid: "Corp-8021X",
      password: "fallback-password",
      security: "WPA2-企业",
      enterprise: {
        eapMethod: "PEAP",
        phase2Method: "auth=MSCHAPV2",
        identity: "radar@corp.local",
        anonymousIdentity: "anon@corp.local",
        eapPassword: "eap-secret",
      },
      mqtt: { server: "mqtt.xm430.com", port: 1883 },
    });

    expect(pkts[1]!.text).toBe('{"WIFI_PWD":"eap-secret"}');
    expect(pkts.slice(-5).map((p) => p.text)).toEqual([
      '{"eap_method":"PEAP"}',
      '{"phase2_method":"auth=MSCHAPV2"}',
      '{"identity":"radar@corp.local"}',
      '{"anonymous_identity":"anon@corp.local"}',
      '{"Net_config_Done":1}',
    ]);
  });

  it("decodes null-padded replies and matches JSON structurally", () => {
    const raw = new TextEncoder().encode('{"MQTT_port": 1883}\0\0\0');
    const decoded = decodeProvisioningReply(raw);
    expect(decoded).toBe('{"MQTT_port": 1883}');
    expect(isProvisioningReplyMatched(decoded, '{"MQTT_port":1883}')).toBe(true);
    expect(isProvisioningReplyMatched('{"MQTT_port":1884}', '{"MQTT_port":1883}')).toBe(false);
    expect(extractMacFromBleName("FHK_e98a3f95163c")).toBe("E9:8A:3F:95:16:3C");
  });

  it("completes full BLE handshake with echo confirmation and cleans up connection", async () => {
    const notifyFns = new Set<(b: Uint8Array) => void>();
    const written: string[] = [];

    const transport: BleGattTransport = {
      connect: vi.fn(async () => {}),
      write: vi.fn(async (bytes, withoutResponse) => {
        expect(withoutResponse).toBe(true);
        const text = new TextDecoder().decode(bytes);
        written.push(text);
        queueMicrotask(() => {
          // 模拟设备先发噪声包，再回显带 \0 的确认包
          for (const fn of notifyFns) fn(new TextEncoder().encode("noise"));
          const echo = new Uint8Array([...bytes, 0, 0]);
          for (const fn of notifyFns) fn(echo);
        });
      }),
      onNotification(fn) {
        notifyFns.add(fn);
        return () => notifyFns.delete(fn);
      },
      onDisconnected() {
        return () => {};
      },
      disconnect: vi.fn(async () => {}),
    };

    const events: ProvisioningProgressEvent[] = [];
    const res = await runFhkBleProvisioning(
      transport,
      { sn: "0001000560dc81091515", btMac: "E9:8A:3F:95:16:3C", btName: "FHK_E98A3F95163C" },
      { ssid: "Home24G", password: "mypassword" },
      (ev) => events.push(ev),
      { packetIntervalMs: 0, packetTimeoutMs: 500 },
    );

    expect(res.ok).toBe(true);
    expect(res.packetCount).toBe(9);
    expect(transport.connect).toHaveBeenCalledWith({
      deviceId: "E9:8A:3F:95:16:3C",
      deviceName: "FHK_E98A3F95163C",
      serviceUuid: FHK_BLE_SERVICE_UUID,
      writeUuid: FHK_BLE_WRITE_UUID,
      notifyUuid: FHK_BLE_NOTIFY_UUID,
      mtu: FHK_BLE_MTU,
      timeoutMs: 15_000,
    });
    expect(written).toHaveLength(9);
    expect(written[written.length - 1]).toBe('{"Net_config_Done":1}');
    expect(transport.disconnect).toHaveBeenCalledTimes(1);
    expect(events.some((e) => e.stage === "waiting_network")).toBe(true);
  });

  it("fails and disconnects on packet echo timeout or unexpected disconnect", async () => {
    const disconnectFns = new Set<(info: { isManual?: boolean; status?: number }) => void>();

    const timeoutTransport: BleGattTransport = {
      connect: vi.fn(async () => {}),
      write: vi.fn(async () => {}),
      onNotification: () => () => {},
      onDisconnected: () => () => {},
      disconnect: vi.fn(async () => {}),
    };

    const r1 = await runFhkBleProvisioning(
      timeoutTransport,
      { sn: "SN1", btMac: "AA:BB:CC:DD:EE:FF" },
      { ssid: "Test", password: "pass1234" },
      undefined,
      { packetTimeoutMs: 30, packetIntervalMs: 0 },
    );
    expect(r1.ok).toBe(false);
    expect(r1.failureCode).toBe("packet_timeout");
    expect(r1.failedPacketKey).toBe("WIFI_SSID");
    expect(r1.message).toContain("未确认");
    expect(timeoutTransport.disconnect).toHaveBeenCalledTimes(1);

    const dropTransport: BleGattTransport = {
      connect: vi.fn(async () => {}),
      write: vi.fn(async () => {
        queueMicrotask(() => {
          for (const fn of disconnectFns) fn({ isManual: false, status: 19 });
        });
      }),
      onNotification: () => () => {},
      onDisconnected(fn) {
        disconnectFns.add(fn);
        return () => disconnectFns.delete(fn);
      },
      disconnect: vi.fn(async () => {}),
    };

    const r2 = await runFhkBleProvisioning(
      dropTransport,
      { sn: "SN1", btMac: "AA:BB:CC:DD:EE:FF" },
      { ssid: "Test", password: "pass1234" },
      undefined,
      { packetTimeoutMs: 500, packetIntervalMs: 0 },
    );
    expect(r2.ok).toBe(false);
    expect(r2.failureCode).toBe("ble_disconnected");
    expect(r2.gattStatus).toBe(19);
    expect(r2.message).toContain("中断");
  });

  it("enforces >=8-char password on WPA2-Personal while allowing empty open Wi-Fi and short enterprise passwords", () => {
    // 开放式 Wi-Fi：允许留空
    expect(validateWifiPassword("", "WPA2-个人")).toMatchObject({ valid: true, isOpen: true, normalized: "" });
    const openPkts = createFhkProvisioningPackets({ ssid: "Guest-Open", password: "" });
    expect(openPkts[1]!.text).toBe('{"WIFI_PWD":""}');
    expect(openPkts[1]!.maskedText).toBe('{"WIFI_PWD":""}');
    expect(openPkts[1]!.label).toContain("开放网络");

    // 个人 Wi-Fi：纯空格与 1~7 位拒绝
    expect(validateWifiPassword("   ", "WPA2-个人").valid).toBe(false);
    expect(validateWifiPassword("1234567", "WPA2-个人").valid).toBe(false);
    expect(() => createFhkProvisioningPackets({ ssid: "Home", password: "1234567" })).toThrow("至少需要 8 位");

    // 个人 Wi-Fi：8 位及 63 字节通过，64 字节拒绝
    expect(validateWifiPassword("12345678", "WPA2-个人").valid).toBe(true);
    expect(validateWifiPassword("a".repeat(63), "WPA2-个人").valid).toBe(true);
    expect(validateWifiPassword("a".repeat(64), "WPA2-个人").valid).toBe(false);

    // 企业 Wi-Fi：允许留空且不做 8 位下限限制
    expect(validateWifiPassword("", "WPA2-企业")).toMatchObject({ valid: true, isOpen: true });
    expect(validateWifiPassword("123456", "WPA2-企业")).toMatchObject({ valid: true, isOpen: false, length: 6 });
    const entPkts = createFhkProvisioningPackets({
      ssid: "Corp-EAP",
      password: "",
      security: "WPA2-企业",
      enterprise: {
        eapMethod: "PEAP",
        phase2Method: "auth=MSCHAPV2",
        identity: "u1",
        eapPassword: "123456",
      },
    });
    expect(entPkts[1]!.text).toBe('{"WIFI_PWD":"123456"}');
  });

  it("treats immediate BLE disconnect right after Net_config_Done write as reboot success", async () => {
    const notifyFns = new Set<(b: Uint8Array) => void>();
    const disconnectFns = new Set<(info: { isManual?: boolean; status?: number }) => void>();

    const transport: BleGattTransport = {
      connect: vi.fn(async () => {}),
      write: vi.fn(async (bytes) => {
        const text = new TextDecoder().decode(bytes);
        queueMicrotask(() => {
          if (text.includes("Net_config_Done")) {
            for (const fn of disconnectFns) fn({ isManual: false, status: 19 });
          } else {
            for (const fn of notifyFns) fn(bytes);
          }
        });
      }),
      onNotification(fn) {
        notifyFns.add(fn);
        return () => notifyFns.delete(fn);
      },
      onDisconnected(fn) {
        disconnectFns.add(fn);
        return () => disconnectFns.delete(fn);
      },
      disconnect: vi.fn(async () => {}),
    };

    const res = await runFhkBleProvisioning(
      transport,
      { sn: "SN2", btMac: "AA:BB:CC:DD:EE:FF" },
      { ssid: "Home24G", password: "password123" },
      undefined,
      { packetIntervalMs: 0, packetTimeoutMs: 300 },
    );
    expect(res.ok).toBe(true);
    expect(res.rebootDisconnect).toBe(true);
  });

  it("parses Android Wi-Fi capabilities and validates IPv4 subnet matching", () => {
    expect(parseWifiCapabilities("[ESS]")).toBe("open");
    expect(parseWifiCapabilities("[WPA2-PSK-CCMP][RSN-PSK-CCMP][ESS]")).toBe("wpa2");
    expect(parseWifiCapabilities("[WPA2-PSK+SAE-CCMP][ESS]")).toBe("wpa2");
    expect(parseWifiCapabilities("[RSN-SAE-CCMP][ESS]")).toBe("wpa3_only");
    expect(parseWifiCapabilities("[WPA2-EAP/SHA1-CCMP][ESS]")).toBe("enterprise");
    expect(parseWifiCapabilities("[WEP][ESS]")).toBe("wep");
    expect(parseWifiCapabilities("")).toBe("unknown");

    expect(areIpsInSameSubnet("192.168.1.50", "192.168.1.1", "255.255.255.0")).toBe(true);
    expect(areIpsInSameSubnet("192.168.2.50", "192.168.1.1", "255.255.255.0")).toBe(false);
  });

  it("produces tailored preflight, BLE failure, and post-reboot network failure diagnoses", () => {
    // 1) 下发前预检：纯 5G + 加密热点留空密码 + MQTT 跨环境
    const preflight = checkProvisioningPreflight({
      wifi: {
        ssid: "Office-5G",
        password: "",
        mqtt: { server: "mqtt.xm430.com", port: 1883 },
      },
      matchedAp: {
        ssid: "Office-5G",
        is5G: true,
        has24G: false,
        has5G: true,
        level: -82,
        capabilities: "[WPA2-PSK-CCMP][ESS]",
      },
      wifiScanCount: 5,
      platformServerUrl: "https://rd.igoodlife.com",
    });
    const preCodes = preflight.map((x) => x.code);
    expect(preCodes).toContain("wifi_5g_only");
    expect(preCodes).toContain("open_pwd_mismatch_encrypted");
    expect(preCodes).toContain("mqtt_platform_mismatch");
    expect(preCodes).toContain("wifi_weak_signal");

    // 2) BLE 阶段失败：GATT 133 与开放 Wi-Fi 卡在 WIFI_PWD
    const gatt133 = diagnoseBleFailure({
      message: "连接雷达蓝牙失败 (status=133)",
      gattStatus: 133,
    });
    expect(gatt133.code).toBe("ble_gatt_133");
    expect(gatt133.quickFix).toBe("open_bt_settings");

    const openPwdTimeout = diagnoseBleFailure({
      failureCode: "packet_timeout",
      failedPacketKey: "WIFI_PWD",
      wifi: { ssid: "FreeWiFi", password: "" },
    });
    expect(openPwdTimeout.suggestions.some((s) => s.includes("空密码"))).toBe(true);

    // 3) 阶段 3 联网超时：MQTT 端口不通 + 蓝牙回退重现 + 未登记机构
    const netDiag1 = diagnoseNetworkConnectFailure({
      wifi: {
        ssid: "Hospital-2.4G",
        password: "password123",
        mqtt: { server: "10.0.1.99", port: 1883 },
      },
      matchedAp: {
        ssid: "Hospital-2.4G",
        is5G: false,
        has24G: true,
        has5G: false,
        level: -55,
        capabilities: "[WPA2-PSK-CCMP][ESS]",
      },
      wifiScanCount: 4,
      mqttProbe: { reachable: false, errorType: "timeout", error: "TCP timeout" },
      bleReappeared: true,
      bleProbeDone: true,
      sn: "0151000011112222",
      snRegisteredInOrg: false,
    });
    expect(netDiag1[0]!.severity).toBe("high");
    expect(netDiag1.map((c) => c.code)).toContain("mqtt_unreachable");
    expect(netDiag1.map((c) => c.code)).toContain("sn_not_registered");
    expect(netDiag1.map((c) => c.code)).toContain("ble_reappeared_still_offline");

    // 4) 阶段 3 联网超时兜底：Wi-Fi/MQTT 环境均正常但蓝牙回退 -> 置顶“密码填写错误”
    const netDiag2 = diagnoseNetworkConnectFailure({
      wifi: {
        ssid: "Home-2.4G",
        password: "wrongpass123",
        mqtt: getBuiltInOfficialMqtt(),
      },
      matchedAp: {
        ssid: "Home-2.4G",
        is5G: false,
        has24G: true,
        has5G: false,
        level: -48,
        capabilities: "[WPA2-PSK-CCMP][ESS]",
      },
      wifiScanCount: 3,
      platformServerUrl: "https://rd.igoodlife.com",
      mqttProbe: { reachable: true, latencyMs: 32 },
      bleReappeared: true,
      bleProbeDone: true,
      sn: "0151000011112222",
      snRegisteredInOrg: true,
    });
    expect(netDiag2[0]!.code).toBe("wifi_password_wrong_or_acl");
    expect(netDiag2[0]!.severity).toBe("high");
  });
});
