import { describe, expect, it, vi } from "vitest";
import type { Session } from "@radar/core/runtime";
import {
  DELIVERY_SCHEMA_VERSION,
  emptyDeliveryIndex,
  type DeliveryOrgIndex,
} from "@radar/setup/api/delivery";
import {
  createMemoryOfflineStore,
  createOfflineBlobEntry,
  type SurveyDraftPayload,
} from "../offlineStore";
import { createDeliverySyncEngine } from "../syncEngine";

function makeSession(orgId: string, orgName: string): Session {
  return {
    server: "https://rd.igoodlife.com",
    token: "tok_test",
    userId: "u1",
    userName: "installer1",
    realName: "张工",
    orgId,
    orgType: 2,
    orgName,
    rawOrgId: orgId,
    isSa: false,
    isAdmin: false,
    resources: [],
  };
}

function makeSurveyPayload(orgId: string, blobIds: string[]): SurveyDraftPayload {
  return {
    schemaVersion: DELIVERY_SCHEMA_VERSION,
    id: "srv_test_1",
    recordNo: "SRV-20270102-T001",
    projectId: "prj_1",
    orgId,
    orgName: "机构A",
    buildingName: "1号楼",
    roomName: "301",
    scenePreset: "bedroom",
    mountType: "side",
    mountSurface: "concrete",
    powerCondition: "ready",
    networkType: "wifi_24g",
    signalQuality: "good",
    interferenceRisks: [],
    checklist: [],
    conclusion: "ready",
    photos: blobIds.map((bid, i) => ({
      id: `ph_${i + 1}`,
      category: "room_overview",
      takenAt: "2027-01-02T01:00:00.000Z",
      localBlobId: bid,
    })),
    surveyorName: "张工",
    surveyedAt: "2027-01-02T01:00:00.000Z",
    updatedAt: "2027-01-02T01:00:00.000Z",
  };
}

describe("@radar/mobile offline delivery sync engine", () => {
  it("resumes per-photo uploads without re-uploading already succeeded blobs after a mid-flight failure", async () => {
    const store = createMemoryOfflineStore();
    let currentSession: Session | null = makeSession("org_A", "机构A");

    let failSecondOnce = true;
    const uploadCalls: string[] = [];
    const savedSurveys: unknown[] = [];

    const engine = createDeliverySyncEngine({
      store,
      getSession: () => currentSession,
      uploadBlob: async (_blob, fileName) => {
        uploadCalls.push(fileName);
        if (fileName.includes("p2") && failSecondOnce) {
          failSecondOnce = false;
          throw new Error("网络连接中断");
        }
        return `oss_file_${uploadCalls.length}`;
      },
      saveSurvey: async (rec) => {
        savedSurveys.push(rec);
        return { record: rec, index: emptyDeliveryIndex() };
      },
      savePoint: async (rec) => ({ record: rec, index: emptyDeliveryIndex() }),
      saveProject: async (rec) => ({ record: rec, index: emptyDeliveryIndex() }),
      onIndexMutated: vi.fn(),
    });

    const b1 = createOfflineBlobEntry("d_1", new Blob(["img1"], { type: "image/webp" }), "srv-p1.webp", "b_1");
    const b2 = createOfflineBlobEntry("d_1", new Blob(["img2"], { type: "image/webp" }), "srv-p2.webp", "b_2");

    // 1st attempt: photo 1 uploads, photo 2 fails
    const first = await engine.persistAndMaybeSync(
      {
        id: "d_1",
        kind: "survey",
        projectId: "prj_1",
        targetKey: "room:r1",
        title: "301 勘察",
        subtitle: "可直接实施",
        payload: makeSurveyPayload("org_A", ["b_1", "b_2"]),
      },
      [b1, b2],
      "submit",
    );

    expect(first.synced).toBe(false);
    if (!first.synced) {
      expect(first.draft.status).toBe("error");
      expect(first.error).toContain("网络连接中断");
    }
    expect(uploadCalls).toEqual(["srv-p1.webp", "srv-p2.webp"]);
    expect(savedSurveys).toHaveLength(0);

    // 2nd attempt via flushCurrentOrgQueue: skips p1 and uploads only p2
    const flushRes = await engine.flushCurrentOrgQueue();
    expect(flushRes.synced).toBe(1);
    expect(flushRes.failed).toBe(0);
    expect(uploadCalls).toEqual(["srv-p1.webp", "srv-p2.webp", "srv-p2.webp"]);
    expect(savedSurveys).toHaveLength(1);

    // Draft and blobs cleaned up after success
    expect(await store.listDrafts()).toHaveLength(0);
    expect(await store.listBlobsForDraft("d_1")).toHaveLength(0);
  });

  it("isolates offline queues by server + orgId and ignores editable draft-only entries during flush", async () => {
    const store = createMemoryOfflineStore();
    let currentSession: Session | null = makeSession("org_A", "机构A");
    const saveSurvey = vi.fn(async (rec) => ({ record: rec, index: emptyDeliveryIndex() as DeliveryOrgIndex }));

    const engine = createDeliverySyncEngine({
      store,
      getSession: () => currentSession,
      uploadBlob: async () => "file_1",
      saveSurvey,
      savePoint: async (rec) => ({ record: rec, index: emptyDeliveryIndex() }),
      saveProject: async (rec) => ({ record: rec, index: emptyDeliveryIndex() }),
      onIndexMutated: vi.fn(),
    });

    // Save 1 draft-only and 1 queued item in org_A
    await engine.persistAndMaybeSync(
      {
        id: "draft_only",
        kind: "survey",
        projectId: "prj_1",
        targetKey: "room:r1",
        title: "草稿",
        subtitle: "编辑中",
        payload: makeSurveyPayload("org_A", []),
      },
      [],
      "draft",
    );
    await engine.persistAndMaybeSync(
      {
        id: "queued_a",
        kind: "survey",
        projectId: "prj_1",
        targetKey: "room:r2",
        title: "待传A",
        subtitle: "待回传",
        payload: makeSurveyPayload("org_A", []),
      },
      [],
      "queue",
    );

    // Switch to org_B: org_A items are invisible and cannot be synced across orgs
    currentSession = makeSession("org_B", "机构B");
    expect(await engine.listCurrentOrgDrafts()).toHaveLength(0);
    const flushB = await engine.flushCurrentOrgQueue();
    expect(flushB).toEqual({ synced: 0, failed: 0, skipped: 0, errors: [] });
    await expect(engine.syncDraftById("queued_a")).rejects.toThrow("机构A");

    // Switch back to org_A: only queued_a flushes; draft_only remains untouched
    currentSession = makeSession("org_A", "机构A");
    const flushA = await engine.flushCurrentOrgQueue();
    expect(flushA.synced).toBe(1);
    expect(flushA.skipped).toBe(1);
    expect(saveSurvey).toHaveBeenCalledTimes(1);

    const remaining = await engine.listCurrentOrgDrafts();
    expect(remaining.map((d) => d.id)).toEqual(["draft_only"]);
  });
});
