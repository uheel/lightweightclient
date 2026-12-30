import { beforeAll, describe, expect, it } from "vitest";
import { parsePlatformTime, setPlatformTimeZone } from "@radar/core";
import {
  build,
  coveredSpans,
  decodeLogs,
  detectPosBackfillWindows,
  postureAt,
  splicePostures,
  type BuildInput,
  type FrameSpanResult,
  type RawHumanPosRow,
  type RoomDetail,
} from "../data";
import type { DeviceLog } from "../../../api/device";

const t = (s: string) => parsePlatformTime(s);

beforeAll(() => {
  setPlatformTimeZone("Asia/Shanghai");
});

const SN = "0001000560dc810962c0";

const ROOM_DETAIL: RoomDetail = {
  roomId: "12fab1b2ba81418bb653143c8f3b5804",
  roomName: "Room 77",
  background: { width: 600, height: 400 },
  devices: [{ sn: SN, deviceName: "CA-Extended Care Radar", deviceType: 6, isOnline: true }],
  elements: [
    {
      type: 3,
      sn: SN,
      qingLanConfig: {
        container: { x: 100, y: 0, width: 600, height: 400 },
        radar: { x: 300, y: 0 },
        installType: 1,
        installDirection: 1,
        ranges: [
          { type: 4, text: "Door", x: 0, y: 0, width: 10, height: 100 },
          { type: 5, text: "Monitoring bed", x: 250, y: 0, width: 120, height: 200 },
        ],
      },
    },
  ],
};

function makeTrackFrame(uid: number, xDm: number, yDm: number, posture: number, event = 0, area = 0): number[] {
  const f = new Array<number>(24).fill(0);
  f[0] = 0xaa;
  f[1] = 0xaa;
  f[2] = 1;
  f[3] = 0x81;
  f[4] = 2;
  f[5] = uid;
  f[6] = uid - 1;
  f[7] = xDm < 0 ? 256 + xDm : xDm;
  f[8] = yDm < 0 ? 256 + yDm : yDm;
  f[19] = posture;
  f[20] = event;
  f[21] = area;
  return f;
}

describe("replay data: decodeLogs", () => {
  it("rescues complete frames and records a backfill span for 2048-char truncated Device.postevent logs", () => {
    const ts48 = Math.floor(t("2026-12-30 12:33:48") / 1000);
    const ts49 = Math.floor(t("2026-12-30 12:33:49") / 1000);
    const truncatedRaw =
      `{"params": [` +
      `{"event_QL_rawdata": [${JSON.stringify(makeTrackFrame(1, 13, 9, 2, 0, 0))}, ${JSON.stringify(makeTrackFrame(2, -1, 9, 3, 0, 1))}], "Timestamp": ${ts48}, "event_type": "QL_radar_track"}, ` +
      `{"event_QL_rawdata": [${JSON.stringify(makeTrackFrame(1, 15, 9, 2, 0, 0))}, ${JSON.stringify(makeTrackFrame(2, -2, 8, 3, 0, 1))}], "Timestamp": ${ts49}, "event_type": "QL_radar_track"}, ` +
      `{"event_QL_rawdata": [170, 170, 209, 130, 1, 1, 0], "Timestamp": ${String(ts49).slice(0, 7)}`;

    const logs: DeviceLog[] = [
      { sn: SN, command: "Device.postevent", createdAt: "2026-12-30 12:33:59.434", rawData: truncatedRaw },
    ];
    const decoded = decodeLogs(logs);
    expect(decoded.frames.length).toBe(4);
    expect(decoded.frames[0].t).toBe(t("2026-12-30 12:33:48"));
    expect(decoded.frames[3].t).toBe(t("2026-12-30 12:33:49"));
    expect(decoded.backfillSpans.length).toBe(1);
    expect(decoded.backfillSpans[0][0]).toBeLessThanOrEqual(t("2026-12-30 12:33:46"));
    expect(decoded.backfillSpans[0][1]).toBeGreaterThanOrEqual(t("2026-12-30 12:34:01"));
  });

  it("records a backfill span for non-truncated multi-second batched Device.postevent logs, but not for normal single-second logs", () => {
    const ts48 = Math.floor(t("2026-12-30 12:33:48") / 1000);
    const ts49 = Math.floor(t("2026-12-30 12:33:49") / 1000);
    const ts59 = Math.floor(t("2026-12-30 12:33:59") / 1000);

    const normal = decodeLogs([
      {
        sn: SN,
        command: "Device.postevent",
        createdAt: "2026-12-30 12:34:04.500",
        rawData: JSON.stringify({
          params: [
            { event_QL_rawdata: [makeTrackFrame(1, 15, 8, 5)], Timestamp: ts59, event_type: "QL_radar_track" },
            { event_QL_rawdata: [170, 170, 225, 130, 1, 1, 0], Timestamp: ts59, event_type: "QL_radar_health" },
          ],
        }),
      },
    ]);
    expect(normal.frames.length).toBe(1);
    expect(normal.backfillSpans).toEqual([]);

    const batched = decodeLogs([
      {
        sn: SN,
        command: "Device.postevent",
        createdAt: "2026-12-30 12:33:50.400",
        rawData: JSON.stringify({
          params: [
            { event_QL_rawdata: [makeTrackFrame(1, 13, 9, 2)], Timestamp: ts48, event_type: "QL_radar_track" },
            { event_QL_rawdata: [makeTrackFrame(1, 15, 9, 2)], Timestamp: ts49, event_type: "QL_radar_track" },
          ],
        }),
      },
    ]);
    expect(batched.frames.length).toBe(2);
    expect(batched.backfillSpans.length).toBe(1);
    expect(batched.backfillSpans[0][0]).toBe(t("2026-12-30 12:33:46"));
  });
});

describe("replay data: coveredSpans & splicePostures", () => {
  it("splits timestamps across gaps and splices postures without erasing outside segments", () => {
    const spans = coveredSpans([10_000, 11_000, 12_000, 25_000, 26_000], 3000);
    expect(spans).toEqual([
      [10_000, 12_999],
      [25_000, 26_999],
    ]);

    const base = [
      { s: 5_000, e: 20_000, p: 2 },
      { s: 20_001, e: 30_000, p: 5 },
    ];
    const replacement = [
      { s: 10_000, e: 12_999, p: 2 },
      { s: 25_000, e: 26_999, p: 3 },
    ];
    const out = splicePostures(base, replacement, spans);
    expect(out).toEqual([
      { s: 5_000, e: 20_000, p: 2 },
      { s: 20_001, e: 24_999, p: 5 },
      { s: 25_000, e: 26_999, p: 3 },
      { s: 27_000, e: 30_000, p: 5 },
    ]);
  });
});

describe("replay data: detectPosBackfillWindows", () => {
  it("detects buffered burst + delayed tick gap and walks back to normal cadence", () => {
    const start = t("2026-12-30 12:33:30");
    const end = t("2026-12-30 12:34:30");
    const chunk: { x: number; y: number; timestamp: number; sn: string; userId: number }[] = [];
    for (let sec = 40; sec <= 47; sec++) {
      chunk.push({ sn: SN, userId: 1, timestamp: t(`2026-12-30 12:33:${sec}`) + 400, x: 270, y: 40 });
    }
    chunk.push({ sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:53.961"), x: 270, y: 40 });
    for (let i = 0; i < 11; i++) {
      chunk.push({ sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:59.434"), x: 250, y: 80 });
    }
    chunk.push({ sn: SN, userId: 1, timestamp: t("2026-12-30 12:34:00.460"), x: 250, y: 80 });

    const wins = detectPosBackfillWindows([chunk], [SN], start, end, { [SN]: 6 }, new Map(), new Map());
    expect(wins.length).toBe(1);
    expect(wins[0].s).toBeLessThanOrEqual(t("2026-12-30 12:33:46"));
    expect(wins[0].e).toBeGreaterThanOrEqual(t("2026-12-30 12:34:01"));
  });

  it("ignores normal 1s AIO cadence, normal 2-point Ultra bursts, chunk-boundary duplicates, and long overnight in-bed gaps", () => {
    const start = t("2026-12-30 00:00:00");
    const end = t("2026-12-30 08:00:00");
    // 13-type Ultra normal 2 points every 2 seconds + duplicate at chunk boundary
    const c1 = [
      { sn: "ULTRA1", userId: 1, timestamp: t("2026-12-30 01:00:00.000"), x: 100, y: 100 },
      { sn: "ULTRA1", userId: 1, timestamp: t("2026-12-30 01:00:00.002"), x: 102, y: 101 },
      { sn: "ULTRA1", userId: 1, timestamp: t("2026-12-30 06:00:00.000"), x: 100, y: 100 },
    ];
    const c2 = [
      { sn: "ULTRA1", userId: 1, timestamp: t("2026-12-30 06:00:00.000"), x: 100, y: 100 },
      { sn: "ULTRA1", userId: 1, timestamp: t("2026-12-30 06:00:02.000"), x: 100, y: 100 },
    ];
    const postures = new Map([["ULTRA1", [{ s: t("2026-12-30 01:00:00"), e: t("2026-12-30 06:00:00"), alarm: false }]]]);
    const wins = detectPosBackfillWindows([c1, c2], ["ULTRA1"], start, end, { ULTRA1: 13 }, postures, new Map());
    expect(wins).toEqual([]);
  });

  it("detects alert or alarm posture inside a gap even when the query ends before the batched upload arrives", () => {
    const start = t("2026-12-30 12:33:30");
    const end = t("2026-12-30 12:33:58");
    const chunk = [
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:46.328"), x: 270, y: 40 },
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:47.849"), x: 270, y: 40 },
    ];
    const alerts = new Map([[SN, [t("2026-12-30 12:33:54")]]]);
    const wins = detectPosBackfillWindows([chunk], [SN], start, end, { [SN]: 6 }, new Map(), alerts);
    expect(wins.length).toBe(1);
    expect(wins[0].s).toBeLessThanOrEqual(t("2026-12-30 12:33:46"));
    expect(wins[0].e).toBe(end);
  });

  it("falls back to human-position/pages for short empty custom ranges", () => {
    const start = t("2026-12-30 12:33:48");
    const end = t("2026-12-30 12:33:58");
    const wins = detectPosBackfillWindows([[]], [SN], start, end, { [SN]: 6 }, new Map(), new Map());
    expect(wins).toEqual([{ sn: SN, s: start, e: end, priority: 2 }]);
  });

  it("prioritizes alert/burst windows over ordinary posture gaps and prefers most recent within the same priority", () => {
    const start = t("2026-12-30 08:00:00");
    const end = t("2026-12-30 13:00:00");
    const chunk: { x: number; y: number; timestamp: number; sn: string; userId: number }[] = [];
    const postures: { s: number; e: number; alarm: boolean }[] = [];
    // 10 ordinary 20-second posture gaps spaced 10 minutes apart
    for (let i = 0; i < 10; i++) {
      const base = start + i * 10 * 60_000;
      chunk.push({ sn: SN, userId: 1, timestamp: base, x: 200, y: 100 });
      chunk.push({ sn: SN, userId: 1, timestamp: base + 20_000, x: 200, y: 100 });
      postures.push({ s: base, e: base + 20_000, alarm: false });
    }
    // 10 high-priority alert gaps later in the day; the most recent one must be kept under default cap
    const alertTimes: number[] = [];
    for (let i = 0; i < 10; i++) {
      const base = start + (11 + i) * 10 * 60_000;
      chunk.push({ sn: SN, userId: 1, timestamp: base, x: 200, y: 100 });
      chunk.push({ sn: SN, userId: 1, timestamp: base + 20_000, x: 200, y: 100 });
      alertTimes.push(base + 10_000);
    }
    const latestAlert = alertTimes[alertTimes.length - 1];

    const capped = detectPosBackfillWindows([chunk], [SN], start, end, { [SN]: 6 }, new Map([[SN, postures]]), new Map([[SN, alertTimes]]));
    expect(capped.length).toBe(8);
    expect(capped.some((w) => w.s <= latestAlert && w.e >= latestAlert && w.priority === 0)).toBe(true);

    const uncapped = detectPosBackfillWindows([chunk], [SN], start, end, { [SN]: 6 }, new Map([[SN, postures]]), new Map([[SN, alertTimes]]), {
      maxPerSn: Infinity,
      maxTotalMs: Infinity,
    });
    expect(uncapped.length).toBe(20);
  });

  it("detects an alert gap even when a single delayed trajectory tick lands right before the alert", () => {
    const start = t("2026-12-30 12:33:30");
    const end = t("2026-12-30 12:34:10");
    const chunk = [
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:46.328"), x: 270, y: 40 },
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:47.849"), x: 270, y: 40 },
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:53.961"), x: 270, y: 40 },
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:59.434"), x: 250, y: 80 },
      { sn: SN, userId: 1, timestamp: t("2026-12-30 12:34:00.460"), x: 250, y: 80 },
    ];
    const alerts = new Map([[SN, [t("2026-12-30 12:33:54")]]]);
    const wins = detectPosBackfillWindows([chunk], [SN], start, end, { [SN]: 6 }, new Map(), alerts);
    expect(wins.length).toBe(1);
    expect(wins[0].s).toBeLessThanOrEqual(t("2026-12-30 12:33:46"));
    expect(wins[0].e).toBeGreaterThanOrEqual(t("2026-12-30 12:34:01"));
  });
});

describe("replay data: end-to-end buffered reconnect recovery (0001000560dc810962c0)", () => {
  function makeScenario() {
    // 1) trajectory-points stamped with createdAt (normal +1s, 12:33:47 delayed to 12:33:53.961, 12:33:48..58 collapsed to 12:33:59.434)
    const traj: { x: number; y: number; timestamp: number; sn: string; userId: number }[] = [];
    for (let sec = 40; sec <= 46; sec++) {
      const created = t(`2026-12-30 12:33:${sec + 1}`) + 400;
      traj.push({ sn: SN, userId: 1, timestamp: created, x: 270, y: 40 });
      traj.push({ sn: SN, userId: 2, timestamp: created, x: 400, y: 80 });
    }
    // deviceTime 12:33:47 arrived at 12:33:53.961
    traj.push({ sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:53.961"), x: 270, y: 40 });
    traj.push({ sn: SN, userId: 2, timestamp: t("2026-12-30 12:33:53.961"), x: 400, y: 60 });
    // deviceTime 12:33:48..58 all collapsed onto createdAt 12:33:59.434
    for (let sec = 48; sec <= 58; sec++) {
      traj.push({ sn: SN, userId: 1, timestamp: t("2026-12-30 12:33:59.434"), x: 250, y: 80 });
      traj.push({ sn: SN, userId: 2, timestamp: t("2026-12-30 12:33:59.434"), x: 430, y: 90 });
    }
    // resumed 12:33:59..12:34:03
    for (let sec = 59; sec <= 63; sec++) {
      const m = sec < 60 ? "33" : "34";
      const s = String(sec % 60).padStart(2, "0");
      const nextS = String((sec + 1) % 60).padStart(2, "0");
      const nextM = sec + 1 < 60 ? "33" : "34";
      const created = t(`2026-12-30 12:${nextM}:${nextS}`) + 460;
      const u1x = sec >= 61 ? 220 : 250;
      const u1y = sec >= 61 ? 40 : 80;
      traj.push({ sn: SN, userId: 1, timestamp: created, x: u1x, y: u1y });
      traj.push({ sn: SN, userId: 2, timestamp: created, x: 430, y: 110 });
      void m;
      void s;
    }

    // 2) Device.postevent frames decoded with gap 12:33:48..12:33:58 (simulating truncated rawData)
    const frames = [];
    for (let sec = 40; sec <= 47; sec++) {
      frames.push({ t: t(`2026-12-30 12:33:${sec}`), x: 130, y: -40, posture: 2, event: 0, area: 0 });
      frames.push({ t: t(`2026-12-30 12:33:${sec}`), x: 0, y: -80, posture: 3, event: 0, area: 1 });
    }
    for (let sec = 59; sec <= 63; sec++) {
      const m = sec < 60 ? "33" : "34";
      const s = String(sec % 60).padStart(2, "0");
      frames.push({ t: t(`2026-12-30 12:${m}:${s}`), x: sec >= 61 ? 180 : 150, y: sec >= 61 ? -40 : -80, posture: 5, event: 0, area: 0 });
      frames.push({ t: t(`2026-12-30 12:${m}:${s}`), x: -30, y: -110, posture: 3, event: 0, area: 1 });
    }
    const logs: FrameSpanResult[] = [{ sn: SN, frames, backfillSpans: [[t("2026-12-30 12:33:46"), t("2026-12-30 12:34:01")]] }];

    // 3) Platform posture-timeline (target 1 only) & alerts
    const postureRes = {
      kind: "posture" as const,
      sn: SN,
      data: {
        segments: [
          { posture: 2, userId: 1, startAt: "2026-12-30 12:33:40", endAt: "2026-12-30 12:33:50" },
          { posture: 5, userId: 1, startAt: "2026-12-30 12:33:51", endAt: "2026-12-30 12:34:03" },
        ],
      },
    };
    const alertRes = {
      kind: "alert" as const,
      data: [
        { sn: SN, alertTypeName: "Fall Suspected", createdAt: "2026-12-30 12:33:41" },
        { sn: SN, alertTypeName: "Fall Confirmed", createdAt: "2026-12-30 12:33:54" },
      ],
    };

    // 4) human-position/pages backfill rows (exact deviceTime + createdAt + radar coords + postures for BOTH targets)
    const backfillRows: RawHumanPosRow[] = [];
    for (let sec = 46; sec <= 60; sec++) {
      const m = sec < 60 ? "33" : "34";
      const s = String(sec % 60).padStart(2, "0");
      const devStr = `2026-12-30 12:${m}:${s}`;
      const createdStr =
        sec === 46
          ? "2026-12-30 12:33:47"
          : sec === 47
            ? "2026-12-30 12:33:53"
            : sec <= 58
              ? "2026-12-30 12:33:59"
              : sec === 59
                ? "2026-12-30 12:34:00"
                : "2026-12-30 12:34:01";
      const u1p = sec <= 50 ? 2 : 5;
      const u1x = sec <= 47 ? 130 : sec === 48 ? 130 : 150;
      const u1y = sec <= 47 ? 40 : sec <= 49 ? 90 : 80;
      const u2p = sec <= 49 ? 3 : sec <= 54 ? 4 : 3;
      const u2x = sec <= 47 ? 0 : sec <= 54 ? -10 : -30;
      const u2y = sec <= 47 ? 60 : 90;
      backfillRows.push({ deviceTime: devStr, createdAt: createdStr, userId: 1, posture: u1p, x: u1x, y: u1y, eventType: 0, rangeIndex: 0, rangeName: "Door" });
      backfillRows.push({ deviceTime: devStr, createdAt: createdStr, userId: 2, posture: u2p, x: u2x, y: u2y, eventType: 0, rangeIndex: 1, rangeName: "Monitoring bed" });
    }

    return { traj, logs, postureRes, alertRes, backfillRows };
  }

  it("matches rescued truncated frames at 12:33:50..51 via fallback and synthesizes gap points even before posBackfill arrives", () => {
    const { traj, logs, postureRes, alertRes } = makeScenario();
    // Simulate rescued frames 12:33:48..53 from the 2048-char truncated Device.postevent row
    const rescued = [
      { t: t("2026-12-30 12:33:48"), x: 130, y: -90, posture: 2, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:48"), x: -10, y: -90, posture: 3, event: 0, area: 1 },
      { t: t("2026-12-30 12:33:49"), x: 150, y: -90, posture: 2, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:49"), x: -20, y: -80, posture: 3, event: 0, area: 1 },
      { t: t("2026-12-30 12:33:50"), x: 150, y: -80, posture: 2, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:50"), x: 0, y: -110, posture: 4, event: 0, area: 1 },
      { t: t("2026-12-30 12:33:51"), x: 150, y: -80, posture: 5, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:51"), x: 0, y: -100, posture: 4, event: 0, area: 1 },
      { t: t("2026-12-30 12:33:52"), x: 150, y: -80, posture: 5, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:52"), x: 0, y: -120, posture: 4, event: 0, area: 1 },
      { t: t("2026-12-30 12:33:53"), x: 150, y: -80, posture: 5, event: 0, area: 0 },
      { t: t("2026-12-30 12:33:53"), x: 0, y: -90, posture: 4, event: 0, area: 1 },
    ];
    const logsWithRescued: FrameSpanResult[] = [
      {
        sn: SN,
        frames: [...(logs[0] instanceof Error ? [] : logs[0].frames), ...rescued].sort((a, b) => a.t - b.t),
        backfillSpans: [[t("2026-12-30 12:33:46"), t("2026-12-30 12:34:01")]],
      },
    ];
    const input: BuildInput = {
      detail: ROOM_DETAIL,
      sns: [SN],
      results: [{ kind: "traj", data: traj }, postureRes, alertRes],
      warnings: [],
    };
    const res = build(input, logsWithRescued);
    const tr1 = res.tracks.find((tr) => tr.uid === 1)!;
    const tr2 = res.tracks.find((tr) => tr.uid === 2)!;
    // Zero 2-second gap at 12:33:50..51 for both targets, AND 12:33:54..58 target 1 posture preserved
    expect(postureAt(tr1, t("2026-12-30 12:33:50"))).toBe(2);
    expect(postureAt(tr1, t("2026-12-30 12:33:51"))).toBe(5);
    expect(postureAt(tr1, t("2026-12-30 12:33:55"))).toBe(5);
    expect(postureAt(tr2, t("2026-12-30 12:33:50"))).toBe(4);
    expect(postureAt(tr2, t("2026-12-30 12:33:51"))).toBe(4);
    expect(tr1.points.some((p) => p.t === t("2026-12-30 12:33:50"))).toBe(true);
    expect(tr1.points.some((p) => p.t === t("2026-12-30 12:33:51"))).toBe(true);
  });

  it("preserves platform postures across a frame gap even without posBackfill", () => {
    const { traj, logs, postureRes, alertRes } = makeScenario();
    const input: BuildInput = {
      detail: ROOM_DETAIL,
      sns: [SN],
      results: [{ kind: "traj", data: traj }, postureRes, alertRes],
      warnings: [],
    };
    const res = build(input, logs);
    const tr1 = res.tracks.find((tr) => tr.uid === 1)!;
    // Target 1 must NOT lose postures in 12:33:48..12:33:58 when frames are missing there
    expect(postureAt(tr1, t("2026-12-30 12:33:49"))).toBe(2);
    expect(postureAt(tr1, t("2026-12-30 12:33:54"))).toBe(5);
  });

  it("restores all missing 12:33:48..12:33:58 points, room coordinates, postures for both targets, and removes delayed createdAt ghost points", () => {
    const { traj, logs, postureRes, alertRes, backfillRows } = makeScenario();
    const input: BuildInput = {
      detail: ROOM_DETAIL,
      sns: [SN],
      results: [
        { kind: "traj", data: traj },
        postureRes,
        alertRes,
        { kind: "posBackfill", sn: SN, rows: backfillRows },
      ],
      warnings: [],
    };
    const res = build(input, logs);
    const tr1 = res.tracks.find((tr) => tr.uid === 1)!;
    const tr2 = res.tracks.find((tr) => tr.uid === 2)!;

    // 1. No trajectory gap anywhere between 12:33:45 and 12:34:02
    for (let sec = 46; sec <= 59; sec++) {
      const ts = t(`2026-12-30 12:33:${sec}`);
      expect(tr1.points.some((p) => p.t === ts)).toBe(true);
      expect(tr2.points.some((p) => p.t === ts)).toBe(true);
    }
    // 2. Stale delayed createdAt points (12:33:53.961 & 12:33:59.434) were removed
    expect(tr1.points.some((p) => p.t === t("2026-12-30 12:33:53.961"))).toBe(false);
    expect(tr1.points.some((p) => p.t === t("2026-12-30 12:33:59.434"))).toBe(false);

    // 3. Backfilled radar coordinates converted accurately to room coordinates (side-mount dir=1: X=400-x, Y=y)
    const p54u1 = tr1.points.find((p) => p.t === t("2026-12-30 12:33:54"))!;
    expect(p54u1.x).toBe(250);
    expect(p54u1.y).toBe(80);
    const p56u2 = tr2.points.find((p) => p.t === t("2026-12-30 12:33:56"))!;
    expect(p56u2.x).toBe(430);
    expect(p56u2.y).toBe(90);

    // 4. Postures for BOTH targets are continuous and accurate across 12:33:48..12:33:58
    expect(postureAt(tr1, t("2026-12-30 12:33:48"))).toBe(2);
    expect(postureAt(tr1, t("2026-12-30 12:33:50"))).toBe(2);
    expect(postureAt(tr1, t("2026-12-30 12:33:51"))).toBe(5);
    expect(postureAt(tr1, t("2026-12-30 12:33:54"))).toBe(5);
    expect(postureAt(tr1, t("2026-12-30 12:33:58"))).toBe(5);
    expect(postureAt(tr1, t("2026-12-30 12:34:02"))).toBe(5);

    expect(postureAt(tr2, t("2026-12-30 12:33:48"))).toBe(3);
    expect(postureAt(tr2, t("2026-12-30 12:33:52"))).toBe(4);
    expect(postureAt(tr2, t("2026-12-30 12:33:56"))).toBe(3);
    expect(postureAt(tr2, t("2026-12-30 12:34:02"))).toBe(3);

    // 5. Fall Confirmed posture mark occurs at 12:33:51 (not delayed to 12:33:59)
    const fallConfirmedMark = res.marks.find((m) => m.source === "posture" && m.posture === 5);
    expect(fallConfirmedMark?.t).toBe(t("2026-12-30 12:33:51"));
  });
});
