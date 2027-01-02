import { session } from "@radar/core/runtime";
import {
  bindBedDevice,
  createRadar,
  findRadarBySn,
  getRoomDevices,
  setRadarLocation,
  unbindBedDevice,
  type Radar,
} from "@radar/setup/api/device";
import { getRoomDesign, radarElements, saveRoomDesign, type PlanElement } from "@radar/setup/api/room";
import { ZONE_TYPES } from "@radar/setup/rooms/check";
import type { QlConfig as RadarLayoutConfig } from "@radar/setup/rooms/qinglan";
import { mapRadars } from "@radar/setup/rooms/radarSlot";
import { reissueRadarConfig } from "@radar/setup/setup/engine";

export interface RmaStepState {
  key: string;
  label: string;
  status: "pending" | "running" | "ok" | "warn" | "error";
  detail?: string;
}

export interface FullRmaInput {
  oldSn: string;
  newSn: string;
  reissueToNew?: boolean;
  /** 若旧机尚未查到房间详情，允许调用方传入已加载的旧机/布局兜底 */
  oldDeviceHint?: Radar;
  layoutHint?: RadarLayoutConfig;
  roomMetaHint?: { buildingId?: string; buildingName?: string; floorId?: string; floorName?: string; roomId?: string; roomName?: string };
  onProgress?: (steps: RmaStepState[]) => void;
}

export interface FullRmaResult {
  oldSn: string;
  newSn: string;
  roomName?: string;
  platformMigrated: boolean;
  reissuedToNew: boolean;
  summary: string;
}

/**
 * 将房间平面图元素树中匹配旧机 SN 的雷达槽位替换为新备机，同时完整保留原有安装方式、朝向与区域配置。
 */
export function replaceRadarSlotInElements(
  elements: PlanElement[] | undefined,
  oldSn: string,
  replacement: { id?: string; sn: string; deviceName?: string; deviceType?: number },
): { elements: PlanElement[]; replaced: boolean } {
  const target = oldSn.trim().toLowerCase();
  let replaced = false;
  const next = mapRadars(elements, (el) => {
    if (el.sn && el.sn.trim().toLowerCase() === target) {
      replaced = true;
      return {
        ...el,
        sn: replacement.sn,
        deviceId: replacement.id ?? el.deviceId,
        deviceName: replacement.deviceName ?? el.deviceName,
        deviceType: replacement.deviceType ?? el.deviceType,
      };
    }
    return el;
  });
  return { elements: next, replaced };
}

/**
 * 业务平台一键换机：
 * 1. 读取旧机房间/床位/平面图区域配置；
 * 2. 核验新备机（未入库自动在业务平台建档）；
 * 3. 迁移业务平台房间绑定、床位绑定、平面图槽位 SN、下发区域配置并解绑旧机。
 */
export async function executeFullRmaMigration(input: FullRmaInput): Promise<FullRmaResult> {
  const oldSn = input.oldSn.trim();
  const newSn = input.newSn.trim();
  if (!oldSn || !newSn) throw new Error("请填写旧机 SN 与新备机 SN");
  if (oldSn.toLowerCase() === newSn.toLowerCase()) throw new Error("旧机与新备机 SN 不能相同");

  const steps: RmaStepState[] = [
    { key: "inspect", label: "读取旧机位置与区域配置", status: "pending" },
    { key: "spare", label: "核验并登记新备机", status: "pending" },
    { key: "migrate", label: "迁移业务平台绑定、槽位与区域", status: "pending" },
  ];
  const emit = () => input.onProgress?.(steps.map((s) => ({ ...s })));
  const setStep = (idx: number, patch: Partial<RmaStepState>) => {
    steps[idx] = { ...steps[idx], ...patch };
    emit();
  };
  emit();

  // 1. Inspect old device on business platform
  setStep(0, { status: "running" });
  const oldDev = (await findRadarBySn(oldSn).catch(() => undefined)) ?? input.oldDeviceHint;
  const roomId = oldDev?.roomId || input.roomMetaHint?.roomId;
  let roomName = oldDev?.roomName || input.roomMetaHint?.roomName;
  let inheritedLayout: RadarLayoutConfig | undefined = input.layoutHint;
  let roomDesign = roomId ? await getRoomDesign(roomId).catch(() => undefined) : undefined;
  let boundBedId: string | undefined;

  if (roomDesign) {
    roomName = roomName || roomDesign.roomName;
    const oldEl = radarElements(roomDesign).find((e) => e.sn?.toLowerCase() === oldSn.toLowerCase());
    if (oldEl?.qingLanConfig) inheritedLayout = oldEl.qingLanConfig;
  }
  if (roomId) {
    const roomDevs = await getRoomDevices(roomId).catch(() => []);
    boundBedId = roomDevs.find((d) => d.sn.toLowerCase() === oldSn.toLowerCase())?.bedId;
  }

  const deviceType = oldDev?.deviceType ?? 6;
  setStep(0, {
    status: "ok",
    detail: roomName
      ? `房间「${roomName}」${inheritedLayout ? " · 已读取区域快照" : ""}`
      : inheritedLayout
        ? "已读取区域快照"
        : "旧机未绑定房间",
  });

  // 2. Find or auto-create replacement device on business platform
  setStep(1, { status: "running" });
  let newDev = await findRadarBySn(newSn).catch(() => undefined);
  if (!newDev) {
    const targetName = oldDev?.deviceName || `${roomName || newSn.slice(-4)}雷达`;
    const createdId = await createRadar({
      sn: newSn,
      deviceName: targetName,
      deviceType,
      ...(roomId
        ? {
            buildingId: input.roomMetaHint?.buildingId,
            floorId: input.roomMetaHint?.floorId,
            roomId,
          }
        : {}),
    });
    newDev = (await findRadarBySn(newSn).catch(() => undefined)) ?? {
      id: typeof createdId === "string" ? createdId : "",
      sn: newSn,
      deviceName: targetName,
      deviceType,
      orgId: session.get()?.orgId ?? "",
      orgName: session.get()?.orgName ?? "",
      roomId,
      roomName,
      isOnline: false,
      isDisabled: false,
    };
    setStep(1, { status: "ok", detail: `新备机已自动入库（${deviceType}型）` });
  } else {
    if (newDev.isDisabled) {
      setStep(1, { status: "error", detail: "新备机在业务平台处于停用状态" });
      throw new Error(`新备机 ${newSn} 在业务平台处于停用状态，请先启用`);
    }
    setStep(1, { status: "ok", detail: `已匹配平台已有备机「${newDev.deviceName || newDev.sn}」` });
  }

  // 3. Migrate business platform room binding, bed binding, layout slot, push config, unbind old
  setStep(2, { status: "running" });
  let platformMigrated = false;
  let reissuedToNew = false;
  const notes: string[] = [];

  try {
    if (roomId && newDev.id) {
      await setRadarLocation(newDev.id, {
        buildingId: input.roomMetaHint?.buildingId,
        floorId: input.roomMetaHint?.floorId,
        roomId,
      });
      notes.push("已绑定原房间");
    }
    if (boundBedId && newDev.id) {
      await unbindBedDevice(boundBedId).catch(() => {});
      await bindBedDevice(boundBedId, newDev.id);
      notes.push("已迁移床位绑定");
    }
    if (roomId && roomDesign) {
      const { elements, replaced } = replaceRadarSlotInElements(roomDesign.elements, oldSn, {
        id: newDev.id,
        sn: newDev.sn,
        deviceName: oldDev?.deviceName || newDev.deviceName,
        deviceType: newDev.deviceType ?? deviceType,
      });
      if (replaced) {
        await saveRoomDesign(roomId, { roomStyle: roomDesign.roomStyle, elements });
        notes.push("已替换平面图槽位");
      }
    }
    if (input.reissueToNew !== false && inheritedLayout && ZONE_TYPES.has(newDev.deviceType ?? deviceType)) {
      try {
        await reissueRadarConfig(newSn, inheritedLayout);
        reissuedToNew = true;
        notes.push("区域配置已下发");
      } catch {
        notes.push("新机未上线，区域待上线后补发");
      }
    }
    if (oldDev?.id && oldDev.roomId) {
      await setRadarLocation(oldDev.id, null).catch(() => {});
      notes.push("旧机已解绑");
    }
    platformMigrated = true;
    setStep(2, {
      status: reissuedToNew || !inheritedLayout ? "ok" : "warn",
      detail: notes.join(" · ") || "平台迁移完成",
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    setStep(2, { status: "error", detail: msg });
    throw new Error(`业务平台迁移失败：${msg}`);
  }

  return {
    oldSn,
    newSn,
    roomName,
    platformMigrated,
    reissuedToNew,
    summary: `换机完成：${oldSn} → ${newSn}${reissuedToNew ? "（区域配置已下发）" : ""}`,
  };
}
